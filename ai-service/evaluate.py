"""Evaluate the configured detector on a labelled dataset (YOLO txt format) and write a report.

    python evaluate.py --images data/val/images --labels data/val/labels --names data/names.txt --out eval_report.json

names.txt: one CivicSight-or-source class name per line, index = YOLO class id. Point CS_MODEL_EVAL_REPORT at the output so the
service can show the numbers next to the model. Metrics are precision/recall/F1 at a fixed IoU with greedy one-to-one matching
within each class; the report states the dataset and image count so the numbers cannot be quoted without their context."""
import argparse
import json
import os
import sys

import cv2

from app.config import Settings
from app.detector import create_detector


def iou(a, b) -> float:
    ix1, iy1, ix2, iy2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def match_image(preds, truths, thr):
    """preds/truths: lists of (label, bbox) (+confidence ignored). Returns (tp, fp, fn). Highest-IoU greedy, one-to-one, same label."""
    used, tp = set(), 0
    for p_label, p_box in preds:
        best, best_i = 0.0, -1
        for i, (t_label, t_box) in enumerate(truths):
            if i in used or t_label != p_label:
                continue
            v = iou(p_box, t_box)
            if v > best:
                best, best_i = v, i
        if best >= thr:
            used.add(best_i)
            tp += 1
    return tp, len(preds) - tp, len(truths) - tp


def prf(tp, fp, fn):
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return p, r, (2 * p * r / (p + r) if p + r else 0.0)


def load_truth(path, names, w, h):
    out = []
    if not os.path.isfile(path):
        return out
    for line in open(path, encoding="utf-8"):
        parts = line.split()
        if len(parts) != 5:
            continue
        c, cx, cy, bw, bh = int(parts[0]), *map(float, parts[1:])
        out.append((names[c], ((cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h)))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", required=True); ap.add_argument("--labels", required=True); ap.add_argument("--names", required=True)
    ap.add_argument("--out", default="eval_report.json"); ap.add_argument("--iou", type=float, default=0.5); ap.add_argument("--dataset-name", default="")
    a = ap.parse_args()
    s = Settings.from_env()
    det = create_detector(s)
    r = det.readiness()
    if not r.ready:
        sys.exit(f"Detector not ready ({r.status}): {r.message}")
    names = [l.strip() for l in open(a.names, encoding="utf-8") if l.strip()]
    TP = FP = FN = n = 0
    for f in sorted(os.listdir(a.images)):
        img = cv2.imread(os.path.join(a.images, f))
        if img is None:
            continue
        h, w = img.shape[:2]
        truth = load_truth(os.path.join(a.labels, os.path.splitext(f)[0] + ".txt"), names, w, h)
        preds = []
        for d in det.detect(img):
            lab = det.mapper.to_taxonomy(d.source_label)
            if lab and d.confidence >= s.min_confidence:
                preds.append((lab, d.bbox))
        truth = [(det.mapper.to_taxonomy(l) or l, b) for l, b in truth]
        tp, fp, fn = match_image(preds, truth, a.iou)
        TP += tp; FP += fp; FN += fn; n += 1
    p, rc, f1 = prf(TP, FP, FN)
    rep = {"dataset": a.dataset_name or a.images, "images": n, "iou_threshold": a.iou, "min_confidence": s.min_confidence,
           "model_name": r.model_name, "model_version": r.model_version, "tp": TP, "fp": FP, "fn": FN,
           "precision": round(p, 4), "recall": round(rc, 4), "f1": round(f1, 4)}
    json.dump(rep, open(a.out, "w"), indent=2)
    print(json.dumps(rep, indent=2))


if __name__ == "__main__":
    main()
