"""clic_box_rerank (no prompt filter) with the SVM: veto, exploration and the answered memory."""
import json

import numpy as np
from test_rerank import BLUE, CHAIR, DOG, GREEN, Verifier, _answer_next, detections, make_reranker, reported, \
    textured_frame

from clic import main
from clic.similar import SentMemory


class StubSVM:
    """Margin -1 for a blue crop (the chair), +1 otherwise; `feedback` answers so far."""

    def __init__(self, feedback=10):
        self.feedback, self.learned = feedback, []

    def margin(self, v):
        return np.where(np.asarray(v)[:, 2] > 0.7, -1.0, 1.0)

    def learn(self, x, match):
        self.feedback += 1
        self.learned.append(match)


def svm_reranker(feedback=10, veto=-0.25, explore=0, matcher=None, **kwargs):
    svm = StubSVM(feedback)
    r = make_reranker(online_svm=svm, svm_factory=lambda t, b: svm, svm_min_feedback=2, svm_veto=veto,
                      svm_explore=explore, explore_matcher=matcher, rank="confidence", **kwargs)
    return r, svm


def chair_frame(id):
    return textured_frame(id, CHAIR, BLUE, objects=((DOG, GREEN),))


def test_the_veto_works_without_the_prompt_filter():
    r, _ = svm_reranker()
    result = r.decide(chair_frame(0), detections((CHAIR, 0.9), (DOG, 0.6)), now=0)
    assert reported(result)[0] == DOG  # the more confident chair is vetoed: not reported...
    assert [t.box[0] < 100 for t in r.queue] == [True]  # ...nor queued
    assert r._counts["svm vetoed"] == 1


def test_no_veto_without_a_veto_margin_or_before_enough_answers():
    for r, _ in (svm_reranker(veto=None), svm_reranker(feedback=1)):
        result = r.decide(chair_frame(0), detections((CHAIR, 0.9), (DOG, 0.6)), now=0)
        assert reported(result)[0] == CHAIR
        assert len(r.queue) == 2


def test_every_nth_veto_is_explored():
    r, _ = svm_reranker(explore=2)
    assert r.decide(chair_frame(0), detections((CHAIR, 0.9)), now=0) == b""
    assert reported(r.decide(chair_frame(1), detections((CHAIR, 0.9)), now=10))[0] == CHAIR
    assert (r._counts["svm vetoed"], r._counts["svm explored"]) == (1, 1)


def test_exploration_skips_a_crop_answered_no():
    r, svm = svm_reranker(explore=1, matcher=SentMemory(), novelty=2.0)
    verifier = Verifier(r)
    r.decide(chair_frame(0), detections((CHAIR, 0.9)), now=0)
    tile = _answer_next(r, verifier, False, now=0)
    assert tile.repeat_features is not None and svm.learned == [False] and len(r._no_memory) == 1
    r.decide(chair_frame(1), detections((CHAIR, 0.9)), now=10)
    assert len(r.queue) == 0
    assert r._counts["svm explore skipped (known no)"] == 1


def test_exploration_skips_only_after_two_unsures():
    r, svm = svm_reranker(explore=1, matcher=SentMemory(), novelty=2.0)
    verifier = Verifier(r)
    r.decide(chair_frame(0), detections((CHAIR, 0.9)), now=0)
    _answer_next(r, verifier, None, now=0)
    assert svm.learned == [] and len(r._no_memory) == 1
    r.decide(chair_frame(1), detections((CHAIR, 0.9)), now=10)
    assert len(r.queue) == 1  # one strike: still explored
    _answer_next(r, verifier, None, now=10)
    r.decide(chair_frame(2), detections((CHAIR, 0.9)), now=20)
    assert len(r.queue) == 0
    assert r._counts["svm explore skipped (known no)"] == 1


def test_box_rerank_takes_the_svm_args_and_gets_a_memory():
    args = main.parse_rerank_args(json.dumps({
        "detector": "yolo", "verifier": "verifier", "class": "robotic dog", "online_svm": True, "svm_refit": True,
        "svm_min_feedback": 2, "svm_veto": True, "svm_veto_margin": -0.25, "svm_explore": 10,
        "svm_positive_weight": 1.0, "svm_negative_weight": 1.0, "learn": False}))
    assert args["svm_veto"] and args["repeat_matches"] == 0


# ---- the fixes after the malicious runs: per-frame exploration, the queue's re-rank, featureless memory ----

BAG_BLUE = (30, 30, 210)


def two_chairs_frame(id):
    from test_rerank import BAG
    return textured_frame(id, CHAIR, BLUE, objects=((DOG, GREEN), (BAG, BAG_BLUE)))


def test_exploration_is_one_turn_per_frame_however_many_candidates_are_vetoed():
    from test_rerank import BAG

    r, _ = svm_reranker(explore=2)
    # Two blue candidates vetoed in frame 0: one turn (not explored); frame 1's turn explores its first
    r.decide(two_chairs_frame(0), detections((CHAIR, 0.9), (BAG, 0.8)), now=0)
    assert len(r.queue) == 0
    r.decide(two_chairs_frame(1), detections((CHAIR, 0.9), (BAG, 0.8)), now=10)
    assert len(r.queue) == 1 and r._counts["svm explored"] == 1


def test_the_queue_is_reranked_by_margin_and_pruned_under_the_veto():
    from clic.send_queue import Tile

    r, svm = svm_reranker()
    blue, green = np.array([0.1, 0.1, 1.0]), np.array([0.1, 1.0, 0.1])
    vetoed = Tile(score=0.9, payload=b"x", frame_id=1, box=(0, 0, 1, 1), index=0, embedding=blue / np.linalg.norm(blue))
    kept = Tile(score=0.1, payload=b"x", frame_id=2, box=(0, 0, 1, 1), index=0, embedding=green / np.linalg.norm(green))
    explored = Tile(score=0.5, payload=b"x", frame_id=3, box=(0, 0, 1, 1), index=0, embedding=vetoed.embedding)
    explored.svm_explored = True
    for t in (vetoed, kept, explored):
        r.queue.push(t)
    r._svm_rescore()
    assert vetoed not in list(r.queue) and kept in list(r.queue) and explored in list(r.queue)
    assert kept.rank == 1.0 and explored.rank == -1.0
    assert r._counts["svm dropped from the queue"] == 1


def test_a_new_crop_is_queued_with_its_margin_as_rank():
    r, _ = svm_reranker()
    r.decide(chair_frame(0), detections((DOG, 0.6)), now=0)
    (tile,) = list(r.queue)
    assert tile.rank == 1.0


def test_a_featureless_crop_answered_no_is_skipped_by_clip():
    from test_rerank import frame as flat_frame

    r, svm = svm_reranker(explore=1, matcher=SentMemory(), novelty=2.0)
    verifier = Verifier(r)
    # A flat blue box: no keypoints, so only CLIP can tell it was answered no
    r.decide(flat_frame(0, objects=((CHAIR, BLUE),)), detections((CHAIR, 0.9)), now=0)
    _answer_next(r, verifier, False, now=0)
    assert len(r._no_memory) == 1
    r.decide(flat_frame(1, objects=((CHAIR, BLUE),)), detections((CHAIR, 0.9)), now=10)
    assert len(r.queue) == 0 and r._counts["svm explore skipped (known no)"] == 1
