import io
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings  # noqa: E402
from app.detector import RawDetection  # noqa: E402
from app.main import create_app  # noqa: E402
from app.schemas import Readiness  # noqa: E402
from app.taxonomy import ClassMapper  # noqa: E402

TOKEN = "test-token"


def settings(**over):
    base = dict(backend="disabled", weights_path="", class_map_path="", eval_report_path="", min_confidence=0.25, service_token=TOKEN,
                max_image_bytes=2_000_000, max_video_bytes=5_000_000, max_video_frames=5, video_sample_seconds=1.0)
    base.update(over)
    return Settings(**base)


class FakeDetector:
    """TEST DOUBLE ONLY. Returns exactly the detections it is given. Never importable from the running service."""
    name, version = "fake.pt", "abc123"

    def __init__(self, dets=()):
        self.dets, self.mapper = list(dets), ClassMapper()

    def readiness(self):
        return Readiness(status="ready", backend="test", ready=True, message="test", model_name=self.name, model_version=self.version, labels=["D40"])

    def detect(self, bgr):
        return list(self.dets)


def jpeg(w=200, h=100, exif_gps=None) -> bytes:
    img = Image.fromarray(np.full((h, w, 3), 128, np.uint8))
    buf = io.BytesIO()
    if exif_gps:
        ex = Image.Exif()
        ex[0x8825] = exif_gps  # note: Pillow writes the GPS IFD from a dict
        img.save(buf, "JPEG", exif=ex)
    else:
        img.save(buf, "JPEG")
    return buf.getvalue()


def mp4(frames=30, fps=10, w=64, h=48) -> bytes:
    import os, tempfile
    fd, p = tempfile.mkstemp(suffix=".mp4"); os.close(fd)
    vw = cv2.VideoWriter(p, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    for i in range(frames):
        vw.write(np.full((h, w, 3), i * 5 % 255, np.uint8))
    vw.release()
    data = open(p, "rb").read(); os.unlink(p)
    return data


@pytest.fixture
def client_disabled():
    from fastapi.testclient import TestClient
    return TestClient(create_app(settings()))


def make_client(dets, **over):
    from fastapi.testclient import TestClient
    return TestClient(create_app(settings(**over), FakeDetector(dets)))


H = {"X-Service-Token": TOKEN}
