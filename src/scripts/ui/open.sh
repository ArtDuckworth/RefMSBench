#!/usr/bin/env bash
# Open the requested URLs or the default local product and operator UIs.
# Watch a simulation with: make open-uis   then   QUICK=1 make demo
set -euo pipefail
ENV="${ENV:-compose}"

if [[ "$ENV" == "k8s" ]]; then
  GRAFANA="${GRAFANA_URL:-http://127.0.0.1:30030}"
  KIBANA="${KIBANA_URL:-http://127.0.0.1:30561}"
else
  GRAFANA="${GRAFANA_URL:-http://127.0.0.1:3000}"
  KIBANA="${KIBANA_URL:-http://127.0.0.1:5601}"
fi

URLS=(
  "${GRAFANA}/d/refmsbench-scenarios"
  "${GRAFANA}/d/refmsbench-fleet"
  "${GRAFANA}/d/refmsbench-business"
  "${KIBANA}/app/dashboards#/view/refmsbench-logs"
  "http://127.0.0.1:16686"
  "http://127.0.0.1:9090"
  "http://127.0.0.1:15672"
  "http://127.0.0.1:3101"
  "http://127.0.0.1:3102"
  "http://127.0.0.1:3103"
)

if (( $# )); then
  URLS=("$@")
else
  echo "Product apps need make uis. Grafana and Kibana need make obs."
fi
printf '  %s\n' "${URLS[@]}"

if [[ "$(uname -s)" == "Darwin" ]]; then
  if [[ -d "/Applications/Google Chrome.app" ]]; then
    open -na "Google Chrome" --args --new-window "${URLS[@]}"
    echo "ok  Google Chrome (new window)"
    exit 0
  fi
  if [[ -d "/Applications/Firefox.app" ]]; then
    open -na "Firefox" --args --new-window "${URLS[@]}"
    echo "ok  Firefox (new window)"
    exit 0
  fi
  for u in "${URLS[@]}"; do
    open "$u"
  done
  echo "ok  default browser (open)"
  exit 0
fi

for launcher in wslview xdg-open; do
  command -v "$launcher" >/dev/null || continue
  for u in "${URLS[@]}"; do
    "$launcher" "$u" >/dev/null 2>&1 || true
  done
  exit 0
done

echo "open-uis: no browser launcher in this environment; open the URLs above from the host." >&2
exit 0
