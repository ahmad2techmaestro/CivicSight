"""Geographic risk index: recency-weighted density of recorded incidents on a grid, with a time-split backtest against a naive baseline."""
from __future__ import annotations
import math
import numpy as np
from .common import DAY, insufficient, iso, parse_t

SEV_W = {"low": 1.0, "medium": 2.0, "high": 3.0, "critical": 4.0}
HALF_LIFE_DAYS = 60.0

def _cells(lat: np.ndarray, lng: np.ndarray, size_km: float):
    dlat = size_km / 111.0
    dlng = size_km / (111.0 * max(0.2, math.cos(math.radians(float(np.mean(lat))))))
    return np.floor(lat / dlat).astype(int), np.floor(lng / dlng).astype(int), dlat, dlng

def _scores(ci, cj, t, w, at, decayed: bool):
    d: dict[tuple[int, int], float] = {}
    for a, b, tt, ww in zip(ci, cj, t, w):
        f = 0.5 ** ((at - tt) / DAY / HALF_LIFE_DAYS) if decayed else 1.0
        d[(int(a), int(b))] = d.get((int(a), int(b)), 0.0) + ww * f
    return d

def risk(events: list[dict], cell_km: float, now: float, backtest_days: int = 30) -> dict:
    ev = [e for e in events if parse_t(e["t"]) <= now]
    if len(ev) < 30:
        return insufficient(f"Need at least 30 recorded incidents with locations; have {len(ev)}.", n_events=len(ev))
    t = np.array([parse_t(e["t"]) for e in ev]); lat = np.array([e["lat"] for e in ev]); lng = np.array([e["lng"] for e in ev]); w = np.array([SEV_W.get(e.get("severity"), 1.0) for e in ev])
    ci, cj, dlat, dlng = _cells(lat, lng, cell_km)
    sc = _scores(ci, cj, t, w, now, True)
    mx = max(sc.values()) or 1.0
    top = sorted(sc.items(), key=lambda kv: -kv[1])[:30]
    cells = []
    for (i, j), v in top:
        m = (ci == i) & (cj == j)
        cells.append({"risk_index": round(v / mx, 3), "incident_count": int(m.sum()), "last_incident": iso(float(t[m].max())),
                      "bbox": [round(j * dlng, 5), round(i * dlat, 5), round((j + 1) * dlng, 5), round((i + 1) * dlat, 5)], "center": [round((j + .5) * dlng, 5), round((i + .5) * dlat, 5)]})
    # Backtest: hide the last N days, score cells from earlier events, see where the hidden events actually fell.
    cut = now - backtest_days * DAY
    train, test = t < cut, t >= cut
    bt: dict = {"status": "insufficient_data", "reason": "Not enough history before/after the split to backtest."}
    if train.sum() >= 20 and test.sum() >= 5 and (cut - t.min()) / DAY >= 60:
        s_tr = _scores(ci[train], cj[train], t[train], w[train], cut, True)
        s_nv = _scores(ci[train], cj[train], t[train], w[train], cut, False)
        occupied = len(set(zip(ci.tolist(), cj.tolist())))
        k = max(1, math.ceil(0.1 * len(s_tr)))
        def hit(sd):
            topk = {c for c, _ in sorted(sd.items(), key=lambda kv: -kv[1])[:k]}
            return float(np.mean([(int(a), int(b)) in topk for a, b in zip(ci[test], cj[test])]))
        grid_cells = max(occupied, 1)
        bt = {"status": "ok", "test_incidents": int(test.sum()), "top_cells": k, "hit_rate_recency_weighted": round(hit(s_tr), 3), "hit_rate_all_time_count": round(hit(s_nv), 3),
              "share_of_occupied_cells": round(k / grid_cells, 3),
              "reading": "Share of the hidden recent incidents that fell inside the k highest-risk cells. Compare with the share of occupied cells those k cells make up: a hit rate above that share means the index beats picking cells at random."}
    return {"status": "ok", "method": "recency_weighted_incident_density", "cell_km": cell_km, "half_life_days": HALF_LIFE_DAYS, "severity_weights": SEV_W, "n_events": len(ev), "cells": cells, "backtest": bt,
            "caveat": "A relative index of where recorded incidents have concentrated recently; not a probability. Reflects reporting patterns as much as true risk."}
