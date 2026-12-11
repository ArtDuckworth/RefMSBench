#!/usr/bin/env bash
# Build Kubernetes manifests with kustomize. Live apply requires K8S_APPLY=1
# and a working cluster (kind is created automatically when available).
# Credentials are the same simple local values as Compose.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
K8S="$ROOT/src/deployment/k8s"
source "$ROOT/src/scripts/common/compose.sh"
source "$ROOT/src/scripts/common/runtime.sh"

source "$ROOT/src/scripts/common/fixtures.sh"

NS=refmsbench
if [[ "${K8S_NAMESPACE:-$NS}" != "$NS" ]]; then
  echo "The supplied manifests use namespace $NS" >&2
  exit 2
fi

require_cluster() {
  kubectl cluster-info >/dev/null || return 1
  if [[ -n "${KIND_CLUSTER:-}" && "$(kubectl config current-context)" != "kind-$KIND_CLUSTER" ]]; then
    echo "KIND_CLUSTER=$KIND_CLUSTER requires kubectl context kind-$KIND_CLUSTER" >&2
    return 1
  fi
}

prepare_cluster() {
  local context cluster svc services
  context="$(kubectl config current-context 2>/dev/null || true)"
  if [[ -z "$context" ]]; then
    cluster="${KIND_CLUSTER:-refmsbench}"
    kind create cluster --name "$cluster"
    context="$(kubectl config current-context)"
  fi
  require_cluster
  [[ "$context" == kind-* ]] || return 0
  cluster="${context#kind-}"
  services="$(domain_service_names)"
  local images=()
  while IFS= read -r svc; do
    if [[ "${BUILD_IMAGES:-1}" != 0 ]]; then
      SVC="$svc" UI= IMAGE="refmsbench/$svc:dev" python3 -m src.scripts.dev.component build
    fi
    docker image inspect "refmsbench/$svc:dev" >/dev/null
    images+=("refmsbench/$svc:dev")
  done <<< "$services"
  kind load docker-image --name "$cluster" "${images[@]}"
}

up() (
  python3 -m src.scripts.dev.sync --kind kubernetes --check
  overlay="$K8S"
  if [[ "$TOPOLOGY_VERSION" == "v2" && "${REPLICAS:-}" == "2" ]]; then
    overlay="$K8S/overlays/v2-replicas"
  elif [[ "$TOPOLOGY_VERSION" == "v2" ]]; then
    overlay="$K8S/overlays/v2"
  elif [[ "${REPLICAS:-}" == "2" ]]; then
    overlay="$K8S/overlays/replicas"
  fi

  rendered="$(kubectl kustomize "$overlay" | python3 -m src.scripts.dev.images pin-kubernetes)"
  if [[ -z "$rendered" ]]; then
    echo "k8s-up: kustomize produced no output" >&2
    exit 1
  fi
  echo "ok  kustomize build topology=$TOPOLOGY_VERSION replicas=${REPLICAS:-1} ($(echo "$rendered" | grep -c '^kind:') objects)"

  if [[ "${K8S_APPLY:-}" != "1" ]]; then
    echo "k8s-up: manifests built. Set K8S_APPLY=1 to apply to the current cluster."
    exit 0
  fi

  prepare_cluster
  printf '%s\n' "$rendered" | kubectl apply -f -
  if [[ "$TOPOLOGY_VERSION" == v1 ]]; then
    kubectl -n "$NS" delete -f "$K8S/overlays/v2/promo.yaml" --ignore-not-found
  fi
  echo "k8s-up applied. Seeding initial-state (make reset ENV=k8s)."
  reset
  health
)

down() (
  if [[ "${KIND_DELETE:-}" == "1" ]]; then
    cluster="${KIND_CLUSTER:-refmsbench}"
    kind delete cluster --name "$cluster"
  else
    require_cluster
    kubectl delete namespace "$NS" --ignore-not-found
  fi
)

health() (
  # Check domain and infrastructure deployment readiness.
  require_cluster
  kubectl -n "$NS" wait --for=condition=Available deploy --all --timeout=600s
  kubectl -n "$NS" get pods

  probe() {
    local service="$1" port="$2" path="$3"
    kubectl get --raw "/api/v1/namespaces/${NS}/services/http:${service}:${port}/proxy${path}" >/dev/null
    echo "ok  $service $path"
  }

  probe jaeger ui /
  probe prometheus "" /-/ready
  probe otel-collector health /
  topology="$(kubectl -n "$NS" get configmap refmsbench-runtime -o jsonpath='{.data.TOPOLOGY_VERSION}')"
  services="$(TOPOLOGY="$topology" domain_service_names)"
  while IFS= read -r svc; do
    probe "$svc" admin /healthz
    probe "$svc" admin /readyz
  done <<< "$services"
  echo "k8s-health OK"
)

reset() (
  # Quiesce domain pods, reload fixtures, clear publication state, then restore replicas.
  ROOT="$REPO_ROOT"
  require_cluster
  REQUESTED="$(kubectl -n "$NS" get configmap refmsbench-runtime -o jsonpath='{.data.TOPOLOGY_VERSION}')"

  python3 -m src.scripts.deploy.fixtures verify "$REQUESTED"

  echo "waiting for migrate jobs"
  for owner in "${POSTGRES_OWNERS[@]}" "${MYSQL_OWNERS[@]}"; do
    kubectl -n "$NS" wait --for=condition=complete "job/migrate-${owner}" --timeout=600s
  done

  # Capture replica counts before the first scale operation.
  services="$(TOPOLOGY=v2 python3 -m src.scripts.common.deployment services)"
  state="$(kubectl -n "$NS" get deployments -o json | python3 -c '
import json,sys
names=set(sys.argv[1].split())
for item in json.load(sys.stdin)["items"]:
    name=item["metadata"]["name"]
    if name in names:
        selector=",".join(key+"="+value for key,value in sorted(item["spec"]["selector"]["matchLabels"].items()))
        print(name, item["spec"].get("replicas",1), selector, sep="\t")
' "$services")"
  [[ -n "$state" ]] || { echo "No domain deployments to reset" >&2; exit 1; }
  PF_PID=""
  PF_LOG=""
  finish_reset() {
    local status="$1" name replicas selector
    trap - EXIT
    trap '' INT TERM
    if [[ -n "$PF_PID" ]]; then
      if jobs -pr | grep -qx "$PF_PID"; then kill "$PF_PID"; fi
      wait "$PF_PID" 2>/dev/null || true
    fi
    [[ -z "$PF_LOG" ]] || rm -f "$PF_LOG"
    while IFS=$'\t' read -r name replicas selector; do
      kubectl -n "$NS" scale "deploy/$name" --replicas="$replicas" >/dev/null || status=1
    done <<< "$state"
    if [[ "$status" == "0" ]]; then echo "reset OK (topology-$REQUESTED)"; fi
    exit "$status"
  }
  trap 'finish_reset "$?"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  while IFS=$'\t' read -r name replicas selector; do
    kubectl -n "$NS" scale "deploy/$name" --replicas=0 >/dev/null
  done <<< "$state"
  while IFS=$'\t' read -r name replicas selector; do
    deadline=$((SECONDS + 120))
    while true; do
      pods="$(kubectl -n "$NS" get pods -l "$selector" -o name)"
      [[ -n "$pods" ]] || break
      (( SECONDS < deadline )) || { echo "Pods for $name did not stop" >&2; exit 1; }
      sleep 1
    done
  done <<< "$state"

  for store in redis redis-location redis-matching mongo rabbitmq; do
    kubectl -n "$NS" rollout status "deployment/$store" --timeout=300s
  done
  datastore_exec() {
    local service="$1"
    shift
    kubectl -n "$NS" exec -i "deploy/$service" -- "$@"
  }
  restore_datastores

  echo "reset rabbitmq"
  PF_LOG="$(mktemp)"
  kubectl -n "$NS" port-forward --address 127.0.0.1 svc/rabbitmq :15672 >"$PF_LOG" 2>&1 &
  PF_PID=$!
  deadline=$((SECONDS + 60))
  while true; do
    port="$(sed -n 's/^Forwarding from 127\.0\.0\.1:\([0-9][0-9]*\) -> 15672$/\1/p' "$PF_LOG")"
    [[ -z "$port" ]] || break
    if ! kill -0 "$PF_PID" 2>/dev/null || (( SECONDS >= deadline )); then
      cat "$PF_LOG" >&2
      echo "RabbitMQ port-forward did not become ready" >&2
      exit 1
    fi
    sleep 1
  done
  wait_http_ready rabbitmq "http://refmsbench:refmsbench@127.0.0.1:$port/api/overview" 60 1
  python3 -m src.scripts.deploy.fixtures broker "http://127.0.0.1:$port/api"
)

case "${1:-up}" in
  up) up ;;
  down) down ;;
  health) health ;;
  smoke)
    require_cluster
    kubectl -n "$NS" exec -i deploy/api-gateway -- node --input-type=module - < "$ROOT/src/scripts/verify/seeded-ride.mjs"
    ;;
  reset) reset ;;
  *) echo "Usage: $0 up|down|health|smoke|reset" >&2; exit 2 ;;
esac
