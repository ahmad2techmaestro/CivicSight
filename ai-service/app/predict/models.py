"""Train, compare, calibrate, persist and apply the risk models (scikit-learn + XGBoost).

Every candidate is cross-validated; the best by AUC is calibrated and scored on a held-out 20 %. A model is only deployed when it
beats the prevalence-only baseline by a margin. All reported numbers carry the data source ("simulated") so they cannot be read as
real-world performance.
"""
from __future__ import annotations
import hashlib, json, os, time
import numpy as np
import joblib, sklearn
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedKFold, cross_val_predict, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from .features import COLS, NUM, EXTERNAL, INFO
from .simulator import RULES, SEVERITY, TARGETS, simulate

try:
    from xgboost import XGBClassifier
except Exception:  # pragma: no cover - xgboost is optional
    XGBClassifier = None

DEPLOY_MIN_AUC = 0.65
DEPLOY_MIN_BRIER_GAIN = 0.05
BINARY = [t for t in TARGETS if t != "severity"]

def candidates(fast: bool):
    imp = lambda: SimpleImputer(strategy="median", add_indicator=True, keep_empty_features=True)
    c = {
        "logistic": lambda: Pipeline([("i", imp()), ("s", StandardScaler()), ("m", LogisticRegression(max_iter=1000))]),
        "random_forest": lambda: Pipeline([("i", imp()), ("m", RandomForestClassifier(n_estimators=80 if fast else 200, min_samples_leaf=4, random_state=0, n_jobs=1))]),
        "hist_gradient_boosting": lambda: HistGradientBoostingClassifier(max_depth=4, learning_rate=0.06, max_iter=80 if fast else 160, random_state=0),
    }
    if XGBClassifier is not None:
        c["xgboost"] = lambda: XGBClassifier(n_estimators=80 if fast else 160, max_depth=3, learning_rate=0.06, subsample=0.85, n_jobs=1, random_state=0, verbosity=0)
    return c

def _brier(P, y, k):
    Y = np.eye(k)[y]; return float(np.mean(np.sum((P - Y) ** 2, axis=1)))

def _auc(P, y, k):
    try:
        return float(roc_auc_score(y, P[:, 1])) if k == 2 else float(roc_auc_score(y, P, multi_class="ovr", average="macro"))
    except ValueError:
        return float("nan")

def _calibration(p, y, bins=8):
    order = np.argsort(p); out = []
    for ch in np.array_split(order, bins):
        if len(ch): out.append({"mean_predicted": round(float(p[ch].mean()), 3), "observed_rate": round(float(y[ch].mean()), 3), "n": int(len(ch))})
    return out

def version_of(n: int, seed: int, fast: bool) -> str:
    return hashlib.sha1(json.dumps([n, seed, fast, COLS, TARGETS, sklearn.__version__, sorted(candidates(fast))]).encode()).hexdigest()[:12]

def train_simulated(models_dir: str, n: int = 2000, seed: int = 7, fast: bool = False) -> dict:
    t0 = time.time(); X, Y = simulate(n, seed); idx = np.arange(n)
    tr, te = train_test_split(idx, test_size=0.2, random_state=seed, stratify=Y["severity"])
    meds = np.nanmedian(X[tr], axis=0); meds = np.where(np.isnan(meds), 0.0, meds)
    fitted, report = {}, {}
    for t in TARGETS:
        y = Y[t]; k = 2 if t != "severity" else 4
        base_p = np.bincount(y[tr], minlength=k) / len(tr)
        base_brier = _brier(np.tile(base_p, (len(te), 1)), y[te], k)
        rows = []; best = None
        cv = StratifiedKFold(5, shuffle=True, random_state=seed)
        for name, mk in candidates(fast).items():
            P = cross_val_predict(mk(), X[tr], y[tr], cv=cv, method="predict_proba")
            r = {"model": name, "cv_auc": round(_auc(P, y[tr], k), 4), "cv_brier": round(_brier(P, y[tr], k), 4)}; rows.append(r)
            if best is None or r["cv_auc"] > best["cv_auc"]: best = r
        final = CalibratedClassifierCV(candidates(fast)[best["model"]](), method="sigmoid", cv=3).fit(X[tr], y[tr])
        Pt = final.predict_proba(X[te]); auc = _auc(Pt, y[te], k); br = _brier(Pt, y[te], k); gain = (base_brier - br) / base_brier
        deployed = bool(auc >= DEPLOY_MIN_AUC and gain >= DEPLOY_MIN_BRIER_GAIN)
        rep = {"rule": RULES[t], "prevalence": [round(float(v), 3) for v in base_p], "candidates": rows, "selected": best["model"], "holdout_auc": round(auc, 4), "holdout_brier": round(br, 4),
               "baseline_brier": round(base_brier, 4), "brier_gain_vs_baseline": round(gain, 4), "deployed": deployed,
               "calibration": _calibration(Pt[:, 1], y[te]) if k == 2 else None}
        report[t] = rep
        if deployed: fitted[t] = final
    version = version_of(n, seed, fast)
    meta = {"version": version, "basis": "simulated", "trained_at": time.time(), "n": n, "seed": seed, "medians": meds.tolist(), "columns": COLS, "deployed": sorted(fitted), "targets": report,
            "sklearn": sklearn.__version__, "xgboost": XGBClassifier is not None, "seconds": round(time.time() - t0, 1),
            "disclosure": "Trained on a SIMULATED city whose outcomes follow hand-written rules. Metrics show the pipeline works and recovers those rules; they are not evidence of accuracy on real assets."}
    os.makedirs(models_dir, exist_ok=True)
    joblib.dump({"models": fitted, "meta": meta}, os.path.join(models_dir, f"risk_{version}.joblib"))
    with open(os.path.join(models_dir, "risk_current.json"), "w") as f: json.dump({"version": version}, f)
    return meta

def current(models_dir: str):
    p = os.path.join(models_dir, "risk_current.json")
    if not os.path.exists(p): return None
    v = json.load(open(p))["version"]; f = os.path.join(models_dir, f"risk_{v}.joblib")
    return joblib.load(f) if os.path.exists(f) else None

def band(p: float) -> str:
    return "low" if p < 0.2 else "elevated" if p < 0.45 else "high"

def _score(P):
    return P[:, 1] if P.shape[1] == 2 else P[:, 2:].sum(axis=1)

def _occlude(model, X, meds):
    """Contribution of each factor = change in the score when that factor is replaced by its typical (median) value. Not causal."""
    n = X.shape[0]; base = _score(model.predict_proba(X)); out = np.zeros((n, len(NUM) + 1))
    for j in range(len(NUM)):
        Z = X.copy(); Z[:, j] = meds[j]; out[:, j] = base - _score(model.predict_proba(Z))
    Z = X.copy(); Z[:, len(NUM):] = 0.0; Z[:, len(NUM)] = 1.0  # asset type -> 'road' (the most common type)
    out[:, len(NUM)] = base - _score(model.predict_proba(Z))
    return out

def score(bundle: dict, X: np.ndarray) -> list[dict]:
    meta, models = bundle["meta"], bundle["models"]; meds = np.array(meta["medians"]); res = [dict() for _ in range(len(X))]
    nn = ~np.isnan(X[:, :len(NUM)]); cov = nn.mean(axis=1)
    miss = [[NUM[j] for j in range(len(NUM)) if not nn[i, j] and NUM[j] in EXTERNAL] for i in range(len(X))]
    labels = [INFO[c][0] for c in NUM] + [INFO["category"][0]]
    for t, mdl in models.items():
        P = mdl.predict_proba(X); contrib = _occlude(mdl, X, meds)
        for i in range(len(X)):
            top = [j for j in np.argsort(-np.abs(contrib[i])) if abs(contrib[i][j]) >= 0.005 and (j >= len(NUM) or nn[i, j])][:4]
            drivers = [{"factor": labels[j], "effect": round(float(contrib[i][j]), 3)} for j in top]
            if t == "severity":
                pr = P[i]; res[i][t] = {"classes": SEVERITY, "probabilities": [round(float(v), 3) for v in pr], "p_high_or_worse": round(float(pr[2:].sum()), 3),
                                        "expected_class": SEVERITY[int(np.argmax(pr))], "drivers": drivers}
            else:
                p = float(P[i, 1]); res[i][t] = {"index": int(round(p * 100)), "score": round(p, 3), "band": band(p), "drivers": drivers}
    for i in range(len(X)): res[i]["_meta"] = {"coverage": round(float(cov[i]), 2), "missing_external": miss[i]}
    return res
