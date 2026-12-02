"""box_rerank: picks which of a local detector's boxes, if any, is the target,
by what a remote verifier said about boxes that looked like it before.

The engine gets the same camera frames as a detection engine on this daemon
(e.g. detection-qnn running YOLO) and subscribes to its events. For each
frame it waits for the detector's DetectionResult, crops the candidates (the
detections of `classes` at or above `input_confidence`, less any that duplicate
a better one (see `dedupe_overlap`), best `max_candidates` by confidence) with a little
context around each, and embeds each crop with the CLIP image encoder. How is
`embed_mode`: "dynamic" (the default), `context` times the box's own longer side (at
least `min_embed_side`, or `embed_small_side` for a box under `embed_split`); or
"static", always exactly that floor, regardless of the box's own size. Dynamic often
finds more -- a small, hard to see target gets a tight, detailed crop instead of a
padded-out one that dilutes it -- but that same variability is itself a source of
noise for CLIP's own scoring and the Selector's learning, which static removes at the
cost of sometimes under- or over-cropping a target static wasn't sized for: in
practice, more false positives from dynamic, fewer from static but a real risk of
missing a hard-to-see target it crops too tight or too wide to make out. What
the verifier said about earlier crops (clic.clip.Selector's learning, the
same as the edge filter's) gives each candidate a verdict:

- -1, vetoed: like a crop the verifier said no to, again and again (a chair,
  a bag that the detector takes for the target). Never reported, never queued.
- +1, confirmed: like a crop the verifier said yes to, again and again.
  Reported ahead of any unconfirmed candidate.
- 0, unverified: reported only if its confidence is at least `confidence`
  (and never with `require_verified`).

The frame is dropped, its result a DetectionResult holding the one candidate
reported, named `class_name`, or no result if no candidate is eligible: a
false positive costs a tracker more than a missed frame.

With `prompt_filter`, cliped's relevance floor applies too: an unverified
candidate whose s (how much more like the prompt than the backgrounds) is not
above `min_prompt_score` is neither queued for the verifier nor reported, as
cliped sends no tile with s at or below 0. A confirmed one is exempt: the
verifier said yes to crops like it.

Learning runs off the frame path. Every candidate that isn't vetoed -- unverified
or already confirmed -- is queued for the verifier (ordered by the detector's
confidence, or with `queue_by` "prompt" by s, as cliped orders its tiles) the same
way, unless it is like a crop already queued, or one the verifier answered in the
last `cooldown_s` (so that a distractor seen in every frame is asked about again
only after a while, to confirm a no or a yes); the one reported goes first. A
confirmed candidate is reported right away either way, but still gets re-asked
about like any other, subject to the same cooldown and repeat check: as cliped
already does for a must-send tile, confirmation is never a reason to stop
verifying it, only a reason to report it without waiting on a fresh answer first.
That is what lets a confirmed entry's trust actually erode if it starts matching
the wrong thing (clip.Selector's own design), instead of a wrong lock going
unchecked for the rest of the flight once confirmed. Its payload is a square crop
always exactly `verify_side` on a side, centered on the box, with the box drawn in
red so the verifier can tell which object is meant -- unlike the embed crop, this
one never scales with the box's own size, so the verifier's own judgment doesn't
have to contend with a changing frame of reference on top of everything else.
The engine's reintegration producer
delivers the queue, one crop at a time, as cliped's does, and each RESULT of the
verifier is learned. The frames themselves never wait on the verifier.
"""
import csv
import logging
import math
import time
from collections import Counter, OrderedDict, deque
from dataclasses import dataclass

import cv2
import numpy as np
import uriel
from google.protobuf.message import DecodeError

from clic.clip import CONFIRMED, CONFIRMED_GOOD, DROPPED_GOOD, KNOWN
from clic.engine import (
    OUTPUT_HEADROOM,
    POLL_INTERVAL_S,
    RAW_FRAME_TYPE,
    REINTEGRATION,
    RGB_CHANNELS,
    UNSURE,
    FrameError,
    Reintegration,
    producer_name,
    read_frame,
    read_verdict,
    tile_frame,
)
from clic.send_queue import Tile
from clic.sent_log import log_path
from clic.prompt import PROMPT_TYPE, heartbeat_prompt, is_heartbeat, read_prompt, type_name  # noqa: F401
from steeleagle_protocol.v1.messages.result import result_pb2

logger = logging.getLogger("clic.rerank")

DETECTION_RESULT_TYPE = "steeleagle_protocol/v1/messages/result/DetectionResult"
# The largest result reported: one detection
MAX_RESULT_SIZE = 64 << 10
# The most detector outcomes kept for frames that have not arrived
MAX_OUTCOMES = 1024
SUMMARY_INTERVAL_NS = 30 * 1_000_000_000
BOX_COLOR = (255, 0, 0)

VETOED, UNVERIFIED, CONFIRMED_TARGET = -1, 0, 1

# Why a frame has no detection
SKIPPED = "detector skipped"
TIMED_OUT = "detector timed out"
DISCONNECTED = "detector disconnected"
UNDECODABLE = "undecodable result"
TOO_LATE = "result too late"
_FAILED = {uriel.EventKind.SKIPPED: SKIPPED, uriel.EventKind.TIMED_OUT: TIMED_OUT}


def normalize_class(name):
    return name.strip().casefold()


def max_input_size(verify_side):
    """The largest crop the reintegration producer sends: the verify crop, always exactly
    verify_side on a side."""
    return verify_side * verify_side * RGB_CHANNELS + OUTPUT_HEADROOM


def parse_detections(payload_type, data):
    """The DetectionResult serialized in `data`, or None if it is not one. A
    detector that drops a frame with no result found nothing: an empty
    DetectionResult."""
    if payload_type and type_name(payload_type) != DETECTION_RESULT_TYPE:
        return None
    try:
        return result_pb2.DetectionResult.FromString(data)
    except DecodeError:
        return None


def pixel_box(bbox, width, height):
    """The normalized BoundingBox `bbox` in a `width` x `height` frame, as
    (left, top, right, bottom) pixels, grown to whole pixels and clipped to
    the frame; None if nothing of it is in the frame."""
    left = max(0, math.floor(min(bbox.x_min, bbox.x_max) * width))
    top = max(0, math.floor(min(bbox.y_min, bbox.y_max) * height))
    right = min(width, math.ceil(max(bbox.x_min, bbox.x_max) * width))
    bottom = min(height, math.ceil(max(bbox.y_min, bbox.y_max) * height))
    if right <= left or bottom <= top:
        return None
    return left, top, right, bottom


# What orders box_rerank's queued crops for the verifier: the detector's confidence, or s
QUEUE_BY_CONFIDENCE = "confidence"
QUEUE_BY_PROMPT = "prompt"
QUEUE_BY = (QUEUE_BY_CONFIDENCE, QUEUE_BY_PROMPT)

# How the unverified candidates of a frame are ranked: by confidence (plus
# prompt_weight times s), or by their CLIP prompt score s against each other
RANK_CONFIDENCE = "confidence"
RANK_PROMPT = "prompt"
RANKS = (RANK_CONFIDENCE, RANK_PROMPT)

# How the embed crop's size follows the detector's own box: "dynamic", context times the box's longer
# side (a floor under it with min_embed_side/embed_split/embed_small_side, but otherwise scaled with the
# box, so a bigger detection gets a bigger, more context-full crop); or "static", always exactly
# min_embed_side (or embed_small_side under embed_split), regardless of the box's own size -- the crop
# CLIP sees never changes shape with what the detector proposed. Dynamic often finds more: a small, hard
# to see target gets a tight, detailed crop instead of a padded-out one that dilutes it. But that same
# variability is itself a source of noise for CLIP's own scoring and the Selector's learning, which static
# removes at the cost of sometimes under- or over-cropping a target static wasn't sized for -- in
# practice, more false positives from dynamic, fewer but a real risk of a hard-to-see target static
# crops too tight or too wide to make out.
EMBED_DYNAMIC = "dynamic"
EMBED_STATIC = "static"
EMBED_MODES = (EMBED_DYNAMIC, EMBED_STATIC)


def square_around(box, scale, min_side, width, height):
    """The square (left, top, right, bottom) centered on `box`, its side
    `scale` times the box's longer side and at least `min_side`, shifted to
    lie in the `width` x `height` frame (and shrunk to it if larger)."""
    left, top, right, bottom = box
    side = max(max(right - left, bottom - top) * scale, min_side)
    side = int(round(min(side, width, height)))
    x0 = round((left + right - side) / 2)
    y0 = round((top + bottom - side) / 2)
    x0 = min(max(x0, 0), width - side)
    y0 = min(max(y0, 0), height - side)
    return x0, y0, x0 + side, y0 + side


SVM_MIN_FEEDBACK = 4
SVM_RESCUE_MARGIN = 0.5
# How many crops answered no or unsure the exploration check remembers (least recently used dropped)
NO_MEMORY = 256
# Strikes that stop exploration re-asking about an object: a no counts 2, an unsure 1
EXPLORE_STRIKES = 2
NO_STRIKES, UNSURE_STRIKES = 2, 1
# A featureless crop (no keypoints) matches a remembered one by CLIP cosine at least this
NO_MEMORY_COSINE = 0.95


@dataclass
class Candidate:
    detection: object  # its Detection
    box: tuple  # in pixels
    embedding: np.ndarray
    s: float  # how much more like the prompt than a background
    verdict: int
    margin: float = float("nan")  # how much more like the prompt than the class, with a gate
    svm_margin: float = 0.0
    svm_ready: bool = False

    @property
    def score(self):
        return self.detection.score


class CandidateLog:
    """One CSV row per candidate of every frame decided, so that what was
    reported can be scored against labeled boxes: the frame's id and capture
    timestamp, the candidate's number in the frame (best confidence first),
    its class, confidence, box in pixels, prompt score s, verdict (-1 vetoed,
    0 unverified, 1 confirmed), whether it was reported and whether it was
    queued for the verifier, and the milliseconds the frame took.
    Line-buffered."""

    HEADER = ("frame_id", "timestamp_ns", "candidate", "class", "score", "left", "top", "right", "bottom",
              "frame_width", "frame_height", "s", "verdict", "reported", "queued", "ms", "margin", "svm_margin", "svm_ready")

    def __init__(self, path):
        self.path = log_path(path)
        self._file = open(self.path, "w", newline="", buffering=1)
        self._writer = csv.writer(self._file)
        self._writer.writerow(self.HEADER)

    def write(self, frame, width, height, candidates, reported, queued, ms):
        stamp = frame.timestamp.ToNanoseconds()
        for i, c in enumerate(candidates):
            self._writer.writerow((frame.id, stamp, i, c.detection.class_name, f"{c.score:.4f}", *c.box, width,
                                   height, f"{c.s:.4f}", c.verdict, int(i == reported), int(i in queued),
                                   f"{ms:.1f}", "" if c.margin != c.margin else f"{c.margin:.4f}",
                                   f"{c.svm_margin:.4f}", int(c.svm_ready)))

    def close(self):
        self._file.close()


class AnswerLog:
    """One CSV row per verifier answer about a crop, so that what reached
    the verifier, and what it passed on, can be scored against labeled
    boxes: the crop's frame id and number in the frame (as in the candidate
    log), the square the verifier saw, in pixels of the frame, its
    confidence, and the answer (yes, no or unsure). Line-buffered."""

    HEADER = ("frame_id", "candidate", "left", "top", "right", "bottom", "score", "answer", "time_ns")

    def __init__(self, path):
        self.path = log_path(path)
        self._file = open(self.path, "w", newline="", buffering=1)
        self._writer = csv.writer(self._file)
        self._writer.writerow(self.HEADER)

    def write(self, tile, match):
        answer = "unsure" if match == UNSURE else "yes" if match else "no"
        self._writer.writerow((tile.frame_id, tile.index, *tile.box, f"{tile.score:.4f}", answer, time.time_ns()))

    def close(self):
        self._file.close()


class Reranker:
    """Decides each frame from the detector's result and what the verifier
    said. `encoder` embeds crops, `selector` (clip.Selector, with learning)
    holds what the verifier said, and `queue` (send_queue.SendQueue) the
    crops waiting for it; see the module for the rest."""

    def __init__(self, encoder, selector, queue, *, detector, verifier, class_name, classes=(), confidence=0.5,
                 input_confidence=0.0, max_box_side=0, dedupe_overlap=0.0, dedupe_max_area_ratio=4.0, max_candidates=8,
                 embed_mode=EMBED_DYNAMIC, context=1.25, min_embed_side=0, embed_split=0, embed_small_side=0,
                 verify_side=96, verify_round=0, verify_context=1.25,
                 novelty=0.92, cooldown_s=5.0, require_verified=False, prompt_weight=0.0, rank=RANK_PROMPT,
                 gate=None, prompt=None, has_prompt=True, retarget=None, ignore_new=False, gate_class=None,
                 timeout_ns=1_000_000_000, similar=None, visual=None, visual_guard=False, propagate_s=0.0,
                 prompt_filter=False, min_prompt_score=0.0,
                 queue_by=QUEUE_BY_CONFIDENCE, lift_vetoes=True, repeats=None, online_svm=None, svm_factory=None,
                 svm_min_feedback=SVM_MIN_FEEDBACK, svm_veto=None, svm_explore=0,
                 svm_explore_prob=0.0, svm_explore_band=0.25, explore_matcher=None,
                 clock=time.monotonic_ns, tile_log=None, candidate_log=None, answer_log=None,
                 summary_interval_ns=SUMMARY_INTERVAL_NS):
        self.encoder = encoder
        self.selector = selector
        self.queue = queue
        self.detector = detector
        self.verifier = verifier
        self.class_name = class_name
        self.classes = {normalize_class(c) for c in (classes or [class_name])}
        self.confidence = confidence
        self.max_candidates = max_candidates
        # Detections below this are dropped before anything else: never candidates, embedded or asked about
        self.input_confidence = input_confidence
        # Proposals longer than this on a side (frame pixels) are dropped before anything else (0: no limit)
        self.max_box_side = max_box_side
        # A box at least `dedupe_overlap` inside a better-scoring candidate of the frame, the larger of the two at
        # most `dedupe_max_area_ratio` times the other's area, is a duplicate of it (a part, or the same object
        # framed a little differently) and dropped before max_candidates is applied; a much larger box (a scene
        # around small objects) never removes a small one, nor the other way round. 0 turns it off
        self.dedupe_overlap = dedupe_overlap
        # cliped's relevance floor on s for unverified candidates (queued or reported); off without a prompt
        self.prompt_filter = prompt_filter
        self.min_prompt_score = min_prompt_score
        self.online_svm = online_svm
        self.svm_factory = svm_factory
        # The SVM's margin counts once it has this many answers; then a candidate below svm_veto (None: no veto)
        # is not queued, except every svm_explore-th one (0: never), so a wrong veto still gets an answer
        self.svm_min_feedback = svm_min_feedback
        self.svm_veto = svm_veto
        self.svm_explore = svm_explore
        self._svm_vetoed = 0
        # (embedding, repeat features) of each sent crop answered no: exploration never resends one of them
        self._no_memory = []
        # Near-miss exploration (svm_explore_prob > 0): a vetoed candidate within svm_explore_band below the veto
        # margin is queued with this probability; replaces the every-svm_explore-th rule
        self.svm_explore_prob = svm_explore_prob
        self.svm_explore_band = svm_explore_band
        import random
        self._explore_rng = random.Random(0)
        self._explore_turn_taken = False  # this frame's one exploration turn
        self._svm_rescored = None  # the SVM's (feedback, refits) at the last re-rank of the queue
        if svm_factory is not None:
            logger.info("SVM gate: %s; min_prompt_score=%g after %d verifier answers, rescue margin >= %g, "
                        "veto margin < %s, explore every %s",
                        getattr(svm_factory, "func", svm_factory).__name__, self.min_prompt_score,
                        svm_min_feedback, SVM_RESCUE_MARGIN, "off" if svm_veto is None else f"{svm_veto:g}",
                        svm_explore or "never")
            if svm_explore_prob > 0:
                logger.info("SVM exploration: near misses only (margin within %g below the veto), probability %g",
                            svm_explore_band, svm_explore_prob)
        # What orders the queued crops: the detector's confidence, or s (as cliped orders its tiles)
        if queue_by not in QUEUE_BY:
            raise ValueError(f"queue_by must be one of {', '.join(QUEUE_BY)}, not {queue_by!r}")
        self.queue_by = queue_by
        self.dedupe_max_area_ratio = dedupe_max_area_ratio
        if embed_mode not in EMBED_MODES:
            raise ValueError(f"embed_mode must be one of {', '.join(EMBED_MODES)}, not {embed_mode!r}")
        self.embed_mode = embed_mode
        self.context = context
        # The embedded crop's floor: without it, a small detection (common with objectness proposals -- a
        # 10-30 px box is typical) embeds as a tiny, context-free crop blown up by cv2.resize's plain
        # interpolation, not real detail -- noisier CLIP scoring and learning than a crop with real texture
        # to look at. 0 (the default) keeps the old behavior: context x the box's own longer side, no floor
        self.min_embed_side = min_embed_side
        # A second, smaller floor for a box under embed_split on its longer side (0: off, min_embed_side
        # always applies): in static mode especially, one floor for every box size dilutes a small one the
        # same unhelpful way a dynamic scaled-up crop does, just from the other direction. In dynamic mode
        # each floor is still only a floor under context * the box's own side, not an exact size.
        self.embed_split = embed_split
        self.embed_small_side = embed_small_side
        # The verify crop's side: always exactly this, centered on the box, regardless of the box's own
        # size. A crop that scales with the detector's box was a real source of noise for the verifier's
        # own judgment (its question is harder to answer consistently on a crop whose framing keeps
        # changing); a fixed size removes that source of noise outright.
        self.verify_side = verify_side
        self.verify_round = verify_round
        self.verify_context = verify_context
        self.novelty = novelty
        self.cooldown_s = cooldown_s
        self.require_verified = require_verified
        self.prompt_weight = prompt_weight
        if rank not in RANKS:
            raise ValueError(f"rank must be one of {RANKS}, not {rank!r}")
        self.rank = rank
        # An instance_gate.InstanceGate, or None
        self.gate = gate
        # The text prompt (None for an image or none), whether there is a
        # prompt at all (without one, boxes are ranked by confidence), and
        # retarget(text, class_prompt), which gives a new selector and gate
        # for the text prompt `text` (the gate over `class_prompt`, or this
        # engine's own for None), for the verifier's prompt (on_prompt)
        self.prompt = prompt
        self.class_prompt = None
        # The class prompt the gate is over when the verifier sends none (with
        # a gate), so a heartbeat bringing that same class changes nothing
        self.gate_class = " ".join(gate_class.split()) if gate_class else None
        self.has_prompt = has_prompt
        self.retarget = retarget
        # Whether to keep the configured prompt whatever the verifier's is
        self.ignore_new = ignore_new
        self.generation = 0
        self.timeout_ns = timeout_ns
        self.clock = clock
        self.tile_log = tile_log
        self.candidate_log = candidate_log
        self.answer_log = answer_log
        self.summary_interval_ns = summary_interval_ns
        # Per input id: the detector's DetectionResult, or why it has none
        self._outcomes = OrderedDict()
        self._disconnected = False
        # (embedding, time.monotonic()) of each crop the verifier answered
        # within the cooldown
        self._answered = []
        self._counts = Counter()
        self._summary_at_ns = None
        # Seconds spent in each step of decide() since the last summary, and crops embedded
        self._time = Counter()
        self.answers = Counter()
        # As in cliped (engine.Cliped): a similar.SimilarFilter that tells the
        # crops like one queued before, which go behind the new ones, or None
        # (defer_similar off); and one whose ORB keypoints the veto-lifting
        # and propagation use, or None for neither
        self.similar = similar
        self.visual = visual
        self.visual_guard = visual_guard and visual is not None
        # With the visual guard, whether a confirmed background's veto is lifted for a crop whose keypoints don't
        # match it (ORB on the full-size crop, up to ~30 ms a frame); off, no veto is ever lifted by keypoints
        self.lift_vetoes = lift_vetoes
        self.propagate_s = propagate_s if visual is not None else 0.0
        # clic_smart_search's repeat check: a similar.SentMemory (for its features()/matcher only, never its
        # own pool) or None. A crop matching the queue's one in-flight tile, or a tile still queued (not yet
        # sent) under repeat_window old, is held back unless its own s beats that tile's; beating a queued
        # (not in-flight) tile replaces its content with this one's instead of adding a new tile.
        self.repeats = repeats
        # The matcher (features()/same()) of the exploration memory of crops answered no or unsure: the
        # repeat check's, or without it (clic_box_rerank) a SentMemory of its own; None: no memory
        self.explore_matcher = repeats or explore_matcher
        # The crops queued in the last propagate_s: (time.monotonic(), tile)
        self._recent = deque()

    # The detector

    def on_detector_event(self, event):
        """Takes an event of the detector."""
        if event.engine != self.detector:
            return
        kind = event.kind
        if kind == uriel.EventKind.DISCONNECTED:
            if not self._disconnected:
                logger.info("%s disconnected", self.detector)
            self._disconnected = True
            return
        if kind == uriel.EventKind.LOST:
            logger.warning("%d events of %s were lost", event.lost, self.detector)
            return
        if kind not in (uriel.EventKind.RESULT, *_FAILED):
            return
        if self._disconnected:
            logger.info("%s is reachable again", self.detector)
            self._disconnected = False
        if kind == uriel.EventKind.RESULT:
            outcome = parse_detections(event.payload_type, event.result)
            if outcome is None:
                logger.warning("input %d: %s sent a %r, not a DetectionResult", event.id.seq, self.detector,
                               event.payload_type)
                outcome = UNDECODABLE
        else:
            outcome = _FAILED[kind]
        self._outcomes[event.id] = outcome
        while len(self._outcomes) > MAX_OUTCOMES:
            self._outcomes.popitem(last=False)

    def deadline(self):
        """When a frame that reaches the engine now is given up on."""
        return self.clock() + self.timeout_ns

    def outcome(self, id, deadline):
        """The detector's DetectionResult for the input `id`, or why it has
        none; None while it is still worth waiting for, up to `deadline`."""
        outcome = self._outcomes.pop(id, None)
        if outcome is not None:
            return outcome
        if self._disconnected:
            return DISCONNECTED
        if self.clock() >= deadline:
            return TOO_LATE
        return None

    # The verifier

    def on_queue_event(self, event, now=None):
        """Takes an event about a reintegration input, at any engine, and
        learns from the verifier's answer."""
        if self.on_prompt_event(event):
            return
        tile = self.queue.on_event(event, self.verifier)
        if tile is None:
            return
        if self.answer_log is not None:
            answered = read_verdict(event)
            if answered is not None:
                self.answer_log.write(tile, answered)
        if tile.embedding is None:
            return
        if tile.generation != self.generation:
            logger.info("verifier: an answer about the box of frame %d, sent for an earlier prompt; not learned",
                        tile.frame_id)
            return
        match = read_verdict(event)
        if match is None:
            return
        tile.answered = True
        now = time.monotonic() if now is None else now
        # Asked about, so a crop like it isn't asked about again until the
        # cooldown, whatever the answer
        self._answered.append((tile.embedding, now))
        if match == UNSURE:
            self.answers["unsure"] += 1
            logger.info("verifier: unsure about the box of frame %d (score %.2f); not learned",
                        tile.frame_id, tile.score)
            # Not learned, but one strike towards exploration not re-asking about it
            if self.online_svm is not None and tile.embedding is not None:
                self._no_memory.append((tile.embedding, tile.repeat_features, UNSURE_STRIKES))
                del self._no_memory[:-NO_MEMORY]
            return
        self.answers["yes" if match else "no"] += 1
        outcome = self._learn_one(tile, match)
        changed = outcome in (CONFIRMED_GOOD, CONFIRMED, DROPPED_GOOD)
        propagated = []
        for other, n in self._like(tile, now):
            also = self._learn_one(other, match, counted=False)
            changed |= also in (CONFIRMED_GOOD, CONFIRMED, DROPPED_GOOD)
            propagated.append(f"{other.frame_id} ({n} keypoints): {also}")
        message = "verifier: %s for the box of frame %d (score %.2f): %s (%d good, %d confirmed; %d no's, %d vetoing)"
        args = ["yes" if match else "no", tile.frame_id, tile.score, outcome, len(self.selector.good),
                len(self.selector.confirmed_good), len(self.selector.backgrounds), self.vetoing]
        if propagated:
            message += "; also learned for the crops like it of frames %s"
            args.append(", ".join(propagated))
        if changed:
            dropped = self.queue.rescore(self._still_unverified)
            message += "; dropped %d queued crops it settled (%d left)"
            args += [len(dropped), len(self.queue)]
        logger.info(message, *args)

    def _learn_one(self, tile, match, counted=True):
        """Learns the answer `match` for `tile` (the selector and the gate). An answer copied to it
        (`counted` off) adds no yes or no to a crop already learned (Selector.learn), nor an answer to the
        gate."""
        outcome = KNOWN
        if self.selector.learning:
            outcome = self.selector.learn(tile.embedding, match, counted=counted,
                                          features=tile.features if self.visual_guard else None, s=tile.s)
        if self.gate is not None and counted:
            self.gate.learn(tile.embedding, match)
        if self.online_svm is not None and counted:
            self.online_svm.learn(tile.embedding, match)
            if not match and tile.embedding is not None:
                self._no_memory.append((tile.embedding, tile.repeat_features, NO_STRIKES))
                del self._no_memory[:-NO_MEMORY]
            logger.info("SVM feedback %d: frame %d candidate %d s=%.6f answer=%s",
                        self.online_svm.feedback, tile.frame_id, tile.index, tile.s, "yes" if match else "no")
        return outcome

    def _like(self, tile, now):
        """The crops queued in the last propagate_s, for the current prompt
        and not answered, that are visually `tile`, with how many keypoints
        match (propagation, as in cliped)."""
        if not self.propagate_s or tile.features is None:
            return []
        while self._recent and now - self._recent[0][0] > self.propagate_s:
            self._recent.popleft()
        like = []
        for _, other in self._recent:
            if (other is tile or other.answered or other.generation != self.generation
                    or other.features is None or other.embedding is None):
                continue
            n = self.visual.same(tile.features, other.features, tile.embedding, other.embedding)
            if n >= self.visual.min_matches:
                like.append((other, n))
        return like

    def _svm_rescore(self):
        """When the SVM has learned more since the last call: ranks every waiting crop by its margin and
        drops each one now under the veto, unless explored or a must-send, so stale background stops
        holding up the crops the SVM thinks likeliest."""
        svm = self.online_svm
        version = (svm.feedback, getattr(svm, "refits", 0))
        if version == self._svm_rescored:
            return
        self._svm_rescored = version
        waiting = [t for t in self.queue if not t.in_flight and t.embedding is not None]
        if not waiting:
            return
        margins = svm.margin(np.stack([t.embedding for t in waiting]))
        dropped = 0
        for t, m in zip(waiting, margins):
            t.rank = float(m)
            if (self.svm_veto is not None and m < self.svm_veto and not getattr(t, "svm_explored", False)
                    and not t.must_send):
                self.queue.discard(t)
                dropped += 1
        self._counts["svm dropped from the queue"] += dropped
        logger.info("SVM rescored the queue: %d waiting, %d dropped under the veto (%d left)",
                    len(waiting), dropped, len(self.queue))

    def on_prompt_event(self, event):
        """Takes an event of the verifier: switches to the prompt its
        heartbeat (a DERIVED event of type PROMPT_TYPE) holds. Returns whether
        the event was a heartbeat. With ignore_new, a heartbeat changes
        nothing."""
        if not is_heartbeat(event, self.verifier):
            return False
        if self.ignore_new:
            return True
        prompt = heartbeat_prompt(event)
        if prompt is not None:
            self.on_prompt(*prompt)
        return True

    def on_prompt(self, text, class_prompt=None):
        """Switches to the text prompt `text`, the verifier's, with its class
        prompt `class_prompt` (for the gate; None for this engine's own), if
        either isn't the current one, and starts learning over: what the
        verifier said about the old prompt says nothing about the new one.
        The crops waiting for the verifier are dropped; answers about the
        ones in flight are not learned from. Returns whether it switched.
        A class prompt that is the gate's own (`gate_class`) is no change:
        the gate it gives is the one there is."""
        text = " ".join((text or "").split())
        class_prompt = " ".join((class_prompt or "").split()) or None
        same_class = (class_prompt or self.gate_class) == (self.class_prompt or self.gate_class)
        if not text or (text == self.prompt and same_class):
            return False
        if self.retarget is None:
            logger.warning("the verifier's prompt is %r, but this reranker can't switch prompts", text)
            self.prompt = text  # warn once
            return False
        old = self.prompt
        self.selector, gate = self.retarget(text, class_prompt)
        if self.svm_factory is not None:
            self.online_svm = self.svm_factory(self.selector.t, self.selector.b)
            self._no_memory = []
        if self.gate is not None or gate is not None:
            self.gate = gate
        self.prompt, self.class_prompt, self.has_prompt = text, class_prompt, True
        self.generation += 1
        dropped = self.queue.rescore(lambda tile: (False, tile.score, False))
        self._answered = []
        self.answers = Counter()
        if self.similar is not None:
            self.similar.forget()
        self._recent.clear()
        logger.info("prompt: now %r (was %s), the verifier's%s; learning cleared, %d waiting crops dropped",
                    text, "none" if old is None else repr(old),
                    f", over its class {class_prompt!r}" if class_prompt and self.gate is not None else "",
                    len(dropped))
        return True

    @property
    def vetoing(self):
        """How many no's veto crops like them."""
        return self.selector.vetoing

    def _still_unverified(self, tile):
        unveto = None
        if self.visual_guard and self.lift_vetoes:
            unveto = lambda i, fl: self._lifts(tile.features, fl)
        verdict = int(self.selector.score(tile.embedding, unveto)[1][0])
        return verdict == UNVERIFIED, tile.score, tile.must_send

    def _lifts(self, feats, others):
        """Whether a confirmed background's veto is lifted for a tile with
        the features `feats`: only when the tile has enough keypoints for a
        match to be possible and matches none of the background's `others`.
        A featureless tile (black, blank, washed out) can't be told apart
        visually, so CLIP's veto stands."""
        return (feats is not None and self.visual.keypoints(feats) >= self.visual.min_matches
                and not self._like_any(feats, others))

    def _like_any(self, feats, others):
        """Whether the features `feats` match any of `others`' visually."""
        return feats is not None and any(self.visual.matches(feats, f) >= self.visual.min_matches for f in others)

    def _is_new(self, x, now):
        """Whether the crop with embedding `x` is unlike every crop queued
        and every one answered in the last cooldown_s."""
        self._answered = [(e, at) for e, at in self._answered if now - at < self.cooldown_s]
        seen = [tile.embedding for tile in self.queue
                if self.svm_factory is None or now - (tile.sent_at if tile.in_flight else tile.queued_at) < self.cooldown_s]
        seen.extend(e for e, _ in self._answered)
        return all(float(x @ e) < self.novelty for e in seen)

    def _duplicates(self, kept, box):
        """Whether `box` duplicates the better-scoring candidate `kept`: the
        part of the smaller of the two inside the other is at least
        `dedupe_overlap`, and the larger is at most `dedupe_max_area_ratio`
        times the smaller's area."""
        iw = min(kept[2], box[2]) - max(kept[0], box[0])
        ih = min(kept[3], box[3]) - max(kept[1], box[1])
        if iw <= 0 or ih <= 0:
            return False
        a = (kept[2] - kept[0]) * (kept[3] - kept[1])
        b = (box[2] - box[0]) * (box[3] - box[1])
        small, large = min(a, b), max(a, b)
        return iw * ih >= self.dedupe_overlap * small and large <= self.dedupe_max_area_ratio * small

    @property
    def _embed_scale(self):
        """The embed crop's scale to pass to square_around: context in dynamic
        mode (its own setting), always 0 (ignore the box's size) in static mode."""
        return 0.0 if self.embed_mode == EMBED_STATIC else self.context

    def _embed_min_side(self, box):
        """The embed crop's floor for `box`: embed_small_side for a box under
        embed_split on its longer side, else min_embed_side (embed_split 0 always
        uses min_embed_side, as if there were no second tier)."""
        if self.embed_split and max(box[2] - box[0], box[3] - box[1]) < self.embed_split:
            return self.embed_small_side
        return self.min_embed_side

    # Frames

    def candidates(self, rgb, detections):
        """The candidates among `detections` in the frame `rgb` (of
        `classes`, at least `input_confidence`, not a duplicate of a better
        one: `dedupe_overlap`), best confidence first, embedded and scored.
        A duplicate doesn't take a place among the `max_candidates`."""
        height, width = rgb.shape[:2]
        found = []
        too_large = 0  # big boxes still take their place among the top max_candidates
        for detection in sorted(detections.detections, key=lambda d: d.score, reverse=True):
            if normalize_class(detection.class_name) not in self.classes:
                continue
            if detection.score < self.input_confidence:
                break  # sorted: every one after is lower
            box = pixel_box(detection.bbox, width, height)
            if box is None:
                continue
            if self.max_box_side and max(box[2] - box[0], box[3] - box[1]) > self.max_box_side:
                self._counts["too large"] += 1
                too_large += 1
                if len(found) + too_large == self.max_candidates:
                    break
                continue
            if self.dedupe_overlap and any(self._duplicates(kept, box) for _, kept in found):
                continue
            found.append((detection, box))
            if len(found) + too_large == self.max_candidates:
                break
        if not found:
            return []
        size = self.encoder.size
        crops = []
        t0 = time.perf_counter()
        for _, box in found:
            x0, y0, x1, y1 = square_around(box, self._embed_scale, self._embed_min_side(box), width, height)
            crops.append(cv2.resize(rgb[y0:y1, x0:x1], (size, size), interpolation=cv2.INTER_LINEAR))
        t1 = time.perf_counter()
        v = self.encoder.encode_tiles(crops)
        t2 = time.perf_counter()
        self._time["crops"] += t1 - t0
        self._time["clip"] += t2 - t1
        self._time["embedded"] += len(crops)
        unveto = None
        if self.visual_guard and self.lift_vetoes:
            # A confirmed background vetoes a crop only if their keypoints match (or it has too few to tell)
            def unveto(i, fl):
                x0, y0, x1, y1 = square_around(found[i][1], self._embed_scale, self._embed_min_side(found[i][1]), width, height)
                return self._lifts(self.visual.features(np.ascontiguousarray(rgb[y0:y1, x0:x1])), fl)
        s, verdict = self.selector.score(v, unveto)
        margin = self.gate.margins(v) if self.gate is not None else np.full(len(found), np.nan)
        svm = self.online_svm.margin(v) if self.online_svm is not None else np.zeros(len(v))
        svm_ready = self.online_svm is not None and self.online_svm.feedback >= self.svm_min_feedback
        out = [Candidate(d, box, v[i], float(s[i]), int(verdict[i]), float(margin[i]), float(svm[i]), svm_ready)
               for i, (d, box) in enumerate(found)]
        self._time["score"] += time.perf_counter() - t2
        return out

    def _relevant(self, c):
        """Whether the candidate `c` passes the prompt filter: always without
        it (or without a prompt yet, when s means nothing), and always once
        confirmed. With the SVM, nonnegative s qualifies during warmup.
        After warmup, the prompt cutoff or the SVM margin can qualify it."""
        if c.verdict == CONFIRMED_TARGET:
            return True
        if not (self.prompt_filter and self.has_prompt):
            # No prompt filter (clic_box_rerank): every candidate qualifies, but once the SVM has
            # svm_min_feedback answers it vetoes one below svm_veto, as with the filter
            if (self.online_svm is not None and self.has_prompt and self.svm_veto is not None
                    and c.svm_ready and c.svm_margin < self.svm_veto):
                return self._explore(c)
            return True
        if self.online_svm is not None:
            if not c.svm_ready:
                return c.s >= 0
            auto_pass = c.s >= 0 if self.min_prompt_score == 0 else c.s > self.min_prompt_score
            if not (auto_pass or c.svm_margin >= SVM_RESCUE_MARGIN):
                return False
            if self.svm_veto is not None and c.svm_margin < self.svm_veto:
                return self._explore(c)
            return True
        return c.s > self.min_prompt_score

    def _explore(self, c):
        """Whether the SVM-vetoed candidate `c` is explored (queued and
        reportable) anyway: every svm_explore-th veto, or with
        svm_explore_prob a near miss by chance. Decided once per candidate
        (pick and decide both ask)."""
        explored = getattr(c, "svm_explored", None)
        if explored is None:
            explored = False
            if not self._explore_turn_taken:
                # Every svm_explore-th frame with a veto (or a near miss by chance), at its first vetoed
                # candidate, however many of its candidates are vetoed
                self._explore_turn_taken = True
                self._svm_vetoed += 1
                if self.svm_explore_prob > 0:
                    explored = (c.svm_margin >= self.svm_veto - self.svm_explore_band
                                and self._explore_rng.random() < self.svm_explore_prob)
                else:
                    explored = bool(self.svm_explore and self._svm_vetoed % self.svm_explore == 0)
            c.svm_explored = explored
            self._counts["svm explored" if explored else "svm vetoed"] += 1
        return explored

    def pick(self, candidates):
        """The index of the candidate to report, or None. A confirmed one
        wins; then, with rank "confidence", the most confident (plus
        prompt_weight times s), or with rank "prompt", the one most like the
        prompt: the frame's candidates are ranked against each other by s,
        as cliped ranks a frame's tiles, so its scale doesn't matter. With a
        gate, an unverified box must also be more like the prompt than the
        gate's learned cutoff, so a frame where the target isn't among the
        boxes reports none; with the prompt filter, its s must pass it."""
        eligible = [i for i, c in enumerate(candidates)
                    if c.verdict == CONFIRMED_TARGET
                    or (c.verdict == UNVERIFIED and not self.require_verified and c.score >= self.confidence
                        and (self.gate is None or self.gate.passes(c.margin)) and self._relevant(c))]
        if not eligible:
            return None
        if self.rank == RANK_PROMPT and self.has_prompt:
            return max(eligible, key=lambda i: (candidates[i].verdict, candidates[i].s, candidates[i].score))
        # Without a prompt (yet), s means nothing: by confidence alone
        weight = self.prompt_weight if self.has_prompt else 0.0
        return max(eligible, key=lambda i: (candidates[i].verdict, candidates[i].score + weight * candidates[i].s))

    def verify_payload(self, frame, rgb, box):
        """The serialized RawFrame the verifier is asked about: a square of
        exactly verify_side around `box`, the box drawn in red."""
        height, width = rgb.shape[:2]
        if self.verify_round > 0:
            left, top, right, bottom = box
            longer = max(right - left, bottom - top)
            side = max(1, -(-int(np.ceil(longer * self.verify_context)) // self.verify_round)) * self.verify_round
            square = square_around(box, 0.0, side, width, height)
        else:
            square = square_around(box, 0.0, self.verify_side, width, height)
        x0, y0, x1, y1 = square
        crop = np.ascontiguousarray(rgb[y0:y1, x0:x1])
        left, top, right, bottom = box
        thickness = max(1, round((x1 - x0) / 100))
        cv2.rectangle(crop, (left - x0, top - y0), (right - x0 - 1, bottom - y0 - 1), BOX_COLOR, thickness)
        if crop.shape[0] > self.verify_side:
            crop = np.ascontiguousarray(cv2.resize(crop, (self.verify_side, self.verify_side),
                                                   interpolation=cv2.INTER_AREA))
        height, width = crop.shape[:2]
        return tile_frame(frame, crop, (0, 0, width, height)), square

    def decide(self, data, outcome, now=None):
        """The serialized DetectionResult to report for the serialized RGB
        RawFrame `data`, given the detector's `outcome` for it (as `outcome`
        gave it), or b"" for none. Queues the crops to verify. Raises
        FrameError if `data` is not an RGB RawFrame."""
        if isinstance(outcome, str):
            self._counts[outcome] += 1
            return b""
        now = time.monotonic() if now is None else now
        started = time.perf_counter()
        frame, rgb = read_frame(data)
        self._time["read"] += time.perf_counter() - started
        height, width = rgb.shape[:2]
        self._explore_turn_taken = False
        candidates = self.candidates(rgb, outcome)
        if self.online_svm is not None and self.online_svm.feedback >= self.svm_min_feedback:
            self._svm_rescore()
        mark = time.perf_counter()
        chosen = self.pick(candidates)
        queued = set()
        for i, c in enumerate(candidates):
            if c.verdict == VETOED:
                continue
            if not self._relevant(c):
                self._counts["off the prompt"] += 1
                continue
            if getattr(c, "svm_explored", False) and self._no_memory and self.explore_matcher is not None:
                m = self.explore_matcher
                x0, y0, x1, y1 = square_around(c.box, self._embed_scale, self._embed_min_side(c.box), width, height)
                efeats = m.features(np.ascontiguousarray(rgb[y0:y1, x0:x1]))
                keyed = efeats is not None and efeats[1] is not None
                e = np.asarray(c.embedding, dtype=np.float64)
                e = e / (np.linalg.norm(e) or 1.0)

                def matches(nf, ne):
                    if keyed and nf is not None and nf[1] is not None:
                        return m._filter.same(efeats, nf, c.embedding, ne) >= m.min_matches
                    ne = np.asarray(ne, dtype=np.float64)  # featureless on either side: CLIP alone
                    return float(e @ ne) / (np.linalg.norm(ne) or 1.0) >= NO_MEMORY_COSINE

                hits = [j for j, (ne, nf, _) in enumerate(self._no_memory) if matches(nf, ne)]
                if hits:  # LRU: every matching entry is now the most recently used
                    moved = [self._no_memory[j] for j in hits]
                    for j in reversed(hits):
                        del self._no_memory[j]
                    self._no_memory.extend(moved)
                strikes = sum(entry[2] for entry in moved) if hits else 0
                if strikes >= EXPLORE_STRIKES:
                    self._counts["svm explore skipped (known no)"] += 1
                    logger.info("frame %d: box %d picked for SVM exploration matches crops answered no or unsure "
                                "(%d strikes); skipped", frame.id, i, strikes)
                    continue
            if not self._is_new(c.embedding, now):
                continue
            rfeats = None
            if self.repeats is None and self.explore_matcher is not None:
                # No repeat check: the crop's features only for the exploration memory, if it's answered
                x0, y0, x1, y1 = square_around(c.box, self._embed_scale, self._embed_min_side(c.box), width, height)
                rfeats = self.explore_matcher.features(np.ascontiguousarray(rgb[y0:y1, x0:x1]))
            if self.repeats is not None:
                x0, y0, x1, y1 = square_around(c.box, self._embed_scale, self._embed_min_side(c.box), width, height)
                rfeats = self.repeats.features(np.ascontiguousarray(rgb[y0:y1, x0:x1]))
                match, in_flight = self.queue.match(
                    self.repeats, c.embedding, rfeats, now,
                    limit_in_flight=self.svm_factory is not None)
                if match is not None and c.s <= match.s:
                    self._counts["repeat"] += 1
                    logger.debug("frame %d: box %d (s %.4f) repeats the %s tile of frame %d (s %.4f); held back",
                                 frame.id, i, c.s, "in-flight" if in_flight else "queued", match.frame_id, match.s)
                    continue
                if match is not None:
                    self._counts["repeat jumped"] += 1
                    if not in_flight:
                        payload, square = self.verify_payload(frame, rgb, c.box)
                        logger.info("frame %d: box %d (s %.4f) replaces the queued tile of frame %d (s %.4f) with "
                                    "a fresher, better-scoring view", frame.id, i, c.s, match.frame_id, match.s)
                        (match.payload, match.box, match.embedding, match.s, match.score, match.frame_id,
                         match.repeat_features, match.queued_at, match.index) = (
                            payload, square, c.embedding, c.s, c.score, frame.id, rfeats, now, i)
                        queued.add(i)
                        continue
                    logger.info("frame %d: box %d (s %.4f) beats the in-flight tile of frame %d (s %.4f); "
                                "queuing a new one", frame.id, i, c.s, match.frame_id, match.s)
            payload, square = self.verify_payload(frame, rgb, c.box)
            tile = Tile(score=c.score, payload=payload, frame_id=frame.id, box=square, index=i,
                        embedding=c.embedding, must_send=i == chosen, generation=self.generation, s=c.s,
                        queued_at=now, repeat_features=rfeats,
                        # Without a prompt (yet) s means nothing: by confidence
                        rank=c.svm_margin if c.svm_ready else
                        c.s if self.queue_by == QUEUE_BY_PROMPT and self.has_prompt else None)
            tile.svm_explored = bool(getattr(c, "svm_explored", False))
            if self.visual is not None or self.similar is not None:
                # The crop CLIP embedded, without the verifier's red box
                x0, y0, x1, y1 = square_around(c.box, self._embed_scale, self._embed_min_side(c.box), width, height)
                crop = np.ascontiguousarray(rgb[y0:y1, x0:x1])
                filt = self.visual or self.similar
                tile.features = filt.features(crop)
                if self.propagate_s:
                    self._recent.append((now, tile))
                if self.similar is not None:
                    tile.similar = not self.similar.is_new(crop, c.embedding, frame.id, feats=tile.features)
            self.queue.push(tile)
            queued.add(i)
        done = time.perf_counter()
        self._time["queue"] += done - mark
        self._time["decide"] += done - started
        self._time["decided"] += 1
        ms = (done - started) * 1e3
        if self.candidate_log is not None:
            self.candidate_log.write(frame, width, height, candidates, chosen, queued, ms)
        self._count(candidates, chosen)
        if candidates:
            logger.debug("frame %d: %s -> %s in %.0f ms; queued %d", frame.id,
                         ", ".join(f"{c.detection.class_name} {c.score:.2f}/{'-0+'[c.verdict + 1]}" for c in candidates),
                         "none" if chosen is None else chosen, ms, len(queued))
        if chosen is None:
            return b""
        detection = result_pb2.Detection()
        detection.CopyFrom(candidates[chosen].detection)
        detection.class_name = self.class_name
        return result_pb2.DetectionResult(detections=[detection]).SerializeToString()

    def _count(self, candidates, chosen):
        self._counts["frames"] += 1
        self._counts["candidates"] += len(candidates)
        self._counts["vetoed"] += sum(c.verdict == VETOED for c in candidates)
        if chosen is None:
            self._counts["no detection" if not candidates else "all held back"] += 1
        else:
            self._counts["reported confirmed" if candidates[chosen].verdict == CONFIRMED_TARGET
                         else "reported unverified"] += 1
            self._counts["over the top box" if chosen != 0 else "top box"] += 1

    def _gate_summary(self):
        if self.gate is None:
            return ""
        cutoff = self.gate.cutoff
        return " | gate " + ("not cutting yet" if cutoff is None else f"cutoff {cutoff:+.3f}") + \
            f" (margins: yes {np.mean(self.gate.yes) if self.gate.yes else float('nan'):+.3f}, " \
            f"no {np.mean(self.gate.no) if self.gate.no else float('nan'):+.3f})"

    def summarize(self):
        """Logs what happened to the frames, if a summary is due."""
        now = self.clock()
        if self._summary_at_ns is None:
            self._summary_at_ns = now
        if now - self._summary_at_ns < self.summary_interval_ns:
            return
        if self._counts:
            c = self._counts
            logger.info(
                "last %.0f s: %d frames, %d candidates (%d vetoed%s) | reported %d confirmed, %d unverified "
                "(%d over the top box) | none: %d without candidates, %d all held back%s | verifier %d yes, %d no, %d unsure; "
                "queue %d (%d in flight)%s%s",
                (now - self._summary_at_ns) / 1e9, c["frames"], c["candidates"], c["vetoed"],
                f", {c['off the prompt']} off the prompt" if self.prompt_filter else "",
                c["reported confirmed"], c["reported unverified"], c["over the top box"], c["no detection"],
                c["all held back"],
                "".join(f", {c[why]} {why}" for why in (SKIPPED, TIMED_OUT, DISCONNECTED, UNDECODABLE, TOO_LATE)
                        if c[why]),
                self.answers["yes"], self.answers["no"], self.answers["unsure"], len(self.queue), self.queue.in_flight, self._gate_summary(),
                f" | repeats: {c['repeat']} held back, {c['repeat jumped']} sent on a jump"
                if self.repeats is not None else "")
        tm, n = self._time, self._time["decided"]
        if n:
            ms = {k: tm[k] / n * 1e3 for k in ("decide", "read", "crops", "clip", "score", "queue")}
            logger.info(
                "last %.0f s: %d frames decided in %.1f ms each: read %.1f, crops %.1f, CLIP %.1f (%.1f per crop, "
                "%.1f crops), score %.1f, pick and queue %.1f",
                (now - self._summary_at_ns) / 1e9, n, ms["decide"], ms["read"], ms["crops"], ms["clip"],
                tm["clip"] / tm["embedded"] * 1e3 if tm["embedded"] else 0.0, tm["embedded"] / n, ms["score"],
                ms["queue"])
        self._time = Counter()
        self._counts = Counter()
        self._summary_at_ns = now


def run(name, reranker, *, stop, on_ready=None):
    """Serves the engine `name`, deciding the frames it gets by the events of
    `reranker.detector`, and its reintegration producer, which delivers the
    crops to `reranker.verifier`, until the threading.Event `stop` is set."""
    producer = producer_name(name, REINTEGRATION)
    reintegration = Reintegration(reranker.queue, tile_log=reranker.tile_log)
    size = max_input_size(reranker.verify_side)
    with (
        uriel.Engine(name, result_type=DETECTION_RESULT_TYPE, max_output_size=MAX_RESULT_SIZE) as engine,
        uriel.Producer(producer, input_type=RAW_FRAME_TYPE, max_input_size=size) as crops,
        uriel.Subscription.producer(producer) as events,
    ):
        engine.subscribe(reranker.detector)
        # For the verifier's prompt heartbeat
        if not reranker.ignore_new:
            engine.subscribe(reranker.verifier)

        def publish(payload):
            return uriel.InputId(producer, crops.session, crops.send(payload))

        logger.info("engine %s ready, with producer %s; reranking %s's %s as %r, verified by %s",
                    name, producer, reranker.detector, sorted(reranker.classes), reranker.class_name,
                    reranker.verifier)
        if on_ready is not None:
            on_ready()
        held, deadline = None, None
        while not stop.is_set():
            timeout = POLL_INTERVAL_S
            if deadline is not None:
                timeout = min(timeout, max((deadline - time.monotonic_ns()) / 1e9, 0.0))
            if timeout > 0:
                engine.wait(timeout)
            while (event := engine.poll_event()) is not None:
                try:
                    if not reranker.on_prompt_event(event):
                        reranker.on_detector_event(event)
                except Exception:
                    logger.exception("failed to handle a %s event", event.kind)
            while (event := events.poll()) is not None:
                try:
                    reranker.on_queue_event(event)
                except Exception:
                    logger.exception("failed to handle a %s event", event.kind)
            while True:
                if held is None:
                    held = engine.poll()
                    if held is None:
                        deadline = None
                        break
                    if held.payload_type and type_name(held.payload_type) != RAW_FRAME_TYPE:
                        logger.warning("input %d is a %r, not a RawFrame; dropping it", held.id.seq,
                                       held.payload_type)
                        engine.drop()
                        held = None
                        continue
                    deadline = reranker.deadline()
                outcome = reranker.outcome(held.id, deadline)
                if outcome is None:
                    break
                _finish(engine, reranker, held, outcome)
                held, deadline = None, None
            try:
                reintegration.step(time.monotonic(), publish)
            except Exception:
                logger.exception("reintegration failed to send a crop")
            reranker.summarize()


def _finish(engine, reranker, input, outcome):
    """Drops the held `input`, with the detection reported, if any."""
    try:
        result = reranker.decide(bytes(input.data), outcome)
    except FrameError as err:
        logger.warning("input %d: %s; dropping it", input.id.seq, err)
        result = b""
    except Exception:
        logger.exception("input %d: failed to decide it; dropping it", input.id.seq)
        result = b""
    if result:
        engine.drop(result=result)
    else:
        engine.drop()
