"""Tile search's SVM veto, exploration and answered memory (ported from smart search)."""
import json

import numpy as np
import uriel
from conftest import VERIFIER, input_id, make_input

from clic.clip import Selector, tile_boxes
from clic.engine import GENERIC_RESULT_TYPE, Cliped
from clic.send_queue import SendQueue
from clic.similar import SentMemory
from steeleagle_protocol.v1.messages.frame import frame_pb2
from steeleagle_protocol.v1.messages.result import result_pb2

K = uriel.EventKind
W, H, SIZE, STRIDE = 400, 300, 200, 150
N = len(tile_boxes(W, H, SIZE, STRIDE))


def unit(*x):
    x = np.array(x, dtype=np.float64)
    return x / np.linalg.norm(x)


T, B = unit(1, 0), unit(0, 1)
BEST, SECOND, GROUND = unit(1, 0.1), unit(1, 0.3), unit(0.1, 1)


class FixedEncoder:
    """Every frame's tiles embed to `v`: tile 0 best, tile 1 second, the rest background."""
    size = 8
    t, b = T, B[None, :]

    def __init__(self):
        self.v = np.stack([BEST, SECOND] + [GROUND] * (N - 2))

    def encode_tiles(self, tiles, batch_size=None):
        assert len(tiles) == N
        return self.v.copy()


class StubSVM:
    """An SVM with `feedback` answers whose margin is fixed per tile; learn() only counts."""

    def __init__(self, margins, feedback=10):
        self.margins, self.feedback, self.learned = np.asarray(margins, float), feedback, []

    def margin(self, v):
        return self.margins[: len(v)]

    def learn(self, x, match):
        self.feedback += 1
        self.learned.append(match)


def textured_frame(id, seed=7):
    pixels = np.random.default_rng(seed).integers(0, 256, (H, W, 3), dtype=np.uint8)
    return frame_pb2.RawFrame(data=pixels.tobytes(), h_res=W, v_res=H, channels=3, id=id, camera_id=3)


def cliped(margins, *, feedback=10, veto=-0.25, explore=0, matcher=None, min_feedback=2):
    encoder = FixedEncoder()
    svm = StubSVM(margins, feedback)
    c = Cliped(encoder, Selector(T, B[None, :], k=3, margin=0.0, max_send=1, learn=False), SendQueue(max_size=8),
               prompt="person", verifier=VERIFIER, tile_size=SIZE, stride=STRIDE,
               svm_factory=lambda t, b: svm, svm_min_feedback=min_feedback, svm_veto=veto, svm_explore=explore,
               explore_matcher=matcher)
    return c, svm


def send(c, seq, id):
    tile, _ = c.on_input(make_input(seq, textured_frame(id).SerializeToString()), now=float(seq))
    return tile


def answer(c, tile, verdict):
    event = uriel.Event(kind=K.RESULT, lost=0, id=input_id(99), engine=VERIFIER, flow="flow", outcome=0,
                        payload_type=GENERIC_RESULT_TYPE,
                        result=result_pb2.GenericResult(payload=json.dumps(verdict).encode()).SerializeToString(),
                        at_ns=0, offered_at_ns=None, received_at_ns=None)
    c.learn(tile, event)


def margins(best, second=1.0):
    return [best, second] + [-2.0] * (N - 2)


def test_without_a_veto_the_best_tile_is_sent():
    c, _ = cliped(margins(-1.0), veto=None)
    assert send(c, 1, 10).index == 0


def test_a_vetoed_best_tile_gives_its_slot_to_the_next_relevant_one():
    c, _ = cliped(margins(-1.0))
    assert send(c, 1, 10).index == 1
    assert c.svm_counts["vetoed"] == 1


def test_no_veto_until_the_svm_has_enough_answers():
    c, _ = cliped(margins(-1.0), feedback=1, min_feedback=2)
    assert send(c, 1, 10).index == 0
    assert c.svm_counts["vetoed"] == 0


def test_a_tile_above_the_veto_margin_is_sent():
    c, _ = cliped(margins(-0.1))
    assert send(c, 1, 10).index == 0


def test_every_nth_vetoed_tile_is_explored():
    c, _ = cliped(margins(-1.0), explore=2)
    assert send(c, 1, 10).index == 1  # 1st veto: vetoed
    assert send(c, 2, 11).index == 0  # 2nd veto: explored
    assert (c.svm_counts["vetoed"], c.svm_counts["explored"]) == (1, 1)


def test_exploration_skips_a_tile_answered_no():
    c, svm = cliped(margins(-1.0), explore=1, matcher=SentMemory())
    first = send(c, 1, 10)
    assert first.index == 0 and first.repeat_features is not None  # explored, with features to remember
    answer(c, first, {"match": False})
    assert svm.learned == [False] and len(c._no_memory) == 1
    # The same tile again: explored, but it matches the no (2 strikes), so it's skipped for tile 1
    assert send(c, 2, 11).index == 1
    assert c.svm_counts["explore skipped"] == 1


def test_exploration_skips_only_after_two_unsures():
    c, svm = cliped(margins(-1.0), explore=1, matcher=SentMemory())
    first = send(c, 1, 10)
    answer(c, first, {"match": None, "unsure": True})
    assert svm.learned == [] and len(c._no_memory) == 1  # not learned, but one strike
    second = send(c, 2, 11)
    assert second.index == 0  # 1 strike: still explored
    answer(c, second, {"match": None, "unsure": True})
    assert send(c, 3, 12).index == 1  # 2 strikes: skipped
    assert c.svm_counts["explore skipped"] == 1


def test_the_memory_is_lru_and_capped():
    from clic import engine

    c, _ = cliped(margins(-1.0), explore=1, matcher=SentMemory())
    tile = send(c, 1, 10)
    for _ in range(engine.NO_MEMORY + 5):
        c._remember(tile, engine.UNSURE_STRIKES)
    assert len(c._no_memory) == engine.NO_MEMORY


def test_a_new_prompt_forgets_the_memory():
    c, _ = cliped(margins(-1.0), explore=1, matcher=SentMemory())
    c.retarget = lambda text: Selector(T, B[None, :], k=3, margin=0.0, max_send=1, learn=False)
    answer(c, send(c, 1, 10), {"match": False})
    assert c._no_memory
    c.on_prompt("a dog")
    assert c._no_memory == [] and c._svm_vetoed == 0


# ---- the fixes after the malicious runs: per-frame exploration, the queue's re-rank, featureless memory ----

def test_exploration_is_per_frame_however_many_tiles_are_vetoed():
    # Both relevant tiles under the veto: the frame's one turn is at its best tile, so with every 2nd
    # frame explored, frame 1 sends nothing (2 vetoes, 1 turn) and frame 2 explores its best tile
    c, _ = cliped(margins(-1.0, -1.0), explore=2)
    assert send(c, 1, 10) is None
    assert send(c, 2, 11).index == 0
    assert c.svm_counts["explored"] == 1


class FnSVM:
    """An SVM whose margin is fn(embeddings), so a queued tile keeps its own."""

    def __init__(self, fn, feedback=10):
        self.fn, self.feedback, self.refits = fn, feedback, 0

    def margin(self, v):
        return self.fn(np.asarray(v))

    def learn(self, x, match):
        self.feedback += 1


def test_the_queue_is_reranked_by_margin_and_pruned_under_the_veto():
    from clic.send_queue import Tile

    svm = FnSVM(lambda v: np.where(v[:, 1] > 0.5, -1.0, v[:, 0]))  # GROUND-like: -1; else its x
    c = Cliped(FixedEncoder(), Selector(T, B[None, :], k=3, margin=0.0, max_send=1, learn=False),
               SendQueue(max_size=8), prompt="person", verifier=VERIFIER, tile_size=SIZE, stride=STRIDE,
               svm_factory=lambda t, b: svm, svm_veto=-0.25, svm_min_feedback=2)
    ground, low, high = (Tile(score=0.9, payload=b"x", frame_id=f, box=(0, 0, 1, 1), index=0, embedding=e)
                         for f, e in ((1, GROUND), (2, unit(0.2, 0.1)), (3, unit(0.9, 0.1))))
    explored = Tile(score=0.0, payload=b"x", frame_id=4, box=(0, 0, 1, 1), index=0, embedding=GROUND)
    explored.svm_explored = True
    for t in (ground, low, high, explored):
        c.queue.push(t)
    c._svm_rescore()
    assert ground not in list(c.queue) and explored in list(c.queue)  # under the veto: dropped, unless explored
    assert high.rank > low.rank
    order = []
    while (t := c.queue.next(input_id(len(order) + 50), 0.0)) is not None:
        order.append(t.frame_id)
    assert order[:2] == [3, 2]  # the likeliest first (the explored one is ranked -1)
    c._svm_rescore()  # nothing learned since: no re-rank
    assert c.svm_counts["dropped from the queue"] == 1


def test_a_new_tile_is_queued_with_its_margin_as_rank():
    c, _ = cliped(margins(0.5))
    assert send(c, 1, 10).rank == 0.5


def test_a_featureless_tile_answered_no_is_remembered_and_matched_by_clip():
    from clic import engine
    from clic.send_queue import Tile

    c, _ = cliped(margins(-1.0), explore=1, matcher=SentMemory())
    blank = np.full((SIZE, SIZE, 3), 40, dtype=np.uint8)  # no keypoints, like padding
    assert c.explore_matcher.features(blank) is None or c.explore_matcher.features(blank)[1] is None
    tile = Tile(score=0.0, payload=b"x", frame_id=1, box=(0, 0, SIZE, SIZE), index=0, embedding=BEST,
                repeat_features=c.explore_matcher.features(blank))
    c._remember(tile, engine.NO_STRIKES)
    assert len(c._no_memory) == 1
    assert c._explore_strikes(BEST, blank) == engine.NO_STRIKES  # same CLIP embedding: a match
    assert c._explore_strikes(GROUND, blank) == 0  # a different one: none
