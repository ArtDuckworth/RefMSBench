#!/usr/bin/env bash
# Compose lifecycle and fixture management.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../common/compose.sh"

source "$REPO_ROOT/src/scripts/common/fixtures.sh"

up() {
  if [[ "${1:-}" == infra ]]; then
    PROFILE=infra compose_up_stack
  elif [[ -n "${UI:-}" ]]; then
    compose_up_stack
    PROFILE=uis compose_up_stack "$UI"
  elif [[ -n "${SVC:-}" ]]; then
    compose_up_stack "$SVC"
  else
    compose_up_stack
  fi
}

down() (
  if [[ "${WIPE:-}" == "1" ]]; then
    compose --profile infra --profile full --profile uis --profile obs down --remove-orphans -v
    # Pre-split shared Postgres volume is no longer in the compose file, so
    # `down -v` will not remove it.
    docker volume rm "${COMPOSE_PROJECT_NAME}_postgres_data" >/dev/null 2>&1 || true
    docker volume rm "${COMPOSE_PROJECT_NAME}_postgres_passenger_data" >/dev/null 2>&1 || true
    docker volume rm "${COMPOSE_PROJECT_NAME}_postgres_driver_data" >/dev/null 2>&1 || true
  else
    compose --profile infra --profile full --profile uis --profile obs down --remove-orphans
  fi
)

health() (
  TIMEOUT="${TIMEOUT:-120}"
  DEADLINE=$((SECONDS + TIMEOUT))

  fail() { echo "health FAIL: $*" >&2; exit 1; }

  fare_n="$(compose ps --status running -q fare-service | wc -l | tr -d ' ')"
  if [[ "$fare_n" == "2" ]]; then
    export REPLICAS=2
  fi
  running="$(compose ps --status running --services)"
  if printf '%s\n' "$running" | grep -qx promo-service; then
    export TOPOLOGY_VERSION=v2 TOPOLOGY=v2
  fi
  expected="$(compose_profile config --services)"
  [[ -n "$expected" ]] || fail "empty service configuration"

  wait_ok() {
    local name="$1"
    shift
    while (( SECONDS < DEADLINE )); do
      if "$@" >/dev/null 2>&1; then
        echo "ok  $name"
        return 0
      fi
      sleep 2
    done
    fail "$name (timeout ${TIMEOUT}s)"
  }

  for owner in "${POSTGRES_OWNERS[@]}"; do
    wait_ok "postgres-${owner}" compose exec -T "postgres-${owner}" pg_isready -U postgres -d "$owner"
  done
  for owner in "${MYSQL_OWNERS[@]}"; do
    wait_ok "mysql-${owner}" compose exec -T -e MYSQL_PWD=mysql "mysql-${owner}" mysqladmin ping -h 127.0.0.1 -uroot --silent
  done
  for store in redis redis-location redis-matching; do
    wait_ok "$store" compose exec -T "$store" redis-cli ping
  done
  wait_ok mongo     compose exec -T mongo mongosh --quiet --eval 'db.adminCommand({ping:1}).ok'
  wait_ok rabbitmq  compose exec -T rabbitmq rabbitmq-diagnostics -q ping
  wait_ok otel      curl -fsS --max-time 5 "http://${BENCH_HOST}:13133/"
  wait_ok prometheus curl -fsS --max-time 5 "http://${BENCH_HOST}:9090/-/ready"
  wait_ok jaeger    curl -fsS --max-time 5 "http://${BENCH_HOST}:16686/"

  endpoints="$(domain_admin_endpoints)"
  DOMAIN_PORTS=()
  while IFS= read -r endpoint; do DOMAIN_PORTS+=("$endpoint"); done <<< "$endpoints"

  if [[ "${REPLICAS:-}" == "2" ]]; then
    [[ "$fare_n" == "2" ]] || fail "fare-service replica count=$fare_n expected=2"
    echo "ok  fare-service replicas=2"
  fi

  check_endpoint() {
    local svc="${1%%:*}" port="${1##*:}" required="$2" path
    shift 2
    if ! grep -Fxq "$svc" <<< "$running"; then
      if [[ "$required" == full ]] || grep -Fxq "$svc" <<< "$expected"; then fail "$svc not running"; fi
      return 0
    fi
    for path in "$@"; do
      wait_ok "$svc :$port /$path" curl -fsS --max-time 5 "http://${BENCH_HOST}:$port/$path"
    done
  }

  for item in "${DOMAIN_PORTS[@]}"; do check_endpoint "$item" "${MODE:-}" healthz readyz; done
  for item in user-ui:3101 driver-ui:3102 admin-ui:3103; do check_endpoint "$item" "" healthz; done
  echo "health OK"
)

reset() (
  REQUESTED="${TOPOLOGY_VERSION:-v1}"
  python3 -m src.scripts.deploy.fixtures verify "$REQUESTED"

  echo "stopping domain services"
  names="$(domain_service_names)"
  DOMAIN_SVCS=()
  while IFS= read -r name; do
    DOMAIN_SVCS+=("$name")
  done <<< "$names"
  compose --profile '*' stop "${DOMAIN_SVCS[@]}" >/dev/null

  datastore_exec() { compose exec -T "$@"; }
  restore_datastores

  echo "reset rabbitmq"
  python3 -m src.scripts.deploy.fixtures broker "http://${BENCH_HOST}:15672/api"

  echo "starting domain services"
  compose_up_stack >/dev/null

  echo "reset OK (topology-$REQUESTED)"
)

action="${1:-up}"
if [[ "$#" -gt 0 ]]; then shift; fi
case "$action" in
  up) up "$@" ;;
  down) down ;;
  health) health ;;
  reset) reset ;;
  *) echo "Usage: $0 up [infra]|down|health|reset" >&2; exit 2 ;;
esac
