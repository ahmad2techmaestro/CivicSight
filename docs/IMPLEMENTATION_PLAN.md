# Implementation plan
Phase 1 (done): monorepo, Express+Mongoose API, JWT + refresh rotation, RBAC (6 roles), audit log, Swagger, Socket.IO auth layer, React shell with 14-page navigation, dashboard from live aggregates, admin user management, Docker/CI.
Phase 2 (done): asset model with inspections/history, incident CRUD, maintenance approval workflow, PostGIS mirror + spatial queries (nearby, DBSCAN clusters, hotspots, risk zones), MapLibre GIS map. Media upload deferred to Phase 3.
Phase 3 (done, pending real-weights validation): FastAPI vision service, replaceable detectors with readiness states (RoutIQ pattern), secure upload, video frame sampling, model-version tracking, evaluation harness, human-gated incidents.
Phase 4 (done): BullMQ/Redis jobs with inline fallback, async detection lifecycle, Socket.IO rooms + event producers, notifications + alert rules, Live Monitoring UI.
Phase 5 (done, live APIs unverified in sandbox): evidence adapters + catalogue, dataset import, provenance/verification workflow, incident context, Research & Evidence UI.
Phase 6 (done): Python analytics + trained-model pipeline with deploy gate, prediction history/outcomes, priorities, Predictive Intelligence UI.
Phase 7 (done, real LLM unverified): knowledge base/RAG, LangGraph supervisor + specialists, HITL approvals, resumable runs, Agentic AI Center UI.
Phase 5: external data adapters (data.gov.in, IMD, CPCB, OSM, Copernicus…) with attribution/freshness; evidence engine.
Phase 6: training pipeline, evaluation, versioned predictions kept separate from observations.
Phase 7: LangGraph supervisor + 9 specialists, RAG, human-in-the-loop approvals, provider abstraction.
Phase 8 (done; Docker build + real-DB load test unverified): PDF reports, hardening, backups, security tests, deploy docs.
