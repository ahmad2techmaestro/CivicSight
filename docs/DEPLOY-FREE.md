# Free-tier deployment

Web client on **Vercel**, API and analytics service on **Render**, database on **MongoDB Atlas**, spatial mirror on **Neon**. No card is needed for the free plans, but each has limits (see the end).

```
Browser ─► Vercel (static client)
              │  /api and /socket.io are rewritten to Render, so the browser sees one origin
              ▼
        Render: civicsight-api ──► Atlas (MongoDB, incl. uploaded files via GridFS)
              │                └─► Neon (PostGIS, optional)
              ▼
        Render: civicsight-ai
```

Use one region for everything (Singapore is assumed below; pick Frankfurt if your users are mostly in the Gulf or Europe, and choose the same region in Render, Atlas and Neon).

## 1. MongoDB Atlas (free M0)
1. Create a free **M0** cluster in the chosen region.
2. Database Access: add a user with a strong password (read/write on any database).
3. Network Access: add `0.0.0.0/0`. Render's free plan has no fixed outbound IP, so access is controlled by the database password.
4. Connect, Drivers: copy the `mongodb+srv://…` string and add a database name, e.g. `…mongodb.net/civicsight?retryWrites=true&w=majority`.

## 2. Neon (free PostGIS), optional but recommended
GIS maps and spatial queries need it. Without it the app still runs and shows the spatial features as not configured.
1. Create a project in the same region. Copy the **direct** (non-pooler) connection string, ending in `?sslmode=require`.
2. Nothing else is needed. The API runs `CREATE EXTENSION IF NOT EXISTS postgis` on start.

## 3. Render (API and analytics service)
1. Push this repo to GitHub (already done).
2. Render dashboard: New, Blueprint, pick the repo. It reads `render.yaml` and creates `civicsight-api` and `civicsight-ai`.
3. Fill the prompted variables:

| Service | Variable | Value |
|---|---|---|
| both | `AI_SERVICE_TOKEN` | the same random string, 16+ characters |
| civicsight-api | `MONGODB_URI` | Atlas string from step 1 |
| civicsight-api | `POSTGRES_URL` | Neon string from step 2 (leave empty to skip PostGIS) |
| civicsight-api | `AI_SERVICE_URL` | `https://<civicsight-ai service URL>.onrender.com` (copy it from that service's page) |
| civicsight-api | `CLIENT_ORIGIN` | your Vercel URL (step 5). Put a placeholder first and edit it after step 5 |

   `JWT_ACCESS_SECRET` is generated for you. Generate the shared token with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
4. Wait for both deploys. Check `https://<api>.onrender.com/api/health/live` returns `{"status":"ok"}`.
5. Note the exact URL Render gave the API. It is `https://civicsight-api.onrender.com` only if that name was free.

## 4. Create the first admin
Public sign-up is disabled (`ALLOW_PUBLIC_REGISTRATION=false`), and the free plan has no shell, so run the seed from your own computer against Atlas:
```bash
cd server && npm ci
SEED_ADMIN_EMAIL=you@example.com SEED_ADMIN_PASSWORD='a-strong-password' MONGODB_URI='<Atlas string>' npm run seed:admin
```
If you set up Neon, also sync the map data once: `MONGODB_URI='<Atlas>' POSTGRES_URL='<Neon>' npm run geo:resync`.
Do not run `seed:demo` on the live site unless you want clearly flagged demo records.

## 5. Vercel (client)
1. Edit `client/vercel.json`: replace both `REPLACE-ME.invalid` with the API host from Render step 5 (for example `civicsight-api.onrender.com`) and commit. The placeholder never resolves, so the site cannot talk to a wrong server by accident.
2. Vercel: Add New Project, import the repo, set **Root Directory** to `client`. The framework is detected as Vite. No environment variables are needed.
3. Deploy, then copy the production URL into `CLIENT_ORIGIN` on `civicsight-api` (Render restarts it).

## 6. Check it works
- Open the site and sign in with the admin from step 4.
- `/report` should work without logging in. File a test complaint with a photo and open it as staff.
- On the Dashboard, the live indicator should show connected. Vercel cannot proxy WebSockets, so the live connection falls back to long polling, which is expected.

## Limits of the free plans
- **Cold starts.** Render free services sleep after about 15 minutes idle; the first request then takes up to a minute, and the analytics service may need a second wake-up. The Vercel client itself is always fast.
- **Render hours.** 750 free instance hours per month are shared by all services, so two always-awake services would use them up. Sleeping keeps you under it for a demo.
- **Storage.** Uploaded files live in Atlas and count against its 512 MB. Image and video size limits are lowered in `render.yaml` for that reason.
- **Analytics models** retrained from the UI are saved to the service's ephemeral disk and are lost when it restarts.
- **Upload size.** Vercel limits proxied request bodies, so very large video uploads through the site may be rejected. Photos are fine.
- **No object detection.** No weights are bundled, so detection stays disabled until you provide a model (see `ai-service`).
- **Rate limits** are in memory (no Redis), and are per API instance.
- Optional integrations (LLM, embeddings, data.gov.in) are added later as environment variables on `civicsight-api`.

For an always-on setup with all five services, use a single VPS and `docker compose` (see `docs/DEPLOYMENT.md`).
