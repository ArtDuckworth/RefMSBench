#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../common/compose.sh"
cd "$REPO_ROOT"

OUT="${OUT:-}"
if [[ -z "$OUT" ]]; then
  echo "Usage: make run-bundle OUT=/tmp/refmsbench-run" >&2
  exit 1
fi

LAST_RUN="${LAST_RUN:-$REPO_ROOT/artifacts/last-run.env}"
if [[ ! -f "$LAST_RUN" ]]; then
  echo "run-bundle: missing $LAST_RUN (run make scenario first)" >&2
  exit 1
fi
source "$(dirname "${BASH_SOURCE[0]}")/../common/ownership.sh"
scenario_read_context "$LAST_RUN"
export TOPOLOGY_VERSION="${TOPOLOGY_VERSION:-v1}"
export TOPOLOGY="$TOPOLOGY_VERSION"

export WORKLOAD_VERSION="${WORKLOAD_VERSION:-$TOPOLOGY_VERSION}"
export FIXTURE_VERSION="${FIXTURE_VERSION:-fixtures-$TOPOLOGY_VERSION}"

INPUT_PROFILE="${INPUT_PROFILE:-hybrid}"
case "$INPUT_PROFILE" in
  static|dynamic|hybrid) ;;
  *) echo "run-bundle: INPUT_PROFILE must be static, dynamic, or hybrid" >&2; exit 1 ;;
esac

# Evidence bundles are immutable outputs. A mistyped OUT must never erase an
# earlier bundle or an unrelated directory (including the repository itself).
if [[ -L "$OUT" || ( -e "$OUT" && ! -d "$OUT" ) ]]; then
  echo "run-bundle: OUT must be a new or empty directory: $OUT" >&2
  exit 1
fi
mkdir -p "$OUT"
if [[ -n "$(find "$OUT" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
  echo "run-bundle: refusing to overwrite nonempty OUT: $OUT" >&2
  exit 1
fi
PROVENANCE="$(dirname "$LAST_RUN")/provenance.json"
# last-run.env is a convenience pointer; evidence stays in the immutable run directory.
if [[ ! -f "$PROVENANCE" ]]; then
  PROVENANCE="$REPO_ROOT/artifacts/k6-${RUN_ID}/provenance.json"
fi
if [[ ! -f "$PROVENANCE" ]]; then echo "run-bundle: missing pre-execution provenance" >&2; exit 1; fi
python3 -m src.scripts.capture.provenance verify "$PROVENANCE"
mkdir -p "$OUT"/{source,schemas,deployment,configuration,scenario}
if [[ "$INPUT_PROFILE" != "static" ]]; then
  mkdir -p "$OUT/telemetry"
fi

echo "exporting run bundle to $OUT (profile=$INPUT_PROFILE topology=$TOPOLOGY_VERSION run=$RUN_ID)"

DOMAIN_SERVICES=()
while IFS= read -r name; do
  DOMAIN_SERVICES+=("$name")
done < <(domain_service_names)

if [[ "$INPUT_PROFILE" != "dynamic" ]]; then
  python3 -m src.scripts.capture.source \
    --repo "$REPO_ROOT" --out "$OUT/source/services.tar.gz" "${DOMAIN_SERVICES[@]}"

  for svc in "${DOMAIN_SERVICES[@]}"; do
    schema_dir="$REPO_ROOT/src/services/$svc/schemas"
    if [[ ! -d "$schema_dir" ]]; then
      echo "run-bundle: missing service schemas: $schema_dir" >&2
      exit 1
    fi
    while IFS= read -r -d '' file; do
      rel="${file#"$schema_dir/"}"
      dest="$OUT/schemas/$svc/$rel"
      mkdir -p "$(dirname "$dest")"
      cp "$file" "$dest"
    done < <(find "$schema_dir" -type f \( -name '*.yaml' -o -name '*.yml' -o -name '*.proto' \) -print0)
  done
fi

PROFILE="${PROFILE:-full}"
compose_profile config \
  | sed -E \
    -e 's/(PASSWORD:[[:space:]]*).*/\1"***"/' \
    -e 's#postgres://[^:]+:[^@]+@#postgres://***:***@#g' \
    -e 's#amqp://[^:]+:[^@]+@#amqp://***:***@#g' \
    > "$OUT/deployment/compose.yaml"

{
  echo "# Redacted operator configuration for run $RUN_ID"
  grep -E '^(SERVICE_VERSION|DEPLOYMENT_ENVIRONMENT|OTEL_EXPORTER_OTLP_ENDPOINT|OTEL_TRACES_SAMPLER|LOG_LEVEL|AMQP_EXCHANGE|AMQP_DLX|JWT_ISSUER|JWT_AUDIENCE|JWT_KEY_ID)=' \
    "$REPO_ROOT/src/deployment/config/service.env" || true
  echo "TOPOLOGY_VERSION=$TOPOLOGY_VERSION"
  echo "WORKLOAD_VERSION=$WORKLOAD_VERSION"
  echo "FIXTURE_VERSION=$FIXTURE_VERSION"
  echo "RUN_ID=$RUN_ID"
  echo "SCENARIO_ID=$SCENARIO_ID"
  echo "DOMAIN_START_AT=$DOMAIN_START_AT"
  echo "SAMPLING_MODE=$SAMPLING_MODE"
  echo "QUICK=${QUICK:-0}"
  if [[ "${QUICK:-0}" == "1" ]]; then
    echo "WARMUP_SECONDS=5"
    echo "MEASUREMENT_SECONDS=10"
    echo "DRAIN_SECONDS=5"
  fi
  echo "DATABASE_URL=postgres://***:***@postgres-<service>:5432/<service>"
  echo "DATABASE_URL=mysql://***:***@mysql-<service>:3306/<service>"
} > "$OUT/configuration/redacted.env"

python3 -m src.scripts.dev.images snapshot "$OUT/deployment/images.lock.json" --profile "$PROFILE"

EFFECTIVE="$(dirname "$PROVENANCE")/effective-workload.json"
if [[ -f "$EFFECTIVE" ]]; then cp "$EFFECTIVE" "$OUT/configuration/effective-workload.json"; fi

WORKLOAD_SRC="$REPO_ROOT/src/benchmark/workloads/workloads-${TOPOLOGY_VERSION}.yaml"
if [[ ! -f "$WORKLOAD_SRC" ]]; then
  echo "run-bundle: missing $WORKLOAD_SRC" >&2
  exit 1
fi
cp "$WORKLOAD_SRC" "$OUT/scenario/workloads-${TOPOLOGY_VERSION}.yaml"

collect_telemetry() {
  local endpoints
  endpoints="$(domain_admin_endpoints)"
  : > "$OUT/telemetry/metrics.openmetrics"
  local item svc port
  for item in $endpoints; do
    svc="${item%%:*}"
    port="${item##*:}"
    if curl -fsS --max-time 10 "http://${BENCH_HOST}:${port}/metrics" >> "$OUT/telemetry/metrics.openmetrics" 2>/dev/null; then
      echo >> "$OUT/telemetry/metrics.openmetrics"
    fi
  done

  curl -fsS --max-time 10 "http://${BENCH_HOST}:9090/metrics" >> "$OUT/telemetry/metrics.openmetrics" 2>/dev/null || true

  compose_profile logs --no-color --timestamps \
    | python3 -m src.scripts.capture.logs \
        --services "$(IFS=,; echo "${DOMAIN_SERVICES[*]}")" \
        --run-id "$RUN_ID" \
    > "$OUT/telemetry/logs.ndjson"

  python3 -m src.scripts.capture.traces \
    --out "$OUT/telemetry/traces.json" --logs "$OUT/telemetry/logs.ndjson" \
    --summary "$(dirname "$PROVENANCE")/summary.json" \
    --run-id "$RUN_ID" --topology "$TOPOLOGY_VERSION" \
    --started-at "${STARTED_AT:-}" --ended-at "${ENDED_AT:-}" \
    --sampling "${SAMPLING_MODE:-baseline}" \
    --diagnostic-dir "$(dirname "$PROVENANCE")" --provenance "$PROVENANCE"
}

# The static profile is source, contracts, and deployment only: a tool scored on
# it must not be handed runtime evidence (the bundle profile contract,
# "Input Profiles").
if [[ "$INPUT_PROFILE" == "static" ]]; then
  echo "static profile: telemetry omitted"
else
  collect_telemetry
fi

# Export queries can themselves exhaust a backend. Recheck the captured
# container IDs, start times and restart counts before declaring evidence ready.
python3 -m src.scripts.capture.provenance verify "$PROVENANCE"

source "$(dirname "${BASH_SOURCE[0]}")/../common/python.sh"
ensure_venv
"$VENV/bin/python" -m src.scripts.capture.manifest \
  --bundle "$OUT" \
  --last-run "$LAST_RUN" \
  --input-profile "$INPUT_PROFILE"

"$VENV/bin/python" "$REPO_ROOT/src/benchmark/run-bundle/validate_run_bundle.py" "$OUT"
"$VENV/bin/python" - "$OUT/manifest.json" "${1:-}" <<'PY_GATE'
import json, sys
from src.scripts.capture.manifest import pending_admission
manifest = json.load(open(sys.argv[1]))
if pending_admission(manifest):
    print("Evidence captured; architectural admission is pending", file=sys.stderr)
    raise SystemExit(0 if sys.argv[2] == "--capture-only" else 3)
if manifest["runStatus"] != "valid":
    raise SystemExit("run-bundle captured but not admissible: " + "; ".join(manifest["invalidReasons"]))
PY_GATE
echo "Evidence bundle written to $OUT"
