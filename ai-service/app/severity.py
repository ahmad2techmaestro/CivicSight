"""Severity is a transparent HEURISTIC, not a calibrated engineering assessment.

For road/infrastructure defects: the fraction of the image covered by the detection box, bumped one level when the
model confidence is >= 0.85. It does not know real-world scale (no camera calibration), so treat it as a triage hint
that a human inspector confirms.
"""
from typing import Optional

BASIS = "bbox_area_ratio heuristic (uncalibrated)"
_LEVELS = ["low", "medium", "high", "critical"]


def assess(category: str, area_ratio: float, confidence: float) -> tuple[Optional[str], Optional[str]]:
    if category == "traffic":
        return None, None
    idx = 0 if area_ratio < 0.01 else 1 if area_ratio < 0.05 else 2 if area_ratio < 0.15 else 3
    if confidence >= 0.85 and idx < 3:
        idx += 1
    return _LEVELS[idx], BASIS


_GRADE = {"low": "minor", "medium": "moderate", "high": "severe", "critical": "severe"}


def damage_grade(category: str, severity: Optional[str]) -> Optional[str]:
    """Minor / moderate / severe for road damage. A relabelling of the uncalibrated severity heuristic, not a PCI score."""
    return _GRADE.get(severity or "") if category == "road_damage" else None
