"""Peer-relative anomaly detection over assets (IsolationForest). 'Unusual compared with your other assets' — not 'failing'."""
from __future__ import annotations
import numpy as np
from sklearn.ensemble import IsolationForest
from .common import insufficient

FEATURES = ["incidents_90d", "open_critical", "score_drop_90d", "days_since_inspection", "latest_score"]
MIN_ASSETS = 20

def detect(assets: list[dict]) -> dict:
    rows = [a for a in assets if a.get("latest_score") is not None]
    if len(rows) < MIN_ASSETS:
        return insufficient(f"Need at least {MIN_ASSETS} assets with a recorded health score; have {len(rows)}.", n_assets=len(rows))
    X = np.array([[float(a[f]) for f in FEATURES] for a in rows])
    model = IsolationForest(n_estimators=200, contamination=0.05, random_state=0).fit(X)
    score = -model.score_samples(X)                      # higher = more unusual
    pred = model.predict(X)
    med = np.median(X, axis=0); mad = np.median(np.abs(X - med), axis=0) * 1.4826
    mad[mad == 0] = X.std(axis=0)[mad == 0] + 1e-9
    z = (X - med) / mad
    order = np.argsort(-score)
    out = []
    for i in order:
        drivers = sorted(range(len(FEATURES)), key=lambda j: -abs(z[i, j]))[:2]
        out.append({"id": rows[i]["id"], "anomaly_score": round(float(score[i]), 3), "flagged": bool(pred[i] == -1),
                    "drivers": [{"feature": FEATURES[j], "value": float(X[i, j]), "peer_median": float(med[j]), "robust_z": round(float(z[i, j]), 1)} for j in drivers]})
    return {"status": "ok", "method": "isolation_forest(contamination=0.05)", "n_assets": len(rows), "items": out[:50],
            "caveat": "Flags assets whose recent record differs from the rest of the portfolio. About 5% are flagged by construction; this is a prompt to look, not a fault diagnosis."}
