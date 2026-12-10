"""The ten detection capabilities CivicSight promises, and whether any loaded model can actually deliver each one.

A capability is 'available' only when a ready model exposes at least one label that maps onto the taxonomy labels that
capability needs. Nothing here runs inference, and 'available' is NOT an accuracy claim: it means a model that can emit the
label is loaded. Accuracy comes only from an evaluation report on the model (see evaluate.py)."""

# datasets: starting points to look at, not endorsements. Check each licence and fit to local imagery before training.
CAPABILITIES: list[dict] = [
    {"id": "pothole", "title": "Pothole detection", "labels": ["pothole"], "needs": "Road images with pothole boxes or masks.",
     "datasets": ["RDD2022 (class D40)", "Local dashcam / survey imagery"]},
    {"id": "road_crack", "title": "Road crack detection", "labels": ["longitudinal_crack", "transverse_crack", "alligator_crack"],
     "needs": "Road images with crack boxes by type.", "datasets": ["RDD2022 (D00, D10, D20)", "Local survey imagery"]},
    {"id": "road_damage_class", "title": "Road damage classification (minor / moderate / severe)",
     "labels": ["pothole", "longitudinal_crack", "transverse_crack", "alligator_crack", "surface_damage"],
     "needs": "Any road-damage model. The grade is derived from an uncalibrated size heuristic, not from a trained grading model.",
     "datasets": ["Needs engineer-graded labels (e.g. PCI-rated segments) to train a real grading model"]},
    {"id": "garbage", "title": "Garbage detection", "labels": ["garbage"], "needs": "Street-level images with waste boxes.",
     "datasets": ["TACO (litter)", "Local street imagery"]},
    {"id": "waterlogging", "title": "Waterlogging detection", "labels": ["waterlogging"],
     "needs": "Road images with standing-water regions. No standard public dataset is bundled; this usually needs your own labelled monsoon imagery.",
     "datasets": ["Local labelled imagery"]},
    {"id": "streetlight", "title": "Streetlight detection", "labels": ["streetlight_damage"],
     "needs": "Day imagery of damaged poles/fixtures. Judging non-functional lamps needs night imagery with labels.",
     "datasets": ["Local labelled imagery (no standard public set vouched for)"]},
    {"id": "building_defect", "title": "Building defect detection", "labels": ["building_crack", "building_damage"],
     "needs": "Facade / structural images with visible-crack boxes.", "datasets": ["SDNET2018 (concrete crack classification)", "Local inspection imagery"]},
    {"id": "bridge_inspection", "title": "Bridge inspection",
     "labels": ["bridge_crack", "bridge_corrosion", "bridge_spalling", "bridge_efflorescence", "bridge_defect"],
     "needs": "Bridge / pier imagery with defect boxes (crack, corrosion, spalling, efflorescence).", "datasets": ["CODEBRIM", "Local drone / inspection imagery"]},
    {"id": "traffic", "title": "Traffic object detection (cars, buses, trucks, pedestrians)", "labels": ["vehicle", "pedestrian"],
     "needs": "A general detector. COCO-trained YOLO weights already emit car, bus, truck, motorcycle and person.", "datasets": ["COCO"]},
    {"id": "pipeline_leak", "title": "Pipeline inspection (visible leakage indicators)", "labels": ["pipeline_leak"],
     "needs": "Pipe / joint imagery with leak-indicator boxes. Only visible indicators are detectable from images; no standard public set is bundled.",
     "datasets": ["Local labelled imagery"]},
]


def coverage(entries: list) -> dict:
    """entries: registry Entry objects. Returns per-capability status and which model ids can serve it."""
    ready: list[tuple[str, set[str]]] = []
    for e in entries:
        r = e.detector.readiness()
        if not r.ready:
            continue
        ready.append((e.id, {t for l in r.labels if (t := e.detector.mapper.to_taxonomy(l))}))
    out = []
    for c in CAPABILITIES:
        served = []
        for mid, tax in ready:
            hit = [l for l in c["labels"] if l in tax]
            if hit:
                served.append({"model_id": mid, "labels": hit})
        have = served
        if not ready:
            status, msg = "no_model_ready", "No detection model is loaded, so this cannot run."
        elif have:
            status = "available"
            msg = "A loaded model can emit these labels. Accuracy is unknown unless the model has an evaluation report."
        else:
            status, msg = "model_missing", "No loaded model emits labels for this. Train or add one (see needs / datasets)."
        out.append({"id": c["id"], "title": c["title"], "status": status, "message": msg, "labels": c["labels"], "served_by": have,
                    "needs": c["needs"], "datasets": c["datasets"]})
    n_ok = sum(1 for o in out if o["status"] == "available")
    return {"capabilities": out, "available": n_ok, "total": len(out),
            "note": "'available' means a loaded model can output the label, not that it is accurate. Per-model evaluation is shown under /models."}
