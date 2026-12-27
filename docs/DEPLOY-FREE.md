# Free hosting on Vercel

The whole app (web client and API) runs as **one Vercel project**, with **MongoDB Atlas** as the database. No card is needed. The API runs as a serverless function on the same domain as the client, so cookies and client IPs work normally.

```
Browser ─► Vercel project
             ├─ static client (client/dist)
             └─ /api/*  →  api/index.mjs  →  server/dist (Express)  ──►  MongoDB Atlas (data and uploaded files via GridFS)
```

## What works, and what does not

| Works | Not available in this mode |
|---|---|
| Citizen portal, incidents, assets, maintenance, SLA, audit, notifications, devices (HTTP ingest), assistant (needs an LLM key), map data, CSV export | **Live updates** (Socket.IO needs a long-running server; pages refresh on navigation instead) |
| Uploads (photos, images) stored in MongoDB | **Predictive analytics and object detection**: they need the Python analytics service, which is too large for Vercel (≈770 MB of dependencies). Without it the API reports `aiService: not_configured` and those pages say so. See "Adding the analytics service" below |
| | **MQTT bridge**, background queues (jobs run inline) |
| | **PostGIS** spatial mirror, unless you add a Neon database (`POSTGRES_URL`) |

## 1. MongoDB Atlas (free M0)
1. Create a free **M0** cluster. Pick the region closest to your users. `vercel.json` runs the function in Mumbai (`bom1`), so choose AWS Mumbai for India, or change `regions` in `vercel.json` to match your Atlas region.
2. Database Access: add a user with a strong password.
3. Network Access: add `0.0.0.0/0` (Vercel has no fixed outbound IPs; the database password is the control).
4. Connect, Drivers: copy the `mongodb+srv://…` string and put a database name in it, for example `…mongodb.net/civicsight?retryWrites=true&w=majority`.

## 2. Vercel project
1. Import the repo with the repository **root** as the project root. `vercel.json` already sets the install and build commands and the output directory.
2. Environment variables (Production):

| Variable | Value |
|---|---|
| `MONGODB_URI` | the Atlas string from step 1 (mark it **Sensitive**) |
| `JWT_ACCESS_SECRET` | 32+ random characters (mark it **Sensitive**) |
| `CLIENT_ORIGIN` | your site URL, e.g. `https://civicsight.vercel.app` |
| `NODE_ENV` | `production` |
| `COOKIE_SECURE` | `true` |
| `ALLOW_PUBLIC_REGISTRATION` | `false` (an admin creates staff accounts; the citizen report form stays public) |
| `STORAGE_DRIVER` | `gridfs` |
| `MAX_IMAGE_MB` / `MAX_VIDEO_MB` | `4` / `4` (Vercel limits request bodies to about 4.5 MB, and files share the 512 MB Atlas quota) |
| `VITE_REALTIME` | `off` (build-time; hides the live-update retry loop) |

3. Redeploy after changing variables. Until `MONGODB_URI` is set, every API call returns `503 not_configured` with the reason.

## 3. Create the first admin
Run this once from your own computer:
```bash
cd server && npm ci
SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_PASSWORD='a-strong-password' MONGODB_URI='<Atlas string>' npm run seed:admin
```
Do not run `seed:demo` against the live database unless you want clearly flagged demo records.

## 4. Check it
- `https://<your-site>/api/health/ready` shows `mongodb: up`.
- Open `/report` without logging in, file a complaint, then sign in as the admin and find it.

## Adding the analytics service (optional)
Deploy `ai-service` on a host that runs containers, for example Render's free plan (`render.yaml` defines it as `civicsight-ai`; ignore the `civicsight-api` entry in that file). Then set on Vercel: `AI_SERVICE_URL` (its public URL) and `AI_SERVICE_TOKEN` (the same 16+ character value as on that service). Free Render services sleep when idle, so the first analytics request can take about a minute.

## Limits
- Vercel Hobby functions have a time limit and cold starts; the first request after a quiet period is slower.
- Rate limits are kept in memory per function instance, so they are softer than on a single server.
- Request bodies are limited to about 4.5 MB, so large video uploads are not possible here.

For the full feature set (live updates, queues, detection, PostGIS), use a single VPS with `docker compose` (see `docs/DEPLOYMENT.md`).
