"""Master-vs-current image comparison (e.g. a streetlight that was present in the master image). Pure image differencing, no model:
it reports WHERE two same-view images differ. It cannot say what changed or why. Lighting, weather, shadows, traffic and any camera
movement produce differences too, so a person must look at the regions."""
import cv2
import numpy as np

from .schemas import ChangeRegion, CompareResult


def compare(master: np.ndarray, current: np.ndarray, sensitivity: int = 40, min_area_ratio: float = 0.002) -> CompareResult:
    h, w = master.shape[:2]
    cur = cv2.resize(current, (w, h), interpolation=cv2.INTER_AREA)
    g1 = cv2.GaussianBlur(cv2.cvtColor(master, cv2.COLOR_BGR2GRAY), (7, 7), 0)
    g2 = cv2.GaussianBlur(cv2.cvtColor(cur, cv2.COLOR_BGR2GRAY), (7, 7), 0)
    diff = cv2.absdiff(g1, g2)
    _, mask = cv2.threshold(diff, sensitivity, 255, cv2.THRESH_BINARY)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    mask = cv2.dilate(mask, np.ones((5, 5), np.uint8))
    n, _lab, stats, _c = cv2.connectedComponentsWithStats(mask)
    regions = []
    for i in range(1, n):
        x, y, bw, bh, area = (int(v) for v in stats[i])
        if area / float(w * h) < min_area_ratio:
            continue
        regions.append(ChangeRegion(bbox_norm=[round(x / w, 4), round(y / h, 4), round((x + bw) / w, 4), round((y + bh) / h, 4)], area_ratio=round(bw * bh / float(w * h), 5)))
    regions.sort(key=lambda r: -r.area_ratio)
    ratio = round(float((mask > 0).sum()) / (w * h), 5)
    return CompareResult(width=w, height=h, changed_ratio=ratio, regions=regions[:30],
                         verdict="changes_found" if regions else "no_significant_change",
                         note="Pixel difference only. Assumes both photos were taken from the same position. Lighting, shadows, weather, traffic and camera movement also cause differences; a person must inspect each region.")
