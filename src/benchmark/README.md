# Public benchmark resources

| Path | Contents |
|---|---|
| `workloads/` | Scenarios and published seeds |
| `run-bundle/` | Manifest schema and bundle validator |
| `toolchains.json` | Toolchain versions |
| `recovered-topology.schema.json` | Reconstruction output format |

Edit shared scenarios in [workloads-v1.yaml](workloads/workloads-v1.yaml). Run `make sync-workloads` to refresh v2. Each catalog exports as a standalone file.

Service contracts export to `schemas/<service>/`. The evaluator holds the reference topology and scoring rules.
