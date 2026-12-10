import hmac
from typing import Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from . import media, pipeline, tracker, compare as cmp
from .config import Settings
from .detector import Detector, DetectorNotReady
from .registry import UnknownModel, create_registry
from .exif import extract_gps
from .schemas import CompareResult, FrameResult, ImageResult, Readiness, VideoResult
from .taxonomy import TAXONOMY
from .capabilities import coverage
from .analytics.api import build_router
from .predict.api import build_router as build_risk_router


def create_app(settings: Optional[Settings] = None, detector: Optional[Detector] = None) -> FastAPI:
    s = settings or Settings.from_env()
    reg = create_registry(s, detector)
    app = FastAPI(title="CivicSight Vision Service", version="0.1.0")

    def guard(x_service_token: str = Header(default="")):
        # Fail closed: without a configured token the detection endpoints are not callable.
        if not s.service_token or not hmac.compare_digest(x_service_token, s.service_token):
            raise HTTPException(401, "Invalid or missing service token")

    @app.exception_handler(UnknownModel)
    async def _um(_, exc: UnknownModel):
        return JSONResponse(status_code=404, content={"detail": f"Unknown model id: {exc.args[0]}"})

    def conf(v: Optional[float]) -> float:
        if v is None:
            return s.min_confidence
        if not 0.05 <= v <= 0.95:
            raise HTTPException(400, "min_confidence must be between 0.05 and 0.95")
        return v

    @app.exception_handler(DetectorNotReady)
    async def _nr(_, exc: DetectorNotReady):
        return JSONResponse(status_code=503, content={"error": "model_not_ready", "readiness": exc.readiness.model_dump()})

    def scale(v: Optional[float]) -> Optional[float]:
        if v is None:
            return None
        if not 0.001 <= v <= 1000:
            raise HTTPException(400, "mm_per_pixel must be between 0.001 and 1000")
        return v

    app.include_router(build_router(guard, s.models_dir))
    app.include_router(build_risk_router(guard, s.models_dir))

    @app.get("/health")
    def health():
        # Liveness only. It says nothing about whether a model is usable — see /ready.
        return {"status": "ok"}

    @app.get("/ready", response_model=Readiness)
    def ready(model_id: Optional[str] = None, _: None = Depends(guard)):
        return reg.get(model_id).detector.readiness()

    @app.get("/models")
    def models(_: None = Depends(guard)):
        return {"default": reg.default_id, "models": reg.describe(), "default_min_confidence": s.min_confidence}

    @app.get("/capabilities")
    def capabilities(_: None = Depends(guard)):
        return coverage(list(reg._by_id.values()))

    @app.get("/taxonomy")
    def taxonomy():
        return TAXONOMY

    @app.post("/detect/image", response_model=ImageResult)
    async def detect_image(file: UploadFile = File(...), model_id: Optional[str] = Form(None), min_confidence: Optional[float] = Form(None), mm_per_pixel: Optional[float] = Form(None), _: None = Depends(guard)):
        entry = reg.get(model_id); det = entry.detector; mc = conf(min_confidence); mpp = scale(mm_per_pixel)
        data = await file.read(s.max_image_bytes + 1)
        if len(data) > s.max_image_bytes:
            raise HTTPException(413, "Image too large")
        try:
            bgr, pil = media.decode_image(data)
        except media.MediaError as e:
            raise HTTPException(415, str(e))
        (dets, skipped), ms = pipeline.timed(pipeline.run_frame, det, bgr, mc, mpp)
        r = det.readiness()
        h, w = bgr.shape[:2]
        return ImageResult(model_id=entry.id, model_name=r.model_name, model_version=r.model_version, width=w, height=h, detections=dets,
                           skipped_labels=skipped, gps=extract_gps(pil), traffic=pipeline.traffic_for(dets), inference_ms=round(ms, 1), mm_per_pixel=mpp)

    @app.post("/detect/video", response_model=VideoResult)
    async def detect_video(file: UploadFile = File(...), sample_seconds: Optional[float] = Form(None), model_id: Optional[str] = Form(None), min_confidence: Optional[float] = Form(None), mm_per_pixel: Optional[float] = Form(None), _: None = Depends(guard)):
        entry = reg.get(model_id); det = entry.detector; mc = conf(min_confidence); mpp = scale(mm_per_pixel)
        data = await file.read(s.max_video_bytes + 1)
        if len(data) > s.max_video_bytes:
            raise HTTPException(413, "Video too large")
        every = sample_seconds if sample_seconds and 0.1 <= sample_seconds <= 60 else s.video_sample_seconds
        det.readiness()  # raises DetectorNotReady early, before decoding anything
        r = det.readiness()
        if not r.ready:
            raise DetectorNotReady(r)
        frames: list[FrameResult] = []
        meta = {"fps": 0.0, "width": 0, "height": 0, "duration_s": 0.0}
        try:
            for idx, ts, frame, meta in media.iter_video_frames(data, every, s.max_video_frames):
                dets, _skipped = pipeline.run_frame(det, frame, mc, mpp)
                frames.append(FrameResult(frame_index=idx, timestamp_s=round(ts, 2), detections=dets, traffic=pipeline.traffic_for(dets)))
        except media.MediaError as e:
            raise HTTPException(415, str(e))
        unique = tracker.assign_ids([f.detections for f in frames])
        by_label: dict[str, int] = {}
        for f in frames:
            for d in f.detections:
                by_label[d.label] = by_label.get(d.label, 0) + 1
        peak = max((f.traffic["vehicle_count"] for f in frames if f.traffic), default=0)
        return VideoResult(model_id=entry.id, model_name=r.model_name, model_version=r.model_version, width=meta["width"], height=meta["height"],
                           fps=round(meta["fps"], 2), duration_s=round(meta["duration_s"], 2), frames_analyzed=len(frames), frames=frames,
                           summary={"detections_by_label": by_label, "peak_vehicle_count_in_a_frame": peak, "approx_unique_by_label": unique},
                           note="Frames are sampled and analysed independently without object tracking; counts are per-frame detections. approx_unique_by_label comes from greedy box-overlap matching between sampled frames and over-counts when the camera or objects move quickly.")

    @app.post("/compare/images", response_model=CompareResult)
    async def compare_images(master: UploadFile = File(...), current: UploadFile = File(...), sensitivity: int = Form(40), _: None = Depends(guard)):
        if not 5 <= sensitivity <= 120:
            raise HTTPException(400, "sensitivity must be between 5 and 120")
        out = []
        for f in (master, current):
            data = await f.read(s.max_image_bytes + 1)
            if len(data) > s.max_image_bytes:
                raise HTTPException(413, "Image too large")
            try:
                out.append(media.decode_image(data)[0])
            except media.MediaError as e:
                raise HTTPException(415, str(e))
        return cmp.compare(out[0], out[1], sensitivity)

    return app


def app_factory() -> FastAPI:  # uvicorn app.main:app_factory --factory
    return create_app()
