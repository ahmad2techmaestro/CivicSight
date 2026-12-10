# CivicSight AI: modules and stack (verified against the repository)

The original proposal lists a target stack. This file records what is actually in the code today. Where the proposal and the code differ, the code is described.

## The ten modules

The sidebar is grouped by these modules (`client/src/lib/nav.ts`).

| # | Module | Pages and APIs | State |
|---|---|---|---|
| 1 | Smart Dashboard | Dashboard, `/api/analytics` | Working: KPIs and city overview from records |
| 2 | Infrastructure Registry | Infrastructure, `/api/assets` | Working: roads, bridges, buildings, pipelines, drainage, streetlights, traffic, public assets |
| 3 | GIS Command Center | GIS Command Map, Digital Twin, PostGIS mirror, geofences | Working: MapLibre + OSM, heatmaps, geofencing, CesiumJS twin |
| 4 | AI Detection Studio | AI Detection Studio, Review Queue, `/api/detections` | Working with a human review step. Detector backend is pluggable; **no YOLO weights are bundled** (see stack) |
| 5 | Real-Time Monitoring | Live Monitoring, Notifications, Socket.IO, BullMQ | Working for events, alerts, camera records and device-supplied sensor readings (HTTP ingest with per-device keys and alert rules). **No live video streaming; MQTT bridge optional (tested with an in-process broker only); no LoRaWAN; not tested with real hardware** |
| 6 | Predictive Intelligence | Predictive, `/api/predictive`, `/api/risk` | Working, labelled prototype: models trained on a simulated city, not validated on real outcomes |
| 7 | AI Agent Center | Agentic AI Center, Assistant, Research & Evidence | Working: LangGraph supervisor and specialists with human approval; assistant records-only unless an LLM key is set |
| 8 | Maintenance Center | Work Orders, SLA Monitoring, Emergency Response | Working: proposals need manager approval |
| 9 | Reports & Intelligence | Reports, Analytics | Working: PDF reports from stored records |
| 10 | Citizen & Department Portal | Public Report/Track pages, Issues (complaints), Departments, field panel | Working. Signed-out residents can report and track; reports are unverified until staff review. Field officers use a responsive panel that can be installed as a PWA (app shell only, no offline visit queue) |

## Technology stack: proposed vs. actual

| Layer | Proposed | Actual | Gap |
|---|---|---|---|
| Frontend | React, TypeScript, Tailwind | React 19, TypeScript, Tailwind v4, Vite, TanStack Query, Zustand | none |
| UI components | shadcn/ui | Custom components (`components/ui.tsx`) and CSS tokens; lucide icons, Recharts, framer-motion | **shadcn/ui is not used** |
| Backend | Node, Express | Node 22, Express 5, TypeScript, zod, pino | none |
| Primary DB | MongoDB | MongoDB (Mongoose) | none |
| Geospatial | PostgreSQL + PostGIS | PostGIS mirror of assets and incidents | none |
| AI backend | Python + FastAPI | FastAPI analytics and CV service | none |
| Computer vision | YOLO, OpenCV, PyTorch | OpenCV is a dependency. `ultralytics` and `torch` are **optional** (`ai-service/requirements-ml.txt`), and no weights ship with the project | YOLO runs only if you install it and supply licensed weights |
| ML | scikit-learn, XGBoost | scikit-learn, XGBoost, joblib | none |
| Agentic AI | LangGraph, LangChain | `@langchain/langgraph` and `@langchain/core`; tool calls are made by deterministic nodes, not chosen by an LLM | no LLM-driven agent planning |
| LLM | LLM API or open-source | Anthropic API, optional; off when no key is set | none by design |
| RAG | Embeddings + vector DB | BM25 always; with an embeddings provider, hybrid BM25 + vectors (Qdrant if configured, else in-process cosine) | no embedding model is bundled, so out of the box it is BM25 only |
| Vector DB | Qdrant | Optional Qdrant index (`QDRANT_URL`, compose profile `vector`); MongoDB stays the system of record. Off by default | Needs an embeddings provider; none is bundled |
| Real-time | Socket.IO | Socket.IO with Redis adapter | none |
| Background jobs | Redis + BullMQ | Redis + BullMQ | none |
| Maps | MapLibre + OSM | MapLibre GL | none |
| 3D twin | CesiumJS | CesiumJS | none |
| Deployment | Docker + Render/Vercel | `docker-compose.yml` (mongo, redis, postgis, ai-service, server, client) and Dockerfiles; see `docs/DEPLOYMENT.md` | Render/Vercel configs are not included and were not tested |

## Known gaps, in priority order

1. ~~Qdrant vector search~~ built as an optional index. Not yet evaluated with a real embedding model, so its retrieval quality is unmeasured.
2. ~~Retraining from real inspection history~~ done: see the retraining section in the README.
3. Real YOLO weights and a documented install path for the optional detector.
4. ~~Audit-log viewer~~ done (Audit Trail page).
5. ~~Installable field app~~ done as an app-shell PWA; an offline queue for field visits is not built.
6. Native-speaker review of the Hindi strings (cannot be done by the AI).
7. LoRaWAN bridge for devices (HTTP ingest and an optional MQTT bridge exist), and tests with real hardware and a production broker.
8. Citizen portal: SMS/email confirmation, duplicate-report merging, EXIF stripping for photos.
