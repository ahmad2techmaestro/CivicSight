"""Single-frame traffic metrics. Counts are per frame (no tracking), so they are not unique-vehicle counts over time.
Occupancy and congestion level are heuristics without road-geometry calibration. Vehicle types come from the model's own
labels (car/bus/truck/motorcycle/bicycle); pedestrians are counted separately and never contribute to vehicle occupancy."""
from .schemas import Detection
from .taxonomy import _norm

_TYPES = {"car": "car", "bus": "bus", "truck": "truck", "motorcycle": "motorcycle", "motorbike": "motorcycle", "bicycle": "bicycle"}


def summarize(dets: list[Detection]) -> dict:
    vehicles = [d for d in dets if d.category == "traffic" and d.label == "vehicle"]
    people = [d for d in dets if d.label == "pedestrian"]
    by_type: dict[str, int] = {}
    for d in vehicles:
        t = _TYPES.get(_norm(d.source_label), "other_vehicle")
        by_type[t] = by_type.get(t, 0) + 1
    occupancy = min(1.0, sum(d.area_ratio for d in vehicles))
    level = "free" if occupancy < 0.05 else "moderate" if occupancy < 0.15 else "dense" if occupancy < 0.30 else "congested"
    return {
        "vehicle_count": len(vehicles),
        "vehicles_by_type": by_type,
        "pedestrian_count": len(people),
        "occupancy_ratio": round(occupancy, 4),
        "congestion_level": level,
        "basis": "sum of vehicle bbox area / frame area; uncalibrated heuristic",
    }
