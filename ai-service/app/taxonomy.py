"""Maps model-specific labels onto the CivicSight taxonomy. Unknown labels are never guessed: they are reported as skipped."""
import json
import re
from typing import Optional

TAXONOMY: dict[str, str] = {
    "pothole": "road_damage", "longitudinal_crack": "road_damage", "transverse_crack": "road_damage",
    "alligator_crack": "road_damage", "surface_damage": "road_damage",
    "vehicle": "traffic", "pedestrian": "traffic",
    "building_damage": "infrastructure", "building_crack": "infrastructure",
    "bridge_defect": "infrastructure", "bridge_crack": "infrastructure", "bridge_corrosion": "infrastructure",
    "bridge_spalling": "infrastructure", "bridge_efflorescence": "infrastructure",
    "streetlight_damage": "infrastructure", "drainage_obstruction": "infrastructure", "pipeline_leak": "infrastructure",
    "garbage": "environment", "waterlogging": "environment",
}

# Includes the RDD2022/Crowdsensing codes (D00 longitudinal, D10 transverse, D20 alligator, D40 pothole) and COCO vehicle classes.
_DEFAULT_SYNONYMS = {
    "pothole": "pothole", "potholes": "pothole", "d40": "pothole",
    "longitudinal_crack": "longitudinal_crack", "longitudinal": "longitudinal_crack", "d00": "longitudinal_crack",
    "transverse_crack": "transverse_crack", "transverse": "transverse_crack", "d10": "transverse_crack",
    "alligator_crack": "alligator_crack", "alligator": "alligator_crack", "d20": "alligator_crack",
    "surface_damage": "surface_damage", "other_corruption": "surface_damage", "d44": "surface_damage",
    "car": "vehicle", "truck": "vehicle", "bus": "vehicle", "motorcycle": "vehicle", "motorbike": "vehicle", "bicycle": "vehicle", "vehicle": "vehicle",
    "person": "pedestrian", "pedestrian": "pedestrian",
    "building_damage": "building_damage", "building_crack": "building_crack", "structural_crack": "building_crack", "wall_crack": "building_crack",
    "bridge_defect": "bridge_defect", "bridge_crack": "bridge_crack", "bridge_corrosion": "bridge_corrosion", "corrosion": "bridge_corrosion", "rust": "bridge_corrosion",
    "spalling": "bridge_spalling", "bridge_spalling": "bridge_spalling", "efflorescence": "bridge_efflorescence", "bridge_efflorescence": "bridge_efflorescence",
    "streetlight_damage": "streetlight_damage", "broken_streetlight": "streetlight_damage", "drainage_obstruction": "drainage_obstruction",
    "pipeline_leak": "pipeline_leak", "leak": "pipeline_leak", "garbage": "garbage", "waste": "garbage", "trash": "garbage", "litter": "garbage",
    "waterlogging": "waterlogging", "standing_water": "waterlogging", "flooded_road": "waterlogging",
}


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", s.strip().lower()).strip("_")


class ClassMapper:
    def __init__(self, custom: Optional[dict[str, str]] = None):
        self.map = dict(_DEFAULT_SYNONYMS)
        for k, v in (custom or {}).items():
            if v not in TAXONOMY:
                raise ValueError(f"class map target '{v}' is not in the CivicSight taxonomy")
            self.map[_norm(k)] = v

    @classmethod
    def from_file(cls, path: str) -> "ClassMapper":
        if not path:
            return cls()
        with open(path, encoding="utf-8") as f:
            return cls(json.load(f))

    def to_taxonomy(self, source_label: str) -> Optional[str]:
        return self.map.get(_norm(source_label))
