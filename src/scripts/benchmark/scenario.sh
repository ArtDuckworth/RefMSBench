#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../common/compose.sh"
source "$(dirname "${BASH_SOURCE[0]}")/../common/ownership.sh"
source "$(dirname "${BASH_SOURCE[0]}")/../common/python.sh"
source "$(dirname "${BASH_SOURCE[0]}")/../common/runtime.sh"

ID="${ID:-}"
SEED="${SEED:-}"
if [[ -z "$ID" || -z "$SEED" ]]; then
  echo "Usage: make scenario ID=S01 SEED=1001" >&2
  exit 1
fi
case "$SEED" in *[!0-9]*) echo "SEED must be a nonnegative integer" >&2; exit 1 ;; esac
export RUN_ID="${RUN_ID:-run-${ID}-${SEED}-$(date +%s)}"
workload_validate_run_id "$RUN_ID"

ensure_venv
settings="$("$VENV/bin/python" -m src.scripts.benchmark.suite --settings "$ID")"
IFS='|' read -r DEFAULT_PROFILE SCRIPT clock accept decline timeout <<< "$settings"
DOMAIN_START_AT="${DOMAIN_START_AT:-$clock}"
if [[ -n "$accept" ]]; then
  export OFFER_ACCEPT_RATE="${OFFER_ACCEPT_RATE:-$accept}"
  export OFFER_DECLINE_RATE="${OFFER_DECLINE_RATE:-$decline}"
  export OFFER_TIMEOUT_RATE="${OFFER_TIMEOUT_RATE:-$timeout}"
fi
if [[ -z "${PROFILE:-}" || "$PROFILE" == "full" ]]; then
  PROFILE="$DEFAULT_PROFILE"
fi

export PROFILE
export SCENARIO_ID="$ID"
export SCENARIO_SEED="$SEED"
export DOMAIN_START_AT
export SAMPLING_MODE="${SAMPLING_MODE:-baseline}"
# Domain IDs are UUIDv5 values namespaced by these versions plus the scenario and
# seed, so they must be part of the service environment for replays to match.
export TOPOLOGY_VERSION="${TOPOLOGY_VERSION:-v1}"
export WORKLOAD_VERSION="${WORKLOAD_VERSION:-$TOPOLOGY_VERSION}"
export FIXTURE_VERSION="${FIXTURE_VERSION:-fixtures-$TOPOLOGY_VERSION}"
BENCHMARK_VERSION=""
OUT="$REPO_ROOT/artifacts/k6-${RUN_ID}"
mkdir -p "$REPO_ROOT/artifacts"
if ! mkdir "$OUT"; then echo "cannot create output for run $RUN_ID" >&2; exit 1; fi
exec > >(tee "$OUT/workload.log") 2>&1
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

LOCK_OWNED=0
RUN_LOCK=""
K6_STARTED_AT="" K6_ENDED_AT="" K6_START_MS="" K6_END_MS="" K6_ELAPSED_MS="" K6_EXIT_STATUS=""
trap 'scenario_finish "$?"' EXIT
# Convert catchable signals to an exit so fixture ownership is always released.
trap 'exit 130' INT
trap 'exit 143' TERM

# Acquire exclusivity before any fixture mutation. Never stop another generator.
workload_claim_lock
workload_require_idle
K6_IMAGE="$(python3 -m src.scripts.dev.images resolve k6)"
if ! docker image inspect "$K6_IMAGE" >/dev/null 2>&1; then docker pull "$K6_IMAGE"; fi

mode=full
[[ "${QUICK:-0}" != 1 ]] || mode=quick
echo "scenario $ID seed=$SEED run_id=$RUN_ID profile=$PROFILE mode=$mode"
PROFILE="$PROFILE" bash "$(dirname "${BASH_SOURCE[0]}")/../deploy/compose.sh" reset
bash "$(dirname "${BASH_SOURCE[0]}")/../deploy/compose.sh" health
check_offer_rates
if [[ "${SKIP_CAPACITY_CHECK:-}" != "1" ]]; then
  python3 -m src.scripts.dev.doctor --running
fi

BENCHMARK_VERSION="$(python3 -m src.scripts.capture.provenance capture "$OUT/provenance.json")"

docker rm refmsbench-k6 >/dev/null 2>&1 || true
scenario_start_generator
docker run --rm --name refmsbench-k6 --network refmsbench --user "$(id -u):$(id -g)" \
  -e BASE_URL=http://api-gateway:8080 \
  -e REDIS_URL=redis://redis:6379/0 \
  -e RUN_ID -e SCENARIO_SEED -e SCENARIO_ID -e DOMAIN_START_AT -e QUICK \
  -e COHORT_PASSENGERS -e COHORT_DRIVERS \
  -v "$REPO_ROOT/src/workloads/k6:/scripts:ro" \
  -v "$OUT:/out" \
  "$K6_IMAGE" run --summary-export=/out/summary.json "/scripts/${SCRIPT}" \
  && K6_EXIT_STATUS=0 || K6_EXIT_STATUS=$?
scenario_end_generator
if [[ "$K6_EXIT_STATUS" -ne 0 ]]; then exit "$K6_EXIT_STATUS"; fi
K6_STARTED_AT="$K6_STARTED_AT" K6_ENDED_AT="$K6_ENDED_AT" \
K6_START_MS="$K6_START_MS" K6_END_MS="$K6_END_MS" K6_ELAPSED_MS="$K6_ELAPSED_MS" \
K6_EXIT_STATUS="$K6_EXIT_STATUS" SEED="$SEED" BENCHMARK_VERSION="$BENCHMARK_VERSION" \
  python3 -m src.scripts.benchmark.duration \
    --effective-workload "$OUT/effective-workload.json" --environment --out "$OUT/run-timing.json"


python3 -m src.scripts.capture.provenance verify "$OUT/provenance.json"
echo "scenario $ID workload completed (architectural oracle is a separate required gate)"
