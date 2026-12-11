# Working in `src/`

- Keep business rules in small, pure functions. Keep database writes, network calls and message publication at service boundaries. Each service owns its contracts, datastore and migrations.
- Edit protobuf contracts in the owning service’s `schemas/`, then run `make sync-protos`. Edit shared telemetry in [shared/telemetry](shared/telemetry/), then run `make sync-shared`. Run `make sync-k8s` after changing SQL copied into Kubernetes manifests.
- Reuse deployment, fixture and runtime helpers from [scripts/common](scripts/common/). Keep Compose and Kubernetes settings aligned.
- Match k6 scenarios to the [published workloads and seeds](benchmark/workloads/). Refresh [fixture checksums](initial-state/README.md) after editing seed data.
- Update affected reference diagrams when service structure or interactions change. Keep reference diagrams, expected edges and evaluator outputs outside public captures.

Run checks from the repository root.

```sh
make test SVC=ride-service  # substitute the changed service
make validate validate-schemas
```
