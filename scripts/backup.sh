#!/usr/bin/env bash
# CivicSight backup: MongoDB (system of record), PostGIS mirror (rebuildable) and uploaded media.
# Usage: MONGODB_URI=... [POSTGRES_URL=...] [UPLOADS_DIR=./server/uploads] ./scripts/backup.sh [out_dir]
set -euo pipefail
OUT="${1:-./backups}/$(date -u +%Y%m%dT%H%M%SZ)"; mkdir -p "$OUT"
: "${MONGODB_URI:?MONGODB_URI is required}"
command -v mongodump >/dev/null || { echo "mongodump (MongoDB Database Tools) not found" >&2; exit 1; }
mongodump --uri="$MONGODB_URI" --gzip --archive="$OUT/mongo.archive.gz"
if [ -n "${POSTGRES_URL:-}" ]; then pg_dump --format=custom --file="$OUT/postgis.dump" "$POSTGRES_URL"; fi
if [ -d "${UPLOADS_DIR:-./server/uploads}" ]; then tar -czf "$OUT/uploads.tar.gz" -C "$(dirname "${UPLOADS_DIR:-./server/uploads}")" "$(basename "${UPLOADS_DIR:-./server/uploads}")"; fi
( cd "$OUT" && sha256sum * > SHA256SUMS )
echo "Backup written to $OUT"; ls -lh "$OUT"
# Secrets (.env, JWT secrets, API keys) are NOT included. Keep them in your secret manager.
