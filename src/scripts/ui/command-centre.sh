#!/usr/bin/env bash
# Start the local command centre in the foreground.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CC="$ROOT/tools/command-centre"
export COMMAND_CENTRE_PORT="${COMMAND_CENTRE_PORT:-3999}"
if [[ ! "$COMMAND_CENTRE_PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$COMMAND_CENTRE_PORT < 1 || 10#$COMMAND_CENTRE_PORT > 65535 )); then
  echo "COMMAND_CENTRE_PORT must be an integer from 1 to 65535" >&2
  exit 1
fi
URL="http://127.0.0.1:$COMMAND_CENTRE_PORT"
cd "$CC"

wait_and_open() {
  local i
  for ((i=0; i<180; i++)); do
    if curl -fsS --max-time 5 "$URL" >/dev/null 2>&1; then
      bash "$ROOT/src/scripts/ui/open.sh" "$URL"
      return 0
    fi
    sleep 1
  done
  echo "Command centre did not become ready at $URL" >&2
}

ensure_built() {
  if [[ ! -f node_modules/.package-lock.json || package-lock.json -nt node_modules/.package-lock.json ]]; then
    npm ci
  fi
  local need_build=0 changed
  if [[ ! -f dist/index.html ]]; then
    need_build=1
  else
    changed="$(find src index.html vite.config.js package.json package-lock.json server/scenarios.mjs "$ROOT/src/benchmark/workloads" \
      "$ROOT/src/workloads/k6/live-sizing.mjs" "$ROOT/src/workloads/k6/ride-model.mjs" \
      -type f -newer dist/index.html -print -quit)"
    [[ -z "$changed" ]] || need_build=1
  fi
  if [[ "$need_build" == "1" ]]; then
    npx vite build
  fi
}

if command -v node >/dev/null && command -v npm >/dev/null && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
  ensure_built
  echo "Command centre $URL"
  exec node server.mjs
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Command centre needs Node.js 20+ on the host (make doctor), or Docker as a fallback." >&2
  exit 1
fi

existing="$(docker ps -aq --filter 'name=^/refmsbench-command-centre$')"
if [[ -n "$existing" ]]; then
  echo "Command centre container already exists; inspect it before starting another launcher." >&2
  exit 1
fi

open_pid=""
cleanup_launcher() {
  local status="$?"
  trap - EXIT
  if [[ -n "$open_pid" ]] && jobs -pr | grep -Fxq "$open_pid"; then
    kill "$open_pid" 2>/dev/null || true
    wait "$open_pid" 2>/dev/null || true
  fi
  exit "$status"
}
trap cleanup_launcher EXIT

# Share only the dedicated lock directory with the fallback container. The
# helper defines both the host temporary path and any explicit root override.
source "$ROOT/src/scripts/common/ownership.sh"
CC_SCENARIO_LOCK_PATH="$(workload_lock_path)"
CC_SCENARIO_LOCK_ROOT="$(dirname "$CC_SCENARIO_LOCK_PATH")"
mkdir -p "$CC_SCENARIO_LOCK_ROOT"

echo "Starting the command centre with Docker."
docker build -t refmsbench/command-centre:local - < "$CC/Dockerfile"
socket=/var/run/docker.sock
runtime_mounts=(-v "$CC/node_modules" -v "$CC/dist")
if [[ "$(uname -s)" == Linux ]]; then
  endpoint="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}"
  if [[ "$endpoint" != unix://* ]]; then
    echo "The Docker fallback needs a local Unix socket for Compose and same-path bind mounts." >&2
    exit 1
  fi
  socket="${endpoint#unix://}"
  if [[ "$(id -u)" != 0 && "$(docker info --format '{{json .SecurityOptions}}')" != *rootless* ]]; then
    # Use the operator's identity for bind-mounted results and allow Docker socket access.
    owner="uid=$(id -u),gid=$(id -g)"
    mkdir -p "$CC/node_modules" "$CC/dist"
    runtime_mounts=(--user "$(id -u):$(id -g)" --group-add "$(stat -c '%g' "$socket")"
      --tmpfs "$CC/node_modules:exec,$owner" --tmpfs "$CC/dist:$owner")
  fi
fi
if [[ "${OPEN:-1}" != 0 ]]; then
  wait_and_open &
  open_pid=$!
fi
# Bind the repo at the host path, not /repo: docker compose volume lines are
# resolved by the host daemon. Also reach published ports via
# host.docker.internal (the container's 127.0.0.1 is not the operator host).
docker run --rm --name refmsbench-command-centre \
  -v "$ROOT:$ROOT" \
  -v "$CC_SCENARIO_LOCK_ROOT:$CC_SCENARIO_LOCK_ROOT" \
  -v "$socket:/var/run/docker.sock" \
  "${runtime_mounts[@]}" \
  -w "$ROOT" \
  -p "127.0.0.1:$COMMAND_CENTRE_PORT:$COMMAND_CENTRE_PORT" \
  --add-host=host.docker.internal:host-gateway \
  -e OPEN=0 \
  -e COMMAND_CENTRE_PORT \
  -e COMMAND_CENTRE_BIND=0.0.0.0 \
  -e COMMAND_CENTRE_IN_DOCKER=1 \
  -e BENCH_HOST=host.docker.internal \
  -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0="$ROOT" \
  -e XDG_CACHE_HOME=/tmp/cc-cache -e NPM_CONFIG_CACHE=/tmp/cc-npm -e DOCKER_CONFIG=/tmp/cc-docker \
  -e REFMSBENCH_SCENARIO_LOCK_ROOT="$CC_SCENARIO_LOCK_ROOT" \
  -e DOCKER_HOST=unix:///var/run/docker.sock \
  -e COMPOSE_PROJECT_NAME \
  refmsbench/command-centre:local \
  bash src/scripts/ui/command-centre.sh && code=0 || code=$?
# Ctrl+C / SIGTERM are a clean operator stop, not a failed recipe.
if [[ "$code" -eq 0 || "$code" -eq 130 || "$code" -eq 143 ]]; then
  exit 0
fi
exit "$code"
