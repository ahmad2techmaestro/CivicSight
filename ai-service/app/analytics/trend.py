"""Incident trend: weekly counts + Mann–Kendall-style test (Kendall tau of count vs week). Verdict only when significant."""
from __future__ import annotations
import numpy as np
from scipy import stats
from .common import DAY, insufficient, iso, parse_t

def incident_trend(events: list[dict], weeks: int, now: float) -> dict:
    ts = np.array([parse_t(e["t"]) for e in events if parse_t(e["t"]) <= now])
    start = now - weeks * 7 * DAY
    in_win = ts[ts >= start]
    if len(in_win) < 10:
        return insufficient(f"Only {len(in_win)} incidents in the last {weeks} weeks (need ≥ 10).", events_in_window=int(len(in_win)))
    first = float(in_win.min())
    if (now - first) / DAY < 8 * 7:
        return insufficient("Recorded incident history covers fewer than 8 weeks.", events_in_window=int(len(in_win)))
    idx = np.clip(((in_win - start) // (7 * DAY)).astype(int), 0, weeks - 1)
    counts = np.bincount(idx, minlength=weeks)
    # use only weeks after the first recorded incident, so the period before the system had data is not read as "zero incidents"
    first_wk = int(max(0, (first - start) // (7 * DAY)))
    c = counts[first_wk:]
    tau, p = stats.kendalltau(np.arange(len(c)), c)
    p = 1.0 if np.isnan(p) else float(p)
    slope = float(stats.linregress(np.arange(len(c)), c).slope) if len(c) > 2 else 0.0
    recent, prior = int(c[-4:].sum()), int(c[-8:-4].sum())
    if p < 0.05 and tau != 0:
        verdict = "increasing" if tau > 0 else "decreasing"
    else:
        verdict = "no_significant_trend"
    return {"status": "ok", "method": "kendall_tau_on_weekly_counts", "verdict": verdict, "tau": round(float(tau), 3) if not np.isnan(tau) else 0.0, "p_value": round(p, 4),
            "slope_incidents_per_week_per_week": round(slope, 3), "recent_4w": recent, "previous_4w": prior,
            "weekly": [{"week_start": iso(start + (first_wk + i) * 7 * DAY), "count": int(v)} for i, v in enumerate(c)], "events_in_window": int(len(in_win)),
            "caveat": "Counts reflect recorded incidents, which depend on reporting effort and inspection coverage as well as real conditions."}
