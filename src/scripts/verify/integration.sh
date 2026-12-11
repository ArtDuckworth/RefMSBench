#!/usr/bin/env bash
# Verify outbox claims, inbox deduplication and dead-lettering on a running stack.
# Requires make up && make health. Do not run during a scored workload.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../common/compose.sh"

PG="${PG_CONTAINER:-${COMPOSE_PROJECT_NAME}-postgres-ride-1}"
MONGO="${MONGO_CONTAINER:-${COMPOSE_PROJECT_NAME}-mongo-1}"
RABBIT_API="${RABBIT_API:-http://${BENCH_HOST}:15672/api}"
RABBIT_AUTH="${RABBIT_AUTH:-refmsbench:refmsbench}"
EXCHANGE="${AMQP_EXCHANGE:-refmsbench.topic}"
DLX="${AMQP_DLX:-refmsbench.dlx}"
DLQ="refmsbench.integration.deadletters"
MARKER="integration-$$"

fail() {
  echo "integration FAIL: $1" >&2
  exit 1
}

psql_do() {
  docker exec -i "$PG" psql -U postgres -d ride -v ON_ERROR_STOP=1 -qAt \
    -c 'SET client_min_messages = warning' -f -
}

cleanup() {
  psql_do >/dev/null 2>&1 <<SQL || true
DROP TABLE IF EXISTS ride.outbox_integration;
SQL
  curl -fsS --max-time 10 -u "$RABBIT_AUTH" -X DELETE "$RABBIT_API/queues/%2F/$DLQ" >/dev/null 2>&1 || true
  [[ -z "${CLAIM_OUTPUT:-}" ]] || rm -rf "$CLAIM_OUTPUT"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
CLAIM_OUTPUT="$(mktemp -d)"

# Use a structural copy so the live dispatcher cannot consume test rows.
# Two overlapping transactions must claim disjoint rows with SKIP LOCKED.
outbox_claim_is_exclusive() {
  psql_do >/dev/null <<SQL
DROP TABLE IF EXISTS ride.outbox_integration;
CREATE TABLE ride.outbox_integration (LIKE ride.outbox INCLUDING ALL);
INSERT INTO ride.outbox_integration (routing_key, payload, traceparent, correlation_id, run_id, message_id, trace_id, span_id)
SELECT 'integration.outbox', '{}', '00-x-y-01', '$MARKER', '$MARKER', '$MARKER-' || g, 'trace', 'span'
FROM generate_series(1, 4) AS g;
SQL

  local claim_sql
  claim_sql="$(cat <<'SQL'
BEGIN;
UPDATE ride.outbox_integration
SET claimed_at = now()
WHERE id IN (
  SELECT id FROM ride.outbox_integration
  WHERE published_at IS NULL
    AND (claimed_at IS NULL OR claimed_at < now() - interval '30 seconds')
  ORDER BY id
  LIMIT 2
  FOR UPDATE SKIP LOCKED
)
RETURNING message_id;
SELECT pg_sleep(3);
COMMIT;
SQL
  )"

  local a_out b_out
  a_out="$CLAIM_OUTPUT/first"
  b_out="$CLAIM_OUTPUT/second"
  printf '%s\n' "$claim_sql" | psql_do >"$a_out" &
  local a_pid=$!
  sleep 1
  printf '%s\n' "$claim_sql" | psql_do >"$b_out" &
  local b_pid=$!
  local claim_failed=0
  wait "$a_pid" || claim_failed=1
  wait "$b_pid" || claim_failed=1
  if [[ "$claim_failed" == "1" ]]; then
    rm -f "$a_out" "$b_out"
    fail "outbox claimant failed"
  fi

  local a b overlap
  a="$(grep "^$MARKER-" "$a_out" | sort || true)"
  b="$(grep "^$MARKER-" "$b_out" | sort || true)"
  rm -f "$a_out" "$b_out"
  [[ -n "$a" ]] || fail "first claimant returned no outbox rows"
  [[ -n "$b" ]] || fail "second claimant returned no outbox rows (it blocked instead of skipping)"
  overlap="$(comm -12 <(printf '%s\n' "$a") <(printf '%s\n' "$b"))"
  [[ -z "$overlap" ]] || fail "outbox row claimed twice: $overlap"
  echo "ok  outbox claim exclusive ($(printf '%s\n' "$a" | wc -l | tr -d ' ') + $(printf '%s\n' "$b" | wc -l | tr -d ' ') rows, no overlap)"
}

# Exercise the unique index created by notification-service.
inbox_rejects_duplicate() {
  local out
  out="$(docker exec "$MONGO" mongosh --quiet notification --eval "
    const id = '$MARKER';
    const inbox = db.getCollection('message_inbox');
    inbox.deleteMany({ messageId: id });
    inbox.insertOne({ messageId: id, routingKey: 'integration.inbox', at: new Date() });
    let code = 0;
    try {
      inbox.insertOne({ messageId: id, routingKey: 'integration.inbox', at: new Date() });
    } catch (e) {
      code = e.code;
    }
    inbox.deleteMany({ messageId: id });
    print(code);
  ")"
  [[ "$(echo "$out" | tail -1)" == "11000" ]] || fail "replayed messageId was accepted (expected duplicate key 11000, got '$out')"
  echo "ok  inbox dedup rejects replayed messageId"
}

# Bind a temporary queue and verify that an unparseable message reaches it.
poison_message_is_dead_lettered() {
  curl -fsS --max-time 10 -u "$RABBIT_AUTH" -X PUT "$RABBIT_API/queues/%2F/$DLQ" \
    -H 'content-type: application/json' \
    -d '{"durable":true,"auto_delete":false}' >/dev/null
  curl -fsS --max-time 10 -u "$RABBIT_AUTH" -X POST "$RABBIT_API/bindings/%2F/e/$DLX/q/$DLQ" \
    -H 'content-type: application/json' \
    -d '{"routing_key":"ride.lifecycle"}' >/dev/null

  curl -fsS --max-time 10 -u "$RABBIT_AUTH" -X POST "$RABBIT_API/exchanges/%2F/$EXCHANGE/publish" \
    -H 'content-type: application/json' \
    -d "{\"properties\":{\"headers\":{\"correlation_id\":\"$MARKER\"}},\"routing_key\":\"ride.lifecycle\",\"payload\":\"not-json-$MARKER\",\"payload_encoding\":\"string\"}" \
    | grep -q '"routed":true' || fail "poison message was not routed to any queue"

  local deadline=$((SECONDS + 30))
  while (( SECONDS < deadline )); do
    local body
    body="$(curl -fsS --max-time 10 -u "$RABBIT_AUTH" -X POST "$RABBIT_API/queues/%2F/$DLQ/get" \
      -H 'content-type: application/json' \
      -d '{"count":10,"ackmode":"ack_requeue_false","encoding":"auto"}')"
    if echo "$body" | grep -q "not-json-$MARKER"; then
      echo "ok  poison message dead-lettered to $DLX"
      return 0
    fi
    sleep 2
  done
  fail "poison message never reached $DLX"
}

# The consumer must also say why it gave up, which is what makes a dead letter
# diagnosable in a run bundle.
nack_reason_is_logged() {
  local logs
  logs="$(compose logs --no-color --tail=200 notification-service)"
  echo "$logs" | grep -q "dead-lettered" || fail "notification-service dead-lettered a message without logging the reason"
  echo "ok  nack reason logged"
}

outbox_claim_is_exclusive
inbox_rejects_duplicate
poison_message_is_dead_lettered
nack_reason_is_logged
echo "integration OK"
