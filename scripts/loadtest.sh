#!/usr/bin/env bash
# Simple HTTP load test with autocannon against a RUNNING API. Use a staging copy with realistic data and a real MongoDB.
# Usage: API=http://localhost:4000 EMAIL=... PASSWORD=... ./scripts/loadtest.sh [connections=20] [seconds=15]
# Note: set NODE_ENV=test on the API under test (or raise API_RATE_LIMIT) or the IP rate limiter will answer 429.
set -euo pipefail
API="${API:-http://localhost:4000}"; C="${1:-20}"; D="${2:-15}"
TOKEN=$(curl -s -X POST "$API/api/auth/login" -H 'content-type: application/json' -d "{\"email\":\"${EMAIL:?}\",\"password\":\"${PASSWORD:?}\"}" | python3 -c "import sys,json;print(json.load(sys.stdin)['accessToken'])")
for u in /api/health/live "/api/assets?limit=20" "/api/incidents?limit=20" /api/dashboard/summary; do
  echo "== $u"; npx --yes autocannon -c "$C" -d "$D" -H "Authorization: Bearer $TOKEN" "$API$u" 2>&1 | grep -E "Latency|Req/Sec|requests in|non 2xx|2xx"
done
