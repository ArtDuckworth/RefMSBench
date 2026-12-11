# Local Kubernetes

Run from the repository root. Requires Docker, kubectl and, for a local cluster, kind. Use the [isolated kind quickstart](../../../README.md#local-kubernetes).

| Command | Effect |
|---|---|
| `make k8s-up TOPOLOGY=v2 REPLICAS=2` | Render v2 with two fare replicas. Defaults are v1 and one replica. |
| Add `K8S_APPLY=1 KIND_CLUSTER=<name>` | Create kind with an empty kubeconfig or apply to the matching context. Build and load service images, migrate and seed. |
| `make health ENV=k8s` | Wait for available deployments and probe service endpoints. |
| `make smoke ENV=k8s` | Exercise a seeded ride through the gateway. |
| `make reset ENV=k8s` | Stop domain pods, replace fixtures, restore prior replica counts. |
| `make k8s-down` | Delete the benchmark namespace in the selected context. |
| `make k8s-down KIND_DELETE=1 KIND_CLUSTER=<name>` | Delete the named kind cluster. |

Reapplying v1 removes promo. Every apply resets fixtures. Set `BUILD_IMAGES=0` to reuse local images. For a non-kind cluster, supply `refmsbench/<service>:dev` on its nodes. Infrastructure digests come from `../images.lock.json`.

Each SQL owner has one migration Job. Probes use admin `/healthz` and `/readyz`. Storage uses ephemeral volumes. The manifests use local fixture credentials and provide no NetworkPolicy.

## Observability

The base includes Jaeger, Prometheus and the OTel Collector. `make obs ENV=k8s` adds dashboards and forwards Grafana to port 30030 and Kibana to 30561. Use `make obs-proof ENV=k8s` to check them and `make obs-down ENV=k8s` to stop them. Forward state defaults to `/tmp/refmsbench-obs` (`OBS_STATE_DIR`).
