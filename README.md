# RefMSBench

RefMSBench compares reconstructed microservice architectures against a full service graph and the interactions required by each workload. Eight seeded workloads exercise a ride-hailing application with 10 services in v1 and 11 in v2.

[Benchmark results](#benchmark-results) · [Workloads and seeds](src/benchmark/workloads/workloads-v1.yaml) · [Reference graphs](reference/) · [Evaluator](evaluator/) · [Operator guide](src/scripts/README.md) · [GPLv3](LICENSE)

> **Local use only.** Run on an isolated host with private [service ports](src/deployment/PORTS.md). Scenarios reset synthetic data. The signing key and credentials are public test fixtures.

## Quick verification

Install Docker with Compose (`!override` support), Git, Bash, Make, curl, tar and Python 3.9+ with venv and pip. Allocate at least 7,808 MiB to Docker for v1. On Windows, use [WSL 2](https://docs.docker.com/desktop/features/wsl/#enable-docker-in-a-wsl-2-distribution) (untested).

Run from the repository root. Use a new output directory for each run.

```bash
out="$PWD/artifacts/quick-001"
make verify-quick OUT="$out"
cat "$out/verification.json"
```

The quick check runs shortened S04, S07 and S08 workloads, exports all profiles and stops Compose. Volumes persist. Expect `status=captured`, `admission=pending` and `cleanupComplete=true`. [Troubleshooting](src/scripts/README.md#interrupted-runs)

## Full-duration benchmark

```bash
make up TOPOLOGY=v1
make baseline-all TOPOLOGY=v1 QUICK=0 SAMPLING_MODE=baseline OUT="$PWD/artifacts/v1-all"
make down
```

For S08 alone, use `baseline ID=S08` in place of `baseline-all`. The suite writes `suite.json` and a hybrid capture for each scenario and seed.

## Compare reconstruction methods

Use the same input profile for every method. Static inputs contain source and contracts, dynamic inputs contain telemetry, and hybrid inputs combine both. Only the evaluator should read the reference files.

| Topology | Full graph | Required interactions |
|---|---|---|
| v1 | [10 services, 22 typed edges](reference/topology-v1.yaml) | [S01–S08](reference/scenarios-v1.yaml) |
| v2 | [11 services, 23 typed edges](reference/topology-v2.yaml) | [S01–S08](reference/scenarios-v2.yaml) |

Run the scoring example from the repository root without Docker. The Python wrapper installs dependencies in a cached virtual environment.

```bash
bash src/scripts/common/python.sh evaluator/evaluate.py evaluator/toy-recovered.json --reference evaluator/toy-reference.json
```

<details>
<summary>Admission and scoring for v1 S08</summary>

Set `RUN` to the absolute path of a capture directory containing `operator/` and `hybrid/`.

```bash
bash src/scripts/common/python.sh evaluator/admit.py --bundle "$RUN/hybrid" --operator "$RUN/operator" \
  --reference-pack reference --out "$RUN/admitted-hybrid"
bash src/scripts/common/python.sh evaluator/admit.py --verify "$RUN/admitted-hybrid"
```

Give each method only `$RUN/admitted-hybrid/bundle/`. Set `RESULT` to the method’s output directory containing its [recovered graph](src/benchmark/recovered-topology.schema.json), `recovered.json`.

```bash
bash src/scripts/common/python.sh evaluator/evaluate.py "$RESULT/recovered.json" --reference reference/topology-v1.yaml \
  --scenarios reference/scenarios-v1.yaml --scenario-id S08 \
  --input-profile hybrid --sampling-mode baseline --output "$RESULT/score.json"
```

Report the run ID, seed and scores from both `modes.architectureFull` and `modes.behaviorInduced`. For static admission, use `$RUN/static` with `--evidence "$RUN/hybrid"` and score with `--input-profile static`.

</details>

## Development checks and datastore ownership

Each service owns its contracts, storage and migrations.

| Task | Command |
|---|---|
| Test the evaluator and operator, validate schemas and diagrams | `make validate validate-schemas verify-diagrams` |
| Build and test a service | `make build test SVC=ride-service` |
| Run a service locally | `make up-infra`, then `make run-local SVC=ride-service` after migration |
| Verify a clean checkout | `make release-check REVISION=HEAD OUT="$PWD/artifacts/release-001"` |
| Open the [management UI](tools/command-centre/README.md) | `make command-centre`, then open `http://127.0.0.1:3999` |

### Local Kubernetes

<details>
<summary>Smoke test with kind and kubectl</summary>

Choose a new cluster name.

```bash
(
  export KIND_CLUSTER=refmsbench-local
  export KUBECONFIG="$(mktemp -d)/config"
  make k8s-up K8S_APPLY=1 TOPOLOGY=v2 REPLICAS=2 &&
    make health smoke ENV=k8s
)
```

Delete the test cluster with `make k8s-down KIND_DELETE=1 KIND_CLUSTER=refmsbench-local`. [Kubernetes guide](src/deployment/k8s/README.md)

</details>

## Benchmark results

The v1 benchmark ran on one ARM64 Docker host (18 vCPUs, 8,928 MiB) with baseline sampling and simulated driver offers. Five seed blocks each ran S01–S08 with fresh fixtures. The default suite groups runs by scenario.

| ID | Workload | Measured time | Passed | k6 checks | Gateway requests | Traces |
|---|---|---:|---:|---:|---:|---:|
| S01 | Fare estimate | 5 × 120 s | 5/5 | 3,756 | 3,876 | 3,891 |
| S02 | Payment authorization | 5 × 120 s | 5/5 | 1,509 | 3,138 | 3,153 |
| S03 | Driver location | 5 × 120 s | 5/5 | 15,006 | 15,026 | 15,041 |
| S04 | Successful matching | 5 × 300 s | 5/5 | 9,932 | 10,283 | 15,266 |
| S05 | Declines and timeouts | 5 × 300 s | 5/5 | 8,272 | 21,753 | 27,251 |
| S06 | Start and cancel | 5 × 300 s | 5/5 | 6,637 | 7,764 | 11,107 |
| S07 | Full ride lifecycle | 5 × 600 s | 5/5 | 18,971 | 20,923 | 32,019 |
| S08 | Mixed workload | 5 × 900 s | 5/5 | 150,881 | 168,816 | 200,119 |
| **Total** | **8 scenarios** | **230 min** | **40/40** | **214,964** | **251,579** | **307,847** |

Measured time excludes setup, warm-up and drain. Counts cover whole runs. All k6 checks passed, with zero HTTP errors, operation errors, dropped iterations or interrupted iterations.

- **Matching.** S04 assigned drivers to all 1,504 measured requests. In S05, 1,338 of 2,688 offers (49.8%) led to assignments for 1,338 of 1,502 requests (89.1%). A request can reach several drivers.
- **Delivery.** Each of the 10,648 accepted rides (10,825 requested) had one published event linked to both consumers and a stored notification.
- **Tracing.** Every gateway request matched a server span. All 1,804,619 parent references resolved across 2,112,466 spans.

<details>
<summary>Typed F1 by scoring target</summary>

T uses trace links. H adds configured clients and messaging contracts. A typed dependency specifies source, destination and interaction type. Each score held across all five seeds.

| ID | Dependencies T / H | Full T | Full H | Workload T | Workload H |
|---|---:|---:|---:|---:|---:|
| S01 | 3 / 4 | 0.240 | 0.308 | 1.000 | 0.857 |
| S02 | 6 / 7 | 0.429 | 0.483 | 1.000 | 0.923 |
| S03 | 2 / 2 | 0.167 | 0.167 | 1.000 | 1.000 |
| S04 | 15 / 17 | 0.811 | 0.872 | 1.000 | 0.938 |
| S05 | 15 / 17 | 0.811 | 0.872 | 1.000 | 0.938 |
| S06 | 15 / 17 | 0.811 | 0.872 | 1.000 | 0.938 |
| S07 | 18 / 22 | 0.900 | 1.000 | 1.000 | 0.900 |
| S08 | 21 / 22 | 0.977 | 1.000 | 1.000 | 0.977 |

In 35 runs, H scored higher against the full architecture and T against the workload. The five S03 runs tied. In S08, H found one configured call that the workload never used. Both methods share trace logic. Admission already verifies required interactions.

</details>

The measured [source tree](src/) has Git ID `65280d8e1207657b1a0cb4b76a0c211478be5772` (`git rev-parse HEAD:src`). The measurement deployment used isolated ports, names and image references.
