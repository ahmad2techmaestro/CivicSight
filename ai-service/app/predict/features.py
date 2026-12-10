"""Feature definitions shared by the simulator, the models and the API.

Every feature says where it comes from. Features the system cannot know (no traffic counts, no rainfall evidence, no mapped
drainage nearby) are passed as null and handled explicitly, never guessed.
"""
from __future__ import annotations
import numpy as np

CATS = ["road", "bridge", "building", "drainage", "pipeline", "traffic", "streetlight", "public_asset"]
NUM = ["age_ratio", "health", "health_slope_30d", "days_since_inspection", "incidents_90d", "incidents_365d", "max_sev_365d",
       "repairs_365d", "days_since_repair", "traffic_load", "rain_30d_mm", "heavy_rain_days_30d", "drainage_health", "waterlog_incidents_365d"]
COLS = NUM + ["cat_" + c for c in CATS]

# Factors that depend on external data and are often absent in real deployments.
EXTERNAL = ["traffic_load", "rain_30d_mm", "heavy_rain_days_30d", "drainage_health"]

INFO = {
    "age_ratio": ("Age vs design life", "asset record: installed year / design life"),
    "health": ("Latest inspected health", "inspector-recorded score 0-100"),
    "health_slope_30d": ("Health trend per 30 days", "slope of recorded inspection scores since the last repair"),
    "days_since_inspection": ("Days since last inspection", "inspection log"),
    "incidents_90d": ("Incidents, last 90 days", "incident records linked to the asset"),
    "incidents_365d": ("Incidents, last 12 months", "incident records linked to the asset"),
    "max_sev_365d": ("Worst incident severity, 12 months", "incident records (0 none, 1 low ... 4 critical)"),
    "repairs_365d": ("Repairs completed, 12 months", "completed maintenance tasks"),
    "days_since_repair": ("Days since last repair", "completed maintenance tasks"),
    "traffic_load": ("Traffic load index", "peak detector-counted vehicles per frame near the asset / 40, capped at 1 (unreviewed model counts)"),
    "rain_30d_mm": ("Peak 72 h rainfall, last 30 days", "highest rain_72h_before_mm among weather evidence linked to the asset (Open-Meteo); absent unless someone fetched weather for the asset"),
    "heavy_rain_days_30d": ("Heavy-rain observations, last 30 days", "count of linked weather evidence with 30 mm or more in the preceding 24 h"),
    "drainage_health": ("Nearby drainage health", "health score of the nearest drainage asset within 300 m"),
    "waterlog_incidents_365d": ("Waterlogging incidents, 12 months", "incidents whose title mentions water/flood/waterlog"),
    "category": ("Asset type", "asset record"),
}

def to_row(d: dict) -> list[float]:
    r = [np.nan if d.get(k) is None else float(d[k]) for k in NUM]
    cat = d.get("category")
    r += [1.0 if cat == c else 0.0 for c in CATS]
    return r
