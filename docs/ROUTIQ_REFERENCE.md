# RoutIQ reference — what was reused

RoutIQ (Django + FastAPI + React/Leaflet, road-damage focus) was used as a design reference, not copied: the blueprint mandates Node/Express/Mongo, so the code is new.

Adopted concepts
- **Honest detector readiness** (`road_damage/detector.py`, `detectorReadiness.ts`): a `DisabledDetector` and explicit readiness states (`disabled`, `weights_not_found`, `incompatible_labels`, `ready_to_test`…), mock detector forbidden outside tests. → CivicSight's `not_configured` pattern now, and the Phase 3 vision service.
- **Pluggable detection backends** (Roboflow / Ultralytics adapters) → Phase 3 model-provider interface.
- **Damage classes** (pothole, longitudinal/transverse/alligator crack) → Phase 3 road taxonomy.
- **Stateless vision service + system-of-record API** split → same split between FastAPI AI service and Node API.
- **Temporal monitoring / quality-aware matching, evidence retention** → Phase 3/5 ideas.
