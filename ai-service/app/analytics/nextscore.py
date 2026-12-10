"""Trainable model: predict an asset's NEXT inspection score. Trained with group-wise cross-validation and only deployed if it beats
simple baselines by a margin; otherwise the run is recorded as rejected and the service keeps using the plain trend."""
from __future__ import annotations
import hashlib, json, os
import joblib
import numpy as np
from scipy import stats
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.model_selection import GroupKFold
from .common import DAY, insufficient, parse_t

MIN_PAIRS, MIN_ASSETS, MARGIN = 60, 15, 0.90   # deploy only if MAE <= 90% of the best baseline's MAE
FEATS = ["prev_score", "days_gap", "n_prior", "slope_prior_per_30d", "mean_prior", "category"]

def _slope(x, y):
    return float(stats.linregress(x, y).slope) * 30 if len(x) >= 3 and (x[-1] - x[0]) > 0 else 0.0

def build_pairs(assets: list[dict], cats: list[str]):
    X, y, g, base_last, base_trend, _ = build_pairs_t(assets, cats)
    return X, y, g, base_last, base_trend

def build_pairs_t(assets: list[dict], cats: list[str]):
    """Like build_pairs, plus the timestamp of each pair's target inspection (the score being predicted)."""
    X, y, g, base_last, base_trend, times = [], [], [], [], [], []
    for a in assets:
        pts = sorted(((parse_t(p["t"]), float(p["score"])) for p in a["points"]), key=lambda z: z[0])
        for k in range(1, len(pts)):
            prior = pts[:k]; xs = np.array([(t - prior[0][0]) / DAY for t, _ in prior]); ys = np.array([s for _, s in prior])
            gap = (pts[k][0] - pts[k - 1][0]) / DAY
            sl = _slope(xs, ys)
            X.append([ys[-1], gap, k, sl, float(ys.mean()), cats.index(a["category"]) if a["category"] in cats else -1])
            y.append(pts[k][1]); g.append(a["id"]); times.append(pts[k][0]); base_last.append(ys[-1]); base_trend.append(float(np.clip(ys[-1] + sl * gap / 30, 0, 100)))
    return np.array(X, float), np.array(y, float), np.array(g), np.array(base_last), np.array(base_trend), np.array(times, float)

def _version(X, y, params) -> str:
    return hashlib.sha256(json.dumps({"X": np.round(X, 4).tolist(), "y": np.round(y, 4).tolist(), "p": params}, sort_keys=True).encode()).hexdigest()[:12]

def train(assets: list[dict], models_dir: str) -> dict:
    cats = sorted({a["category"] for a in assets})
    X, y, g, b_last, b_trend = build_pairs(assets, cats)
    n_assets = len(set(g.tolist()))
    if len(y) < MIN_PAIRS or n_assets < MIN_ASSETS:
        return {**insufficient(f"Need ≥ {MIN_PAIRS} consecutive-inspection pairs from ≥ {MIN_ASSETS} assets; have {len(y)} pairs from {n_assets}."), "n_pairs": int(len(y)), "n_assets": n_assets}
    params = dict(n_estimators=150, max_depth=2, learning_rate=0.05, subsample=0.8, random_state=0)
    oof = np.zeros_like(y)
    for tr, te in GroupKFold(n_splits=min(5, n_assets)).split(X, y, g):
        oof[te] = GradientBoostingRegressor(**params).fit(X[tr], y[tr]).predict(X[te])
    mae = lambda p: float(np.mean(np.abs(p - y)))
    m, bl, bt = mae(np.clip(oof, 0, 100)), mae(b_last), mae(b_trend)
    best = min(bl, bt); deployed = m <= MARGIN * best
    version = _version(X, y, params)
    res = {"status": "ok", "model": "next_score_gradient_boosting", "version": version, "n_pairs": int(len(y)), "n_assets": n_assets, "cv": "GroupKFold by asset",
           "metrics": {"mae_model": round(m, 2), "mae_baseline_last_value": round(bl, 2), "mae_baseline_trend": round(bt, 2)}, "deploy_rule": f"deploy only if model MAE ≤ {MARGIN:.0%} of best baseline MAE",
           "deployed": bool(deployed), "decision": "deployed" if deployed else "rejected_not_better_than_baseline"}
    if deployed:
        resid = np.abs(np.clip(oof, 0, 100) - y)
        final = GradientBoostingRegressor(**params).fit(X, y)
        os.makedirs(models_dir, exist_ok=True)
        joblib.dump({"model": final, "cats": cats, "version": version, "interval_80_abs_error": float(np.quantile(resid, 0.8))}, os.path.join(models_dir, f"next_score_{version}.joblib"))
        res["interval_80_abs_error"] = round(float(np.quantile(resid, 0.8)), 2)
    return res

def predict(assets: list[dict], horizon_days: int, version: str, models_dir: str, now: float) -> dict:
    if not version.isalnum():
        raise ValueError("bad version")
    path = os.path.join(models_dir, f"next_score_{version}.joblib")
    if not os.path.exists(path):
        return {"status": "model_not_found", "reason": f"No deployed artifact for version {version}."}
    art = joblib.load(path); out = []
    for a in assets:
        pts = sorted(((parse_t(p["t"]), float(p["score"])) for p in a["points"]), key=lambda z: z[0])
        if len(pts) < 1:
            continue
        xs = np.array([(t - pts[0][0]) / DAY for t, _ in pts]); ys = np.array([s for _, s in pts])
        f = [ys[-1], (now - pts[-1][0]) / DAY + horizon_days, len(pts), _slope(xs, ys), float(ys.mean()), art["cats"].index(a["category"]) if a["category"] in art["cats"] else -1]
        v = float(np.clip(art["model"].predict(np.array([f]))[0], 0, 100)); e = art["interval_80_abs_error"]
        out.append({"id": a["id"], "predicted_next_score": round(v, 1), "interval_80": [round(max(0, v - e), 1), round(min(100, v + e), 1)]})
    return {"status": "ok", "version": version, "items": out, "caveat": "Interval is the empirical 80% absolute error from cross-validation, not a guarantee."}


MIN_FORWARD = 15   # fewest unseen pairs on which a forward check is reported

def evaluate(assets: list[dict], version: str, after: float, models_dir: str) -> dict:
    """Forward check of a deployed artifact on inspections recorded AFTER it was trained (pairs whose target inspection is later than
    `after`, epoch seconds). The model never saw these targets, so this is not a cross-validation estimate and has no leakage."""
    if not version.isalnum():
        raise ValueError("bad version")
    path = os.path.join(models_dir, f"next_score_{version}.joblib")
    if not os.path.exists(path):
        return {"status": "model_not_found", "reason": f"No artifact for version {version}."}
    art = joblib.load(path)
    X, y, g, b_last, b_trend, t = build_pairs_t(assets, art["cats"])
    keep = t > after if len(t) else np.array([], bool)
    n = int(keep.sum()); n_assets = len(set(g[keep].tolist())) if n else 0
    if n < MIN_FORWARD:
        return {"status": "insufficient_data", "n_pairs": n, "n_assets": n_assets, "min_pairs": MIN_FORWARD,
                "reason": f"Only {n} inspection pairs were recorded after this model was trained; at least {MIN_FORWARD} are needed to judge it fairly."}
    p = np.clip(art["model"].predict(X[keep]), 0, 100); mae = lambda v: float(np.mean(np.abs(v - y[keep])))
    return {"status": "ok", "version": version, "n_pairs": n, "n_assets": n_assets,
            "metrics": {"mae_model": round(mae(p), 2), "mae_baseline_last_value": round(mae(b_last[keep]), 2), "mae_baseline_trend": round(mae(b_trend[keep]), 2)},
            "note": "Measured on inspections recorded after training, which the model never saw."}
