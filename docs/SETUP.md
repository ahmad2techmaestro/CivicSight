# Setup: what to configure and how to run

## 1. What you must set, and what is optional

| Setting | Required? | Where it comes from |
|---|---|---|
| `JWT_ACCESS_SECRET` (>= 32 chars) | **Yes** | You generate it: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `MONGODB_URI` | **Yes** | Local MongoDB, or an Atlas / hosted connection string (default `mongodb://127.0.0.1:27017/civicsight`) |
| `POSTGRES_URL` (PostGIS) | **Yes** for the GIS map | Local PostGIS, or Docker (`POSTGRES_PASSWORD=... docker compose up -d postgis`). Without it the map reports "not configured" |
| `AI_SERVICE_URL` + `AI_SERVICE_TOKEN` (>= 16 chars, same value on both sides) | **Yes** for predictions, risk outlook and image/video detection | You invent the token. Start the analytics service (below) |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | Yes, once | Your first super-admin login (used only by `npm run seed:admin`) |
| `CLIENT_ORIGIN`, `COOKIE_SECURE=true` | Production | Your real UI URL; `COOKIE_SECURE=true` behind HTTPS |
| `REDIS_URL` | Recommended | Local Redis or hosted (Upstash etc.). Without it background jobs run inline and are not durable |
| `LLM_API_KEY`, `LLM_MODEL` | Optional | An Anthropic API key. Without it the assistant answers from records only and says so |
| `EMBEDDINGS_URL`, `EMBEDDINGS_API_KEY`, `EMBEDDINGS_MODEL` | Optional | Any OpenAI-compatible embeddings endpoint. Without it knowledge search is keyword-only |
| `QDRANT_URL`, `QDRANT_API_KEY` | Optional | Qdrant (`docker compose --profile vector up`) or Qdrant Cloud |
| `MQTT_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD`, `MQTT_TOPIC` | Optional | Your MQTT broker (Mosquitto, EMQX, HiveMQ Cloud). Devices publish `{"key":"csd_…","readings":[{"kind":"vibration","value":3.2}]}` to `MQTT_TOPIC` (default `civicsight/ingest`). Same device key and alert rules as HTTP. Use TLS: the key in the payload is the only credential |
| `DATA_GOV_IN_API_KEY` | Optional | Free key from data.gov.in. Weather, air quality, flood and OSM sources need **no key** |
| `CS_DETECTOR_BACKEND=ultralytics`, `CS_MODEL_WEIGHTS` | Optional | YOLO weights you are licensed to use. **No weights ship with this repo**; detection is disabled without them |

Keys live only in `server/.env` / `ai-service/.env` (never in the client, never committed). The UI never shows a key. Device keys for sensors are generated in the app (Sensors & Devices) and shown once.

## 2. Run locally (no Docker)

You need Node 20+, Python 3.12+, MongoDB, PostGIS and (optionally) Redis.

```bash
# Terminal 1: analytics service
cd ai-service
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
AI_SERVICE_TOKEN=<same 16+ char token as the server> uvicorn app.main:app_factory --factory --port 8000

# Terminal 2: API
cd server && cp .env.example .env     # fill JWT_ACCESS_SECRET, POSTGRES_URL, AI_SERVICE_URL=http://127.0.0.1:8000, AI_SERVICE_TOKEN
npm install
SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_PASSWORD='ChangeMe12345' npm run seed:admin
npm run geo:resync
npm run seed:demo        # optional, clearly flagged demo data (npm run seed:demo -- --clear removes it)
npm run dev              # http://localhost:4000, docs at /api/docs

# Terminal 3: UI
cd client && npm install && npm run dev   # http://localhost:5173
```
Sign in with the seeded admin. Citizens can use `/report` and `/track` without an account.

## 3. Run with Docker
```bash
export POSTGRES_PASSWORD=... JWT_ACCESS_SECRET=... AI_SERVICE_TOKEN=...   # AI_SERVICE_TOKEN >= 16 chars
docker compose up --build        # UI on http://localhost:8080, API on :4000
docker compose exec -e SEED_ADMIN_EMAIL=you@example.com -e SEED_ADMIN_PASSWORD='ChangeMe12345' server node dist/scripts/seedAdmin.js
```
The Docker images have not been built in the development sandbox (no daemon); the CI `docker` job is the first real build.

## 3b. Citizen photos and exports
- Citizens can attach up to 3 JPEG/PNG/WebP photos (5 MB each, within 24 h of the report). They are stored under `UPLOAD_DIR` (use a persistent volume) and only staff with incident access can open them. EXIF data (which can contain GPS) is **not** stripped.
- Analytics has 7D/30D/3M/6M/12M ranges and an Export CSV button (from stored records). "Mark all read" in Notifications has a real Undo.

## 4. Check it works
- `GET /api/iot/mqtt/status` says `not_configured` until `MQTT_URL` is set.
- `GET /api/live/status` shows Redis and queue mode.
- `GET /api/gis/status` should say `inSync: true`.
- The assistant panel says "Records only" until `LLM_API_KEY` is set.
- Tests: `cd server && npm test` (needs Mongo, PostGIS, Redis, the analytics service and optionally Qdrant; see README "Tests"), `cd ai-service && pytest`.

## Packaging note

Use `scripts/package.sh` to create a zip. Its exclude patterns are anchored, and it fails if
`server/src/models` is not in the archive. A broad `*/models/*` pattern (meant for the
ai-service weights folder) would also drop the backend's Mongoose models and break
`npm run build` with `TS2307: Cannot find module '../../models/Asset.js'`.
