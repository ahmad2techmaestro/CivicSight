"""Model registry: several detectors selectable per request. Nothing here fabricates a model: an entry whose weights are
missing simply reports its own not-ready status."""
import json
import re
from dataclasses import dataclass, replace
from typing import Optional

from .config import Settings
from .detector import Detector, UltralyticsDetector, create_detector

_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")


class UnknownModel(KeyError):
    pass


@dataclass
class Entry:
    id: str
    label: str
    detector: Detector


class Registry:
    def __init__(self, entries: list[Entry]):
        if not entries:
            raise ValueError("Registry needs at least one entry")
        self._by_id = {e.id: e for e in entries}
        self.default_id = entries[0].id

    def get(self, model_id: Optional[str]) -> Entry:
        e = self._by_id.get(model_id or self.default_id)
        if e is None:
            raise UnknownModel(model_id)
        return e

    def describe(self) -> list[dict]:
        out = []
        for e in self._by_id.values():
            r = e.detector.readiness()
            out.append({"id": e.id, "label": e.label, "default": e.id == self.default_id, "ready": r.ready, "status": r.status, "message": r.message,
                        "model_name": r.model_name, "model_version": r.model_version, "labels": r.labels,
                        "inference_verified": r.inference_verified, "evaluation": r.evaluation})
        return out


def parse_models(raw: str) -> list[dict]:
    try:
        items = json.loads(raw)
    except json.JSONDecodeError as e:
        raise ValueError(f"CS_MODELS is not valid JSON: {e.msg}") from e
    if not isinstance(items, list) or not items:
        raise ValueError("CS_MODELS must be a non-empty JSON list")
    seen: set[str] = set()
    for it in items:
        if not isinstance(it, dict) or not _ID.match(str(it.get("id", ""))):
            raise ValueError("Each CS_MODELS entry needs an id matching [a-z0-9][a-z0-9_-]{0,39}")
        if it["id"] in seen:
            raise ValueError(f"Duplicate model id: {it['id']}")
        seen.add(it["id"])
        if not it.get("weights"):
            raise ValueError(f"Model {it['id']} has no weights path")
    return items


def create_registry(s: Settings, detector: Optional[Detector] = None) -> Registry:
    if detector is not None:  # tests inject a single detector
        return Registry([Entry("default", "Default model", detector)])
    if s.models_json.strip():
        if s.backend != "ultralytics":
            raise ValueError("CS_MODELS requires CS_DETECTOR_BACKEND=ultralytics")
        return Registry([Entry(it["id"], str(it.get("label") or it["id"]),
                               UltralyticsDetector(replace(s, weights_path=it["weights"], class_map_path=it.get("class_map", s.class_map_path),
                                                           eval_report_path=it.get("eval_report", ""))))
                         for it in parse_models(s.models_json)])
    return Registry([Entry("default", "Default model", create_detector(s))])
