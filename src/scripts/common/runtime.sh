#!/usr/bin/env bash
# Deployed offer rates and bounded HTTP readiness.
offer_rates_running() {
  local name
  name="$(docker ps \
    --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
    --filter "label=com.docker.compose.service=notification-service" \
    --format '{{.Names}}' | head -n 1)"
  [[ -n "$name" ]] || return 1
  # Fall back to the same defaults the service itself applies, for the case where
  # a container was created without the variables at all.
  docker inspect "$name" --format '{{range .Config.Env}}{{println .}}{{end}}' | awk -F= '
    $1 == "OFFER_ACCEPT_RATE"  { a = $2 }
    $1 == "OFFER_DECLINE_RATE" { d = $2 }
    $1 == "OFFER_TIMEOUT_RATE" { t = $2 }
    END { printf "%s %s %s\n", (a == "" ? "1" : a), (d == "" ? "0" : d), (t == "" ? "0" : t) }'
}

# Compares two rate triples numerically, so 1 and 1.0 are the same rate.
offer_rates_equal() {
  awk -v a1="$1" -v d1="$2" -v t1="$3" -v a2="$4" -v d2="$5" -v t2="$6" \
    'BEGIN { exit !(a1 + 0 == a2 + 0 && d1 + 0 == d2 + 0 && t1 + 0 == t2 + 0) }'
}

wait_http_ready() {
  local name="$1" url="$2" attempts="${3:-60}" interval="${4:-1}" match="${5:-}" attempt body
  for ((attempt=1; attempt<=attempts; attempt++)); do
    if body="$(curl -fsS --max-time 5 "$url" 2>/dev/null)"; then
      if [[ -z "$match" ]] || grep -q "$match" <<< "$body"; then return 0; fi
    fi
    [[ "$attempt" == "$attempts" ]] || sleep "$interval"
  done
  echo "$name did not become ready: $url" >&2
  return 1
}

check_offer_rates() {
  case "${SCENARIO_ID:-}" in S04|S05|S06|S07|S08) ;; *) return 0 ;; esac
  local rates accept decline timeout
  rates="$(offer_rates_running)" || { echo "notification-service is not running" >&2; return 1; }
  read -r accept decline timeout <<< "$rates"
  if ! offer_rates_equal "${OFFER_ACCEPT_RATE:-1}" "${OFFER_DECLINE_RATE:-0}" "${OFFER_TIMEOUT_RATE:-0}" "$accept" "$decline" "$timeout"; then
    echo "Deployed offer rates $accept/$decline/$timeout differ from the requested scenario" >&2
    return 1
  fi
  echo "ok  offer rates $accept/$decline/$timeout"
}
