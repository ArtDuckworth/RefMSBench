#!/usr/bin/env bash
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"
COMPOSE_FILE="$REPO_ROOT/src/deployment/compose/docker-compose.yml"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-refmsbench}"
case "${ENV:-compose}" in compose|k8s) ;; *) echo "ENV must be compose or k8s" >&2; exit 1 ;; esac
case "${REPLICAS:-1}" in 1|2) ;; *) echo "REPLICAS must be 1 or 2" >&2; exit 1 ;; esac
# Host-published Compose ports. Command centre's Docker fallback sets this to
# host.docker.internal; a container's own 127.0.0.1 is not the Mac/Linux host.
export BENCH_HOST="${BENCH_HOST:-127.0.0.1}"
export TOPOLOGY_VERSION="${TOPOLOGY:-${TOPOLOGY_VERSION:-v1}}"
case "$TOPOLOGY_VERSION" in v1|v2) ;; *) echo "TOPOLOGY must be v1 or v2" >&2; exit 1 ;; esac
export WORKLOAD_VERSION="${WORKLOAD_VERSION:-$TOPOLOGY_VERSION}"
if [[ "$TOPOLOGY_VERSION" == "v2" ]]; then
  export PROMO_SERVICE_URL="${PROMO_SERVICE_URL:-http://promo-service:8090}"
fi

# Apply the same semantic-convention selection at every container entry point.
if [[ -z "${OTEL_SEMCONV_STABILITY_OPT_IN:-}" ]]; then
  case "${SEMCONV:-legacy}" in
    legacy) OTEL_SEMCONV_STABILITY_OPT_IN="" ;;
    stable) OTEL_SEMCONV_STABILITY_OPT_IN="http,rpc,messaging" ;;
    dup)    OTEL_SEMCONV_STABILITY_OPT_IN="http/dup,rpc/dup,messaging/dup" ;;
    *) echo "SEMCONV must be legacy, stable, or dup (got '${SEMCONV}')" >&2; exit 1 ;;
  esac
fi
export OTEL_SEMCONV_STABILITY_OPT_IN

POSTGRES_OWNERS=(identity fare ride payment)
MYSQL_OWNERS=(passenger driver)

domain_service_names() {
  python3 -m src.scripts.common.deployment services
}

domain_admin_endpoints() {
  REPLICAS="${REPLICAS:-}" python3 -m src.scripts.common.deployment ports
}

compose() {
  local files=(-f "$COMPOSE_FILE")
  local overlay="$REPO_ROOT/src/deployment/compose"
  if [[ "$TOPOLOGY_VERSION" == v2 ]]; then files+=(-f "$overlay/docker-compose.v2.yml"); fi
  if [[ "${REPLICAS:-1}" == 2 ]]; then files+=(-f "$overlay/docker-compose.replicas.yml"); fi
  files+=(-f "$overlay/docker-compose.obs.yml")
  if [[ "${LOCK_IMAGES:-1}" != 0 && -f "$overlay/docker-compose.digests.yml" ]]; then
    files+=(-f "$overlay/docker-compose.digests.yml")
  fi
  case "${1:-}" in
    ps|exec|logs) set -- --profile '*' "$@" ;;
  esac
  docker compose --project-name "$COMPOSE_PROJECT_NAME" "${files[@]}" "$@"
}

compose_profile() {
  local profile="${PROFILE:-full}"
  local profiles=(--profile infra)
  if [[ "$profile" != infra ]]; then profiles+=(--profile "$profile"); fi
  if [[ "$profile" == uis ]]; then profiles+=(--profile full); fi
  compose "${profiles[@]}" "$@"
}

compose_up_stack() {
  local build=--build
  if [[ "${BUILD_IMAGES:-1}" == 0 ]]; then build=--no-build; fi
  local options=(up -d "$build")
  if [[ $# == 0 ]]; then
    case "${PROFILE:-full}" in
      full|uis|slice-s01|slice-s02|slice-match|slice-lifecycle)
        options+=(--scale "fare-service=${REPLICAS:-1}") ;;
    esac
    if [[ "${PROFILE:-full}" == full ]]; then options+=(--remove-orphans); fi
  elif [[ "$1" == fare-service ]]; then
    options+=(--scale "fare-service=${REPLICAS:-1}")
  fi
  compose_profile "${options[@]}" "$@"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then compose_profile "$@"; fi
