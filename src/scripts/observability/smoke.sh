#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../common/compose.sh"

MODE=full bash "$(dirname "${BASH_SOURCE[0]}")/../deploy/compose.sh" health

curl -fsS --max-time 5 "http://${BENCH_HOST}:9080/healthz" >/dev/null

# The gateway does not trace admin paths (ADMIN_PATHS in catalog.js), so drive one
# request through the public port or the Jaeger and log assertions below have
# nothing to find on a cold stack. Any status counts; 401 still emits the spans.
curl -sS --max-time 5 -o /dev/null -X POST "http://${BENCH_HOST}:8080/auth/login" \
  -H 'content-type: application/json' \
  -d '{"email":"smoke@refmsbench.local","password":"smoke"}' || true

wait_for_data() {
  local name="$1" url="$2" field="$3" deadline=$((SECONDS + 30))
  until curl -fsS --max-time 5 "$url" | python3 -c '
import json, sys
data = json.load(sys.stdin)["data"]
raise SystemExit(0 if (data.get(sys.argv[1]) if sys.argv[1] else data) else 1)
' "$field" 2>/dev/null; do
    (( SECONDS < deadline )) || { echo "smoke FAIL: $name" >&2; return 1; }
    sleep 2
  done
  echo "ok  $name"
}

wait_for_data "prometheus refmsbench_up" "http://${BENCH_HOST}:9090/api/v1/query?query=refmsbench_up" result
wait_for_data "jaeger api-gateway trace" "http://${BENCH_HOST}:16686/api/traces?service=api-gateway&limit=1" ""

compose logs --no-color --no-log-prefix --tail=50 api-gateway | python3 -c '
import sys
from src.scripts.capture.logs import structured_record
records = (structured_record(line.strip()) for line in sys.stdin.read().splitlines())
ok = any(r and r.get("service.name") == "api-gateway" and "run_id" in r and "trace_id" in r for r in records)
raise SystemExit(0 if ok else 1)
' || { echo "smoke FAIL: json logs" >&2; exit 1; }
echo "ok  json logs"
echo "smoke OK"
