#!/usr/bin/env bash
# Build a clean distributable zip. Excludes are anchored to exact paths so that
# source folders such as server/src/models are never dropped by accident.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT="${1:-civicsight.zip}"
rm -f "$OUT"
zip -rq "$OUT" civicsight \
  -x "civicsight/node_modules/*" "civicsight/*/node_modules/*" \
     "civicsight/ai-service/.venv/*" "civicsight/ai-service/models/*" \
     "civicsight/client/dist/*" "civicsight/server/dist/*" \
     "civicsight/server/uploads/*" "civicsight/server/snapshots/*" \
     "civicsight/.env" "civicsight/server/.env" "*/.git/*" \
     "*/__pycache__/*" "*/.pytest_cache/*" "*/coverage/*" \
     "*/dump.rdb" "*/tsconfig.tsbuildinfo" "*/.qdrant-initialized"
# Guard: the backend cannot compile without its Mongoose models.
n=$(unzip -Z1 "$OUT" | grep -c '^civicsight/server/src/models/.*\.ts$' || true)
if [ "$n" -lt 20 ]; then echo "ERROR: server/src/models missing from $OUT ($n files)" >&2; exit 1; fi
echo "OK: $OUT written, $n model files included"
