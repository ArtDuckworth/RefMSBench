#!/usr/bin/env bash
# Prove Grafana dashboards and Kibana/ES catalog logs have data.
# ENV=compose (default): localhost:3000 / :5601 / :9090 / :9200
# ENV=k8s: all checks use the kubectl API proxy.
# MIN_SERVICES (default 1): slice profiles (S01–S03) have 4; full stack has >=10.
# RUN_ID additionally requires indexed logs from that run for MIN_SERVICES.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
ENV="${ENV:-compose}"
NS="${K8S_NAMESPACE:-refmsbench}"
BENCH_HOST="${BENCH_HOST:-127.0.0.1}"
MIN_SERVICES="${MIN_SERVICES:-1}"

fail() { echo "obs-proof FAIL: $*" >&2; exit 1; }

prom_query() {
  local q="$1"
  if [[ "$ENV" == "k8s" ]]; then
    kubectl get --raw "/api/v1/namespaces/${NS}/services/http:prometheus:9090/proxy/api/v1/query?query=$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))' "$q")"
  else
    curl -fsS --max-time 10 --get "http://${BENCH_HOST}:9090/api/v1/query" --data-urlencode "query=$q"
  fi
}

grafana_get() {
  local path="$1"
  if [[ "$ENV" == "k8s" ]]; then
    kubectl get --raw "/api/v1/namespaces/${NS}/services/http:grafana:3000/proxy${path}"
  else
    curl -fsS --max-time 10 -u admin:admin "http://${BENCH_HOST}:3000${path}" || curl -fsS --max-time 10 "http://${BENCH_HOST}:3000${path}"
  fi
}

kibana_get() {
  local path="$1"
  if [[ "$ENV" == "k8s" ]]; then
    kubectl get --raw "/api/v1/namespaces/${NS}/services/http:kibana:5601/proxy${path}"
  else
    curl -fsS --max-time 10 -H "kbn-xsrf: true" "http://${BENCH_HOST}:5601${path}"
  fi
}

es_get() {
  local path="$1"
  if [[ "$ENV" == "k8s" ]]; then
    kubectl get --raw "/api/v1/namespaces/${NS}/services/http:elasticsearch:9200/proxy${path}"
  else
    curl -fsS --max-time 10 "http://${BENCH_HOST}:9200${path}"
  fi
}

nonzero_prom() {
  python3 -c '
import json,sys
d=json.loads(sys.stdin.read())
rows=(d.get("data") or {}).get("result") or []
ok=False
for r in rows:
    v=(r.get("value") or [None, "0"])[1]
    try:
        if float(v) > 0:
            ok=True
            break
    except ValueError:
        pass
raise SystemExit(0 if ok else 1)
'
}

echo "== $ENV grafana =="
grafana_get /api/health | grep -q '"database"' || fail "grafana health"
grafana_get '/api/search?query=RefMSBench' | python3 -c '
import json,sys
from src.scripts.common.deployment import domain_services
want={"refmsbench-"+name for name in ("fleet","service","overview","business","scenarios")}
want.update("refmsbench-svc-"+name for name in domain_services("v2"))
have={x.get("uid") for x in json.load(sys.stdin) if x.get("type")=="dash-db"}
missing=sorted(want-have)
if missing:
    raise SystemExit("missing dashboards: "+", ".join(missing))
' || fail "grafana dashboards"
echo "ok  grafana dashboards"
grafana_get /api/dashboards/home | python3 -c '
import json,sys
d=json.load(sys.stdin)
uid=(d.get("dashboard") or {}).get("uid") or ""
redir=str(d.get("redirectUri") or "")
if uid != "refmsbench-scenarios" and "refmsbench-scenarios" not in redir:
    raise SystemExit("home uid="+uid)
' || fail "grafana home is not RefMSBench scenarios"
echo "ok  grafana home dashboard"

echo "== $ENV prometheus via dashboards =="
prom_query "sum(refmsbench_up)" | nonzero_prom || fail "refmsbench_up is zero"
echo "ok  refmsbench_up"
prom_query "sum(refmsbench_http_server_requests_total)" | nonzero_prom || fail "no HTTP server metrics"
echo "ok  http_server_requests"
svc_count="$(prom_query "count(count by (service) (refmsbench_up == 1))" | python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); r=(d.get("data") or {}).get("result") or []; print((r[0].get("value") or ["0","0"])[1] if r else "0")')"
python3 -c 'import sys; n=float(sys.argv[1]); m=float(sys.argv[2]); raise SystemExit(0 if n>=m else 1)' "$svc_count" "$MIN_SERVICES" || fail "expected >=$MIN_SERVICES services up, got $svc_count (set MIN_SERVICES=10 for a full stack)"
echo "ok  $svc_count services in fleet table (min $MIN_SERVICES)"

echo "== $ENV catalog logs =="
es="$(es_get /refmsbench-catalog/_count)"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); raise SystemExit(0 if int(d.get("count") or 0)>0 else 1)' "$es" || fail "elasticsearch has no catalog JSON yet (generate traffic after obs is up)"
echo "ok  elasticsearch catalog docs"
if [[ -n "${RUN_ID:-}" ]]; then
  query="$(python3 - "$RUN_ID" <<'PY'
import json,sys,urllib.parse
body={"size":0,"query":{"term":{"run_id":sys.argv[1]}},
      "aggs":{"services":{"terms":{"field":"service.name","size":100}}}}
print(urllib.parse.urlencode({"source_content_type":"application/json","source":json.dumps(body)}))
PY
)"
  attributed="$(es_get "/refmsbench-catalog/_search?${query}")"
  python3 -c '
import json,sys
d=json.loads(sys.argv[1]); minimum=int(sys.argv[2])
services=d.get("aggregations",{}).get("services",{}).get("buckets",[])
if len(services)<minimum:
    raise SystemExit("run-scoped logged services: "+str(len(services))+"; expected at least "+str(minimum))
' "$attributed" "$MIN_SERVICES" || fail "catalog logs are not attributed to RUN_ID=$RUN_ID"
  echo "ok  run-attributed catalog logs $RUN_ID (min $MIN_SERVICES services)"
fi
es_get /refmsbench-catalog/_mapping | python3 -c '
import json,sys
d=json.load(sys.stdin)
idx=d.get("refmsbench-catalog") or next(iter(d.values()), {})
maps=(idx or {}).get("mappings") or {}
if maps.get("subobjects") is not False:
    raise SystemExit("catalog mapping missing subobjects:false")
' || fail "catalog index mapping is stale (re-run elasticsearch-setup / vector init)"
echo "ok  elasticsearch catalog mapping"
ecs="$(es_get '/refmsbench-catalog/_count?q=service.name:ES_ECS')"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); raise SystemExit(0 if int(d.get("count") or 0)==0 else 1)' "$ecs" || fail "catalog still contains ES_ECS (Vector is shipping Elasticsearch logs)"
echo "ok  catalog has no ES_ECS"
kibana_get /api/status | grep available >/dev/null || fail "kibana not reachable"
echo "ok  kibana"
kibana_get /api/saved_objects/dashboard/refmsbench-logs >/dev/null || fail "kibana dashboard refmsbench-logs missing (wait for kibana-setup)"
echo "ok  kibana dashboard"
kibana_get /api/saved_objects/search/refmsbench-search-s01 >/dev/null || fail "kibana search S01 missing"
kibana_get /api/saved_objects/visualization/refmsbench-vis-by-scenario >/dev/null || fail "kibana vis by-scenario missing"
echo "ok  kibana saved searches"
if [[ "$ENV" != "k8s" ]]; then
  curl -fsS --max-time 10 "http://${BENCH_HOST}:9200/_index_template/refmsbench-catalog" >/dev/null || fail "elasticsearch index template missing"
  echo "ok  elasticsearch index template"
fi
echo "obs-proof OK"
