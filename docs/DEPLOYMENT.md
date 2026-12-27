# Deployment

## Topology
`client` (nginx, static SPA + reverse proxy) → `server` (Node API + Socket.IO + BullMQ workers) → MongoDB (system of record), PostGIS (spatial mirror, rebuildable), Redis (queues, rate limits, Socket.IO adapter) and `ai-service` (FastAPI: detection + analytics). Only `client` should be publicly exposed; put TLS in front (load balancer or Caddy/Traefik).

> Hosting for free instead (Vercel + Render + Atlas + Neon)? See [DEPLOY-FREE.md](DEPLOY-FREE.md).

## Steps
1. Copy `server/.env.example` to `.env`; set `JWT_ACCESS_SECRET` (≥32 random chars), `POSTGRES_PASSWORD`, `AI_SERVICE_TOKEN` and the production `MONGODB_URI` (use a managed MongoDB/replica set).
2. `docker compose up -d --build`. Create the first admin: `docker compose exec server npm run seed:admin` (reads `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`). Do **not** run `seed:demo` in production.
3. Check `GET /api/health/ready` and `GET /api/gis/status` (`inSync`). If PostGIS is empty/stale run `npm run geo:resync`.
4. Optional: set `LLM_API_KEY`/`LLM_MODEL`, `EMBEDDINGS_URL`, `EXTERNAL_DATA_ENABLED=true` (+ `DATA_GOV_IN_API_KEY`). Every integration shows a "not configured" state until set.
5. YOLO weights: mount your own trained weights per `ai-service/README`; without them detection reports `model not available` rather than inventing output.

## Backup / restore
`scripts/backup.sh` (mongodump + pg_dump + uploads, with SHA256SUMS) and `scripts/restore.sh <dir> --yes`. Needs the MongoDB Database Tools. PostGIS is rebuildable from MongoDB (`geo:resync`), so MongoDB and uploads are the critical backups. Restoring the PostGIS dump needs the `postgis` extension created by a superuser first (verified). Test restores regularly; schedule backups with cron/your platform.

## Scaling notes
API is stateless apart from Socket.IO (Redis adapter) — run several replicas behind a load balancer with sticky sessions for websockets. Run detection workers separately from the API if video analysis is heavy. Indexes for list queries are declared in the models.

## Load testing
`scripts/loadtest.sh` (autocannon). Results from the packaging sandbox are **not** valid capacity numbers: it ran against FerretDB on a single small VM (≈2 req/s for DB-bound list endpoints, ~3.5k req/s for the no-DB health route). Re-run against staging with real MongoDB before sizing anything.
