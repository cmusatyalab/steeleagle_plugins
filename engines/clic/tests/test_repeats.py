"""The repeat check: a crop is not sent twice while a tile of the same object is still in the live queue
(SendQueue.match), unless its own s beats that tile's. similar.SentMemory is now only ever used for its
features()/matcher (gate + ORB), never a remembered pool of its own -- the queue itself is the state."""
import cv2
import numpy as np

from clic.send_queue import SendQueue, Tile
from clic.similar import SentMemory

V = np.array([1.0, 0.0, 0.0], dtype=np.float32)
OTHER_V = np.array([0.0, 1.0, 0.0], dtype=np.float32)


def scene(seed, size=400):
    rng = np.random.default_rng(seed)
    img = cv2.resize(rng.integers(0, 255, (size // 8, size // 8, 3), dtype=np.uint8), (size, size),
                     interpolation=cv2.INTER_NEAREST)
    return cv2.GaussianBlur(img, (3, 3), 0)


def crop(img, x, y, side=48):
    return np.ascontiguousarray(img[y:y + side, x:x + side])


def test_a_small_crop_has_keypoints_only_scaled_up():
    mem = SentMemory()
    small = crop(scene(1), 100, 100)
    native = SentMemory(side=1).features(small)[1]
    assert len(mem.features(small)[1]) >= 3 * (0 if native is None else len(native))


def tile(frame_id, embedding, features, s=0.5, queued_at=0.0, in_flight=False):
    t = Tile(score=s, payload=b"", frame_id=frame_id, box=(0, 0, 1, 1), embedding=embedding, s=s,
             queued_at=queued_at, repeat_features=features)
    if in_flight:
        t.sent_at = queued_at
    return t


def test_no_match_without_repeats_or_without_keypoints():
    queue = SendQueue(max_size=8)
    mem = SentMemory(5)
    img = scene(1)
    queue.push(tile(1, V, mem.features(crop(img, 100, 100))))
    assert queue.match(None, V, mem.features(crop(img, 100, 100)), 0.0) == (None, False)
    assert queue.match(mem, V, (np.zeros((0, 2), dtype=np.float32), None), 0.0) == (None, False)


def test_an_in_flight_match_is_returned_however_old():
    queue = SendQueue(max_size=8)
    mem = SentMemory(5)
    img = scene(1)
    t = tile(1, V, mem.features(crop(img, 100, 100)), queued_at=0.0, in_flight=True)
    queue.push(t)
    match, in_flight = queue.match(mem, V, mem.features(crop(img, 104, 102)), 1e6)
    assert match is t and in_flight is True


def test_a_queued_match_within_the_window_is_returned_not_in_flight():
    queue = SendQueue(max_size=8)
    mem = SentMemory(5, window_s=30.0)
    img = scene(1)
    t = tile(1, V, mem.features(crop(img, 100, 100)), queued_at=0.0)
    queue.push(t)
    match, in_flight = queue.match(mem, V, mem.features(crop(img, 104, 102)), 10.0)
    assert match is t and in_flight is False
    # Past the window: no longer matched
    assert queue.match(mem, V, mem.features(crop(img, 104, 102)), 31.0) == (None, False)


def test_a_different_object_or_an_unlike_clip_embedding_does_not_match():
    queue = SendQueue(max_size=8)
    mem = SentMemory(5)
    img = scene(1)
    queue.push(tile(1, V, mem.features(crop(img, 100, 100))))
    # A genuinely different scene: ORB finds no match
    assert queue.match(mem, V, mem.features(crop(scene(2), 100, 100)), 1.0) == (None, False)
    # The same pixels, but a CLIP embedding far apart: gated out before ORB runs at all
    assert queue.match(mem, OTHER_V, mem.features(crop(img, 104, 102)), 1.0) == (None, False)


def test_among_several_queued_matches_the_best_scoring_one_is_returned():
    queue = SendQueue(max_size=8)
    mem = SentMemory(5, window_s=30.0)
    img = scene(1)
    weak = tile(1, V, mem.features(crop(img, 100, 100)), s=0.2, queued_at=0.0)
    strong = tile(2, V, mem.features(crop(img, 102, 101)), s=0.8, queued_at=1.0)
    queue.push(weak)
    queue.push(strong)
    match, in_flight = queue.match(mem, V, mem.features(crop(img, 104, 102)), 2.0)
    assert match is strong and in_flight is False
