#!/usr/bin/env bash
# Start operator UIs (Grafana + Kibana). ENV=compose (default) or ENV=k8s.
# Not topology nodes; scored telemetry export is unchanged.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
ENV="${ENV:-compose}"
source "$ROOT/src/scripts/common/compose.sh"
source "$ROOT/src/scripts/common/runtime.sh"

NS="${K8S_NAMESPACE:-refmsbench}"
STATE="${OBS_STATE_DIR:-/tmp/refmsbench-obs}"
if [[ "$ENV" == "k8s" && "$NS" != "refmsbench" ]]; then
  echo "obs: the supplied manifests use namespace refmsbench" >&2
  exit 1
fi

# A PID file alone is not ownership: the operating system may reuse its PID.
forward_pid() {
  local service="$1" ports="$2" file="$STATE/$1-pf.pid" pid command
  FORWARD_PID=""
  [[ -f "$file" ]] || return 0
  pid="$(cat "$file")"
  case "$pid" in ''|*[!0-9]*|0|1) echo "obs: invalid PID in $file" >&2; return 1 ;; esac
  if ! kill -0 "$pid" 2>/dev/null; then rm "$file"; return 0; fi
  command="$(ps -p "$pid" -o command=)" || return 1
  command="${command#"${command%%[![:space:]]*}"}"
  if [[ "${command%% *}" != kubectl && "${command%% *}" != */kubectl ]] || \
     [[ "${command#* }" != "-n $NS port-forward svc/$service $ports" ]]; then
    echo "obs: PID $pid no longer owns the $service forward; preserving process and $file" >&2
    return 1
  fi
  FORWARD_PID="$pid"
}

start_forward() {
  forward_pid "$1" "$2"
  [[ -z "$FORWARD_PID" ]] || return 0
  nohup kubectl -n "$NS" port-forward "svc/$1" "$2" >"$STATE/$1-pf.log" 2>&1 &
  echo $! >"$STATE/$1-pf.pid"
}

ACTION="${1:-up}"
if [[ "$#" -gt 0 ]]; then shift; fi
case "$ACTION" in
  down)
    if [[ "$ENV" == "k8s" ]]; then
      for forward in grafana:30030:3000 kibana:30561:5601; do
        forward_pid "${forward%%:*}" "${forward#*:}"
        if [[ -n "$FORWARD_PID" ]]; then
          kill "$FORWARD_PID"
          rm "$STATE/${forward%%:*}-pf.pid"
        fi
      done
      kubectl -n "$NS" delete -f "$ROOT/src/deployment/k8s/base/obs.yaml" --ignore-not-found
      echo "obs down (k8s)"
      exit 0
    fi

    # `stop` rather than `down`: the profile shares the project with the scored
    # services, and `down` on a profile removes the network they are attached to.
    compose --profile obs stop grafana kibana elasticsearch vector
    compose --profile obs rm -f grafana kibana elasticsearch vector >/dev/null
    echo "obs down"
    exit 0 ;;
  up) ;;
  *) echo "Usage: $0 up|down" >&2; exit 2 ;;
esac

print_urls() {
  echo "Grafana scenarios $1/d/refmsbench-scenarios"
  echo "Grafana fleet     $1/d/refmsbench-fleet"
  echo "Grafana service   $1/d/refmsbench-svc-ride-service  (one dash per service; health + business)"
  echo "Grafana picker    $1/d/refmsbench-service"
  echo "Grafana overview  $1/d/refmsbench-overview"
  echo "Grafana business  $1/d/refmsbench-business"
  echo "Kibana            $2/app/dashboards#/view/refmsbench-logs"
  echo "KQL               scenario_id: \"S08\"    run_id: \"run-…\"    operation: \"ride.create\""
}


if [[ "$ENV" == "k8s" ]]; then
  if ! command -v kubectl >/dev/null 2>&1 || ! kubectl cluster-info >/dev/null 2>&1; then
    echo "obs: ENV=k8s needs a cluster. Run: make k8s-up K8S_APPLY=1" >&2
    exit 1
  fi
  python3 -m src.scripts.dev.images pin-kubernetes < "$ROOT/src/deployment/k8s/base/obs.yaml" | kubectl apply -n "$NS" -f -
  kubectl -n "$NS" apply -k "$ROOT/src/deployment/observability"
  kubectl -n "$NS" create configmap vector-config \
    --from-file=vector.toml="$ROOT/src/deployment/k8s/base/config/vector.toml" \
    --dry-run=client -o yaml | kubectl apply -f -
  kubectl -n "$NS" wait --for=condition=Available deploy/grafana deploy/elasticsearch --timeout=180s
  kubectl -n "$NS" wait --for=condition=Available deploy/kibana --timeout=300s
  mkdir -p "$STATE"
  start_forward grafana 30030:3000
  start_forward kibana 30561:5601
  GRAFANA_URL="${GRAFANA_URL:-http://127.0.0.1:30030}"
  KIBANA_URL="${KIBANA_URL:-http://127.0.0.1:30561}"
  echo "Kubernetes operator UIs (kubectl port-forward):"
  print_urls "$GRAFANA_URL" "$KIBANA_URL"
  wait_http_ready grafana "$GRAFANA_URL/api/health" 60 3
  wait_http_ready kibana "$KIBANA_URL/api/status" 60 3 available
  echo "obs OK"
  exit 0
fi

compose --profile obs up -d
echo "Compose operator UIs:"
print_urls "http://localhost:3000" "http://localhost:5601"
wait_http_ready grafana "http://${BENCH_HOST}:3000/api/health" 60 3
wait_http_ready kibana "http://${BENCH_HOST}:5601/api/status" 60 3 available
echo "obs OK"
