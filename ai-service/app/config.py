import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    backend: str                  # "disabled" (default) | "ultralytics"
    weights_path: str
    class_map_path: str           # optional JSON {"model_label": "civicsight_label"}
    eval_report_path: str         # optional JSON produced by evaluate.py
    min_confidence: float
    service_token: str
    max_image_bytes: int
    max_video_bytes: int
    max_video_frames: int
    video_sample_seconds: float
    models_dir: str = "./models"
    models_json: str = ""            # optional model registry: JSON list of {id,label,weights,class_map,eval_report}

    @staticmethod
    def from_env() -> "Settings":
        e = os.environ.get
        return Settings(
            backend=(e("CS_DETECTOR_BACKEND", "disabled") or "disabled").strip().lower(),
            weights_path=e("CS_MODEL_WEIGHTS", ""),
            class_map_path=e("CS_CLASS_MAP", ""),
            eval_report_path=e("CS_MODEL_EVAL_REPORT", ""),
            min_confidence=float(e("CS_MIN_CONFIDENCE", "0.25")),
            service_token=e("AI_SERVICE_TOKEN", ""),
            max_image_bytes=int(e("CS_MAX_IMAGE_BYTES", str(15 * 1024 * 1024))),
            max_video_bytes=int(e("CS_MAX_VIDEO_BYTES", str(200 * 1024 * 1024))),
            max_video_frames=int(e("CS_MAX_VIDEO_FRAMES", "60")),
            video_sample_seconds=float(e("CS_VIDEO_SAMPLE_SECONDS", "1.0")),
            models_dir=e("CS_MODELS_DIR", "./models"),
            models_json=e("CS_MODELS", ""),
        )
