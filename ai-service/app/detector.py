"""Replaceable detector backends with explicit readiness states (pattern adopted from the RoutIQ reference project).

There is deliberately NO fake/demo detector here. If no model is configured the service says so and refuses to
produce detections. Test doubles live in tests/ only."""
import hashlib
import json
import os
import threading
from dataclasses import dataclass
from typing import Optional, Protocol

import numpy as np

from .config import Settings
from .schemas import Readiness
from .taxonomy import ClassMapper


def _simplify(pts, max_points: int = 60):
    """Segmentation outline -> at most max_points (x, y) pairs in 0..1. Returns None when there is no usable polygon."""
    arr = [(float(p[0]), float(p[1])) for p in pts]
    if len(arr) < 3:
        return None
    step = max(1, len(arr) // max_points)
    return [(min(1.0, max(0.0, x)), min(1.0, max(0.0, y))) for x, y in arr[::step]]


class DetectorNotReady(RuntimeError):
    def __init__(self, readiness: Readiness):
        super().__init__(readiness.message)
        self.readiness = readiness


@dataclass
class RawDetection:
    source_label: str
    confidence: float
    bbox: tuple[float, float, float, float]  # x1,y1,x2,y2 px
    polygon: Optional[list[tuple[float, float]]] = None  # normalised outline from segmentation models


class Detector(Protocol):
    name: Optional[str]
    version: Optional[str]
    mapper: ClassMapper

    def readiness(self) -> Readiness: ...
    def detect(self, bgr: np.ndarray) -> list[RawDetection]: ...


def _eval_block(path: str) -> dict:
    if not path:
        return {"reported": False, "note": "No evaluation report supplied. Do not treat this model as production-ready."}
    try:
        with open(path, encoding="utf-8") as f:
            rep = json.load(f)
        return {"reported": True, "dataset": rep.get("dataset"), "images": rep.get("images"), "iou_threshold": rep.get("iou_threshold"),
                "precision": rep.get("precision"), "recall": rep.get("recall"), "f1": rep.get("f1"),
                "note": "Reported by evaluate.py on the stated dataset; re-validate on local imagery before operational use."}
    except Exception:
        return {"reported": False, "note": "Evaluation report is unreadable.", "error": "invalid_report"}


class DisabledDetector:
    name = None
    version = None
    mapper = ClassMapper()

    def readiness(self) -> Readiness:
        return Readiness(status="disabled", backend="disabled", ready=False,
                         message="No detection model is configured. Set CS_DETECTOR_BACKEND=ultralytics and CS_MODEL_WEIGHTS to a model you are licensed to use.")

    def detect(self, bgr):
        raise DetectorNotReady(self.readiness())


class UltralyticsDetector:
    """YOLO via ultralytics. Weights load lazily; any failure becomes a specific, reportable readiness status."""

    def __init__(self, s: Settings):
        self.s = s
        self.mapper = ClassMapper.from_file(s.class_map_path)
        self.name = os.path.basename(s.weights_path) if s.weights_path else None
        self.version: Optional[str] = None
        self._model = None
        self._status = "unloaded"
        self._error = ""
        self._labels: list[str] = []
        self._verified = False
        self._lock = threading.Lock()

    def _load(self):
        with self._lock:
            if self._model is not None or self._status not in ("unloaded",):
                return
            p = self.s.weights_path
            if not p:
                self._status, self._error = "missing_weights_path", "CS_MODEL_WEIGHTS is not set."
                return
            if not os.path.isfile(p):
                self._status, self._error = "weights_not_found", "The configured weights file does not exist on this host."
                return
            try:
                from ultralytics import YOLO  # type: ignore
            except ImportError:
                self._status, self._error = "dependency_missing", "ultralytics/torch are not installed (pip install -r requirements-ml.txt)."
                return
            try:
                with open(p, "rb") as f:
                    self.version = hashlib.sha256(f.read()).hexdigest()[:12]
                model = YOLO(p)
                names = model.names
                self._labels = [str(v) for v in (names.values() if isinstance(names, dict) else names)]
            except Exception as e:  # noqa: BLE001
                self._status, self._error = "model_load_failed", f"Model could not be loaded ({type(e).__name__})."
                return
            if not any(self.mapper.to_taxonomy(l) for l in self._labels):
                self._status, self._error = "incompatible_labels", "None of the model's labels map to the CivicSight taxonomy. Provide CS_CLASS_MAP."
                return
            self._model, self._status = model, "ready"

    def readiness(self) -> Readiness:
        self._load()
        ok = self._status == "ready"
        msgs = {"ready": "Model loaded with compatible labels. Real inference is confirmed by the first successful analysis.",
                "unloaded": "Not loaded."}
        return Readiness(status=self._status, backend="ultralytics", ready=ok, message=msgs.get(self._status, self._error),
                         model_name=self.name, model_version=self.version, labels=self._labels, inference_verified=self._verified,
                         evaluation=_eval_block(self.s.eval_report_path))

    def detect(self, bgr: np.ndarray) -> list[RawDetection]:
        r = self.readiness()
        if not r.ready:
            raise DetectorNotReady(r)
        # Predict at a low floor; the pipeline applies the requested threshold so users can lower it per request.
        res = self._model.predict(bgr, conf=0.05, verbose=False)[0]
        names = res.names
        out: list[RawDetection] = []
        masks = getattr(res, "masks", None)
        outlines = list(masks.xyn) if masks is not None and getattr(masks, "xyn", None) is not None else []
        for i, b in enumerate(res.boxes):
            x1, y1, x2, y2 = (float(v) for v in b.xyxy[0].tolist())
            poly = _simplify(outlines[i]) if i < len(outlines) else None
            out.append(RawDetection(str(names[int(b.cls[0])]), float(b.conf[0]), (x1, y1, x2, y2), poly))
        self._verified = True
        return out


def create_detector(s: Settings) -> Detector:
    if s.backend in ("", "disabled"):
        return DisabledDetector()
    if s.backend == "ultralytics":
        return UltralyticsDetector(s)
    if s.backend == "mock":
        raise ValueError("The mock backend is not available to the running service; it exists only inside tests.")
    raise ValueError(f"Unsupported detector backend: {s.backend}")
