"""Approximate frame-to-frame matching for video. Frames are sampled seconds apart, so this is greedy IoU matching per label, not
a real multi-object tracker: a moving camera or fast traffic will break identities and over-count unique objects. Use the totals
as an upper-bound hint. Stationary defects seen in a static camera are matched far more reliably."""
from .schemas import Detection


def _iou(a: list[float], b: list[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0])); iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def assign_ids(frames: list[list[Detection]], min_iou: float = 0.3) -> dict[str, int]:
    """Mutates detections (track_id). Returns unique track count per label."""
    prev: list[Detection] = []
    nxt = 1
    seen: dict[int, str] = {}
    for dets in frames:
        free = list(prev)
        for d in sorted(dets, key=lambda x: -x.confidence):
            best, best_i = None, min_iou
            for p in free:
                if p.label == d.label and p.track_id is not None:
                    v = _iou(p.bbox_norm, d.bbox_norm)
                    if v >= best_i:
                        best, best_i = p, v
            if best is not None:
                d.track_id = best.track_id; free.remove(best)
            else:
                d.track_id = nxt; nxt += 1
            seen[d.track_id] = d.label
        prev = dets
    out: dict[str, int] = {}
    for lab in seen.values():
        out[lab] = out.get(lab, 0) + 1
    return out
