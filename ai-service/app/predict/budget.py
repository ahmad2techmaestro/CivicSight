"""Maintenance budget forecast by Monte Carlo over per-asset need probabilities and per-category unit costs.

Inputs are explicit: a probability that maintenance is needed (from the risk model, prototype unless stated) and a unit cost whose
origin is stated (recorded completed-task costs, or an operator-entered assumption). Assets with no cost basis are EXCLUDED and
counted, never given an invented price.
"""
from __future__ import annotations
import numpy as np

def horizon_prob(p90: float, horizon_days: int) -> float:
    """Convert the 90-day need probability to another horizon assuming a constant hazard. This is an assumption, stated in the output."""
    return float(1 - (1 - min(max(p90, 0.0), 0.999)) ** (horizon_days / 90.0))

def forecast(items: list[dict], costs: dict, horizon_days: int, n_sims: int = 4000, seed: int = 11) -> dict:
    g = np.random.default_rng(seed); used, no_cost, no_prob = [], {}, 0
    for it in items:
        if it.get("p90") is None: no_prob += 1; continue
        c = costs.get(it["category"])
        if not c or not c.get("median"): no_cost[it["category"]] = no_cost.get(it["category"], 0) + 1; continue
        used.append((it, c))
    committed = float(sum(it.get("committed_cost") or 0 for it in items))
    if not used:
        return {"status": "insufficient_data", "reason": "No asset has both a risk probability and a unit cost for its category.", "excluded_no_cost": no_cost, "excluded_no_probability": no_prob, "committed": committed}
    p = np.array([horizon_prob(it["p90"], horizon_days) for it, _ in used])
    mu = np.array([np.log(c["median"]) for _, c in used])
    sg = np.array([np.log(c["p75"] / c["p25"]) / 1.349 if c.get("p25") and c.get("p75") and c["p75"] > c["p25"] else 0.5 for _, c in used])
    need = g.random((n_sims, len(used))) < p; cost = np.exp(mu + sg * g.standard_normal((n_sims, len(used))))
    tot = (need * cost).sum(axis=1)
    by = {}
    for (it, c) in used: by.setdefault(it["category"], {"assets": 0, "expected": 0.0})["assets"] += 1
    for (it, c), pp, sd in zip(used, p, sg):
        by[it["category"]]["expected"] += float(pp * c["median"] * np.exp(0.5 * sd * sd))
    q = np.quantile(tot, [0.1, 0.5, 0.9])
    return {"status": "ok", "horizon_days": horizon_days, "expected": round(float(tot.mean()), 2), "p10": round(float(q[0]), 2), "p50": round(float(q[1]), 2), "p90": round(float(q[2]), 2),
            "assets_included": len(used), "excluded_no_cost": no_cost, "excluded_no_probability": no_prob, "committed": round(committed, 2),
            "by_category": {k: {"assets": v["assets"], "expected": round(v["expected"], 2)} for k, v in by.items()},
            "expected_assets_needing_maintenance": round(float(p.sum()), 1), "simulations": n_sims,
            "assumptions": ["Maintenance need is independent between assets (no shared-cause correlation), so the range is narrower than reality is likely to be.",
                            "Need probabilities for other horizons assume a constant hazard from the 90-day probability.",
                            "Unit costs are per-category medians; the spread is taken from recorded costs when available, otherwise assumed (log-sd 0.5).",
                            "Committed cost is the estimated cost of tasks already scheduled and is reported separately, not added to the forecast."]}
