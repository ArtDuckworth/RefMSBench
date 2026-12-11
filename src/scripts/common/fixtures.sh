#!/usr/bin/env bash
# The caller quiesces domain writers and supplies datastore_exec SERVICE COMMAND...
restore_datastores() {
  local fixtures="$REPO_ROOT/src/initial-state" owner store
  echo "reset postgres"
  for owner in "${POSTGRES_OWNERS[@]}"; do
    datastore_exec "postgres-${owner}" env PGPASSWORD=postgres psql -U postgres -d "$owner" -v ON_ERROR_STOP=1 --single-transaction -f - \
      < "$fixtures/postgres/${owner}.sql" >/dev/null
  done

  echo "reset mysql"
  for owner in "${MYSQL_OWNERS[@]}"; do
    datastore_exec "mysql-${owner}" env MYSQL_PWD=mysql mysql -uroot "$owner" \
      < "$fixtures/mysql/${owner}.sql" >/dev/null
  done

  # The location reporters must be reservable drivers before their first
  # position becomes visible. Keep provisioning outside the observed API flow.
  case "${SCENARIO_ID:-}" in
    S0[3-7])
      python3 -m src.scripts.deploy.fixtures reporters identity | \
        datastore_exec postgres-identity env PGPASSWORD=postgres psql -U postgres -d identity -v ON_ERROR_STOP=1 --single-transaction -f - >/dev/null
      python3 -m src.scripts.deploy.fixtures reporters driver | \
        datastore_exec mysql-driver env MYSQL_PWD=mysql mysql -uroot driver >/dev/null
      ;;
  esac

  echo "reset redis"
  for store in redis redis-location redis-matching; do
    datastore_exec "$store" redis-cli FLUSHDB >/dev/null
  done
  python3 -m src.scripts.deploy.fixtures redis | datastore_exec redis-location redis-cli --pipe >/dev/null

  echo "reset mongo"
  datastore_exec mongo mongosh --quiet < "$fixtures/mongodb/reset.js" >/dev/null
}
