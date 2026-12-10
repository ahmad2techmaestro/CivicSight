import time
from typing import Optional

import numpy as np

from . import severity as sev
from . import traffic as tr
from .detector import Detector
from .schemas import Detection


def run_frame(det: Detector, bgr: np.ndarray, min_conf: float, mm_per_pixel: Optional[float] = None) -> tuple[list[Detection], dict[str, int]]:
    h, w = bgr.shape[:2]
    out: list[Detection] = []
    skipped: dict[str, int] = {}
    for r in det.detect(bgr):
        if r.confidence < min_conf:
            continue
        label = det.mapper.to_taxonomy(r.source_label)
        if label is None:
            skipped[r.source_label] = skipped.get(r.source_label, 0) + 1
            continue
        from .taxonomy import TAXONOMY
        cat = TAXONOMY[label]
        x1, y1, x2, y2 = (max(0.0, r.bbox[0]), max(0.0, r.bbox[1]), min(float(w), r.bbox[2]), min(float(h), r.bbox[3]))
        if x2 <= x1 or y2 <= y1:
            continue
        ratio = ((x2 - x1) * (y2 - y1)) / float(w * h)
        s, basis = sev.assess(cat, ratio, r.confidence)
        out.append(Detection(label=label, source_label=r.source_label, category=cat, confidence=round(r.confidence, 4),
                             bbox=[round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)],
                             bbox_norm=[round(x1 / w, 5), round(y1 / h, 5), round(x2 / w, 5), round(y2 / h, 5)],
                             area_ratio=round(ratio, 5), severity=s, severity_basis=basis, damage_grade=sev.damage_grade(cat, s),
                             polygon_norm=[[round(px, 4), round(py, 4)] for px, py in r.polygon] if r.polygon else None,
                             measure=None if cat == "traffic" else measure(x2 - x1, y2 - y1, mm_per_pixel)))
    return out, skipped


def measure(w_px: float, h_px: float, mm_per_pixel: Optional[float]) -> dict:
    """Bounding-box size. Millimetres appear only when the caller supplied a pixel scale; a box is an upper bound on a crack's
    true length and says nothing about depth or opening width."""
    m = {"width_px": round(w_px, 1), "height_px": round(h_px, 1), "basis": "bounding box in pixels"}
    if mm_per_pixel:
        m.update(width_mm=round(w_px * mm_per_pixel, 1), height_mm=round(h_px * mm_per_pixel, 1),
                 basis="bounding box x caller-supplied mm_per_pixel; valid only for a flat surface facing the camera at that scale")
    return m


def timed(fn, *a):
    t = time.perf_counter()
    r = fn(*a)
    return r, (time.perf_counter() - t) * 1000.0


def traffic_for(dets: list[Detection]) -> Optional[dict]:
    return tr.summarize(dets) if any(d.category == "traffic" for d in dets) else None
