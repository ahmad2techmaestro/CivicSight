# CivicSight AI

Infrastructure monitoring and decision support for city operations teams. It brings asset records, citizen complaints, computer-vision detections, GIS maps, IoT sensor data and forecasting into one role-based web app.

Predictions and AI output are always labelled as such. When there is not enough data, or an integration is not configured, the app says so instead of guessing.

## Features

- **Assets and incidents:** inspections, health history, maintenance tasks, SLA tracking, audit log.
- **Citizen portal:** public report form with photos and a tracking code, no login needed.
- **Computer vision:** image and video analysis through a pluggable detector (YOLO weights are supplied by you), with a human review queue.
- **GIS and 3D twin:** PostGIS-backed map, geofences, spatial queries.
- **Predictive analytics:** health forecasts, incident trends, anomaly detection and geographic risk, each with its method, interval and minimum data requirement.
- **Agentic AI and assistant:** supervised multi-agent investigations. Every consequential action needs human approval.
- **IoT:** per-device API keys over HTTP, plus an optional MQTT bridge.
- **Security:** JWT with rotating refresh tokens, six RBAC roles, rate limiting, request sanitising.
- **Interface:** three themes (glass, sage, night), responsive layout, command launcher (`Ctrl+K`).

## Architecture

| Component | Stack | Role |
|---|---|---|
| `client/` | React 19, Vite, Tailwind v4, TanStack Query, MapLibre | Web UI |
| `server/` | Node 22, Express, MongoDB (Mongoose), Redis/BullMQ, Socket.IO | API, system of record |
| `ai-service/` | Python 3.12, FastAPI, scikit-learn, optional Ultralytics | Analytics and vision |
| PostGIS | PostgreSQL 16 | Spatial mirror of MongoDB data |

MongoDB is the source of truth. PostGIS is rebuilt from it with `npm run geo:resync`.

## Quick start (Docker)

Requires Docker with Compose.

1. Create a `.env` file in the project root:

   ```env
   POSTGRES_PASSWORD=choose-a-password
   AI_SERVICE_TOKEN=at-least-16-characters
   JWT_ACCESS_SECRET=at-least-32-random-characters
   ```

   Generate secrets with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

2. Start everything:

   ```bash
   docker compose up -d --build
   ```

3. Create the first admin and sync the map data:

   ```bash
   docker compose exec -e SEED_ADMIN_EMAIL=you@example.com -e SEED_ADMIN_PASSWORD='ChangeMe12345' server node dist/scripts/seedAdmin.js
   docker compose exec server node dist/scripts/geoResync.js
   ```

4. Optional demo data (clearly flagged, results on it are not real):

   ```bash
   docker compose exec server node dist/scripts/seedDemo.js
   ```

| Service | URL |
|---|---|
| Web UI | http://localhost:8080 |
| API | http://localhost:4000 |
| API docs | http://localhost:4000/api/docs |

For a local development setup (Node, Python, no Docker for the app), see [docs/SETUP.md](docs/SETUP.md).

## Configuration

Only three variables are required. Everything else is optional, and a missing optional key shows as "not configured" in the UI.

| Variable | Enables |
|---|---|
| `LLM_API_KEY`, `LLM_MODEL` | Written summaries in the assistant and reports |
| `EMBEDDINGS_*`, `QDRANT_URL` | Semantic knowledge search |
| `DATA_GOV_IN_API_KEY` | data.gov.in open data |
| `MQTT_URL` and related | Sensor ingestion over MQTT |
| `CS_DETECTOR_BACKEND=ultralytics`, `CS_MODEL_WEIGHTS` | Real object detection |

The full list is in [docs/SETUP.md](docs/SETUP.md) and `server/.env.example`.

## Development

```bash
npm --prefix server test          # API tests (need MongoDB, PostGIS, Redis, analytics service)
npm run build                     # type-check and build server and client
cd ai-service && pytest           # analytics service tests
```

CI runs on every push (see `.github/workflows/ci.yml`).

## Known limitations

- No detection weights are bundled. Detection stays disabled until you provide a licensed model.
- LLM, embeddings and external data sources need your own keys and have not been exercised against live providers in testing.
- No MFA or email verification yet. Uploaded photos keep their EXIF data and are not malware-scanned.
- MQTT has been tested against an in-process broker only. LoRaWAN is not supported.

## Documentation

[Setup](docs/SETUP.md) · [Architecture](docs/ARCHITECTURE.md) · [Features](docs/FEATURES.md) · [Security](docs/SECURITY.md) · [Deployment](docs/DEPLOYMENT.md) · [Free-tier hosting](docs/DEPLOY-FREE.md)