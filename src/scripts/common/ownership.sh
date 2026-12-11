#!/usr/bin/env bash
# Scenario ownership is host-local; synchronized checkouts must not replicate locks.
workload_validate_run_id() {
  case "$1" in
    ''|[!a-zA-Z0-9]*|*[!a-zA-Z0-9._-]*)
      echo "RUN_ID must start with a letter or digit and contain only letters, digits, dot, underscore or hyphen" >&2
      return 1 ;;
  esac
}

# run.env is literal KEY=value data, never shell code.
scenario_read_context() {
  local key value
  unset RUN_ID SCENARIO_ID DOMAIN_START_AT SAMPLING_MODE STARTED_AT ENDED_AT PROFILE QUICK
  unset TOPOLOGY_VERSION WORKLOAD_VERSION FIXTURE_VERSION
  unset SCENARIO_SEED OFFER_MODE OFFER_ACCEPT_RATE OFFER_DECLINE_RATE OFFER_TIMEOUT_RATE
  unset REPLICAS LOCK_IMAGES OTEL_SEMCONV_STABILITY_OPT_IN
  while IFS='=' read -r key value || [[ -n "$key" ]]; do
    case "$key" in
      RUN_ID|SCENARIO_ID|DOMAIN_START_AT|SAMPLING_MODE|STARTED_AT|ENDED_AT|PROFILE|QUICK|TOPOLOGY_VERSION|WORKLOAD_VERSION|FIXTURE_VERSION)
        export "$key=$value" ;;
      SEED)
        case "$value" in ''|*[!0-9]*) echo "run-bundle: invalid SEED" >&2; return 1 ;; esac
        export SCENARIO_SEED="$value" ;;
      OFFER_MODE|OFFER_ACCEPT_RATE|OFFER_DECLINE_RATE|OFFER_TIMEOUT_RATE|REPLICAS|LOCK_IMAGES|OTEL_SEMCONV_STABILITY_OPT_IN)
        export "$key=$value" ;;
    esac
  done < "$1"
  workload_validate_run_id "${RUN_ID:-}" || return 1
  case "${SCENARIO_ID:-}" in S0[1-8]) ;; *) echo "run-bundle: missing or invalid SCENARIO_ID" >&2; return 1 ;; esac
  case "${TOPOLOGY_VERSION:-v1}" in v1|v2) ;; *) echo "run-bundle: invalid TOPOLOGY_VERSION" >&2; return 1 ;; esac
  if [[ -z "${DOMAIN_START_AT:-}" || -z "${SAMPLING_MODE:-}" ]]; then
    echo "run-bundle: missing DOMAIN_START_AT or SAMPLING_MODE" >&2
    return 1
  fi
}

workload_lock_path() {
  python3 - "${COMPOSE_PROJECT_NAME:-refmsbench}" <<'PY'
import hashlib, os, pathlib, sys, tempfile
project = hashlib.sha256(sys.argv[1].encode()).hexdigest()[:24]
root = pathlib.Path(os.environ.get("REFMSBENCH_SCENARIO_LOCK_ROOT") or pathlib.Path(tempfile.gettempdir()) / "refmsbench-scenario-locks")
if not root.is_absolute():
    raise SystemExit("REFMSBENCH_SCENARIO_LOCK_ROOT must be absolute")
print(root / (project + ".lock"))
PY
}

workload_process_namespace() {
  python3 - <<'PY_NAMESPACE'
import os
try:
    print(os.readlink("/proc/self/ns/pid"))
except FileNotFoundError:
    print("host")
PY_NAMESPACE
}

workload_claim_lock() {
  local namespace
  RUN_LOCK="$(workload_lock_path)" || return 1
  namespace="$(workload_process_namespace)" || return 1
  mkdir -p "$(dirname "$RUN_LOCK")" || return 1
  if ! mkdir "$RUN_LOCK" 2>/dev/null; then
    echo "another scenario owns $RUN_LOCK; inspect its owner before removing a stale lock" >&2
    return 1
  fi
  LOCK_OWNED=1
  printf '%s\t%s\t%s\t%s\n' "$$" "$RUN_ID" "$REPO_ROOT" "$namespace" > "$RUN_LOCK/owner"
}

workload_check_lock() {
  [[ "${LOCK_OWNED:-0}" == "1" ]] || return 0
  local expected actual extra namespace
  namespace="$(workload_process_namespace)" || return 1
  expected="$(printf '%s\t%s\t%s\t%s' "$$" "$RUN_ID" "$REPO_ROOT" "$namespace")"
  actual="$(cat "$RUN_LOCK/owner" 2>/dev/null)" || return 1
  if [[ -L "$RUN_LOCK" || "$actual" != "$expected" ]]; then
    echo "scenario cleanup: lock ownership changed; preserving $RUN_LOCK" >&2
    return 1
  fi
  extra="$(find "$RUN_LOCK" -mindepth 1 -maxdepth 1 ! -name owner -print -quit)" || return 1
  if [[ -n "$extra" ]]; then
    echo "scenario cleanup: unexpected lock content; preserving $RUN_LOCK" >&2
    return 1
  fi
}

workload_release_lock() {
  [[ "${LOCK_OWNED:-0}" == "1" ]] || return 0
  workload_check_lock || return 1
  rm "$RUN_LOCK/owner" && rmdir "$RUN_LOCK"
}

scenario_clock() {
  python3 - <<'PY_CLOCK'
from datetime import datetime, timezone
import time
millis = time.time_ns() // 1000000
print(millis, datetime.fromtimestamp(millis / 1000, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
PY_CLOCK
}

scenario_start_generator() {
  local sample
  sample="$(scenario_clock)" || return 1
  read -r K6_START_MS K6_STARTED_AT <<< "$sample"
  K6_END_MS="" K6_ENDED_AT="" K6_ELAPSED_MS="" K6_EXIT_STATUS=""
}

scenario_end_generator() {
  [[ -n "${K6_START_MS:-}" && -z "${K6_END_MS:-}" ]] || return 0
  local sample
  sample="$(scenario_clock)" || return 1
  read -r K6_END_MS K6_ENDED_AT <<< "$sample"
  K6_ELAPSED_MS=$((K6_END_MS - K6_START_MS))
}

scenario_write_context() {
  cat > "$OUT/run.env.tmp" <<EOF || return 1
RUN_ID=$RUN_ID
BENCHMARK_VERSION=${BENCHMARK_VERSION:-}
SCENARIO_ID=$SCENARIO_ID
SEED=$SEED
OFFER_MODE=${OFFER_MODE:-simulated}
OFFER_ACCEPT_RATE=${OFFER_ACCEPT_RATE:-1}
OFFER_DECLINE_RATE=${OFFER_DECLINE_RATE:-0}
OFFER_TIMEOUT_RATE=${OFFER_TIMEOUT_RATE:-0}
REPLICAS=${REPLICAS:-1}
LOCK_IMAGES=${LOCK_IMAGES:-1}
OTEL_SEMCONV_STABILITY_OPT_IN=${OTEL_SEMCONV_STABILITY_OPT_IN:-}
DOMAIN_START_AT=$DOMAIN_START_AT
PROFILE=$PROFILE
SAMPLING_MODE=$SAMPLING_MODE
STARTED_AT=$STARTED_AT
ENDED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
SCENARIO_OK=$1
EXECUTION_EXIT_STATUS=$2
CLEANUP_EXIT_STATUS=$3
METADATA_EXIT_STATUS=$4
QUICK=${QUICK:-}
TOPOLOGY_VERSION=$TOPOLOGY_VERSION
WORKLOAD_VERSION=$WORKLOAD_VERSION
FIXTURE_VERSION=$FIXTURE_VERSION
SCENARIO_LOCK=${RUN_LOCK:-}
K6_STARTED_AT=${K6_STARTED_AT:-}
K6_ENDED_AT=${K6_ENDED_AT:-}
K6_START_MS=${K6_START_MS:-}
K6_END_MS=${K6_END_MS:-}
K6_ELAPSED_MS=${K6_ELAPSED_MS:-}
K6_EXIT_STATUS=${K6_EXIT_STATUS:-}
EOF
  mv "$OUT/run.env.tmp" "$OUT/run.env"
}

scenario_save_result() {
  local execution_status="$1" cleanup_status="$2" metadata_status="$3" final_status="$4" failed=0 success=0
  [[ "$final_status" -ne 0 ]] || success=1
  scenario_write_context "$success" "$execution_status" "$cleanup_status" "$metadata_status" || failed=1
  printf '%s\n' "$execution_status" > "$OUT/execution-exit-status.txt" || failed=1
  printf '%s\n' "$cleanup_status" > "$OUT/cleanup-exit-status.txt" || failed=1
  printf '%s\n' "$final_status" > "$OUT/exit-status.txt" || failed=1
  cp "$OUT/run.env" "$REPO_ROOT/artifacts/last-run.env" || failed=1
  return "$failed"
}

scenario_finish() {
  local execution_status="$1" cleanup_status=0 final_status="$1" metadata_status=0 release_allowed=1
  trap - EXIT
  trap '' INT TERM
  scenario_end_generator || cleanup_status=1
  if [[ -n "${K6_START_MS:-}" && -z "${K6_EXIT_STATUS:-}" ]]; then K6_EXIT_STATUS="$execution_status"; fi
  workload_check_lock || { cleanup_status=1; release_allowed=0; }
  if [[ "$final_status" -eq 0 && "$cleanup_status" -ne 0 ]]; then final_status=1; fi
  if ! scenario_save_result "$execution_status" "$cleanup_status" 0 "$final_status"; then
    echo "scenario cleanup: failed to persist all run metadata" >&2
    metadata_status=1
    [[ "$final_status" -ne 0 ]] || final_status=1
    scenario_save_result "$execution_status" "$cleanup_status" "$metadata_status" "$final_status" || true
  fi
  # Publish the run record before allowing another checkout to reset fixtures.
  # If release itself fails, retain the original execution status and invalidate
  # the record; unexpected lock contents are never silently removed.
  if [[ "$release_allowed" == "1" ]] && ! workload_release_lock; then
    cleanup_status=1
    [[ "$final_status" -ne 0 ]] || final_status=1
    if ! scenario_save_result "$execution_status" "$cleanup_status" "$metadata_status" "$final_status"; then
      metadata_status=1
      scenario_save_result "$execution_status" "$cleanup_status" "$metadata_status" "$final_status" || true
    fi
  fi
  exit "$final_status"
}

workload_require_idle() {
  local generator
  for generator in refmsbench-k6 refmsbench-k6-live; do
    if [[ "$(docker inspect --format '{{.State.Running}}' "$generator" 2>/dev/null || true)" == "true" ]]; then
      echo "conflicting generator $generator is running" >&2
      return 1
    fi
  done
}
