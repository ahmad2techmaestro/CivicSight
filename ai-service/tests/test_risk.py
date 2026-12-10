import numpy as np, pytest
from fastapi.testclient import TestClient
from conftest import TOKEN, settings
from app.main import create_app
from app.predict import budget, models
from app.predict.features import NUM, to_row
from app.predict.simulator import simulate, TARGETS

H = {"X-Service-Token": TOKEN}

@pytest.fixture(scope="module")
def client(tmp_path_factory):
    d = tmp_path_factory.mktemp("m")
    app = create_app(settings(models_dir=str(d)))
    return TestClient(app)

def test_simulator_is_deterministic_and_has_injected_missingness():
    X1, y1 = simulate(500, 3); X2, y2 = simulate(500, 3)
    assert np.array_equal(X1, X2, equal_nan=True) and all(np.array_equal(y1[t], y2[t]) for t in TARGETS)
    miss = np.isnan(X1[:, NUM.index("drainage_health")]).mean(); assert 0.4 < miss < 0.6
    assert set(np.unique(y1["severity"])) == {0, 1, 2, 3}

def test_features_keep_missing_as_nan_not_zero():
    r = to_row({"category": "road", "health": 50})
    assert np.isnan(r[NUM.index("traffic_load")]) and r[NUM.index("health")] == 50

def test_training_compares_models_and_labels_the_data_as_simulated(tmp_path):
    m = models.train_simulated(str(tmp_path), n=700, seed=5, fast=True)
    assert m["basis"] == "simulated" and "SIMULATED" in m["disclosure"] and set(m["targets"]) == set(TARGETS)
    for t, r in m["targets"].items():
        assert len(r["candidates"]) >= 3 and r["baseline_brier"] > 0 and "rule" in r
        assert r["deployed"] == (r["holdout_auc"] >= models.DEPLOY_MIN_AUC and r["brier_gain_vs_baseline"] >= models.DEPLOY_MIN_BRIER_GAIN)
    assert m["targets"]["deterioration_30d"]["calibration"]

def test_a_noise_target_is_not_deployed(tmp_path, monkeypatch):
    real = models.simulate
    def noisy(n, seed):
        X, y = real(n, seed); g = np.random.default_rng(1); y = dict(y); y["flood_30d"] = g.integers(0, 2, n); return X, y
    monkeypatch.setattr(models, "simulate", noisy)
    m = models.train_simulated(str(tmp_path), n=700, seed=5, fast=True)
    assert m["targets"]["flood_30d"]["deployed"] is False and "flood_30d" not in m["deployed"]

def test_api_flow_score_missing_factors_and_drivers(client):
    assert client.get("/analytics/risk/status", headers=H).json()["status"] == "no_model"
    assert client.post("/analytics/risk/score", headers=H, json={"assets": []}).status_code == 409
    assert client.get("/analytics/risk/status").status_code in (401, 403)
    t = client.post("/analytics/risk/train", headers=H, json={"n": 600, "fast": True}); assert t.status_code == 200
    st = client.get("/analytics/risk/status", headers=H).json(); assert st["status"] == "prototype" and st["basis"] == "simulated"
    good = {"id": "a", "category": "road", "health": 30, "health_slope_30d": -4, "incidents_90d": 3, "incidents_365d": 6, "max_sev_365d": 3, "age_ratio": 0.9, "days_since_inspection": 40, "traffic_load": 0.9, "rain_30d_mm": 180}
    fine = {"id": "b", "category": "road", "health": 92, "health_slope_30d": 0, "incidents_90d": 0, "incidents_365d": 0, "max_sev_365d": 0, "age_ratio": 0.1, "days_since_inspection": 20, "traffic_load": 0.1, "rain_30d_mm": 20}
    sparse = {"id": "c", "category": "bridge", "health": 60}
    r = client.post("/analytics/risk/score", headers=H, json={"assets": [good, fine, sparse]}).json(); by = {i["id"]: i for i in r["items"]}
    assert r["basis"] == "simulated" and "SIMULATED" in r["disclosure"]
    assert by["a"]["deterioration_30d"]["index"] > by["b"]["deterioration_30d"]["index"]
    assert by["a"]["severity"]["p_high_or_worse"] > by["b"]["severity"]["p_high_or_worse"]
    assert abs(sum(by["a"]["severity"]["probabilities"]) - 1) < 0.01
    assert by["a"]["deterioration_30d"]["drivers"] and by["c"]["_meta"]["coverage"] < 0.3 and "traffic_load" in by["c"]["_meta"]["missing_external"]
    assert all(d["factor"] != "Traffic load index" for d in by["c"]["deterioration_30d"]["drivers"])  # a missing factor is never credited as a driver
    assert client.post("/analytics/risk/score", headers=H, json={"assets": [{"id": "z", "category": "spaceport"}]}).status_code == 400

def test_budget_excludes_unpriced_assets_and_reports_a_range():
    items = [{"id": str(i), "category": "road", "p90": 0.3, "committed_cost": 100 if i == 0 else None} for i in range(40)] + [{"id": "x", "category": "bridge", "p90": 0.5}, {"id": "y", "category": "road", "p90": None}]
    out = budget.forecast(items, {"road": {"median": 1000, "p25": 700, "p75": 1500}}, 90)
    assert out["status"] == "ok" and out["assets_included"] == 40 and out["excluded_no_cost"] == {"bridge": 1} and out["excluded_no_probability"] == 1
    assert out["p10"] < out["p50"] < out["p90"] and 0.7 * 40 * 0.3 * 1000 < out["expected"] < 1.5 * 40 * 0.3 * 1000 and out["committed"] == 100
    assert budget.forecast(items[-2:], {}, 90)["status"] == "insufficient_data"
    assert budget.horizon_prob(0.3, 180) > 0.3 > budget.horizon_prob(0.3, 30) and abs(budget.horizon_prob(0.3, 90) - 0.3) < 1e-9
