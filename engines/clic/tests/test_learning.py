"""Learning from the verifier's answers: the unified pool of clip.Selector
(one signed evidence score E per entry, not separate good/background lists
or confirmation counts), the queue's rescoring, and the engine reading the
verifier's RESULT."""
import json

import numpy as np
import pytest
import uriel
from conftest import VERIFIER, BrightnessEncoder, input_id, make_input

from clic.clip import (
    ADDED_BACKGROUND,
    ADDED_GOOD,
    CONFIRMED,
    CONFIRMED_GOOD,
    DROPPED_GOOD,
    KNOWN,
    Selector,
)
from clic.engine import GENERIC_RESULT_TYPE, UNSURE, Cliped, read_verdict
from clic.send_queue import SendQueue, Tile
from steeleagle_protocol.v1.messages.frame import frame_pb2
from steeleagle_protocol.v1.messages.result import result_pb2

K = uriel.EventKind


def unit(*x):
    x = np.array(x, dtype=np.float64)
    return x / np.linalg.norm(x)


def result_event(seq, verdict, payload_type=GENERIC_RESULT_TYPE):
    return uriel.Event(
        kind=K.RESULT, lost=0, id=input_id(seq), engine=VERIFIER, flow="flow", outcome=0,
        payload_type=payload_type,
        result=result_pb2.GenericResult(payload=json.dumps(verdict).encode()).SerializeToString(),
        at_ns=0, offered_at_ns=None, received_at_ns=None,
    )


# 3-D stand-ins: t = x, the one background = y
X, Y = unit(1, 0, 0), unit(0, 1, 0)
GROUND, TARGET = unit(0.3, 0.1, 1), unit(1, 0.2, 0.5)


def selector(**kwargs):
    return Selector(X, Y[None], learn=True, **{"similarity": 0.9, **kwargs})


def test_two_nos_veto_tiles_like_it_one_does_not():
    sel = selector()
    near = unit(0.32, 0.1, 1)
    assert sel.passes(near)[0]
    assert sel.learn(GROUND, False) == ADDED_BACKGROUND
    # One no could be the verifier missing a target: it vetoes nothing yet
    assert sel.passes(near)[0]
    assert sel.learn(unit(0.31, 0.1, 1), False) == CONFIRMED
    assert not sel.passes(near)[0]
    assert len(sel.backgrounds) == 1
    # A further no to the same thing changes nothing (clamped at -good_confirmations)
    assert sel.learn(near, False) == KNOWN
    assert sel.vetoing == 1


def test_two_yeses_put_tiles_like_it_first_but_never_send_an_irrelevant_one():
    sel = selector()
    weak = unit(0.1, 1, 0.5)  # looks more like the background than the prompt: s < 0
    s, verdict = sel.score(weak)
    assert s[0] < 0 and sel.passes(weak) == (False, s[0], False)
    assert sel.learn(unit(0.12, 1, 0.5), True) == ADDED_GOOD
    # One yes could be the verifier passing a distractor: it forces nothing yet
    assert not sel.passes(weak)[2] and not sel.confirmed_good
    assert sel.learn(unit(0.11, 1, 0.5), True) == CONFIRMED_GOOD
    # Now it would go first, but it still fails the relevance test, so it isn't sent
    keep, _, first = sel.passes(weak)
    assert first and not keep
    assert len(sel.good) == 1
    # A further yes to the same thing changes nothing (clamped at +good_confirmations)
    assert sel.learn(weak, True) == KNOWN


def test_with_one_good_confirmation_a_yes_forces_at_once():
    sel = selector(good_confirmations=1)
    weak = unit(0.1, 1, 0.5)
    assert sel.learn(unit(0.12, 1, 0.5), True) == CONFIRMED_GOOD
    assert sel.passes(weak)[2] and not sel.passes(weak)[0]


def test_with_one_good_confirmation_a_no_vetoes_at_once():
    sel = selector(good_confirmations=1)
    assert sel.learn(GROUND, False) == CONFIRMED
    assert not sel.passes(unit(0.31, 0.1, 1))[0]


def test_e_is_clamped_and_a_wrongly_trusted_entry_can_flip_sides():
    sel = selector(good_confirmations=2)
    sel.learn(TARGET, True)
    assert sel.learn(unit(1, 0.21, 0.5), True) == CONFIRMED_GOOD
    # A third, fourth yes don't push E past +2 (clamped)
    assert sel.learn(unit(1, 0.22, 0.5), True) == KNOWN
    assert sel.learn(unit(1, 0.23, 0.5), True) == KNOWN
    # Exactly as many no's as it took yeses bring it from +2 all the way to -2 and vetoing, no more, since E
    # was never allowed to overshoot past +2 in the first place
    assert sel.learn(unit(1, 0.24, 0.5), False) == DROPPED_GOOD  # +2 -> +1: no longer forcing
    assert sel.learn(unit(1, 0.25, 0.5), False) == KNOWN  # +1 -> 0
    assert sel.learn(unit(1, 0.26, 0.5), False) == KNOWN  # 0 -> -1
    assert sel.learn(unit(1, 0.27, 0.5), False) == CONFIRMED  # -1 -> -2: now vetoing
    assert sel.vetoing == 1 and not sel.confirmed_good
    # A further no is clamped at -2, not -3
    assert sel.learn(unit(1, 0.28, 0.5), False) == KNOWN


def test_enough_nos_turn_a_candidate_good_tile_all_the_way_into_a_background():
    sel = selector()
    tanker = unit(0.3, 0.1, 1)
    assert sel.learn(tanker, True) == ADDED_GOOD  # E: 0 -> 1, a candidate, not yet confirmed
    assert sel.learn(unit(0.31, 0.1, 1), False) == KNOWN  # E: 1 -> 0, crossed no threshold
    assert sel.good == [] and not sel.passes(tanker)[2]
    assert sel.learn(unit(0.32, 0.1, 1), False) == KNOWN  # E: 0 -> -1
    assert sel.learn(unit(0.33, 0.1, 1), False) == CONFIRMED  # E: -1 -> -2: now vetoing
    assert not sel.passes(tanker)[0]


def test_a_no_takes_a_confirmed_good_tile_off_forcing_but_it_stays_net_good():
    sel = selector()
    sel.learn(TARGET, True)
    assert sel.learn(unit(1, 0.21, 0.5), True) == CONFIRMED_GOOD
    # One no takes it from +2 to +1: not forcing any more, but still net positive
    assert sel.learn(unit(1, 0.22, 0.5), False) == DROPPED_GOOD
    assert len(sel.confirmed_good) == 0 and len(sel.good) == 1


def test_a_no_near_a_good_tile_is_learned_normally_no_guard_exists_any_more():
    # There is no cosine-based (or any other) auto-guard in Selector.learn(): the nearest-entry lookup alone
    # decides for every answer, good or background, the same way. (The visual guard that used to let a
    # caller discard a no visually matching a recent good tile was removed: in the live NOMAD suite it fired
    # 3 times total, all the same real event replayed across experiment variants -- not worth the complexity.)
    sel = selector()
    sel.learn(TARGET, True)
    assert sel.learn(unit(1, 0.21, 0.5), False) == KNOWN  # E: 1 -> 0, not yet dropped (good_confirmations=2)
    assert sel.good == []  # no longer net positive


def test_a_candidate_keeps_tiles_like_it_from_being_dropped_without_forcing_them():
    sel = selector(good_confirmations=2)
    sel.learn(GROUND, False)  # one no: not vetoing yet
    tile = unit(0.6, 0.1, 1)
    assert float(tile @ GROUND) >= 0.9
    assert sel.score(tile)[1][0] == 0  # not vetoed: only one no so far
    sel.learn(unit(0.62, 0.1, 1), True)  # a yes nearer the tile than GROUND, a new entry
    assert sel.score(tile)[1][0] == 0


def test_the_learned_tiles_leave_s_alone():
    sel = selector(good_confirmations=1)
    sel.learn(GROUND, False)
    sel.learn(TARGET, True)
    tiles = np.stack([GROUND, TARGET, unit(0.5, 1, 0.5)])
    s, verdict = sel.score(tiles)
    assert np.allclose(s, Selector(X, Y[None]).relevance(tiles))
    assert list(verdict) == [-1, 1, 0]


def test_with_nothing_learned_the_first_no_is_learned():
    assert selector().learn(TARGET, False) == ADDED_BACKGROUND


def test_at_most_max_learned_are_kept_least_recently_matched_first_out():
    sel = selector(similarity=0.99, max_learned=2)
    for x in [unit(0, 1, 1), unit(0, 0.5, 1), unit(0, 0.2, 1)]:
        assert sel.learn(x, False) == ADDED_BACKGROUND
    assert len(sel.entries) == 2
    assert np.allclose(sel.entries[0], unit(0, 0.5, 1))


def test_lru_eviction_is_by_last_match_not_last_insert():
    sel = selector(similarity=0.99, max_learned=2)
    sel.learn(unit(0, 1, 1), False)  # entry A
    sel.learn(unit(0, 0.5, 1), False)  # entry B
    sel.learn(unit(0, 1, 1), False)  # re-matches A: A is now the most recently touched
    sel.learn(unit(0, 0.2, 1), False)  # a third entry: evicts B (least recently matched), not A
    assert len(sel.entries) == 2
    assert any(np.allclose(e, unit(0, 1, 1)) for e in sel.entries)
    assert not any(np.allclose(e, unit(0, 0.5, 1)) for e in sel.entries)


def test_veto_jump_lets_a_higher_scoring_candidate_through_a_veto():
    sel = selector(good_confirmations=1, veto_jump=True)
    bg = unit(0.3, 0.1, 1)
    bg_s = float(sel.relevance(bg)[0])
    sel.learn(bg, False, s=bg_s)
    assert sel.vetoing == 1
    # bg's own tile: s == the recorded bar, not above it, so still vetoed
    assert sel.score(bg[None])[1][0] == -1
    # A tile matching the same entry but more like the prompt than any no that confirmed it (s above the
    # bar): something new may be at a place answered no before
    near = unit(0.3, 0.05, 1)
    assert float(near @ bg) >= sel.similarity and float(sel.relevance(near)[0]) > bg_s
    assert sel.score(near[None])[1][0] == 0
    # One that matches but scores even lower stays vetoed
    lower = unit(0.3, 0.2, 1)
    assert float(lower @ bg) >= sel.similarity and float(sel.relevance(lower)[0]) < bg_s
    assert sel.score(lower[None])[1][0] == -1


def test_veto_jump_off_a_vetoed_entry_stays_vetoed_whatever_the_score():
    sel = selector(good_confirmations=1, veto_jump=False)
    bg = unit(0.3, 0.1, 1)
    sel.learn(bg, False, s=float(sel.relevance(bg)[0]))
    near = unit(0.3, 0.05, 1)  # would jump the bar with veto_jump on
    assert sel.score(near[None])[1][0] == -1


def test_entry_s_only_tracks_nos_and_only_once_learned_with_an_s():
    sel = selector(good_confirmations=1, veto_jump=True)
    sel.learn(GROUND, False)  # no s given: entry_s stays at +inf, veto_jump can never lift it
    assert sel.entry_s[0] == float("inf")
    near = unit(0.31, 0.1, 1)
    assert sel.score(near[None])[1][0] == -1
    sel2 = selector(good_confirmations=1, veto_jump=True)
    sel2.learn(GROUND, False, s=0.2)
    assert sel2.entry_s[0] == 0.2
    # A second no with a lower s doesn't lower the bar
    sel2.learn(unit(0.31, 0.1, 1), False, s=0.05)
    assert sel2.entry_s[0] == 0.2


def test_select_puts_a_relevant_tile_like_a_yes_first_and_never_sends_one_like_a_confirmed_no():
    sel = Selector(X, Y[None], learn=True, similarity=0.9, good_confirmations=1, k=3, margin=0.0, max_send=2)
    sel.learn(TARGET, True)
    sel.learn(unit(0.2, 0, 1), False)
    best, like_yes, like_no, weak = unit(1, 0.05, 0), unit(1, 0.25, 0.55), unit(0.6, 0, 1), unit(0.1, 1, 0.5)
    picked, s = sel.select(np.stack([best, like_yes, like_no, weak]))
    # The tile like the yes goes ahead of the best-scored one; the one like the no is never sent, nor the weak one
    assert s[2] > 0 and list(picked) == [1, 0]


def test_select_never_sends_an_irrelevant_tile_however_like_a_yes():
    sel = Selector(X, Y[None], learn=True, good_confirmations=1, k=1, margin=0.0)
    sel.learn(unit(0.12, 1, 0.5), True)
    picked, s = sel.select(np.stack([unit(0.1, 1, 0.5), unit(0.11, 1, 0.52)]))
    assert (s < 0).all() and sel.score(unit(0.1, 1, 0.5))[1][0] == 1 and len(picked) == 0


def test_without_learning_nothing_is_gated():
    sel = Selector(X, Y[None])
    assert not sel.learning
    s, verdict = sel.score(np.stack([GROUND, TARGET]))
    assert (verdict == 0).all()


def test_rescore_drops_waiting_tiles_that_no_longer_pass_and_reorders_the_rest():
    queue = SendQueue(max_size=8)
    a, b, c = (Tile(score=s, payload=b"", frame_id=i, box=(0, 0, 1, 1)) for i, s in enumerate([0.3, 0.2, 0.1]))
    for tile in (a, b, c):
        queue.push(tile)
    assert queue.next(carrier=uriel.InputId("p", 1, 1), now=0) is a
    new = {0: (False, -1.0, False), 1: (False, -0.5, False), 2: (True, 0.9, False)}
    dropped = queue.rescore(lambda t: new[t.frame_id])
    # a is in flight, so the verifier may have it: it stays
    assert dropped == [b] and len(queue) == 2 and (a.score, c.score) == (-1.0, 0.9)
    assert queue.next(carrier=uriel.InputId("p", 1, 2), now=0) is c


def test_must_sends_go_ahead_of_better_scored_tiles_and_are_dropped_last():
    queue = SendQueue(max_size=2)
    strong = Tile(score=0.9, payload=b"", frame_id=1, box=(0, 0, 1, 1))
    must = Tile(score=0.1, payload=b"", frame_id=2, box=(0, 0, 1, 1), must_send=True)
    queue.push(strong)
    queue.push(must)
    # Full: a third tile, even the best scored, evicts the weaker non-must
    assert queue.push(Tile(score=0.95, payload=b"", frame_id=3, box=(0, 0, 1, 1))) is strong
    assert queue.next(carrier=uriel.InputId("p", 1, 1), now=0) is must


def test_rescore_moves_tiles_like_a_yes_to_the_front():
    queue = SendQueue(max_size=8)
    tiles = [Tile(score=s, payload=b"", frame_id=i, box=(0, 0, 1, 1)) for i, s in enumerate([0.5, 0.4, 0.1])]
    for tile in tiles:
        queue.push(tile)
    queue.rescore(lambda t: (True, t.score, t.frame_id == 2))
    assert tiles[2].must_send and queue.next(carrier=uriel.InputId("p", 1, 1), now=0) is tiles[2]
    assert queue.next(carrier=uriel.InputId("p", 1, 2), now=0) is tiles[0]


def test_read_verdict():
    assert read_verdict(result_event(1, {"match": True})) is True
    assert read_verdict(result_event(1, {"match": False})) is False
    assert read_verdict(result_event(1, {"match": "yes"})) is None
    assert read_verdict(result_event(1, {"match": None, "unsure": True, "p_yes": 0.4})) == UNSURE
    assert read_verdict(result_event(1, {"match": True, "p_yes": 0.9, "p_no": 0.1})) is True
    assert read_verdict(result_event(1, {"match": True}, payload_type="")) is None


@pytest.fixture
def learning_cliped():
    encoder = BrightnessEncoder()
    return Cliped(
        encoder,
        Selector(encoder.t, encoder.b, k=4, margin=0.0, max_send=8, learn=True, similarity=0.99),
        SendQueue(max_size=8),
        prompt="a white square",
        verifier=VERIFIER,
        tile_size=200,
        stride=150,
    )


def gray_frame(id):
    """A frame whose bottom row of tiles is gray (s ~ 0.28) and top row half
    gray (s < 0): the three bottom tiles are queued."""
    pixels = np.zeros((300, 400, 3), np.uint8)
    pixels[100:] = 153
    return frame_pb2.RawFrame(data=pixels.tobytes(), h_res=400, v_res=300, channels=3, id=id).SerializeToString()


def test_confirmed_no_results_teach_the_selector_and_rescore_the_queue(learning_cliped):
    cliped = learning_cliped
    cliped.on_input(make_input(1, gray_frame(1)), now=0)
    cliped.on_input(make_input(2, gray_frame(2)), now=0)
    assert len(cliped.queue) == 6 and cliped.queue.in_flight == 0
    # Reintegration sends two of them
    cliped.queue.next(input_id(1), now=0)
    cliped.queue.next(input_id(2), now=0)
    # The verifier says no to the first gray tile: learned, but not yet gating
    cliped.on_event(result_event(1, {"match": False}))
    assert cliped.selector.vetoing == 0 and len(cliped.queue) == 5
    # A second no to the same gray confirms it (good_confirmations=2, the default): the waiting gray tiles go
    cliped.on_event(result_event(2, {"match": False}))
    assert cliped.selector.vetoing == 1 and len(cliped.queue) == 0 and cliped.queue.confirmed == 2


def test_a_yes_puts_queued_tiles_like_it_first_and_new_ones_too(learning_cliped):
    cliped = learning_cliped

    def frame(level, id):
        pixels = np.zeros((300, 400, 3), np.uint8)
        pixels[100:] = level
        return frame_pb2.RawFrame(data=pixels.tobytes(), h_res=400, v_res=300, channels=3, id=id).SerializeToString()
    cliped.on_input(make_input(1, frame(140, 1)), now=0)  # queues the dim tiles
    cliped.queue.next(input_id(1), now=0)  # reintegration sends two
    cliped.queue.next(input_id(2), now=0)
    cliped.on_input(make_input(2, frame(200, 2)), now=0)  # queues bright ones, which beat the dim on s
    # A first yes to a dim tile only makes it a candidate: nothing is forced
    cliped.on_event(result_event(1, {"match": True}))
    assert not any(t.must_send for t in cliped.queue._tiles)
    # A second yes confirms it (good_confirmations=2): the dim tiles waiting go first
    cliped.on_event(result_event(2, {"match": True}))
    nxt = cliped.queue.next(carrier=input_id(3), now=0)
    assert nxt.frame_id == 1 and nxt.must_send
    # A new dim frame's tiles are queued as must-sends too
    cliped.on_input(make_input(4, frame(140, 4)), now=0)
    assert any(t.must_send and t.frame_id == 4 for t in cliped.queue._tiles)


def test_a_result_that_is_not_a_verdict_teaches_nothing(learning_cliped):
    cliped = learning_cliped
    cliped.on_input(make_input(1, gray_frame(1)), now=0)
    cliped.queue.next(input_id(1), now=0)
    cliped.on_event(result_event(1, {"match": False}, payload_type="steeleagle_protocol/v1/messages/result/DetectionResult"))
    assert cliped.queue.confirmed == 1 and not cliped.selector.backgrounds


def test_an_unsure_answer_settles_the_tile_but_teaches_nothing(learning_cliped):
    cliped = learning_cliped
    cliped.on_input(make_input(1, gray_frame(1)), now=0)
    cliped.queue.next(input_id(1), now=0)
    cliped.on_event(result_event(1, {"match": None, "unsure": True}))
    # Out of the queue, so not sent again, but neither good nor background
    assert cliped.queue.confirmed == 1 and not cliped.selector.backgrounds and not cliped.selector.good
