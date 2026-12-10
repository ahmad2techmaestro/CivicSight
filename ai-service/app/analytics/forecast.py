"""Per-asset health trend extrapolation. Plain linear regression on recorded inspection scores — a statistical projection,
NOT a learned model and NOT a verified future observation. Prediction intervals use the standard OLS formula; with few points
they are (correctly) very wide."""
from __future__ import annotations
import numpy as np
from scipy import stats
from .common import DAY, clip01, insufficient, iso, parse_t

MIN_POINTS, MIN_SPAN_DAYS = 3, 14.0

def confidence(n: int, span: float, r2: float) -> dict:
    if n >= 8 and span >= 180 and r2 >= 0.5:
        lvl = "medium"          # never "high": inspection scores are sparse, subjective, and repairs reset them
    elif n >= 5 and span >= 60:
        lvl = "low"
    else:
        lvl = "very_low"
    return {"level": lvl, "basis": f"{n} inspections over {span:.0f} days, R²={r2:.2f}. Linear extrapolation; assumes no repair or change in conditions."}

def forecast_asset(points: list[dict], horizons: list[int], threshold: float, reset_at: str | None, now: float) -> dict:
    pts = sorted(((parse_t(p["t"]), float(p["score"])) for p in points), key=lambda x: x[0])
    used_reset = False
    if reset_at:
        r = parse_t(reset_at)
        after = [p for p in pts if p[0] >= r]
        if len(after) != len(pts):
            used_reset = True
        pts = after   # a completed repair breaks the earlier trend; only observations since then are comparable
    n = len(pts)
    if n < MIN_POINTS:
        return insufficient(f"Need at least {MIN_POINTS} inspections{' since the last completed maintenance' if used_reset else ''}; have {n}.", n_points=n, used_reset=used_reset)
    x = np.array([(t - pts[0][0]) / DAY for t, _ in pts]); y = np.array([s for _, s in pts])
    span = float(x[-1] - x[0])
    if span < MIN_SPAN_DAYS:
        return insufficient(f"Inspections span only {span:.0f} days (need ≥ {MIN_SPAN_DAYS:.0f}).", n_points=n, used_reset=used_reset)
    res = stats.linregress(x, y)
    slope, icpt = float(res.slope), float(res.intercept)
    yhat = icpt + slope * x
    dof = n - 2
    s = float(np.sqrt(np.sum((y - yhat) ** 2) / dof)) if dof > 0 else 0.0
    sxx = float(np.sum((x - x.mean()) ** 2)); tcrit = float(stats.t.ppf(0.9, dof))   # two-sided 80% interval
    now_x = (now - pts[0][0]) / DAY
    out = []
    for h in horizons:
        x0 = now_x + h
        se = s * np.sqrt(1 + 1 / n + (x0 - x.mean()) ** 2 / sxx)
        v = icpt + slope * x0
        out.append({"horizon_days": h, "target_date": iso(now + h * DAY), "predicted_score": round(clip01(v), 1), "interval_80": [round(clip01(v - tcrit * se), 1), round(clip01(v + tcrit * se), 1)]})
    r2 = float(res.rvalue ** 2) if np.isfinite(res.rvalue) else 0.0       # constant series: correlation undefined
    pval = float(res.pvalue) if np.isfinite(res.pvalue) else 1.0
    now_fit = icpt + slope * now_x
    thr = {"threshold": threshold, "status": "not_determinable", "reason": "Trend is not significantly downward."}
    se_slope = float(res.stderr) if res.stderr is not None and np.isfinite(res.stderr) else 0.0
    t_slope = float(stats.t.ppf(0.9, dof))
    if now_fit <= threshold:
        thr = {"threshold": threshold, "status": "already_below", "reason": f"Fitted score now ({now_fit:.0f}) is at or below the threshold."}
    elif slope + t_slope * se_slope < 0:
        fast, slow = -(slope + t_slope * se_slope), -(slope - t_slope * se_slope)   # slope steepness bounds
        d = (now_fit - threshold)
        thr = {"threshold": threshold, "status": "projected", "days_estimate": round(d / -slope), "days_range_80": [round(d / slow) if slow > 0 else None, round(d / fast)]}
    return {"status": "ok", "method": "linear_regression_on_inspection_scores", "n_points": n, "span_days": round(span), "used_reset": used_reset,
            "slope_per_30d": round(slope * 30, 2), "slope_p_value": round(pval, 4), "last_observed": {"score": float(y[-1]), "at": iso(pts[-1][0])},
            "forecasts": out, "threshold_crossing": thr, "confidence": confidence(n, span, r2),
            "caveat": "Projection from recorded inspections, not an observation. Repairs, inspector differences and sparse sampling can invalidate it."}
