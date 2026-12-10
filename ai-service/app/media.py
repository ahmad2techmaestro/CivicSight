"""Content validation by magic bytes (never by filename or client-declared type)."""
import io
import os
import tempfile
from typing import Iterator

import cv2
import numpy as np
from PIL import Image, UnidentifiedImageError

MAX_PIXELS = 50_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS


class MediaError(ValueError):
    pass


def sniff(data: bytes) -> str:
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[4:8] == b"ftyp":
        return "video/mp4"
    if data[:4] == b"\x1aE\xdf\xa3":
        return "video/webm"
    return "unknown"


def decode_image(data: bytes) -> tuple[np.ndarray, Image.Image]:
    if sniff(data) not in ("image/jpeg", "image/png", "image/webp"):
        raise MediaError("Unsupported or corrupt image (JPEG, PNG or WebP required).")
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as e:
        raise MediaError("Image could not be decoded.") from e
    rgb = np.asarray(img.convert("RGB"))
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), img


def iter_video_frames(data: bytes, every_s: float, max_frames: int) -> Iterator[tuple[int, float, np.ndarray, dict]]:
    if sniff(data) not in ("video/mp4", "video/webm"):
        raise MediaError("Unsupported video (MP4 or WebM required).")
    fd, path = tempfile.mkstemp(suffix=".vid")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        cap = cv2.VideoCapture(path)
        if not cap.isOpened():
            raise MediaError("Video could not be opened.")
        fps = cap.get(cv2.CAP_PROP_FPS) or 0.0
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if fps <= 0 or w <= 0 or h <= 0:
            raise MediaError("Video metadata is invalid.")
        meta = {"fps": fps, "width": w, "height": h, "duration_s": total / fps if total else 0.0}
        step = max(1, int(round(every_s * fps)))
        idx, taken = 0, 0
        while taken < max_frames:
            cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
            ok, frame = cap.read()
            if not ok:
                break
            yield idx, idx / fps, frame, meta
            taken += 1
            idx += step
            if total and idx >= total:
                break
        cap.release()
    finally:
        os.unlink(path)
