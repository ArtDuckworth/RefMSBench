# Docker Compose

Run from the repository root on a trusted local network. Compose publishes backend and datastore ports and uses fixture credentials. [Port registry](../PORTS.md)

| Command | Effect |
|---|---|
| `make up-infra` | Start stores, broker, telemetry and migration jobs. |
| `make up` | Start infrastructure and v1 services. Add `TOPOLOGY=v2` for promo or `REPLICAS=2` for two fare replicas. |
| `make health smoke` | Check readiness, gateway traffic, metrics, traces and logs. |
| `make reset` | Replace fixture data. |
| `make down` | Stop containers and retain volumes. |
| `make down WIPE=1` | Delete benchmark volumes and their data. |

Profiles include `infra`, `full`, `uis`, `obs`, `slice-auth`, `slice-s01`, `slice-s02`, `slice-s03`, `slice-match` and `slice-lifecycle`.

Each SQL owner has one migration job. PostgreSQL migrations run in one transaction. Compose and Kubernetes share runtime defaults, local RS256 fixture keys, broker and telemetry settings in [config](../config/). Infrastructure images use [images.lock.json](../images.lock.json). Jaeger retains up to 45,000 traces in memory. Export each run before the next reset.

## Dashboards

`make obs` starts Grafana (3000), Kibana (5601) and log collection. In Grafana, open **RefMSBench** for scenario, fleet and service metrics. In Kibana, open **RefMSBench logs** and filter by `run_id` or `scenario_id`. Log setup replaces a pre-template catalog index.

With observability active during a run, use `RUN_ID=<id> MIN_SERVICES=10 make obs-proof` for v1 or `MIN_SERVICES=11` for v2. `make obs-gen` regenerates shared dashboards and saved searches.
