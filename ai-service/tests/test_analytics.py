"""Analytics tests use synthetic datasets with KNOWN ground truth so we can check the maths and the honesty gates."""
import time
import numpy as np
import pytest
from fastapi.testclient import TestClient

from conftest import TOKEN, settings
from app.main import create_app
from app.analytics.common import iso

DAY = 86400.0
H = {"X-Service-Token": TOKEN}
NOW = time.time()


@pytest.fixture()
def client(tmp_path):
    return TestClient(create_app(settings(models_dir=str(tmp_path))))


def series(n, span_days, f, noise=0.0, seed=0):
    rng = np.random.default_rng(seed)
    return [{"t": iso(NOW - span_days * DAY + i * span_days * DAY / (n - 1)), "score": float(np.clip(f(i * span_days / (n - 1)) + rng.normal(0, noise), 0, 100))} for i in range(n)]


def post(c, path, body):
    return c.post(f"/analytics/{path}", json=body, headers=H)


def test_requires_service_token(client):
    assert client.post("/analytics/anomalies", json={"assets": []}).status_code == 401
    assert client.post("/analytics/anomalies", json={"assets": []}, headers={"X-Service-Token": "x"}).status_code == 401


class TestForecast:
    def run(self, c, pts, **kw):
        return post(c, "health-forecast", {"assets": [{"id": "a1", "category": "bridge", "points": pts, **kw}], "horizons": [30, 90], "threshold": 40}).json()["items"][0]

    def test_recovers_known_linear_decline_and_interval_covers_truth(self, client):
        r = self.run(client, series(7, 180, lambda d: 85 - d * (30 / 180), noise=1.0, seed=1))   # 85 -> 55 over 180 d, now = 55
        assert r["status"] == "ok" and r["method"] == "linear_regression_on_inspection_scores"
        assert r["slope_per_30d"] == pytest.approx(-5.0, abs=1.0)
        f30 = r["forecasts"][0]
        truth = 55 - 5
        assert f30["predicted_score"] == pytest.approx(truth, abs=3)
        assert f30["interval_80"][0] <= truth <= f30["interval_80"][1]
        assert r["threshold_crossing"]["status"] == "projected" and r["threshold_crossing"]["days_estimate"] == pytest.approx(90, abs=25)
        assert "not an observation" in r["caveat"].lower() or "not an observation" in r["caveat"]

    def test_never_claims_high_confidence_and_states_basis(self, client):
        r = self.run(client, series(12, 400, lambda d: 90 - d * 0.05, noise=0.3))
        assert r["confidence"]["level"] in ("medium", "low", "very_low") and "inspections over" in r["confidence"]["basis"]

    def test_insufficient_data_is_explicit(self, client):
        assert self.run(client, series(2, 100, lambda d: 80))["status"] == "insufficient_data"
        r = self.run(client, series(4, 5, lambda d: 80)); assert r["status"] == "insufficient_data" and "span" in r["reason"]

    def test_completed_maintenance_resets_trend(self, client):
        before = [{"t": iso(NOW - (300 - i * 40) * DAY), "score": 80.0 - i * 4} for i in range(5)]   # all older than the repair
        after = [{"t": iso(NOW - (60 - i * 20) * DAY), "score": 92.0} for i in range(4)]
        r = self.run(client, before + after, reset_at=iso(NOW - 61 * DAY))
        assert r["status"] == "ok" and r["used_reset"] is True and r["n_points"] == 4 and r["forecasts"][0]["predicted_score"] == pytest.approx(92, abs=2)

    def test_flat_noisy_series_gets_no_threshold_projection(self, client):
        r = self.run(client, series(8, 200, lambda d: 70, noise=4, seed=3))
        assert r["threshold_crossing"]["status"] == "not_determinable"

    def test_predictions_are_clipped_to_valid_range(self, client):
        r = self.run(client, series(6, 100, lambda d: 40 - d * 0.35))
        assert all(0 <= f["predicted_score"] <= 100 and 0 <= f["interval_80"][0] <= f["interval_80"][1] <= 100 for f in r["forecasts"])


class TestTrend:
    def events(self, counts):
        ev = []
        for w, c in enumerate(counts):
            for k in range(c):
                ev.append({"t": iso(NOW - (len(counts) - w) * 7 * DAY + (k + 1) * 3600), "severity": "medium"})
        return ev

    def test_detects_rising_trend(self, client):
        r = post(client, "incident-trend", {"events": self.events([1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 7, 8, 9, 10]), "weeks": 14}).json()
        assert r["status"] == "ok" and r["verdict"] == "increasing" and r["p_value"] < 0.05

    def test_no_trend_in_stationary_noise(self, client):
        rng = np.random.default_rng(5)
        r = post(client, "incident-trend", {"events": self.events(rng.poisson(5, 20).tolist()), "weeks": 20}).json()
        assert r["status"] == "ok" and r["verdict"] == "no_significant_trend"

    def test_insufficient_data(self, client):
        assert post(client, "incident-trend", {"events": self.events([1, 1, 1]), "weeks": 26}).json()["status"] == "insufficient_data"
        assert post(client, "incident-trend", {"events": self.events([4, 4, 4]), "weeks": 26}).json()["status"] == "insufficient_data"   # 12 events but < 8 weeks of history


class TestAnomaly:
    def test_outlier_asset_is_ranked_first_with_drivers(self, client):
        rng = np.random.default_rng(0)
        assets = [{"id": f"a{i}", "incidents_90d": float(rng.poisson(1)), "open_critical": 0.0, "score_drop_90d": float(abs(rng.normal(2, 1))), "days_since_inspection": float(rng.uniform(10, 120)), "latest_score": float(rng.normal(75, 5))} for i in range(60)]
        assets.append({"id": "odd", "incidents_90d": 25.0, "open_critical": 4.0, "score_drop_90d": 45.0, "days_since_inspection": 700.0, "latest_score": 18.0})
        r = post(client, "anomalies", {"assets": assets}).json()
        assert r["status"] == "ok" and r["items"][0]["id"] == "odd" and r["items"][0]["flagged"] is True and len(r["items"][0]["drivers"]) == 2
        assert "not a fault diagnosis" in r["caveat"]

    def test_needs_enough_assets(self, client):
        a = [{"id": str(i), "incidents_90d": 0.0, "open_critical": 0.0, "score_drop_90d": 0.0, "days_since_inspection": 10.0, "latest_score": 70.0} for i in range(5)]
        assert post(client, "anomalies", {"assets": a}).json()["status"] == "insufficient_data"


class TestGeoRisk:
    def make(self, n_hot=60, n_bg=40, seed=2):
        rng = np.random.default_rng(seed); ev = []
        for i in range(n_hot):   # hotspot near (12.97, 77.59), active throughout, incl. the last 30 days
            ev.append({"t": iso(NOW - rng.uniform(0, 150) * DAY), "lat": 12.97 + rng.normal(0, 0.002), "lng": 77.59 + rng.normal(0, 0.002), "severity": "high"})
        for i in range(n_bg):    # diffuse background
            ev.append({"t": iso(NOW - rng.uniform(0, 150) * DAY), "lat": 12.9 + rng.uniform(0, 0.15), "lng": 77.5 + rng.uniform(0, 0.15), "severity": "low"})
        return ev

    def test_finds_hotspot_and_backtest_beats_random(self, client):
        r = post(client, "geo-risk", {"events": self.make(), "cell_km": 1.0}).json()
        assert r["status"] == "ok" and r["cells"][0]["risk_index"] == 1.0
        lng, lat = r["cells"][0]["center"]; assert abs(lat - 12.97) < 0.02 and abs(lng - 77.59) < 0.02
        bt = r["backtest"]; assert bt["status"] == "ok" and bt["hit_rate_recency_weighted"] > bt["share_of_occupied_cells"]
        assert "not a probability" in r["caveat"]

    def test_insufficient_events(self, client):
        assert post(client, "geo-risk", {"events": self.make(10, 5), "cell_km": 1.0}).json()["status"] == "insufficient_data"

    def test_backtest_reports_insufficient_when_history_is_short(self, client):
        rng = np.random.default_rng(1)
        ev = [{"t": iso(NOW - rng.uniform(0, 40) * DAY), "lat": 12.9 + rng.uniform(0, .05), "lng": 77.5 + rng.uniform(0, .05), "severity": "medium"} for _ in range(60)]
        r = post(client, "geo-risk", {"events": ev, "cell_km": 1.0}).json(); assert r["status"] == "ok" and r["backtest"]["status"] == "insufficient_data"


def fleet(n_assets, n_insp, kind, seed=0):
    rng = np.random.default_rng(seed); out = []
    for a in range(n_assets):
        cat = ["bridge", "road", "drain"][a % 3]; rate = {"bridge": 0.2, "road": 1.0, "drain": 4.0}[cat]   # score points lost per 30 days
        s = float(rng.uniform(80, 95)); pts = []
        for i in range(n_insp):
            pts.append({"t": iso(NOW - (n_insp - i) * 60 * DAY), "score": float(np.clip(s, 0, 100))})
            s = s - rate * 2 + rng.normal(0, 1.0) if kind == "structured" else s + rng.normal(0, 3.0)
        out.append({"id": f"{kind}{a}", "category": cat, "points": pts})
    return out


class TestNextScoreModel:
    def test_deployed_only_when_it_beats_baselines_and_artifact_is_versioned(self, client):
        r = post(client, "next-score/train", {"assets": fleet(45, 8, "structured")}).json()
        assert r["status"] == "ok" and r["deployed"] is True and r["decision"] == "deployed"
        m = r["metrics"]; assert m["mae_model"] <= 0.9 * min(m["mae_baseline_last_value"], m["mae_baseline_trend"])
        again = post(client, "next-score/train", {"assets": fleet(45, 8, "structured")}).json(); assert again["version"] == r["version"]   # deterministic
        p = post(client, "next-score/predict", {"assets": fleet(3, 8, "structured")[:3], "horizon_days": 60, "version": r["version"]}).json()
        assert p["status"] == "ok" and len(p["items"]) == 3 and all(0 <= i["interval_80"][0] <= i["predicted_next_score"] <= i["interval_80"][1] <= 100 for i in p["items"])

    def test_random_walk_has_nothing_to_learn_so_model_is_rejected(self, client):
        r = post(client, "next-score/train", {"assets": fleet(45, 8, "walk", seed=4)}).json()
        assert r["status"] == "ok" and r["deployed"] is False and r["decision"] == "rejected_not_better_than_baseline"
        assert post(client, "next-score/predict", {"assets": fleet(1, 8, "walk"), "horizon_days": 30, "version": r["version"]}).status_code == 404   # nothing was saved

    def test_refuses_to_train_on_too_little_data(self, client):
        r = post(client, "next-score/train", {"assets": fleet(5, 4, "structured")}).json()
        assert r["status"] == "insufficient_data" and "pairs" in r["reason"]

    def test_predict_validates_version_and_missing_model(self, client):
        a = fleet(1, 5, "structured")
        assert post(client, "next-score/predict", {"assets": a, "horizon_days": 30, "version": "../../etc"}).status_code in (400, 422)
        assert post(client, "next-score/predict", {"assets": a, "horizon_days": 30, "version": "abc123"}).status_code == 404


class TestForwardEvaluation:
    def _split(self):
        full = fleet(45, 8, "structured"); head = [{**a, "points": a["points"][:6]} for a in full]
        cut = np.mean([__import__("datetime").datetime.fromisoformat(a["points"][5]["t"].replace("Z", "+00:00")).timestamp() for a in full])
        return full, head, cut

    def test_scores_only_inspections_recorded_after_training_and_exposes_a_model_that_cannot_extrapolate(self, client):
        full, head, cut = self._split()
        v = post(client, "next-score/train", {"assets": head}).json(); assert v["deployed"] is True
        r = post(client, "next-score/evaluate", {"assets": full, "version": v["version"], "after": cut + 1}).json()
        assert r["status"] == "ok" and r["n_pairs"] == 90 and r["n_assets"] == 45     # inspections 7 and 8 of every asset
        # Trees cannot extrapolate below the score range seen in training, so on later (lower) scores the straight-line trend wins.
        # The cross-validated gate let the model through; the forward check is what shows it.
        m = r["metrics"]; assert m["mae_baseline_trend"] < m["mae_model"] and m["mae_baseline_trend"] < m["mae_baseline_last_value"]

    def test_too_few_unseen_pairs_is_reported_not_scored(self, client):
        full, head, cut = self._split(); v = post(client, "next-score/train", {"assets": head}).json()
        r = post(client, "next-score/evaluate", {"assets": full, "version": v["version"], "after": cut + 10 * 365 * 86400}).json()
        assert r["status"] == "insufficient_data" and r["n_pairs"] == 0 and "metrics" not in r

    def test_unknown_or_malformed_version(self, client):
        full, _, cut = self._split()
        assert post(client, "next-score/evaluate", {"assets": full, "version": "abc123", "after": cut}).status_code == 404
        assert post(client, "next-score/evaluate", {"assets": full, "version": "../x", "after": cut}).status_code in (400, 422)
