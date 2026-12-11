#!/usr/bin/env bash
# Queue policy/simulation tests, duration capture, and the pinned k6 Redis adapter.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"
NODE_IMAGE="$(python3 -m src.scripts.dev.images resolve node:24.18.0-slim)"
REDIS_IMAGE="$(python3 -m src.scripts.dev.images resolve redis:7.2.5)"
K6_IMAGE="$(python3 -m src.scripts.dev.images resolve k6)"
docker run --rm -v "$ROOT/src/workloads/k6:/scripts:ro" --entrypoint node "$NODE_IMAGE" \
  --test /scripts/test/queues.test.mjs
docker run --rm -v "$ROOT/src/workloads/k6:/scripts:ro" "$K6_IMAGE" run /scripts/test/authorization.js
for quick in 0 1; do
  docker run --rm --network none -e QUICK="$quick" -v "$ROOT/src/workloads/k6:/scripts:ro" \
    "$K6_IMAGE" run /scripts/test/schedule.js
done
TASK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/refmsbench-workload-tests.XXXXXX")"
NETWORK="$(basename "$TASK_DIR" | tr '[:upper:]' '[:lower:]')"
REDIS_NAME="${NETWORK}-redis"
K6_NAME="${NETWORK}-k6"
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  docker rm -fv "$K6_NAME" "$REDIS_NAME" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  rm -f "$TASK_DIR/effective-workload.json"
  rmdir "$TASK_DIR"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
docker run --rm --name "$K6_NAME" --user "$(id -u):$(id -g)" -e QUICK=1 -e RUN_ID=duration-test \
  -e SCENARIO_ID=S08 -e SCENARIO_SEED=1008 \
  -v "$ROOT/src/workloads/k6:/scripts:ro" -v "$TASK_DIR:/out" \
  "$K6_IMAGE" run /scripts/test/duration.js
# A handleSummary exception does not necessarily fail k6's exit status.
# Require the actual exported fields, including setup + teardown elapsed time.
python3 - "$TASK_DIR/effective-workload.json" <<'PY'
import json, math, sys
data = json.load(open(sys.argv[1]))
assert data['runId'] == 'duration-test' and data['executionMode'] == 'quick'
assert data['scenarioId'] == 'S08' and data['seed'] == '1008'
assert data['options']['scenarios']['scored']['duration'] == '1s'
assert math.isfinite(data['testRunDurationMs']) and 6000 <= data['testRunDurationMs'] < 15_000
print('OK: pinned k6 summary records executed options and lifecycle duration')
PY
docker network create "$NETWORK" >/dev/null
docker run -d --name "$REDIS_NAME" --network "$NETWORK" --tmpfs /data:rw,size=32m "$REDIS_IMAGE" >/dev/null
for attempt in {1..30}; do
  if docker exec "$REDIS_NAME" redis-cli ping >/dev/null 2>&1; then break; fi
  sleep 0.1
done
docker exec "$REDIS_NAME" redis-cli ping >/dev/null
docker run --rm --name "$K6_NAME" --network "$NETWORK" \
  -e "REDIS_URL=redis://${REDIS_NAME}:6379/0" -v "$ROOT/src/workloads/k6:/scripts:ro" \
  "$K6_IMAGE" run /scripts/test/queues.redis.js
# Uncaught k6 iteration errors alone need not fail a process. Verify the explicit
# completion threshold makes an interrupted contract fail the test command.
set +e
docker run --rm --name "$K6_NAME" --network "$NETWORK" \
  -e "REDIS_URL=redis://${REDIS_NAME}:6379/0" -e FORCE_QUEUE_TEST_FAILURE=1 \
  -v "$ROOT/src/workloads/k6:/scripts:ro" \
  "$K6_IMAGE" run /scripts/test/queues.redis.js >/dev/null 2>&1
failure_status=$?
set -e
if [[ "$failure_status" != 99 ]]; then
  echo "Expected k6 threshold failure exit 99, got $failure_status" >&2
  exit 1
fi
echo "OK: intentional k6 assertion failure exits 99"
