"""A synthetic city used to prototype the risk models.

THIS IS NOT REAL DATA. Outcomes are drawn from hand-written logistic rules (below), so a model trained on it can only learn
those rules back. Metrics from it show that the pipeline works; they say nothing about accuracy on real assets.
Missing values are injected on purpose (traffic 40 %, rainfall 30 %, drainage 50 %, trend 25 %) because real data is incomplete.
"""
from __future__ import annotations
import numpy as np
from .features import CATS, to_row

RULES = {
    "deterioration_30d": "logit = -3.1 + 0.030*(100-health) + 1.6*traffic + 0.006*rain30 + 0.35*incidents90 + 0.9*age_ratio - 0.25*slope - 0.5*recently_repaired",
    "flood_30d": "logit = -4.2 + 0.02*rain30 + 0.04*(100-drainage_health) + 0.7*waterlog_incidents + 0.5*(road or drainage)",
    "failure_90d": "logit = -4.2 + 2.2*age_ratio^2 + 0.025*(100-health) + 0.4*worst_severity + 0.5*(bridge or pipeline)",
    "maintenance_90d": "logit = -1.6 + 0.04*(100-health) + 0.3*incidents90 + 0.8*age_ratio",
    "severity": "latent = 0.02*(100-health) + 0.8*traffic + 0.004*rain30 + 0.15*worst_severity + noise; classes cut at the 45/80/95th percentiles",
}
TARGETS = ["deterioration_30d", "flood_30d", "failure_90d", "maintenance_90d", "severity"]
SEVERITY = ["low", "medium", "high", "critical"]
_sig = lambda z: 1 / (1 + np.exp(-z))

def simulate(n: int = 2000, seed: int = 7):
    g = np.random.default_rng(seed)
    cat = g.choice(len(CATS), n, p=[.34, .08, .12, .12, .10, .08, .10, .06])
    name = np.array(CATS)[cat]
    heavy_use = np.isin(name, ["road", "bridge", "traffic"])
    age = np.clip(g.beta(2, 3, n) * 1.2, 0, 1.3)
    base = g.beta(2, 2, n); traffic = np.where(heavy_use, base, base * 0.4)
    rain = g.gamma(2.0, 40.0, n); heavy_days = g.poisson(rain / 60.0)
    drain = np.clip(g.normal(65, 18, n), 5, 100)
    health = np.clip(100 - 55 * age - 10 * traffic + g.normal(0, 10, n), 5, 100)
    slope = g.normal(-1.5 * age - 1.0 * traffic, 1.5)
    days_insp = g.exponential(120, n)
    lam = 0.05 + 0.012 * (100 - health) + 0.5 * traffic + 0.004 * rain
    inc90 = g.poisson(lam); inc365 = inc90 + g.poisson(3 * lam)
    sev = np.where(inc365 == 0, 0, np.minimum(4, 1 + g.poisson(0.5 + 0.02 * (100 - health))))
    repairs = g.poisson(0.3 + 0.2 * (inc365 > 0)); dsr = np.where(repairs > 0, g.exponential(200, n), np.nan)
    waterlog = g.poisson(0.02 + (rain / 600) * np.isin(name, ["road", "drainage"]) + (100 - drain) / 400)
    recent = ((repairs > 0) & (dsr < 90)).astype(float)
    lg = lambda z: (g.random(n) < _sig(z)).astype(int)
    y = {
        "deterioration_30d": lg(-3.1 + 0.030 * (100 - health) + 1.6 * traffic + 0.006 * rain + 0.35 * inc90 + 0.9 * age - 0.25 * slope - 0.5 * recent),
        "flood_30d": lg(-4.2 + 0.02 * rain + 0.04 * (100 - drain) + 0.7 * waterlog + 0.5 * np.isin(name, ["road", "drainage"])),
        "failure_90d": lg(-4.2 + 2.2 * age ** 2 + 0.025 * (100 - health) + 0.4 * sev + 0.5 * np.isin(name, ["bridge", "pipeline"])),
        "maintenance_90d": lg(-1.6 + 0.04 * (100 - health) + 0.3 * inc90 + 0.8 * age),
    }
    s = 0.02 * (100 - health) + 0.8 * traffic + 0.004 * rain + 0.15 * sev + g.normal(0, 0.6, n)
    q = np.quantile(s, [0.45, 0.80, 0.95]); y["severity"] = np.searchsorted(q, s)
    # Missingness is injected AFTER outcomes are drawn: the outcome used the true value, the model only sees what is "recorded".
    def mask(a, p): a = a.astype(float).copy(); a[g.random(n) < p] = np.nan; return a
    traffic_o, rain_o, hd_o, drain_o, slope_o = mask(traffic, .4), mask(rain, .3), mask(heavy_days, .3), mask(drain, .5), mask(slope, .25)
    rows = []
    for i in range(n):
        rows.append(to_row(dict(category=name[i], age_ratio=age[i], health=health[i], health_slope_30d=None if np.isnan(slope_o[i]) else slope_o[i], days_since_inspection=days_insp[i],
                                incidents_90d=inc90[i], incidents_365d=inc365[i], max_sev_365d=sev[i], repairs_365d=repairs[i], days_since_repair=None if np.isnan(dsr[i]) else dsr[i],
                                traffic_load=None if np.isnan(traffic_o[i]) else traffic_o[i], rain_30d_mm=None if np.isnan(rain_o[i]) else rain_o[i],
                                heavy_rain_days_30d=None if np.isnan(hd_o[i]) else hd_o[i], drainage_health=None if np.isnan(drain_o[i]) else drain_o[i], waterlog_incidents_365d=waterlog[i])))
    return np.array(rows, dtype=float), y
