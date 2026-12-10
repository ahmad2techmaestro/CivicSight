#!/usr/bin/env bash
# Restore a backup made by backup.sh. DESTRUCTIVE for the target databases: pass --yes to confirm.
# Usage: MONGODB_URI=... [POSTGRES_URL=...] ./scripts/restore.sh <backup_dir> --yes
set -euo pipefail
DIR="${1:?backup dir required}"; [ "${2:-}" = "--yes" ] || { echo "Refusing to restore without --yes (this overwrites data)." >&2; exit 2; }
: "${MONGODB_URI:?MONGODB_URI is required}"
( cd "$DIR" && sha256sum -c SHA256SUMS )
mongorestore --uri="$MONGODB_URI" --gzip --archive="$DIR/mongo.archive.gz" --drop
if [ -f "$DIR/postgis.dump" ] && [ -n "${POSTGRES_URL:-}" ]; then
  psql "$POSTGRES_URL" -c "CREATE EXTENSION IF NOT EXISTS postgis" || echo "NOTE: create the postgis extension as a superuser first" >&2
  pg_restore --clean --if-exists --no-owner --dbname="$POSTGRES_URL" "$DIR/postgis.dump"
fi
if [ -f "$DIR/uploads.tar.gz" ]; then tar -xzf "$DIR/uploads.tar.gz" -C "${UPLOADS_PARENT:-./server}"; fi
echo "Restore complete. If PostGIS was not restored, re-sync it from MongoDB (see docs/DEPLOYMENT.md)."
