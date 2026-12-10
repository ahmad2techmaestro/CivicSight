import io
import json

import pytest
from conftest import FakeDetector, jpeg, settings, TOKEN  # noqa: E402
from fastapi.testclient import TestClient

from app import severity
from app.config import Settings
from app.detector import RawDetection, UltralyticsDetector, create_detector
from app.exif import extract_gps
from app.main import create_app
from app.taxonomy import ClassMapper
from conftest import H, TOKEN, jpeg, make_client, mp4, settings
from evaluate import iou, match_image, prf
from PIL import Image


# ---- readiness / honesty -------------------------------------------------------------------------------------------
def test_health_is_liveness_only(client_disabled):
    assert client_disabled.get("/health").json() == {"status": "ok"}


def test_disabled_backend_reports_not_ready_and_refuses_detection(client_disabled):
    r = client_disabled.get("/ready", headers=H).json()
    assert r["status"] == "disabled" and r["ready"] is False and r["inference_verified"] is False
    assert r["evaluation"]["reported"] is False
    resp = client_disabled.post("/detect/image", headers=H, files={"file": ("a.jpg", jpeg(), "image/jpeg")})
    assert resp.status_code == 503 and resp.json()["error"] == "model_not_ready"
    assert "detections" not in resp.json()  # never fabricates results


def test_mock_backend_cannot_serve_requests():
    with pytest.raises(ValueError):
        create_detector(settings(backend="mock"))


@pytest.mark.parametrize("kw,status", [
    ({"weights_path": ""}, "missing_weights_path"),
    ({"weights_path": "/nonexistent/w.pt"}, "weights_not_found"),
])
def test_ultralytics_readiness_states(kw, status):
    d = UltralyticsDetector(settings(backend="ultralytics", **kw))
    assert d.readiness().status == status and d.readiness().ready is False


def test_ultralytics_missing_dependency(tmp_path, monkeypatch):
    w = tmp_path / "w.pt"; w.write_bytes(b"x")
    monkeypatch.setitem(__import__("sys").modules, "ultralytics", None)  # forces ImportError
    assert UltralyticsDetector(settings(backend="ultralytics", weights_path=str(w))).readiness().status == "dependency_missing"


def test_ultralytics_loads_with_stubbed_model_and_tracks_version(tmp_path, monkeypatch):
    w = tmp_path / "road.pt"; w.write_bytes(b"weights-bytes")
    import sys, types

    class Model:
        names = {0: "D00", 1: "D40"}
        def __init__(self, p): pass
        def predict(self, img, conf, verbose):
            class B:  # one pothole box
                xyxy = [__import__("numpy").array([10, 10, 60, 40])]; cls = [__import__("numpy").array(1)]; conf = [__import__("numpy").array(0.9)]
            class R: names = Model.names; boxes = [B()]
            return [R()]
    sys.modules["ultralytics"] = types.SimpleNamespace(YOLO=Model)
    try:
        d = UltralyticsDetector(settings(backend="ultralytics", weights_path=str(w)))
        r = d.readiness()
        assert r.ready and r.model_name == "road.pt" and len(r.model_version) == 12 and r.inference_verified is False
        out = d.detect(__import__("numpy").zeros((100, 200, 3), "uint8"))
        assert out[0].source_label == "D40" and d.readiness().inference_verified is True
    finally:
        del sys.modules["ultralytics"]


def test_incompatible_labels(tmp_path):
    import sys, types
    w = tmp_path / "x.pt"; w.write_bytes(b"1")
    class M:
        names = {0: "banana"}
        def __init__(self, p): pass
    sys.modules["ultralytics"] = types.SimpleNamespace(YOLO=M)
    try:
        assert UltralyticsDetector(settings(backend="ultralytics", weights_path=str(w))).readiness().status == "incompatible_labels"
    finally:
        del sys.modules["ultralytics"]


def test_evaluation_report_surfaced(tmp_path):
    rep = tmp_path / "r.json"; rep.write_text(json.dumps({"dataset": "my-val", "images": 100, "iou_threshold": 0.5, "precision": 0.7, "recall": 0.6, "f1": 0.65}))
    from app.detector import _eval_block
    b = _eval_block(str(rep))
    assert b["reported"] and b["dataset"] == "my-val" and b["images"] == 100
    assert _eval_block(str(tmp_path / "missing.json"))["reported"] is False


# ---- auth ----------------------------------------------------------------------------------------------------------
def test_service_token_required_and_fails_closed():
    c = make_client([])
    assert c.post("/detect/image", files={"file": ("a.jpg", jpeg(), "image/jpeg")}).status_code == 401
    assert c.post("/detect/image", headers={"X-Service-Token": "wrong"}, files={"file": ("a.jpg", jpeg(), "image/jpeg")}).status_code == 401
    nokey = TestClient(create_app(settings(service_token="")))
    assert nokey.get("/ready", headers={"X-Service-Token": ""}).status_code == 401


# ---- detection pipeline --------------------------------------------------------------------------------------------
def test_image_detection_maps_labels_clips_boxes_and_assesses_severity():
    dets = [RawDetection("D40", 0.9, (-10, 10, 100, 90)),     # pothole, clipped, large
            RawDetection("car", 0.8, (0, 0, 20, 20)),
            RawDetection("unicorn", 0.99, (0, 0, 5, 5)),       # unmapped -> skipped, not guessed
            RawDetection("D00", 0.10, (0, 0, 5, 5))]           # below min confidence
    c = make_client(dets)
    r = c.post("/detect/image", headers=H, files={"file": ("a.jpg", jpeg(200, 100), "image/jpeg")})
    assert r.status_code == 200
    j = r.json()
    assert [d["label"] for d in j["detections"]] == ["pothole", "vehicle"]
    assert j["detections"][0]["bbox"] == [0.0, 10.0, 100.0, 90.0]
    assert j["detections"][0]["severity"] == "critical" and "heuristic" in j["detections"][0]["severity_basis"]
    assert j["detections"][1]["severity"] is None
    assert j["skipped_labels"] == {"unicorn": 1}
    assert j["traffic"]["vehicle_count"] == 1 and j["model_version"] == "abc123"


def test_no_detections_is_a_valid_empty_result():
    j = make_client([]).post("/detect/image", headers=H, files={"file": ("a.jpg", jpeg(), "image/jpeg")}).json()
    assert j["detections"] == [] and j["traffic"] is None


def test_upload_validation_uses_content_not_filename():
    c = make_client([])
    assert c.post("/detect/image", headers=H, files={"file": ("evil.jpg", b"<?php echo 1;", "image/jpeg")}).status_code == 415
    assert c.post("/detect/image", headers=H, files={"file": ("a.jpg", b"\xff\xd8\xff" + b"garbage", "image/jpeg")}).status_code == 415
    assert c.post("/detect/image", headers=H, files={"file": ("a.jpg", jpeg(2000, 2000) + b"0" * 2_000_000, "image/jpeg")}).status_code == 413


def test_exif_gps_extraction():
    gps = {1: "N", 2: (12.0, 58.0, 12.0), 3: "E", 4: (77.0, 36.0, 0.0)}
    img = Image.open(io.BytesIO(jpeg(exif_gps=gps)))
    fix = extract_gps(img)
    assert fix and abs(fix.latitude - 12.97) < 0.001 and abs(fix.longitude - 77.6) < 0.001
    assert extract_gps(Image.open(io.BytesIO(jpeg()))) is None
    south = {1: "S", 2: (12.0, 0.0, 0.0), 3: "W", 4: (77.0, 0.0, 0.0)}
    f2 = extract_gps(Image.open(io.BytesIO(jpeg(exif_gps=south))))
    assert f2.latitude == -12.0 and f2.longitude == -77.0


def test_video_frame_extraction_and_limits():
    dets = [RawDetection("car", 0.9, (0, 0, 32, 24)), RawDetection("D40", 0.9, (0, 0, 10, 10))]
    c = make_client(dets, max_video_frames=2)
    r = c.post("/detect/video", headers=H, files={"file": ("v.mp4", mp4(frames=30, fps=10), "video/mp4")}, data={"sample_seconds": "1"})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["frames_analyzed"] == 2 and [f["frame_index"] for f in j["frames"]] == [0, 10]
    assert j["summary"]["detections_by_label"] == {"vehicle": 2, "pothole": 2} and j["summary"]["peak_vehicle_count_in_a_frame"] == 1
    assert "tracking" in j["note"]


def test_video_rejects_non_video_and_disabled_model(client_disabled):
    assert make_client([]).post("/detect/video", headers=H, files={"file": ("v.mp4", b"not a video at all", "video/mp4")}).status_code == 415
    assert client_disabled.post("/detect/video", headers=H, files={"file": ("v.mp4", mp4(), "video/mp4")}).status_code == 503


# ---- taxonomy / severity / traffic / evaluation ---------------------------------------------------------------------
def test_class_mapper_custom_map_validated():
    m = ClassMapper({"Crack-Long": "longitudinal_crack"})
    assert m.to_taxonomy("crack long") == "longitudinal_crack" and m.to_taxonomy("D20") == "alligator_crack" and m.to_taxonomy("zzz") is None
    with pytest.raises(ValueError):
        ClassMapper({"x": "not_in_taxonomy"})


def test_severity_bands():
    assert severity.assess("road_damage", 0.005, 0.5)[0] == "low"
    assert severity.assess("road_damage", 0.03, 0.5)[0] == "medium"
    assert severity.assess("road_damage", 0.10, 0.5)[0] == "high"
    assert severity.assess("road_damage", 0.20, 0.5)[0] == "critical"
    assert severity.assess("road_damage", 0.03, 0.9)[0] == "high"   # confidence bump
    assert severity.assess("traffic", 0.5, 0.9) == (None, None)


def test_iou_and_metrics():
    assert iou((0, 0, 10, 10), (0, 0, 10, 10)) == 1.0 and iou((0, 0, 10, 10), (20, 20, 30, 30)) == 0.0
    assert abs(iou((0, 0, 10, 10), (5, 0, 15, 10)) - 1 / 3) < 1e-9
    # 2 preds (1 good, 1 wrong label), 2 truths -> tp1 fp1 fn1 ; one-to-one matching
    tp, fp, fn = match_image([("pothole", (0, 0, 10, 10)), ("pothole", (0, 0, 10, 10))], [("pothole", (0, 0, 10, 10)), ("vehicle", (50, 50, 60, 60))], 0.5)
    assert (tp, fp, fn) == (1, 1, 1)
    assert prf(1, 1, 1) == (0.5, 0.5, 0.5) and prf(0, 0, 0) == (0.0, 0.0, 0.0)


# ───────── model registry ─────────
def test_registry_lists_models_and_rejects_unknown_id():
    from fastapi.testclient import TestClient
    c = TestClient(create_app(settings(), FakeDetector()))
    h = {"X-Service-Token": TOKEN}
    m = c.get("/models", headers=h).json()
    assert m["default"] == "default" and m["models"][0]["ready"] is True and m["models"][0]["model_name"] == "fake.pt"
    assert c.get("/ready?model_id=nope", headers=h).status_code == 404
    r = c.post("/detect/image", headers=h, files={"file": ("a.jpg", jpeg(), "image/jpeg")}, data={"model_id": "nope"})
    assert r.status_code == 404 and "Unknown model" in r.json()["detail"]


def test_models_requires_token_and_min_confidence_is_applied():
    from fastapi.testclient import TestClient
    from app.detector import RawDetection
    c = TestClient(create_app(settings(), FakeDetector([RawDetection("D40", 0.3, (10, 10, 80, 60))])))
    h = {"X-Service-Token": TOKEN}
    assert c.get("/models").status_code == 401
    f = {"file": ("a.jpg", jpeg(), "image/jpeg")}
    low = c.post("/detect/image", headers=h, files=f, data={"min_confidence": "0.1"}).json()
    high = c.post("/detect/image", headers=h, files={"file": ("a.jpg", jpeg(), "image/jpeg")}, data={"min_confidence": "0.6"}).json()
    assert len(low["detections"]) == 1 and len(high["detections"]) == 0 and low["model_id"] == "default"
    bad = c.post("/detect/image", headers=h, files={"file": ("a.jpg", jpeg(), "image/jpeg")}, data={"min_confidence": "2"})
    assert bad.status_code == 400


def test_cs_models_parsing_validates_input():
    import pytest
    from app.registry import parse_models, create_registry
    ok = parse_models('[{"id":"road-v1","label":"Road","weights":"/x/a.pt"},{"id":"bridge","weights":"/x/b.pt"}]')
    assert [m["id"] for m in ok] == ["road-v1", "bridge"]
    for bad in ('not json', '[]', '[{"id":"Bad Id","weights":"a"}]', '[{"id":"a","weights":"x"},{"id":"a","weights":"y"}]', '[{"id":"a"}]'):
        with pytest.raises(ValueError):
            parse_models(bad)
    with pytest.raises(ValueError):
        create_registry(settings(backend="disabled", models_json='[{"id":"a","weights":"x"}]'))
    reg = create_registry(settings(backend="ultralytics", models_json='[{"id":"a","weights":"/nope/a.pt"},{"id":"b","weights":"/nope/b.pt"}]'))
    d = reg.describe()
    assert [x["id"] for x in d] == ["a", "b"] and all(x["ready"] is False and x["status"] == "weights_not_found" for x in d)


# ---- CV capability coverage (garbage, waterlogging, pipeline, bridge, pedestrians, damage grade) -------------------------
def test_new_labels_map_to_taxonomy_and_categories():
    from app.taxonomy import TAXONOMY, ClassMapper
    m = ClassMapper()
    for src, want, cat in [("TACO_litter", None, None), ("trash", "garbage", "environment"), ("standing water", "waterlogging", "environment"),
                           ("Leak", "pipeline_leak", "infrastructure"), ("spalling", "bridge_spalling", "infrastructure"),
                           ("Efflorescence", "bridge_efflorescence", "infrastructure"), ("rust", "bridge_corrosion", "infrastructure"),
                           ("person", "pedestrian", "traffic"), ("wall crack", "building_crack", "infrastructure")]:
        got = m.to_taxonomy(src)
        assert got == want, src
        if want:
            assert TAXONOMY[want] == cat


def test_damage_grade_only_for_road_damage_and_traffic_breakdown():
    from app.detector import RawDetection
    dets = [RawDetection("D40", 0.9, (0, 0, 100, 50)), RawDetection("garbage", 0.9, (0, 0, 100, 50)),
            RawDetection("car", 0.8, (0, 0, 20, 20)), RawDetection("truck", 0.8, (30, 0, 60, 20)), RawDetection("person", 0.8, (70, 0, 80, 20)),
            RawDetection("bus", 0.8, (0, 60, 20, 80))]
    j = make_client(dets).post("/detect/image", headers=H, files={"file": ("a.jpg", jpeg(200, 100), "image/jpeg")}).json()
    by = {d["label"]: d for d in j["detections"] if d["label"] != "vehicle"}
    assert by["pothole"]["damage_grade"] == "severe" and by["garbage"]["damage_grade"] is None and by["pedestrian"]["severity"] is None
    t = j["traffic"]
    assert t["vehicle_count"] == 3 and t["pedestrian_count"] == 1 and t["vehicles_by_type"] == {"car": 1, "truck": 1, "bus": 1}


def test_capabilities_report_what_loaded_models_can_and_cannot_do(client_disabled):
    assert client_disabled.get("/capabilities").status_code == 401
    off = client_disabled.get("/capabilities", headers=H).json()
    assert off["total"] == 10 and off["available"] == 0 and {c["status"] for c in off["capabilities"]} == {"no_model_ready"}

    class Many(__import__("tests.conftest", fromlist=["FakeDetector"]).FakeDetector):
        def readiness(self):
            r = super().readiness(); r.labels = ["D40", "D00", "car", "person", "garbage"]; return r
    from fastapi.testclient import TestClient
    from app.main import create_app
    from tests.conftest import settings
    c = TestClient(create_app(settings(), Many()))
    on = {x["id"]: x for x in c.get("/capabilities", headers=H).json()["capabilities"]}
    assert on["pothole"]["status"] == "available" and on["road_crack"]["status"] == "available"
    assert on["garbage"]["status"] == "available" and on["traffic"]["status"] == "available"
    for k in ("waterlogging", "pipeline_leak", "bridge_inspection", "streetlight", "building_defect"):
        assert on[k]["status"] == "model_missing" and on[k]["datasets"], k


# ---- masks, measurement, tracking, compare ---------------------------------------------------------------------------
def test_segmentation_polygon_is_passed_through_and_simplified():
    from app.detector import _simplify
    assert _simplify([(0, 0), (1, 1)]) is None
    big = _simplify([(i / 500, 0.5) for i in range(500)])
    assert len(big) <= 63 and all(0 <= x <= 1 and 0 <= y <= 1 for x, y in big)
    poly = [(0.1, 0.1), (0.5, 0.1), (0.5, 0.5)]
    j = make_client([RawDetection("D40", 0.9, (20, 10, 100, 50), poly), RawDetection("D00", 0.9, (0, 0, 50, 20))]).post(
        "/detect/image", headers=H, files={"file": ("a.jpg", jpeg(200, 100), "image/jpeg")}).json()
    assert j["detections"][0]["polygon_norm"] == [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5]] and j["detections"][1]["polygon_norm"] is None


def test_measurements_are_pixels_unless_scale_supplied_and_scale_is_validated():
    c = make_client([RawDetection("D00", 0.9, (0, 0, 100, 20)), RawDetection("car", 0.9, (0, 0, 10, 10))])
    f = {"file": ("a.jpg", jpeg(200, 100), "image/jpeg")}
    a = c.post("/detect/image", headers=H, files=f).json()
    assert a["detections"][0]["measure"] == {"width_px": 100.0, "height_px": 20.0, "basis": "bounding box in pixels"} and a["detections"][1]["measure"] is None
    b = c.post("/detect/image", headers=H, files=f, data={"mm_per_pixel": "2.5"}).json()
    assert b["detections"][0]["measure"]["width_mm"] == 250.0 and b["mm_per_pixel"] == 2.5
    assert c.post("/detect/image", headers=H, files=f, data={"mm_per_pixel": "0"}).status_code == 400


def test_tracker_matches_overlapping_boxes_per_label_only():
    from app.schemas import Detection
    from app.tracker import assign_ids
    def d(label, box): return Detection(label=label, source_label=label, category="road_damage", confidence=0.9, bbox=[0, 0, 1, 1], bbox_norm=box, area_ratio=0.1)
    f1 = [d("pothole", [0.1, 0.1, 0.3, 0.3]), d("pothole", [0.6, 0.6, 0.8, 0.8])]
    f2 = [d("pothole", [0.11, 0.1, 0.31, 0.3]), d("alligator_crack", [0.1, 0.1, 0.3, 0.3])]
    out = assign_ids([f1, f2])
    assert f2[0].track_id == f1[0].track_id and f2[1].track_id not in {f1[0].track_id, f1[1].track_id}
    assert out == {"pothole": 2, "alligator_crack": 1}


def test_video_summary_has_approximate_unique_counts():
    j = make_client([RawDetection("D40", 0.9, (5, 5, 30, 30))]).post("/detect/video", headers=H, files={"file": ("v.mp4", mp4(), "video/mp4")}).json()
    assert j["summary"]["approx_unique_by_label"] == {"pothole": 1} and "over-counts" in j["note"]


def test_compare_finds_a_removed_object_and_ignores_identical_images():
    import numpy as np, cv2
    master = np.full((200, 300, 3), 120, np.uint8); cv2.rectangle(master, (200, 40), (230, 120), (250, 250, 250), -1)
    cur = np.full((200, 300, 3), 120, np.uint8)
    enc = lambda a: cv2.imencode(".jpg", a)[1].tobytes()
    c = make_client([])
    r = c.post("/compare/images", headers=H, files={"master": ("m.jpg", enc(master), "image/jpeg"), "current": ("c.jpg", enc(cur), "image/jpeg")}).json()
    assert r["verdict"] == "changes_found" and len(r["regions"]) == 1 and 0.6 < r["regions"][0]["bbox_norm"][0] < 0.8
    same = c.post("/compare/images", headers=H, files={"master": ("m.jpg", enc(master), "image/jpeg"), "current": ("c.jpg", enc(master), "image/jpeg")}).json()
    assert same["verdict"] == "no_significant_change" and same["regions"] == []
    assert c.post("/compare/images", headers=H, files={"master": ("m.jpg", enc(master), "image/jpeg"), "current": ("x.txt", b"nope", "text/plain")}).status_code == 415
    assert c.post("/compare/images", files={"master": ("m.jpg", enc(master), "image/jpeg"), "current": ("c.jpg", enc(cur), "image/jpeg")}).status_code == 401
