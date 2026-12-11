#!/bin/sh
# Shared Elasticsearch template and Kibana import bootstrap. POSIX curl image.
set -eu
ACTION="${1:-import}"
case "$ACTION" in template|import) ;; *) echo "Usage: $0 template|import" >&2; exit 2 ;; esac
ES="${ELASTICSEARCH_URL:-http://elasticsearch:9200}"
KB="${KIBANA_URL:-http://kibana:5601}"
DIR="${KIBANA_OBJECTS_DIR:-/kibana}"

put_template() {
  curl -sf --max-time 10 -X PUT "$ES/_index_template/refmsbench-catalog" \
    -H "Content-Type: application/json" --data-binary @"$DIR/index-template.json"
}

import_objects() {
  put_template && curl -sf --max-time 10 -X POST "$KB/api/saved_objects/_import?overwrite=true" \
    -H "kbn-xsrf: true" -F "file=@$DIR/saved-objects.ndjson"
}

retry() {
  i=0
  while [ "$i" -lt 40 ]; do
    if "$@"; then return 0; fi
    i=$((i + 1))
    sleep 5
  done
  echo "kibana-bootstrap FAIL: $ACTION" >&2
  return 1
}

if [ "$ACTION" = template ]; then
  retry put_template
  if curl -sf --max-time 10 "$ES/refmsbench-catalog" >/dev/null 2>&1; then
    mapping="$(curl -sf --max-time 10 "$ES/refmsbench-catalog/_mapping")"
    case "$mapping" in
      *'"subobjects":false'*|*'"subobjects": false'*) ;;
      *) curl -sf --max-time 10 -X DELETE "$ES/refmsbench-catalog" >/dev/null
         echo "deleted stale refmsbench-catalog index" ;;
    esac
  fi
else
  retry import_objects
  if [ "${KIBANA_SETUP_LOOP:-0}" = 1 ]; then
    while true; do
      import_objects >/dev/null 2>&1 || true
      sleep 30
    done
  fi
fi
echo "ok  kibana $ACTION"
