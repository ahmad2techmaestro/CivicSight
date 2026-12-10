from typing import Literal, Optional
from pydantic import BaseModel, Field

Category = Literal["road_damage", "traffic", "infrastructure", "environment"]
Severity = Literal["low", "medium", "high", "critical"]


class Detection(BaseModel):
    label: str                       # CivicSight taxonomy label
    source_label: str                # label emitted by the model
    category: Category
    confidence: float = Field(ge=0, le=1)
    bbox: list[float]                # [x1, y1, x2, y2] in pixels
    bbox_norm: list[float]           # same, normalised 0..1
    area_ratio: float
    severity: Optional[Severity] = None
    severity_basis: Optional[str] = None
    polygon_norm: Optional[list[list[float]]] = None   # segmentation outline [[x,y],...] normalised 0..1, only when the model is a segmentation model
    measure: Optional[dict] = None                      # box-based size; millimetres only when the caller supplied a pixel scale
    track_id: Optional[int] = None                      # video only: id from a simple frame-to-frame matcher (approximate)
    damage_grade: Optional[Literal["minor", "moderate", "severe"]] = None   # road damage only; derived from severity


class Readiness(BaseModel):
    status: str
    backend: str
    ready: bool
    message: str
    model_name: Optional[str] = None
    model_version: Optional[str] = None
    labels: list[str] = []
    # Always False until a real inference has completed successfully in this process.
    inference_verified: bool = False
    evaluation: dict = {"reported": False, "note": "No evaluation report supplied. Do not treat this model as production-ready."}


class GpsFix(BaseModel):
    latitude: float
    longitude: float
    source: str = "exif"


class ImageResult(BaseModel):
    model_id: Optional[str] = None
    model_name: Optional[str]
    model_version: Optional[str]
    width: int
    height: int
    detections: list[Detection]
    skipped_labels: dict[str, int] = {}
    gps: Optional[GpsFix] = None
    traffic: Optional[dict] = None
    inference_ms: float
    mm_per_pixel: Optional[float] = None


class FrameResult(BaseModel):
    frame_index: int
    timestamp_s: float
    detections: list[Detection]
    traffic: Optional[dict] = None


class VideoResult(BaseModel):
    model_id: Optional[str] = None
    model_name: Optional[str]
    model_version: Optional[str]
    width: int
    height: int
    fps: float
    duration_s: float
    frames_analyzed: int
    frames: list[FrameResult]
    summary: dict
    note: str


class ChangeRegion(BaseModel):
    bbox_norm: list[float]
    area_ratio: float


class CompareResult(BaseModel):
    width: int
    height: int
    changed_ratio: float
    regions: list[ChangeRegion]
    verdict: Literal["no_significant_change", "changes_found"]
    note: str
