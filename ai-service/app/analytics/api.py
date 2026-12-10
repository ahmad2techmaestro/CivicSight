from __future__ import annotations
import time
from typing import Literal, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from . import anomaly, forecast, georisk, nextscore, trend

class Point(BaseModel):
    t: str; score: float = Field(ge=0, le=100)
class AssetSeries(BaseModel):
    id: str = Field(max_length=40); category: str = Field(default="other", max_length=40)
    points: list[Point] = Field(max_length=500); reset_at: Optional[str] = None
class ForecastReq(BaseModel):
    assets: list[AssetSeries] = Field(max_length=2000); horizons: list[int] = Field(default=[30, 90, 180], max_length=6); threshold: float = Field(default=40, ge=0, le=100)
class Event(BaseModel):
    t: str; lat: float = Field(default=0, ge=-90, le=90); lng: float = Field(default=0, ge=-180, le=180); severity: Optional[Literal["low", "medium", "high", "critical"]] = None
class TrendReq(BaseModel):
    events: list[Event] = Field(max_length=50000); weeks: int = Field(default=26, ge=8, le=104)
class AnomalyAsset(BaseModel):
    id: str; incidents_90d: float; open_critical: float; score_drop_90d: float; days_since_inspection: float; latest_score: Optional[float] = None
class AnomalyReq(BaseModel):
    assets: list[AnomalyAsset] = Field(max_length=20000)
class GeoReq(BaseModel):
    events: list[Event] = Field(max_length=50000); cell_km: float = Field(default=1.0, ge=0.2, le=20)
class TrainReq(BaseModel):
    assets: list[AssetSeries] = Field(max_length=5000)
class EvalReq(BaseModel):
    assets: list[AssetSeries] = Field(max_length=5000); version: str = Field(max_length=32); after: float = Field(ge=0)
class PredictReq(BaseModel):
    assets: list[AssetSeries] = Field(max_length=2000); horizon_days: int = Field(default=30, ge=1, le=365); version: str = Field(max_length=32)

def build_router(guard, models_dir: str, clock=time.time) -> APIRouter:
    r = APIRouter(prefix="/analytics", dependencies=[Depends(guard)])

    @r.post("/health-forecast")
    def health_forecast(b: ForecastReq):
        now = clock()
        return {"items": [{"id": a.id, **forecast.forecast_asset([p.model_dump() for p in a.points], sorted(set(b.horizons)), b.threshold, a.reset_at, now)} for a in b.assets]}

    @r.post("/incident-trend")
    def incident_trend(b: TrendReq):
        return trend.incident_trend([e.model_dump() for e in b.events], b.weeks, clock())

    @r.post("/anomalies")
    def anomalies(b: AnomalyReq):
        return anomaly.detect([a.model_dump() for a in b.assets])

    @r.post("/geo-risk")
    def geo(b: GeoReq):
        return georisk.risk([e.model_dump() for e in b.events], b.cell_km, clock())

    @r.post("/next-score/train")
    def train(b: TrainReq):
        return nextscore.train([a.model_dump() for a in b.assets], models_dir)

    @r.post("/next-score/evaluate")
    def evaluate(b: EvalReq):
        try:
            res = nextscore.evaluate([a.model_dump() for a in b.assets], b.version, b.after, models_dir)
        except ValueError as e:
            raise HTTPException(400, str(e))
        if res["status"] == "model_not_found":
            raise HTTPException(404, res["reason"])
        return res

    @r.post("/next-score/predict")
    def predict(b: PredictReq):
        try:
            res = nextscore.predict([a.model_dump() for a in b.assets], b.horizon_days, b.version, models_dir, clock())
        except ValueError as e:
            raise HTTPException(400, str(e))
        if res["status"] == "model_not_found":
            raise HTTPException(404, res["reason"])
        return res

    return r
