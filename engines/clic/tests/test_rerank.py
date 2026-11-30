"""box_rerank: the decision about each frame's boxes, what is queued for the
verifier, learning from its answers, and the args."""
import csv
import json

import numpy as np
import pytest
import uriel
from conftest import VERIFIER, input_id, make_frame, make_input

from clic import main
from clic.clip import Selector
from clic.engine import GENERIC_RESULT_TYPE, read_frame
from clic.rerank import (
    DISCONNECTED,
    TOO_LATE,
    Reranker,
    max_input_size,
    pixel_box,
    square_around,
)
from clic.send_queue import SendQueue
from clic.verifier import enlarge
from steeleagle_protocol.v1.messages.frame import frame_pb2
from steeleagle_protocol.v1.messages.result import result_pb2

K = uriel.EventKind
DETECTOR = "10.0.0.1.detection_qnn"
WIDTH, HEIGHT = 400, 300
GREEN, BLUE, RED = (0, 200, 0), (0, 0, 200), (200, 0, 0)
# Where the test frames put the target (green) and the distractors
DOG, CHAIR, BAG = (40, 40, 80, 80), (200, 100, 240, 140), (300, 200, 340, 240)


class ColorEncoder:
    """Stands in for the image encoder: a crop's embedding is its mean color,
    normalized, so crops of differently colored objects are far apart."""

    size = 8

    def encode_tiles(self, tiles, batch_size=None):
        v = np.array([tile.reshape(-1, 3).mean(0) + 1e-3 for tile in tiles])
        return v / np.linalg.norm(v, axis=1, keepdims=True)


def frame(id=0, objects=((DOG, GREEN), (CHAIR, BLUE))):
    pixels = np.full((HEIGHT, WIDTH, 3), 10, dtype=np.uint8)
    for (x0, y0, x1, y1), color in objects:
        pixels[y0:y1, x0:x1] = color
    return frame_pb2.RawFrame(data=pixels.tobytes(), h_res=WIDTH, v_res=HEIGHT, channels=3, id=id,
                              camera_id=3).SerializeToString()


def detections(*boxes):
    """A DetectionResult of (box, score) or (box, score, class) in pixels."""
    result = result_pb2.DetectionResult()
    for box, score, *name in boxes:
        d = result.detections.add(class_name=name[0] if name else "robotic dog", score=score)
        x0, y0, x1, y1 = box
        d.bbox.x_min, d.bbox.y_min, d.bbox.x_max, d.bbox.y_max = x0 / WIDTH, y0 / HEIGHT, x1 / WIDTH, y1 / HEIGHT
    return result


def reported(result):
    """The (box, score, class) reported in the serialized DetectionResult
    `result`, or None."""
    if not result:
        return None
    (d,) = result_pb2.DetectionResult.FromString(result).detections
    return pixel_box(d.bbox, WIDTH, HEIGHT), round(d.score, 3), d.class_name


class Clock:
    def __init__(self):
        self.now_ns = 0

    def __call__(self):
        return self.now_ns


def make_reranker(veto_jump=False, repeat_matches=0, repeat_window=None, **kwargs):
    selector = Selector(np.array([0.0, 1.0, 0.0]), np.array([[1.0, 0.0, 0.0]]), learn=True, similarity=0.85,
                        good_confirmations=2, veto_jump=veto_jump)
    repeats = None
    if repeat_matches:
        from clic.similar import SentMemory

        repeats = SentMemory(repeat_matches, window_s=repeat_window)
    return Reranker(ColorEncoder(), selector, SendQueue(max_size=16), detector=DETECTOR, verifier=VERIFIER,
                    class_name="robotic dog", clock=Clock(), repeats=repeats,
                    **{"cooldown_s": 5.0, **kwargs})


class Verifier:
    """Answers the reranker's queued crops, as the flow would: one at a time,
    best first; `truth(tile)` is the answer."""

    def __init__(self, reranker):
        self.reranker = reranker
        self.seq = 1000

    def answer_all(self, truth, now):
        answered = []
        while (tile := self.reranker.queue.next(input_id(self.seq), now)) is not None:
            match = truth(tile)
            event = uriel.Event(
                kind=K.RESULT, lost=0, id=input_id(self.seq), engine=VERIFIER, flow="flow", outcome=0,
                payload_type=GENERIC_RESULT_TYPE,
                result=result_pb2.GenericResult(payload=json.dumps(
                    {"match": match} if match is not None else {"match": None, "unsure": True}).encode()
                ).SerializeToString(),
                at_ns=0, offered_at_ns=None, received_at_ns=None)
            self.reranker.on_queue_event(event, now=now)
            answered.append((tile, match))
            self.seq += 1
        return answered


def is_dog(tile):
    # The crop's box is a square around the detection's: the dog's is near
    # the top left
    return tile.box[0] < 100


def test_embed_mode_dynamic_scales_by_context_static_ignores_the_box_size():
    dynamic = make_reranker(context=1.25, min_embed_side=160)
    assert dynamic._embed_scale == 1.25  # the default mode: context applies as configured
    static = make_reranker(embed_mode="static", context=1.25, min_embed_side=160)
    assert static._embed_scale == 0.0  # static: context is never used, only the floor(s)


def test_a_bad_embed_mode_is_refused():
    with pytest.raises(ValueError):
        make_reranker(embed_mode="loose")


def test_embed_split_picks_the_small_floor_under_it_and_min_embed_side_otherwise():
    r = make_reranker(min_embed_side=160, embed_split=80, embed_small_side=80)
    assert r._embed_min_side((0, 0, 70, 70)) == 80  # 70px longer side, under the 80px split
    assert r._embed_min_side((0, 0, 80, 80)) == 160  # exactly at the split: the larger floor applies
    assert r._embed_min_side((0, 0, 500, 500)) == 160


def test_without_embed_split_min_embed_side_always_applies():
    r = make_reranker(min_embed_side=64)
    assert r._embed_min_side((0, 0, 10, 10)) == 64
    assert r._embed_min_side((0, 0, 500, 500)) == 64


def test_with_nothing_learned_it_reports_the_most_confident_box_renamed_and_queues_every_box():
    # Ranked by confidence: the prompt ranking (the default) is tested below
    r = make_reranker(rank="confidence")
    result = r.decide(frame(), detections((CHAIR, 0.8, "chair"), (DOG, 0.6, "Robotic Dog")), now=0)
    # Only the class's boxes are candidates
    assert reported(result) == (DOG, 0.6, "robotic dog")
    result = r.decide(frame(1), detections((CHAIR, 0.8), (DOG, 0.6)), now=10)
    assert reported(result) == (CHAIR, 0.8, "robotic dog")  # the false positive this engine is for
    queued = sorted(r.queue, key=lambda t: t.priority, reverse=True)
    # The dog's crop from frame 0 is still queued, so the dog of frame 1 is
    # not queued again; the chair is, the box reported going first
    assert [(t.frame_id, t.must_send) for t in queued] == [(1, True), (0, True)]


def test_unverified_boxes_under_the_confidence_are_never_reported():
    r = make_reranker(confidence=0.5)
    assert r.decide(frame(), detections((DOG, 0.3), (CHAIR, 0.45)), now=0) == b""
    # ... but still go to the verifier, to learn from
    assert len(r.queue) == 2


def test_two_nos_veto_a_distractor_and_the_target_is_reported_instead():
    r = make_reranker()
    verifier = Verifier(r)
    for i in range(2):
        r.decide(frame(i), detections((CHAIR, 0.9), (DOG, 0.6)), now=i * 10)
        verifier.answer_all(is_dog, now=i * 10)
    assert r.vetoing == 1
    result = r.decide(frame(5), detections((CHAIR, 0.9), (DOG, 0.6)), now=30)
    assert reported(result) == (DOG, 0.6, "robotic dog")
    # With the dog gone, the chair alone is no detection, however confident
    assert r.decide(frame(6, objects=((CHAIR, BLUE),)), detections((CHAIR, 0.95)), now=31) == b""


def test_one_no_does_not_veto():
    r = make_reranker()
    r.decide(frame(0), detections((CHAIR, 0.9)), now=0)
    Verifier(r).answer_all(is_dog, now=0)
    assert r.vetoing == 0
    assert reported(r.decide(frame(1, objects=((CHAIR, BLUE),)), detections((CHAIR, 0.9)), now=1))[0] == CHAIR


def test_a_confirmed_target_is_reported_at_any_confidence_ahead_of_unverified_boxes():
    r = make_reranker(confidence=0.5)
    verifier = Verifier(r)
    for i in range(2):
        r.decide(frame(i, objects=((DOG, GREEN),)), detections((DOG, 0.7)), now=i * 10)
        verifier.answer_all(is_dog, now=i * 10)
    assert len(r.selector.confirmed_good) == 1
    # A bag the verifier never saw, more confident than the dog
    objects = ((DOG, GREEN), (BAG, RED))
    result = r.decide(frame(5, objects=objects), detections((BAG, 0.95), (DOG, 0.2)), now=30)
    assert reported(result) == (DOG, 0.2, "robotic dog")
    # Reported without waiting on a fresh answer, but confirmation is never a reason to stop verifying it:
    # the confirmed dog is queued again too (cooldown_s has long passed), same as the bag
    assert sorted(t.box for t in r.queue) == sorted([
        square_around(BAG, 0.0, r.verify_side, WIDTH, HEIGHT),
        square_around(DOG, 0.0, r.verify_side, WIDTH, HEIGHT),
    ])


def test_a_confirmed_entry_that_starts_matching_the_wrong_thing_loses_trust():
    # If confirmation meant "never queued again", a wrong match to a confirmed entry would be reported
    # forever with no way to correct it. It keeps getting asked about instead, so a no still erodes it.
    r = make_reranker()
    verifier = Verifier(r)
    for i in range(2):
        r.decide(frame(i, objects=((DOG, GREEN),)), detections((DOG, 0.9)), now=i * 10)
        verifier.answer_all(is_dog, now=i * 10)
    assert len(r.selector.confirmed_good) == 1
    # Something else now sits where the dog was, still CLIP-close enough to match the same confirmed entry,
    # and the verifier correctly says no to it, well past the cooldown
    for now in (20, 30):
        result = r.decide(frame(6, objects=((DOG, GREEN),)), detections((DOG, 0.9)), now=now)
        assert reported(result)[0] == DOG  # reported on the strength of the existing confirmation
        verifier.answer_all(lambda tile: False, now=now)
    assert not r.selector.confirmed_good  # two no's eroded it back below good_confirmations


def test_require_verified_reports_nothing_until_the_verifier_confirms():
    r = make_reranker(require_verified=True)
    verifier = Verifier(r)
    assert r.decide(frame(0, objects=((DOG, GREEN),)), detections((DOG, 0.9)), now=0) == b""
    verifier.answer_all(is_dog, now=0)
    assert r.decide(frame(1, objects=((DOG, GREEN),)), detections((DOG, 0.9)), now=10) == b""
    verifier.answer_all(is_dog, now=10)
    assert reported(r.decide(frame(2, objects=((DOG, GREEN),)), detections((DOG, 0.9)), now=20))[0] == DOG


def test_a_crop_like_one_answered_waits_out_the_cooldown_before_it_is_asked_about_again():
    r = make_reranker(cooldown_s=5.0)
    verifier = Verifier(r)
    r.decide(frame(0), detections((CHAIR, 0.9)), now=0)
    assert len(verifier.answer_all(is_dog, now=0)) == 1
    r.decide(frame(1), detections((CHAIR, 0.9)), now=3)
    assert len(r.queue) == 0
    r.decide(frame(2), detections((CHAIR, 0.9)), now=6)
    assert len(r.queue) == 1


def test_a_veto_drops_the_queued_crops_it_settles():
    r = make_reranker()
    verifier = Verifier(r)
    r.decide(frame(0), detections((CHAIR, 0.9)), now=0)
    verifier.answer_all(is_dog, now=0)
    r.decide(frame(1), detections((CHAIR, 0.9)), now=10)
    # A second chair crop waits behind the one about to be answered: a crop
    # queued before the veto, as if it had come before the cooldown check
    tile = next(iter(r.queue))
    r.queue.push(type(tile)(score=0.5, payload=tile.payload, frame_id=2, box=tile.box, embedding=tile.embedding))
    first = r.queue.next(input_id(1), 10)
    assert first.frame_id == 1
    event = uriel.Event(
        kind=K.RESULT, lost=0, id=input_id(1), engine=VERIFIER, flow="flow", outcome=0,
        payload_type=GENERIC_RESULT_TYPE,
        result=result_pb2.GenericResult(payload=json.dumps({"match": False}).encode()).SerializeToString(),
        at_ns=0, offered_at_ns=None, received_at_ns=None)
    r.on_queue_event(event, now=10)
    assert r.vetoing == 1 and len(r.queue) == 0


def test_the_verifier_sees_a_fixed_square_with_the_box_in_red():
    r = make_reranker(verify_side=96)
    r.decide(frame(7), detections((DOG, 0.9)), now=0)
    (tile,) = r.queue
    out, rgb = read_frame(tile.payload)
    assert out.id == 7 and out.camera_id == 3
    # Always exactly 96, centered on the dog and shifted into the frame, regardless of its own 40px size
    assert tile.box == (12, 12, 108, 108) and rgb.shape == (96, 96, 3)
    x0, y0 = DOG[0] - 12, DOG[1] - 12
    assert tuple(rgb[y0, x0 + 10]) == (255, 0, 0)  # the box's top edge
    assert tuple(rgb[y0 + 20, x0 + 20]) == GREEN  # inside it, untouched


def test_the_verifier_crop_never_scales_up_with_a_bigger_box():
    r = make_reranker(verify_side=64)
    big = (100, 50, 300, 250)  # 200 x 200, much bigger than verify_side
    r.decide(frame(0, objects=((big, GREEN),)), detections((big, 0.9)), now=0)
    (tile,) = r.queue
    assert read_frame(tile.payload)[1].shape == (64, 64, 3)
    assert len(tile.payload) < max_input_size(64)


def test_square_around_stays_in_the_frame():
    assert square_around((0, 0, 10, 10), 2.0, 0, 400, 300) == (0, 0, 20, 20)
    assert square_around((390, 290, 400, 300), 2.0, 0, 400, 300) == (380, 280, 400, 300)
    # Larger than the frame: shrunk to it, still centered
    assert square_around((0, 0, 400, 300), 2.0, 0, 400, 300) == (50, 0, 350, 300)


def test_only_the_best_max_candidates_are_embedded():
    r = make_reranker(max_candidates=1)
    r.decide(frame(), detections((CHAIR, 0.5), (DOG, 0.9)), now=0)
    assert [t.frame_id for t in r.queue] == [0] and len(r.queue) == 1



def test_boxes_below_input_confidence_are_never_candidates():
    r = make_reranker(input_confidence=0.6)
    candidates = r.candidates(np.zeros((HEIGHT, WIDTH, 3), dtype=np.uint8), detections((CHAIR, 0.5), (DOG, 0.9)))
    assert [c.box for c in candidates] == [DOG]
    r.decide(frame(), detections((CHAIR, 0.5), (DOG, 0.59)), now=0)
    assert len(r.queue) == 0
    # At the threshold: kept
    r.decide(frame(1), detections((DOG, 0.6)), now=0)
    assert [t.frame_id for t in r.queue] == [1]


def test_the_prompt_filter_keeps_candidates_unlike_the_prompt_from_the_verifier_and_the_report():
    # The prompt is green (the dog), the background red; the blue chair is no more like one than the other
    r = make_reranker(prompt_filter=True, min_prompt_score=0.1)
    r.decide(frame(), detections((CHAIR, 0.9), (DOG, 0.5)), now=0)
    assert [t.index for t in r.queue] == [1]  # only the dog; the chair is candidate 0
    assert reported(r.decide(frame(1), detections((CHAIR, 0.9)), now=10)) is None
    # Off by default: both are asked about, and the chair is reported
    r = make_reranker()
    r.decide(frame(), detections((CHAIR, 0.9), (DOG, 0.5)), now=0)
    assert len(r.queue) == 2
    assert reported(r.decide(frame(1), detections((CHAIR, 0.9)), now=10)) is not None


def test_queue_by_prompt_sends_the_crop_most_like_the_prompt_first():
    # The chair is the detector's best box, the dog (green, the prompt) the one most like the prompt
    def first(r):
        r.decide(frame(), detections((CHAIR, 0.9), (DOG, 0.6)), now=0)
        return max(r.queue, key=lambda t: t.priority).index
    # require_verified: no box is reported, so none is a must-send and the queue's order alone decides
    assert first(make_reranker(queue_by="prompt", require_verified=True)) == 1
    assert first(make_reranker(require_verified=True)) == 0
    # The answer log keeps the detector's score
    r = make_reranker(queue_by="prompt")
    r.decide(frame(), detections((CHAIR, 0.9), (DOG, 0.6)), now=0)
    assert sorted(round(t.score, 2) for t in r.queue) == [0.6, 0.9]


def test_a_box_mostly_inside_a_better_one_of_similar_size_is_a_duplicate():
    r = make_reranker(dedupe_overlap=0.8, dedupe_max_area_ratio=4.0, max_candidates=2)
    rgb = np.zeros((HEIGHT, WIDTH, 3), dtype=np.uint8)
    part = (45, 45, 75, 75)  # inside DOG (40 x 40), 0.56 of its area
    candidates = r.candidates(rgb, detections((DOG, 0.9), (part, 0.8), (CHAIR, 0.5)))
    # The part is dropped and frees its place: the chair is still a candidate
    assert [c.box for c in candidates] == [DOG, CHAIR]
    # Whichever scores better is kept
    assert [c.box for c in r.candidates(rgb, detections((DOG, 0.5), (part, 0.8)))] == [part]
    # Off by default
    assert len(make_reranker(max_candidates=2).candidates(rgb, detections((DOG, 0.9), (part, 0.8)))) == 2


def test_a_much_larger_box_never_removes_the_small_boxes_inside_it():
    r = make_reranker(dedupe_overlap=0.8, dedupe_max_area_ratio=4.0)
    rgb = np.zeros((HEIGHT, WIDTH, 3), dtype=np.uint8)
    scene = (0, 0, 300, 200)  # holds DOG and CHAIR, far more than 4x their area
    boxes = [c.box for c in r.candidates(rgb, detections((scene, 0.95), (DOG, 0.6), (CHAIR, 0.5)))]
    assert boxes == [scene, DOG, CHAIR]
    # Nor does a small box remove the large one
    assert [c.box for c in r.candidates(rgb, detections((DOG, 0.95), (scene, 0.6)))] == [DOG, scene]
    # Boxes side by side are both kept
    assert [c.box for c in r.candidates(rgb, detections((DOG, 0.9), ((80, 40, 120, 80), 0.8)))] == [DOG, (80, 40, 120, 80)]


def test_the_answer_log_has_a_row_per_answer_with_the_square_the_verifier_saw(tmp_path):
    from clic.rerank import AnswerLog
    log = AnswerLog(str(tmp_path / "answers.csv"))
    r = make_reranker(answer_log=log)
    r.decide(frame(), detections((DOG, 0.9), (CHAIR, 0.5)), now=0)
    answered = Verifier(r).answer_all(lambda tile: True if tile.index == 0 else None, now=0)
    log.close()
    rows = list(csv.DictReader(open(tmp_path / "answers.csv")))
    assert len(rows) == len(answered) == 2
    by_index = {int(row["candidate"]): row for row in rows}
    assert by_index[0]["answer"] == "yes" and by_index[1]["answer"] == "unsure"
    tiles = {t.index: t for t, _ in answered}
    assert tuple(int(by_index[0][k]) for k in ("left", "top", "right", "bottom")) == tuple(tiles[0].box)

def test_detector_outcomes_and_failures():
    r = make_reranker(timeout_ns=100)
    event = uriel.Event(kind=K.RESULT, lost=0, id=input_id(1), engine=DETECTOR, flow="flow", outcome=0,
                        payload_type="steeleagle_protocol.v1.messages.result.DetectionResult",
                        result=detections((DOG, 0.9)).SerializeToString(), at_ns=0, offered_at_ns=None,
                        received_at_ns=None)
    r.on_detector_event(event)
    outcome = r.outcome(input_id(1), r.deadline())
    assert reported(r.decide(frame(), outcome, now=0))[0] == DOG
    # Not in yet: wait, until the deadline
    deadline = r.deadline()
    assert r.outcome(input_id(2), deadline) is None
    r.clock.now_ns = deadline
    assert r.outcome(input_id(2), deadline) == TOO_LATE
    assert r.decide(frame(), TOO_LATE) == b""
    r.on_detector_event(uriel.Event(kind=K.DISCONNECTED, lost=0, id=input_id(0), engine=DETECTOR, flow="flow",
                                    outcome=0, payload_type="", result=b"", at_ns=0, offered_at_ns=None,
                                    received_at_ns=None))
    assert r.outcome(input_id(3), r.deadline()) == DISCONNECTED


def test_args_are_defaulted_and_checked():
    args = main.parse_rerank_args(json.dumps({"prompt": "a robot dog", "detector": "yolo", "verifier": "v",
                                              "class": "robotic dog"}))
    assert args["classes"] == ["robotic dog"] and args["confidence"] == 0.5 and args["timeout"] == 1000
    for bad in ({"class": ""}, {"confidence": 1.5}, {"novelty": 0}, {"classes": "dog"},
                {"verify_side": 0}, {"max_candidates": 0}):
        with pytest.raises(main.ConfigError):
            main.parse_rerank_args(json.dumps({"prompt": "p", "detector": "yolo", "verifier": "v",
                                               "class": "robotic dog", **bad}))
    # No prompt is fine: it reports the most confident box until the verifier's prompt arrives
    args = main.parse_rerank_args(json.dumps({"detector": "yolo", "verifier": "v", "class": "c"}))
    assert args["prompt"] == "" and args["image"] == ""


def test_the_verifier_enlarges_small_frames_only():
    small = np.zeros((48, 64, 3), dtype=np.uint8)
    assert enlarge(small, 96).shape == (96, 128, 3)
    assert enlarge(small, 0) is small and enlarge(small, 32) is small
    args = main.parse_verifier_args(json.dumps({"prompt": "a robot dog", "question": "box", "min_side": 224}))
    assert args["min_side"] == 224


def test_the_box_question_asks_about_the_image_s_text_when_there_is_one():
    from clic.verifier import BOX_QUESTION, Verifier

    def asked(reference):
        model = []

        def ask(q, images, max_tokens=8, scores=False):
            model.append((q, len(images)))
            return ("yes", 0.9, 0.1) if scores else "a person"
        Verifier(ask, label="person.jpg" if reference else "a person",
                 reference=reference, question="box").on_input(make_input(1, make_frame()))
        return model[-1]

    # The image is named once, then only the frame is shown
    assert asked(b"reference") == (BOX_QUESTION.format(prompt="a person"), 1)
    assert asked(None) == (BOX_QUESTION.format(prompt="a person"), 1)

def _candidates(*rows):
    """Stand-ins for Candidates: (verdict, s, score) each."""
    from types import SimpleNamespace

    return [SimpleNamespace(verdict=v, s=s, score=score) for v, s, score in rows]


def test_rank_prompt_picks_the_candidate_most_like_the_prompt_among_the_eligible():
    # The most confident (0.9) is least like the prompt; one under the
    # confidence (0.3) is most like it but not eligible
    cands = _candidates((0, 0.40, 0.9), (0, 0.55, 0.6), (0, 0.70, 0.3))
    assert make_reranker(rank="confidence").pick(cands) == 0
    assert make_reranker().pick(cands) == 1
    # Only the order of s matters: shifting and scaling it picks the same
    shifted = _candidates((0, 4.0, 0.9), (0, 5.5, 0.6), (0, 7.0, 0.3))
    assert make_reranker(rank="prompt").pick(shifted) == 1


def test_rank_prompt_still_puts_a_confirmed_box_first_and_never_a_vetoed_one():
    cands = _candidates((-1, 0.9, 0.9), (0, 0.6, 0.8), (1, 0.1, 0.2))
    assert make_reranker(rank="prompt").pick(cands) == 2
    assert make_reranker(rank="prompt").pick(cands[:2]) == 1


def test_rank_must_be_known():
    with pytest.raises(ValueError):
        make_reranker(rank="size")
    with pytest.raises(main.ConfigError):
        main.parse_rerank_args(json.dumps({"detector": "yolo", "verifier": "v", "class": "c", "prompt": "p",
                                           "rank": "size"}))
    args = main.parse_rerank_args(json.dumps({"detector": "yolo", "verifier": "v", "class": "c", "prompt": "p"}))
    assert args["rank"] == "prompt"


def test_with_a_gate_a_frame_without_the_target_reports_nothing_once_it_has_learned():
    from clic.instance_gate import InstanceGate

    # The prompt's vector is the dog's color; the class prompt's, between all
    r = make_reranker(gate=InstanceGate(np.array([0.0, 1.0, 0.0]), np.ones(3) / np.sqrt(3)), novelty=0.999)
    only_chair = ((CHAIR, BLUE),)
    # Before any answer, the chair is reported: nothing better
    assert reported(r.decide(frame(0, only_chair), detections((CHAIR, 0.9)), now=0)) is not None
    v = Verifier(r)
    r.decide(frame(1), detections((DOG, 0.9), (CHAIR, 0.8)), now=10)
    v.answer_all(is_dog, now=11)
    assert r.gate.cutoff is not None
    assert r.decide(frame(2, only_chair), detections((CHAIR, 0.9)), now=20) == b""
    # The dog still is
    assert reported(r.decide(frame(3), detections((DOG, 0.9), (CHAIR, 0.8)), now=30))[0] == DOG


# The verifier's prompt heartbeat

def prompt_event(text, engine=VERIFIER):
    from clic.verifier import PROMPT_TYPE

    return uriel.Event(kind=K.DERIVED, lost=0, id=input_id(1), engine=engine, flow="flow", outcome=0,
                       payload_type=PROMPT_TYPE, result=text.encode(), at_ns=0, offered_at_ns=None,
                       received_at_ns=None)


def retargeting_reranker(**kwargs):
    """A reranker whose prompt can switch: "a blue chair" points t at blue."""
    vectors = {"a robot dog": np.array([0.0, 1.0, 0.0]), "a blue chair": np.array([0.0, 0.0, 1.0])}
    switched = []

    def retarget(text, class_prompt=None):
        switched.append(text if class_prompt is None else (text, class_prompt))
        return Selector(vectors[text], np.array([[1.0, 0.0, 0.0]]), learn=True, similarity=0.85,
                        good_confirmations=2), None

    r = make_reranker(retarget=retarget, **kwargs)
    return r, switched


def test_without_a_prompt_it_reports_the_most_confident_box():
    r, _ = retargeting_reranker(prompt=None, has_prompt=False)
    # The chair is more confident; the dog more like the (absent) prompt
    assert reported(r.decide(frame(0), detections((DOG, 0.6), (CHAIR, 0.8)), now=0))[0] == CHAIR


def test_a_configured_prompt_is_kept_while_the_verifier_has_the_same_one():
    r, switched = retargeting_reranker(prompt="a robot dog")
    v = Verifier(r)
    r.decide(frame(0), detections((DOG, 0.9), (CHAIR, 0.8)), now=0)
    v.answer_all(is_dog, now=1)
    learned = len(r.selector.good) + len(r.selector.backgrounds)
    assert learned
    assert r.on_prompt_event(prompt_event("a robot dog"))
    assert not switched and r.generation == 0
    assert len(r.selector.good) + len(r.selector.backgrounds) == learned


def test_a_different_prompt_switches_and_starts_learning_over():
    r, switched = retargeting_reranker(prompt="a robot dog")
    v = Verifier(r)
    r.decide(frame(0), detections((DOG, 0.9), (CHAIR, 0.8)), now=0)
    v.answer_all(is_dog, now=1)
    # Crops waiting for the verifier when the prompt changes
    r.decide(frame(1), detections((DOG, 0.9), (CHAIR, 0.8)), now=20)
    assert len(r.queue)
    assert r.on_prompt_event(prompt_event("a blue chair"))
    assert switched == ["a blue chair"] and r.prompt == "a blue chair" and r.generation == 1
    assert not r.selector.good and not r.selector.backgrounds
    assert len(r.queue) == r.queue.in_flight  # the waiting crops were dropped
    # Ranked by the new prompt: the chair now
    assert reported(r.decide(frame(2), detections((DOG, 0.9), (CHAIR, 0.8)), now=40))[0] == CHAIR


def test_answers_about_crops_sent_for_the_old_prompt_are_not_learned():
    r, _ = retargeting_reranker(prompt="a robot dog")
    r.decide(frame(0), detections((DOG, 0.9)), now=0)
    tile = r.queue.next(input_id(500), 1)  # in flight when the prompt changes
    assert tile is not None
    r.on_prompt(" a  blue chair ")
    event = uriel.Event(kind=K.RESULT, lost=0, id=input_id(500), engine=VERIFIER, flow="flow", outcome=0,
                        payload_type=GENERIC_RESULT_TYPE,
                        result=result_pb2.GenericResult(payload=json.dumps({"match": True}).encode())
                        .SerializeToString(), at_ns=0, offered_at_ns=None, received_at_ns=None)
    r.on_queue_event(event, now=2)
    assert not r.selector.good and r.answers["yes"] == 0


def test_a_json_heartbeat_ranks_by_its_description_over_its_class():
    r, switched = retargeting_reranker(prompt="a robot dog")
    heartbeat = json.dumps({"class": "a robot dog", "description": "a blue chair"})
    assert r.on_prompt_event(prompt_event(heartbeat))
    assert switched == [("a blue chair", "a robot dog")] and r.prompt == "a blue chair"
    assert r.class_prompt == "a robot dog" and r.generation == 1
    # The same again changes nothing; a new class alone switches
    assert r.on_prompt_event(prompt_event(heartbeat)) and r.generation == 1
    r.on_prompt_event(prompt_event(json.dumps({"class": "a chair", "description": "a blue chair"})))
    assert switched[-1] == ("a blue chair", "a chair") and r.generation == 2



def test_a_heartbeat_with_the_prompt_and_the_gates_own_class_changes_nothing():
    # Started on the verifier's description, its gate over "a person": the
    # first heartbeat bringing both is no switch, so nothing is cleared
    r, switched = retargeting_reranker(prompt="a robot dog")
    r.gate_class = "a person"
    assert r.on_prompt_event(prompt_event(json.dumps({"class": "a person", "description": "a robot dog"})))
    assert switched == [] and r.generation == 0
    r.on_prompt_event(prompt_event(json.dumps({"class": "a man", "description": "a robot dog"})))
    assert switched == [("a robot dog", "a man")] and r.generation == 1

def test_a_json_heartbeat_without_a_description_ranks_by_its_class():
    r, switched = retargeting_reranker(prompt="a robot dog")
    assert r.on_prompt_event(prompt_event(json.dumps({"class": "a blue chair", "description": None})))
    # Its class is its text: no class prompt of its own for the gate
    assert switched == ["a blue chair"] and r.class_prompt is None


def test_read_prompt_takes_json_or_old_plain_text():
    from clic.rerank import read_prompt

    assert read_prompt('{"class": "a person", "description": " person in  black hoodie "}') == \
        ("person in black hoodie", "a person")
    assert read_prompt('{"class": null, "description": "moving"}') == ("moving", None)
    assert read_prompt('{"class": "A person", "description": "a person"}') == ("a person", None)
    assert read_prompt("a robot dog") == ("a robot dog", None)
    assert read_prompt("42") == ("42", None)


def test_heartbeats_of_other_engines_or_types_are_ignored():
    r, switched = retargeting_reranker(prompt="a robot dog")
    assert not r.on_prompt_event(prompt_event("a blue chair", engine=DETECTOR))
    assert not switched


def test_with_ignore_new_the_configured_prompt_is_kept():
    r, switched = retargeting_reranker(prompt=None, has_prompt=True, ignore_new=True)  # e.g. an image prompt
    assert r.on_prompt_event(prompt_event("a blue chair"))
    assert not switched and r.prompt is None and r.generation == 0
    assert main.parse_rerank_args(json.dumps({"detector": "d", "verifier": "v", "class": "c", "image": "x.png",
                                              "ignore_new": True}))["ignore_new"] is True
    with pytest.raises(main.ConfigError):
        main.parse_rerank_args(json.dumps({"detector": "d", "verifier": "v", "class": "c", "ignore_new": "yes"}))


def test_an_unsure_answer_is_counted_and_cools_down_but_is_not_learned():
    r = make_reranker()
    verifier = Verifier(r)
    r.decide(frame(0, objects=((DOG, GREEN),)), detections((DOG, 0.9)), now=0)
    answered = verifier.answer_all(lambda tile: None, now=0)
    assert answered
    assert r.answers["unsure"] == len(answered) and not r.answers["yes"] and not r.answers["no"]
    assert not r.selector.good and not r.selector.backgrounds
    # Asked about, so crops like it wait out the cooldown
    assert len(r._answered) == len(answered)


def _answer_next(r, verifier, match, now):
    """The verifier answers the next queued crop with `match` (None: unsure)."""
    tile = r.queue.next(input_id(verifier.seq), now)
    event = uriel.Event(
        kind=K.RESULT, lost=0, id=input_id(verifier.seq), engine=VERIFIER, flow="flow", outcome=0,
        payload_type=GENERIC_RESULT_TYPE,
        result=result_pb2.GenericResult(payload=json.dumps(
            {"match": match} if match is not None else {"match": None, "unsure": True}).encode()
        ).SerializeToString(),
        at_ns=0, offered_at_ns=None, received_at_ns=None)
    r.on_queue_event(event, now=now)
    verifier.seq += 1
    return tile


def _veto_the_chair(r, verifier):
    """Two no's to the chair, a cooldown apart, so crops like it are vetoed."""
    for i, now in enumerate((0, 10)):
        r.decide(frame(i), detections((CHAIR, 0.9)), now=now)
        _answer_next(r, verifier, False, now)
    assert r.vetoing == 1


def test_without_veto_jump_a_vetoed_crop_stays_vetoed_whatever_its_score():
    r = make_reranker()
    verifier = Verifier(r)
    _veto_the_chair(r, verifier)
    r.decide(frame(2), detections((CHAIR, 0.9)), now=20)
    assert len(r.queue) == 0


def test_veto_jump_lets_a_higher_s_crop_through_a_veto():
    # The chair's own s (CLIP relevance) is recorded on each no; a later crop matching the same vetoing
    # entry is kept if its own s beats the highest one recorded
    r = make_reranker(veto_jump=True)
    verifier = Verifier(r)
    _veto_the_chair(r, verifier)
    # Still CHAIR's own colour: same s as what vetoed it, not above
    r.decide(frame(2), detections((CHAIR, 0.9)), now=20)
    assert len(r.queue) == 0
    # A green (the prompt's own colour) object where the chair was: s is now well above the vetoing bar
    r.decide(frame(3, objects=((CHAIR, GREEN),)), detections((CHAIR, 0.9)), now=30)
    assert len(r.queue) == 1


def textured_frame(id, box, color, seed=1, mix=0.3, objects=((DOG, GREEN),)):
    """As `frame`, plus a textured patch over `box` (a mix of `color` and random noise, so ORB actually
    finds keypoints there: a flat color block, like `frame`'s, has no texture to match)."""
    rng = np.random.default_rng(seed)
    pixels = np.full((HEIGHT, WIDTH, 3), 10, dtype=np.uint8)
    for (x0, y0, x1, y1), c in objects:
        pixels[y0:y1, x0:x1] = c
    x0, y0, x1, y1 = box
    noise = rng.integers(0, 255, size=(y1 - y0, x1 - x0, 3), dtype=np.uint8)
    patch = (noise.astype(np.float32) * mix + np.array(color, dtype=np.float32) * (1 - mix)).clip(0, 255)
    pixels[y0:y1, x0:x1] = patch.astype(np.uint8)
    return frame_pb2.RawFrame(data=pixels.tobytes(), h_res=WIDTH, v_res=HEIGHT, channels=3, id=id,
                              camera_id=3).SerializeToString()


def test_a_crop_beating_a_queued_repeat_replaces_it_instead_of_queuing_a_new_one():
    # novelty=2.0: these two nearly-identical crops would otherwise fail the (separate, coarser) cooldown
    # check on CLIP cosine alone -- the repeat check's own ORB matching is what's under test here
    r = make_reranker(repeat_matches=5, repeat_window=30.0, novelty=2.0)
    r.decide(textured_frame(0, CHAIR, BLUE, mix=0.3), detections((CHAIR, 0.9)), now=0)
    (first,) = r.queue
    assert first.frame_id == 0
    # The same object (same noise seed, so ORB matches it), a moment later, more saturated (higher s):
    # replaces the queued crop with the fresher view instead of adding a second
    r.decide(textured_frame(1, CHAIR, BLUE, mix=0.2), detections((CHAIR, 0.9)), now=1)
    assert len(r.queue) == 1
    (only,) = r.queue
    assert only.frame_id == 1 and only is first  # same Tile object, content replaced in place


def test_a_crop_not_beating_a_queued_repeat_is_held_back():
    r = make_reranker(repeat_matches=5, repeat_window=30.0)
    r.decide(textured_frame(0, CHAIR, BLUE, mix=0.2), detections((CHAIR, 0.9)), now=0)
    r.decide(textured_frame(1, CHAIR, BLUE, mix=0.3), detections((CHAIR, 0.9)), now=1)  # less saturated: held back
    (only,) = r.queue
    assert only.frame_id == 0


def test_a_crop_beating_an_in_flight_repeat_queues_a_new_one():
    r = make_reranker(repeat_matches=5, repeat_window=30.0, novelty=2.0)
    r.decide(textured_frame(0, CHAIR, BLUE, mix=0.3), detections((CHAIR, 0.9)), now=0)
    r.queue.next(input_id(1), now=0)  # in flight: can't be recalled
    r.decide(textured_frame(1, CHAIR, BLUE, mix=0.2), detections((CHAIR, 0.9)), now=1)
    assert len(r.queue) == 2


def test_the_repeat_check_is_off_by_default():
    r = make_reranker(novelty=2.0)  # isolates the repeat check from the separate novelty/cooldown gate
    r.decide(textured_frame(0, CHAIR, BLUE, mix=0.3), detections((CHAIR, 0.9)), now=0)
    r.decide(textured_frame(1, CHAIR, BLUE, mix=0.3), detections((CHAIR, 0.9)), now=0.01)
    assert len(r.queue) == 2
