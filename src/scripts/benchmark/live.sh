#!/usr/bin/env bash
# Unscored live traffic owns the project until its generator exits.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../common/compose.sh"
source "$(dirname "${BASH_SOURCE[0]}")/../common/runtime.sh"
source "$(dirname "${BASH_SOURCE[0]}")/../common/ownership.sh"

case "${1:-run}" in
  stop)
    generator="$(docker ps -q --filter 'name=^/refmsbench-k6-live$')"
    if [[ -n "$generator" ]]; then docker stop -t 45 "$generator"; fi
    exit 0 ;;
  run) ;;
  *) echo "Usage: $0 run|stop" >&2; exit 2 ;;
esac

export RUN_ID="${RUN_ID:-live-$(date +%s)}"
workload_validate_run_id "$RUN_ID"
export SCENARIO_ID="${SCENARIO_ID:-live}"
export LIVE_SEED="${SEED:-${LIVE_SEED:-city}}"
export SCENARIO_SEED="$LIVE_SEED"
export LIVE_RATE="${LIVE_RATE:-1}"
export LIVE_DURATION="${LIVE_DURATION:-24h}"
export LIVE_TIME_SCALE="${LIVE_TIME_SCALE:-0.05}"
export LIVE_SIGNUPS_PER_MINUTE="${LIVE_SIGNUPS_PER_MINUTE:-1}"
export LIVE_REAP="${LIVE_REAP:-1}"
export LIVE_RIDERS="${LIVE_RIDERS:-}"
export LIVE_DRIVERS="${LIVE_DRIVERS:-}"
export LIVE_PING_RATE="${LIVE_PING_RATE:-}"
export LIVE_LIFECYCLE_RATE="${LIVE_LIFECYCLE_RATE:-}"
export LIVE_MAX_RIDERS="${LIVE_MAX_RIDERS:-}"
export LIVE_MAX_DRIVERS="${LIVE_MAX_DRIVERS:-}"
export OFFER_ACCEPT_RATE="${OFFER_ACCEPT_RATE:-0.8}"
export OFFER_DECLINE_RATE="${OFFER_DECLINE_RATE:-0.1}"
export OFFER_TIMEOUT_RATE="${OFFER_TIMEOUT_RATE:-0.1}"

LOCK_OWNED=0
RUN_LOCK=""
live_finish() {
  local status="$1"
  trap - EXIT
  trap '' INT TERM
  if [[ "$LOCK_OWNED" == "1" ]]; then
    if workload_check_lock; then
      if docker inspect refmsbench-k6-live --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep -Fxq "RUN_ID=$RUN_ID"; then
        docker stop -t 45 refmsbench-k6-live >/dev/null 2>&1 || status=1
      fi
      workload_release_lock || status=1
    else
      status=1
    fi
  fi
  exit "$status"
}
trap 'live_finish "$?"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
workload_claim_lock
workload_require_idle

echo "live traffic run_id=$RUN_ID rate=${LIVE_RATE}/s ride durations at ${LIVE_TIME_SCALE}x real time"
echo "  duration=$LIVE_DURATION, roster sized from demand (stop: make live-stop)"

if ! running_rates="$(offer_rates_running)"; then
  echo "  notification-service is not running — start the stack first (make up)" >&2
  exit 1
fi
read -r had_accept had_decline had_timeout <<<"$running_rates"
if offer_rates_equal \
  "$OFFER_ACCEPT_RATE" "$OFFER_DECLINE_RATE" "$OFFER_TIMEOUT_RATE" \
  "$had_accept" "$had_decline" "$had_timeout"; then
  echo "  driver offers accept=$OFFER_ACCEPT_RATE decline=$OFFER_DECLINE_RATE timeout=$OFFER_TIMEOUT_RATE"
else
  echo "  driver offers accept=$OFFER_ACCEPT_RATE decline=$OFFER_DECLINE_RATE timeout=$OFFER_TIMEOUT_RATE" \
    "(was $had_accept/$had_decline/$had_timeout — recreating notification-service)"
  compose --profile infra --profile full up -d --no-deps --force-recreate notification-service
  wait_http_ready notification-service "http://${BENCH_HOST}:9089/readyz" "${LIVE_READY_ATTEMPTS:-60}"
fi

docker rm refmsbench-k6-live >/dev/null 2>&1 || true
docker run --rm --name refmsbench-k6-live --network refmsbench \
  -e BASE_URL=http://api-gateway:8080 \
  -e REDIS_URL=redis://redis:6379/0 \
  -e RUN_ID -e SCENARIO_SEED -e SCENARIO_ID -e LIVE_SEED \
  -e LIVE_RATE -e LIVE_DURATION -e LIVE_RIDERS -e LIVE_DRIVERS \
  -e LIVE_TIME_SCALE -e LIVE_SIGNUPS_PER_MINUTE -e LIVE_PING_RATE \
  -e LIVE_LIFECYCLE_RATE -e LIVE_REAP \
  -e LIVE_MAX_RIDERS -e LIVE_MAX_DRIVERS \
  -v "$REPO_ROOT/src/workloads/k6:/scripts:ro" \
  "$(python3 -m src.scripts.dev.images resolve k6)" run /scripts/live.js
