from __future__ import annotations
from typing import Optional
import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from . import budget as bud, models as mdl
from .features import CATS, INFO, EXTERNAL, to_row

class AssetFeatures(BaseModel):
    id: str = Field(max_length=64); category: str
    age_ratio: Optional[float] = None; health: Optional[float] = None; health_slope_30d: Optional[float] = None; days_since_inspection: Optional[float] = None
    incidents_90d: Optional[float] = None; incidents_365d: Optional[float] = None; max_sev_365d: Optional[float] = None; repairs_365d: Optional[float] = None
    days_since_repair: Optional[float] = None; traffic_load: Optional[float] = None; rain_30d_mm: Optional[float] = None; heavy_rain_days_30d: Optional[float] = None
    drainage_health: Optional[float] = None; waterlog_incidents_365d: Optional[float] = None
class ScoreReq(BaseModel):
    assets: list[AssetFeatures] = Field(max_length=1000)
class TrainReq(BaseModel):
    n: int = Field(default=2000, ge=300, le=20000); seed: int = Field(default=7, ge=0, le=10**6); fast: bool = False
class Cost(BaseModel):
    median: float = Field(gt=0); p25: Optional[float] = Field(default=None, gt=0); p75: Optional[float] = Field(default=None, gt=0); source: str = Field(default="operator assumption", max_length=120)
class BudgetItem(BaseModel):
    id: str; category: str; p90: Optional[float] = Field(default=None, ge=0, le=1); committed_cost: Optional[float] = Field(default=None, ge=0)
class BudgetReq(BaseModel):
    items: list[BudgetItem] = Field(max_length=5000); costs: dict[str, Cost]; horizon_days: int = Field(default=90, ge=7, le=730)

def build_router(guard, models_dir: str) -> APIRouter:
    r = APIRouter(prefix="/analytics/risk", dependencies=[Depends(guard)])

    @r.get("/status")
    def status():
        b = mdl.current(models_dir)
        if not b: return {"status": "no_model", "reason": "No risk model has been trained yet. Train the simulated-data prototype first.", "factors": {k: {"label": v[0], "source": v[1]} for k, v in INFO.items()}, "external_factors": EXTERNAL}
        m = b["meta"]
        return {"status": "prototype", "version": m["version"], "basis": m["basis"], "trained_at": m["trained_at"], "deployed": m["deployed"], "targets": m["targets"], "disclosure": m["disclosure"],
                "libraries": {"sklearn": m["sklearn"], "xgboost": m["xgboost"]}, "seconds": m["seconds"], "factors": {k: {"label": v[0], "source": v[1]} for k, v in INFO.items()}, "external_factors": EXTERNAL}

    @r.post("/train")
    def train(b: TrainReq):
        return mdl.train_simulated(models_dir, b.n, b.seed, b.fast)

    @r.post("/score")
    def score(b: ScoreReq):
        bundle = mdl.current(models_dir)
        if not bundle: raise HTTPException(409, "No risk model has been trained yet")
        bad = [a.category for a in b.assets if a.category not in CATS]
        if bad: raise HTTPException(400, f"Unknown asset category: {bad[0]}")
        if not b.assets: return {"version": bundle["meta"]["version"], "basis": "simulated", "items": []}
        X = np.array([to_row(a.model_dump()) for a in b.assets], dtype=float)
        out = mdl.score(bundle, X); m = bundle["meta"]
        return {"version": m["version"], "basis": m["basis"], "deployed": m["deployed"], "disclosure": m["disclosure"], "items": [{"id": a.id, **o} for a, o in zip(b.assets, out)]}

    @r.post("/budget")
    def budget(b: BudgetReq):
        return bud.forecast([i.model_dump() for i in b.items], {k: v.model_dump() for k, v in b.costs.items()}, b.horizon_days)

    return r
