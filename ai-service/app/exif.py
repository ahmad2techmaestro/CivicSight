from typing import Optional
from PIL import Image
from .schemas import GpsFix


def _to_deg(v) -> float:
    d, m, s = (float(x) for x in v)
    return d + m / 60.0 + s / 3600.0


def extract_gps(img: Image.Image) -> Optional[GpsFix]:
    try:
        gps = img.getexif().get_ifd(0x8825)
    except Exception:
        return None
    if not gps or 2 not in gps or 4 not in gps:
        return None
    try:
        lat = _to_deg(gps[2]) * (-1 if gps.get(1) == "S" else 1)
        lon = _to_deg(gps[4]) * (-1 if gps.get(3) == "W" else 1)
    except (TypeError, ValueError, ZeroDivisionError):
        return None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
        return None
    return GpsFix(latitude=round(lat, 6), longitude=round(lon, 6))
