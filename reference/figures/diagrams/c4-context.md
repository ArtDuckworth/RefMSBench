# C4 Level 1 — system context

[Notation](legend.md)

```mermaid
flowchart TB
  passenger(("Passenger<br/>Person"))
  driver(("Driver<br/>Person"))
  admin(("Admin<br/>Person"))
  operator(("Operator<br/>Person"))
  k6["k6 workload<br/>Software system: load generator<br/>Drives the scored scenarios S01-S08"]
  sys["RefMSBench<br/>Software system: ride-hailing benchmark<br/>Ten domain services in v1; eleven in v2"]
  bundles["Run bundle store<br/>Software system: benchmark artifacts<br/>Blinded static, dynamic, or hybrid inputs"]
  reference["Controlled reference pack<br/>Software system: evaluator-only artifacts<br/>Topology and scenario expectations"]
  recovered["Recovered graph<br/>Software system: tool output<br/>Services and typed dependencies"]
  recon["Reconstruction tool<br/>Software system: under evaluation<br/>Infers a service topology from permitted inputs"]
  eval["Evaluator<br/>Software system: scoring<br/>Compares an inferred topology to the reference"]

  passenger -->|"requests rides via user-ui"| sys
  driver -->|"accepts offers via driver-ui"| sys
  admin -->|"inspects state via admin-ui"| sys
  operator -->|"runs scenarios via make"| sys
  k6 -->|"drives the scored workload"| sys
  sys -->|"exports traces, metrics, logs"| bundles
  recon -->|"reconstructs a topology from"| bundles
  recon -->|"produces"| recovered
  eval -->|"reads reconstruction"| recovered
  eval -->|"reads reference and expectations"| reference
  eval -->|"validates permitted evidence"| bundles
```

**Caption.** C4 Level 1. Four human roles, workload generator, reconstruction tool and evaluator. Only the evaluator receives the controlled reference.
