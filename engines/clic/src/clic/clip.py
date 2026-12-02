"""Text-guided tile selection with MobileCLIP: the encoders, the tiling, and
the send decision. Nothing here knows about Uriel, so the tools (quantizing,
offline evaluation) share it with the engine.

A frame is cut into overlapping square tiles, each tile is embedded, and its
relevance is s = v.t - max_j v.b_j: how much more it looks like the prompt t
than like the closest background b_j. A tile is worth sending when
s > max(0, thr + margin * std(s)), where thr is an EMA of the k-th best score
of each frame and std(s) is taken over the frame's tiles: it has to look more
like the target than like any background, and stand out from its own frame.
Learning (Selector) only ever narrows that: it drops tiles like a confirmed
background and puts tiles like a confirmed target first, but a tile that
fails the relevance test is never sent, however much it looks like a target.
"""
import os
import threading
import time
from pathlib import Path

import cv2
import numpy as np

# The plugin's folder (tools/ writes its own runs and models here).
PLUGIN_DIR = Path(__file__).resolve().parents[2]


def _models_dir():
    """The daemon's models directory: STEELEAGLE_MODELS, which eagled sets;
    /steeleagle/models, where it is mounted in a sandbox; or, run by hand
    (tests, tools), the daemon's default, ~/.local/share/steeleagle/models."""
    configured = os.environ.get("STEELEAGLE_MODELS")
    if configured and Path(configured).is_dir():
        return Path(configured)
    if Path("/steeleagle/models").is_dir():
        return Path("/steeleagle/models")
    return Path.home() / ".local/share/steeleagle/models"


# The encoders and the QNN libraries are too large for git: they are kept in
# cliped/ in the daemon's models directory, which holds
#   image_encoder_int8.tflite, distill_visual.pt, and libs/ (the QNN libraries)
MODELS_DIR = _models_dir() / "cliped"
LIBS_DIR = MODELS_DIR / "libs"
# The INT8 image encoder quantize_clip.py builds from the distilled weights,
# for the HTP; and the distilled FP32 image encoder it was built from.
QUANTIZED_MODEL = MODELS_DIR / "image_encoder_int8.tflite"
FP32_WEIGHTS = MODELS_DIR / "distill_visual.pt"

# No MobileCLIP2-S1 exists, so S1 is the original MobileCLIP release. The
# models in models/ are S0.
MODELS = {
    "S0": ("MobileCLIP2-S0", "dfndr2b"),
    "S1": ("MobileCLIP-S1", "datacompdr"),
    "S2": ("MobileCLIP2-S2", "dfndr2b"),
}
DEFAULT_MODEL = "S0"

# Filled with the prompt verbatim, so write it as "a red tarp" or "two cars".
TEMPLATES = [
    "top-down aerial photo of {}",
    "drone photo of {}",
    "overhead view of {}",
    "aerial photograph showing {}",
    "a photo of {} seen from above",
    "high altitude image of {}",
]
BACKGROUNDS = ["grass", "dirt", "rocks", "trees", "a road", "a roof"]


class Encoder:
    """MobileCLIP in PyTorch: the text encoder, and the FP32 image encoder.
    `visual_weights` replaces the image encoder's weights with a state dict of
    the reparameterized model's `visual`, e.g. distilled ones."""

    def __init__(self, variant=DEFAULT_MODEL, device="cpu", visual_weights=None):
        import open_clip
        import torch
        from timm.utils import reparameterize_model

        name, pretrained = MODELS[variant]
        model, _, _ = open_clip.create_model_and_transforms(name, pretrained=pretrained, device=device)
        cfg = open_clip.get_model_preprocess_cfg(model)
        size = cfg["size"]
        self.size = size if isinstance(size, int) else size[0]
        self.mean = torch.tensor(cfg["mean"], device=device).view(1, 3, 1, 1)
        self.std = torch.tensor(cfg["std"], device=device).view(1, 3, 1, 1)
        self.tokenizer = open_clip.get_tokenizer(name)
        self.model = reparameterize_model(model.eval())  # same output, faster
        if visual_weights is not None:
            self.model.visual.load_state_dict(torch.load(visual_weights, map_location=device))
        self.device = device
        self._torch = torch

    def encode_text(self, texts):
        with self._torch.inference_mode():
            tokens = self.tokenizer(texts).to(self.device)
            return self.model.encode_text(tokens, normalize=True).float().cpu().numpy()

    def encode_tiles(self, tiles, batch_size=32):
        """Embed uint8 RGB tiles of shape (size, size, 3)."""
        torch = self._torch
        out = []
        with torch.inference_mode():
            for start in range(0, len(tiles), batch_size):
                batch = torch.from_numpy(np.stack(tiles[start : start + batch_size])).to(self.device)
                batch = batch.permute(0, 3, 1, 2).float().div(255).sub(self.mean).div(self.std)
                out.append(self.model.encode_image(batch, normalize=True).float().cpu().numpy())
        return np.concatenate(out)


class NpuImageEncoder:
    """The INT8 image encoder from quantize_clip.py. On the HTP through the
    QNN TFLite delegate in `qnn_dir`, or on the CPU if `qnn_dir` is None.

    QNN loads its libraries with dlopen, so `qnn_dir` must be on
    LD_LIBRARY_PATH when the process starts.
    """

    def __init__(self, model_path, qnn_dir=LIBS_DIR, num_threads=4):
        from ai_edge_litert.interpreter import Interpreter, load_delegate

        delegates = []
        if qnn_dir is not None:
            qnn_dir = Path(qnn_dir).resolve()
            delegates.append(load_delegate(str(qnn_dir / "libQnnTFLiteDelegate.so"), {
                "backend_type": "htp",
                "library_path": str(qnn_dir / "libQnnHtp.so"),
                "skel_library_dir": str(qnn_dir),
                "htp_performance_mode": "2",  # burst
                "htp_precision": "0",  # quantized
            }))
        self.interpreter = Interpreter(str(model_path), experimental_delegates=delegates, num_threads=num_threads)
        self.interpreter.allocate_tensors()
        self.input = self.interpreter.get_input_details()[0]
        self.output = self.interpreter.get_output_details()[0]
        self.size = int(self.input["shape"][1])
        self.tiles = 0
        self.seconds = 0.0

    def encode_tiles(self, tiles, batch_size=None):
        """Embed uint8 RGB tiles one at a time: the graph has batch size 1."""
        scale, zero_point = self.output["quantization"]
        out = np.empty((len(tiles), self.output["shape"][-1]), dtype=np.float32)
        start = time.perf_counter()
        for i, tile in enumerate(tiles):
            pixels = (tile.astype(np.int16) - 128).astype(np.int8)
            self.interpreter.set_tensor(self.input["index"], pixels[None])
            self.interpreter.invoke()
            out[i] = self.interpreter.get_tensor(self.output["index"])[0]
        self.seconds += time.perf_counter() - start
        self.tiles += len(tiles)
        out = scale * (out - zero_point)
        return out / np.linalg.norm(out, axis=1, keepdims=True)


def text_vectors(encoder, prompt, backgrounds=BACKGROUNDS):
    """The text vector t of `prompt`, averaged over TEMPLATES, and a
    background vector b_j for each of `backgrounds`. With no `prompt` (an
    image prompt), t is None."""
    t = None
    if prompt:
        t = encoder.encode_text([template.format(prompt) for template in TEMPLATES]).mean(0)
        t /= np.linalg.norm(t)
    b = encoder.encode_text([TEMPLATES[0].format(bg) for bg in backgrounds])
    return t, b


def image_vector(image_encoder, rgb):
    """The prompt vector t of the reference image `rgb` (uint8 RGB), embedded
    whole, squeezed to a square, by the encoder that embeds the tiles.

    Image-to-image similarities run well above the image-to-text ones of the
    backgrounds, so s is above 0 for most tiles: the adaptive threshold, not
    the 0 floor, decides what is sent."""
    tile = cv2.resize(rgb, (image_encoder.size, image_encoder.size), interpolation=cv2.INTER_AREA)
    t = image_encoder.encode_tiles([tile])[0].astype(np.float64)
    return t / np.linalg.norm(t)

class OnlineLinearSVM:
    def __init__(self, positive, negatives, positive_weight=8., negative_weight=.25, *, prompt_weight=8.):
        self.w=np.zeros_like(positive,dtype=float); self.bias=0.; self.n=self.feedback=0; self.p,self.q=positive_weight,negative_weight
        self._fit(positive, 1, prompt_weight)
        for x in negatives: self._fit(x,-1,1.)
    def _fit(self,x,y,weight):
        x=np.asarray(x,dtype=float); x=x/np.linalg.norm(x); eta=.15/np.sqrt(1+self.n); self.w*=1-.01*eta
        if y*(self.w@x+self.bias)<1: self.w+=eta*weight*y*x; self.bias+=eta*weight*y
        self.n+=1
    def learn(self,x,match): self._fit(x,1 if match else -1,self.p if match else self.q); self.feedback+=1
    def margin(self,x): return np.asarray(x)@self.w+self.bias


class RefitLinearSVM:
    """A linear SVM refit from scratch on every stored verifier answer, so a late answer counts as much as an
    early one (OnlineLinearSVM takes one shrinking step per answer). The answers' classes are balanced (each
    holds half their total weight, times positive_weight or negative_weight); the prompt is an anchor positive
    worth prompt_weight answers and each background an anchor negative worth one. Refits run in a background
    thread, newest answers coalesced, so learn() never blocks the caller; margin() uses the latest fit.
    Same interface as OnlineLinearSVM (learn, margin, feedback)."""

    LAMBDA = 1e-3
    PASSES = 300

    def __init__(self, positive, negatives, positive_weight=1., negative_weight=1., *, prompt_weight=2.):
        self.p, self.q, self.prompt_weight = positive_weight, negative_weight, prompt_weight
        t = np.asarray(positive, dtype=np.float64)
        self.t = t / np.linalg.norm(t)
        b = np.asarray(negatives, dtype=np.float64).reshape(-1, len(t))
        self.b = b / np.linalg.norm(b, axis=1, keepdims=True)
        self.X, self.y = [], []
        self.feedback = 0
        self.refits = 0
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._thread = None
        self.w, self.bias = self._fit([], [])

    def _fit(self, X, y):
        n = len(y)
        A = np.vstack([self.t[None], self.b] + ([np.asarray(X)] if n else []))
        Y = np.concatenate([[1.0], -np.ones(len(self.b)), np.asarray(y, dtype=np.float64)])
        ny = max(1, sum(1 for v in y if v > 0))
        nn = max(1, sum(1 for v in y if v < 0))
        wa = [n / (2 * ny) * self.p if v > 0 else n / (2 * nn) * self.q for v in y]
        cw = np.concatenate([[self.prompt_weight], np.ones(len(self.b)), np.asarray(wa, dtype=np.float64)])
        total = cw.sum()
        w = np.zeros(A.shape[1])
        bias = 0.0
        for k in range(1, self.PASSES + 1):
            m = Y * (A @ w + bias) < 1
            g = self.LAMBDA * w - (cw[m] * Y[m]) @ A[m] / total
            gb = -(cw[m] * Y[m]).sum() / total
            eta = 1.0 / (self.LAMBDA * k + 10)
            w = w - eta * g
            bias -= eta * gb
        return w, bias

    def _run(self):
        import logging
        log = logging.getLogger("clic.clip")
        while True:
            self._wake.wait()
            self._wake.clear()
            with self._lock:
                X, y = list(self.X), list(self.y)
            started = time.perf_counter()
            w, bias = self._fit(X, y)
            self.w, self.bias = w, bias
            self.refits += 1
            ms = (time.perf_counter() - started) * 1000
            log.info("SVM refit %d on %d answers (%d yes, %d no) in %.1f ms", self.refits, len(y),
                     sum(1 for v in y if v > 0), sum(1 for v in y if v < 0), ms)

    def learn(self, x, match):
        x = np.asarray(x, dtype=np.float64)
        with self._lock:
            self.X.append(x / np.linalg.norm(x))
            self.y.append(1.0 if match else -1.0)
        self.feedback += 1
        if self._thread is None:
            self._thread = threading.Thread(target=self._run, name="svm-refit", daemon=True)
            self._thread.start()
        self._wake.set()

    def margin(self, x):
        w, bias = self.w, self.bias
        return np.asarray(x) @ w + bias


def tile_boxes(width, height, tile, stride):
    """Overlapping square tiles (x0, y0, x1, y1), with an edge-aligned last row
    and column. A tile larger than the frame shrinks to fit it."""
    tile = min(tile, width, height)

    def starts(extent):
        positions = list(range(0, extent - tile + 1, stride))
        if positions[-1] != extent - tile:
            positions.append(extent - tile)
        return positions

    return [(x, y, x + tile, y + tile) for y in starts(height) for x in starts(width)]


def cut_tiles(rgb, boxes, size):
    """The tiles `boxes` of the RGB frame `rgb`, each resized to the encoder's
    `size` x `size`."""
    return [cv2.resize(rgb[y0:y1, x0:x1], (size, size), interpolation=cv2.INTER_AREA) for x0, y0, x1, y1 in boxes]


# How many answered tiles' features a background keeps, newest last
MAX_FEATURES = 8

# What Selector.learn did with an answer
ADDED_GOOD = "good"
CONFIRMED_GOOD = "confirmed good"
DROPPED_GOOD = "dropped good"
ADDED_BACKGROUND = "background"
CONFIRMED = "confirmed"
KNOWN = "known"


class Selector:
    """The send decision. `t` and `b` are the prompt and background vectors; `k` is the send budget the
    adaptive threshold tracks, `ema` how slowly it moves, `margin` how far above it a tile must be in std(s),
    and at most `max_send` tiles of a frame are picked.

    With `learn`, it also learns from the verifier's yes or no about each tile it sent: one pool of learned
    embeddings, each with a signed evidence score E (not separate good/background lists or confirmation
    counts). A yes adds 1 to the entry nearest the tile within `similarity` (or starts a new one at 1); a no
    subtracts 1 the same way. An entry above `good_confirmations` forces tiles like it ahead of the frame's
    other tiles and of the queue (must_send), but only if they pass the relevance test on s, as every tile
    must: in aerial video plain foliage is ~0.9 to a tile that held the target, so forcing without that test
    would send empty tiles frame after frame. One below -good_confirmations vetoes tiles like it the same
    way, symmetrically, unless veto_jump's escape lets a higher-scoring one through (below).

    The very same nearest-entry lookup happens again when a forced or escaped tile's own answer comes back,
    so that answer's +-1 lands on the entry that sent it, not just on the tile's own match: a confirmed entry
    that keeps forcing wrong sends loses the evidence that earned its trust, and can fall all the way back
    past -good_confirmations and start vetoing itself. There is no separate confirmation count holding it in
    place once it stops earning that trust.

    `veto_jump`: a tile matching a vetoing entry is kept anyway if its own s beats the highest s recorded
    among the no's that pushed that entry negative -- something new may be at a place answered no before (a
    person walking into a spot said no to while empty). The entry's s bar only rises on a no, the same as E.

    The same caller can hand learn each answered tile's `features` and score, select and passes an
    `unveto(i, features)`: a tile that a vetoing entry would veto is kept if unveto says it is not visually
    that entry's own tile (`features`). CLIP can't tell a tile with a small target from one without (~0.9
    either way in aerial video), so a vetoing entry of empty water vetoed the swimmer; ORB keypoints only
    match the same patch seen again. select asks only about tiles that pass the relevance test.

    At most `max_learned` entries are kept: full, the one least recently matched (not just least recently
    added) is dropped first, so one real objects keep matching stays regardless of age."""

    def __init__(self, t, b, *, k=2, ema=0.9, margin=0.25, max_send=1, learn=False, similarity=0.85,
                 max_learned=32, good_confirmations=2, veto_jump=False):
        self.t, self.b = t, b
        self.k, self.ema, self.margin, self.max_send = k, ema, margin, max_send
        self.learning, self.similarity, self.max_learned = learn, similarity, max_learned
        self.good_confirmations = good_confirmations
        # A tile matching a vetoing entry is kept anyway if its own s beats the highest s recorded among the
        # no's that pushed that entry negative -- score_jump's idea, in CLIP's s-space, for this veto specifically
        self.veto_jump = veto_jump
        self.thr = None
        self.entries = []  # unit embeddings
        self.E = []  # signed evidence: +1 a yes, -1 a no, of the nearest entry within `similarity` (or a new one)
        self.entry_s = []  # the highest s among the no's that pushed each entry negative (veto_jump)
        self.entry_features = []  # the features (learn's) kept with each entry, for score's unveto
        self._touched = []  # LRU: each entry's last-matched tick
        self._clock = 0

    @property
    def good(self):
        """Every entry with any net yes: candidates and forcing."""
        return [x for x, e in zip(self.entries, self.E) if e > 0]

    @property
    def confirmed_good(self):
        """The entries that force tiles like them to be sent."""
        return [x for x, e in zip(self.entries, self.E) if e >= self.good_confirmations]

    @property
    def backgrounds(self):
        """Every vetoing entry."""
        return [x for x, e in zip(self.entries, self.E) if e <= -self.good_confirmations]

    @property
    def vetoing(self):
        """How many entries veto tiles like them."""
        return sum(1 for e in self.E if e <= -self.good_confirmations)

    def _nearest(self, x):
        """The index of the entry nearest `x` and their cosine similarity, or (None, -inf) with none learned."""
        if not self.entries:
            return None, -np.inf
        sims = np.asarray(self.entries) @ x
        j = int(sims.argmax())
        return j, float(sims[j])

    def _touch(self, j):
        self._clock += 1
        self._touched[j] = self._clock

    def _add(self, x, e, s, features):
        if len(self.entries) >= self.max_learned:
            lru = int(np.argmin(self._touched))
            del self.entries[lru], self.E[lru], self.entry_s[lru], self.entry_features[lru], self._touched[lru]
        self.entries.append(x)
        self.E.append(e)
        self.entry_s.append(np.inf if s is None else s)
        self.entry_features.append([] if features is None else [features])
        self._clock += 1
        self._touched.append(self._clock)

    def score(self, v, unveto=None):
        """For each embedding in `v`: its relevance s, and its verdict, +1 if it matches a forcing entry
        (sent first, if s passes), -1 if it matches a vetoing one and must not be sent, 0 if s alone decides.
        With `unveto` (see the class), a -1 it lifts is 0. Every matched entry, whichever way the verdict
        goes, is touched for the LRU."""
        v = np.atleast_2d(v)
        s = v @ self.t - (v @ self.b.T).max(axis=1)
        verdict = np.zeros(len(v), dtype=int)
        if not self.learning or not self.entries:
            return s, verdict
        E = np.asarray(self.E, dtype=np.float64)
        sims = v @ np.asarray(self.entries).T
        idx = sims.argmax(axis=1)
        sim = sims[np.arange(len(v)), idx]
        matched = sim >= self.similarity
        matched_E = E[idx]
        veto = matched & (matched_E <= -self.good_confirmations)
        if self.veto_jump:
            thr = np.asarray(self.entry_s)[idx]
            veto = veto & ~(s > thr)
        force = matched & (matched_E >= self.good_confirmations)
        verdict[veto] = -1
        verdict[force] = 1
        if unveto is not None:
            for i in np.flatnonzero(verdict == -1):
                if self.lifted(v[i], i, unveto):
                    verdict[i] = 0
        for i in np.flatnonzero(matched):
            self._touch(int(idx[i]))
        return s, verdict

    def lifted(self, x, i, unveto):
        """Whether `unveto` lifts the veto on the tile `i`, embedding `x`: it is asked with the features of
        the vetoing entry nearest it."""
        j, near = self._nearest(x)
        if j is None or near < self.similarity:
            return False
        return bool(unveto(i, self.entry_features[j]))

    def relevance(self, v):
        """s for each embedding in `v`."""
        return self.score(v)[0]

    def passes(self, v, unveto=None):
        """For the queued tile with embedding `v`: whether it is still worth
        sending (s > 0, and its verdict is not -1), its s, and whether it goes
        first (its verdict is +1). `unveto` as in score."""
        s, verdict = self.score(v, unveto)
        return bool(verdict[0] != -1 and s[0] > 0), float(s[0]), bool(verdict[0] == 1)

    def select(self, v, unveto=None, *, extra_relevant=None, veto=None):
        """The indices of the tiles of one frame, with embeddings `v`, to send,
        best first; and the relevance s of every tile. `unveto` as in score,
        asked only about the relevant tiles vetoed."""
        s, verdict = self.score(v)
        k = min(self.k, len(s))
        kth = float(np.partition(s, -k)[-k])
        self.thr = kth if self.thr is None else self.ema * self.thr + (1 - self.ema) * kth
        relevant = s > max(0.0, self.thr + self.margin * s.std())
        if extra_relevant is not None:
            relevant |= extra_relevant
        if unveto is not None:
            for i in np.flatnonzero(relevant & (verdict == -1)):
                if self.lifted(v[i], i, unveto):
                    verdict[i] = 0
        # Relevant first: learning can drop a relevant tile or put it first,
        # never send one that isn't
        send = relevant & (verdict != -1)
        indices = np.flatnonzero(send)
        order = indices[np.lexsort((-s[indices], -verdict[indices]))]
        if veto is None:
            return order[: self.max_send], s
        # `veto(i)` is asked best first, only until max_send tiles are kept: a vetoed tile gives its slot
        # to the next relevant one
        kept = []
        for i in order:
            if len(kept) >= self.max_send:
                break
            if not veto(int(i)):
                kept.append(i)
        return np.asarray(kept, dtype=order.dtype), s

    def learn(self, x, match, counted=True, features=None, s=None):
        """Learns the verifier's answer `match` about the tile with embedding `x`: +1 to the entry nearest it
        within `similarity` if it's a yes, -1 if a no, or a new entry at +-1 if none is near enough. With
        `counted` off (the answer copied from a look-alike tile, not the verifier's own), only a brand new
        entry is added: it never moves an entry already learned, so one answer never confirms or drops
        anything by itself. `features` (any value; None for none) are kept with the matched or new entry, for
        score's unveto. `s` (the tile's own CLIP relevance) is kept as the highest seen among a no's to this
        entry, for score's veto_jump; an entry learned without it never lets veto_jump lift its veto.
        Returns ADDED_GOOD or ADDED_BACKGROUND if a new entry was added; CONFIRMED_GOOD if a yes took an entry
        above good_confirmations; CONFIRMED if a no took one below 0; DROPPED_GOOD if a no took a forcing
        entry back to or below good_confirmations; KNOWN if nothing crossed a threshold."""
        if not self.learning:
            return KNOWN
        x = np.asarray(x, dtype=np.float64)
        x = x / np.linalg.norm(x)
        delta = 1.0 if match else -1.0
        j, near = self._nearest(x)
        is_match = j is not None and near >= self.similarity
        if is_match:
            if not counted:
                return KNOWN
            before = self.E[j]
            after = max(-self.good_confirmations, min(self.good_confirmations, before + delta))
            self.E[j] = after
            self._touch(j)
            if features is not None:
                self.entry_features[j] = [*self.entry_features[j], features][-MAX_FEATURES:]
            if match:
                return CONFIRMED_GOOD if after >= self.good_confirmations > before else KNOWN
            if s is not None:  # entry_s only tracks no's -- the bar veto_jump's escape has to beat
                self.entry_s[j] = max(self.entry_s[j], s)
            if after <= -self.good_confirmations < before:
                return CONFIRMED
            if before >= self.good_confirmations > after:
                return DROPPED_GOOD
            return KNOWN
        e = max(-self.good_confirmations, min(self.good_confirmations, delta))
        self._add(x, e, s if not match else None, features)
        if match:
            return CONFIRMED_GOOD if e >= self.good_confirmations else ADDED_GOOD
        return CONFIRMED if e <= -self.good_confirmations else ADDED_BACKGROUND
