# Scoring and normalization

Normative RefMSBench Service-F1, Edge-F1, and Type-accuracy evaluator.

Evaluator version 2.2.

Recovered graphs are first normalized by deterministic rules (see
05-reference-model.md): names are normalized to lowercase kebab-case, colliding
names merge into one node, undeclared edge endpoints are implicitly declared,
duplicate typed edges collapse, and self-edges are retained as incorrect
recovered pairs. Normalization is recorded in the report instead of rejecting
the submission, so noisy but well-formed tool outputs are scored rather than
refused.

Scoring modes (both are first-class; see 13-evaluation-protocol.md):
  - architecture-full: compare against the complete withheld topology.
  - behavior-induced: compare against the scenario's expectedEdges (and the
    service set they induce). Required for partial-observation claims (S01–S07).

Type metrics (Source.pdf mapping):
  - exactSetTypeAccuracy / typeAccuracy: multi-label exact class-set equality on
    correctly recovered pairs (RefMSBench v1 multi-label extension; D-002).
  - paperMacroTypeF1 / macroF1: unweighted mean of per-class F1 values on those
    pairs — the closest executable analogue of the paper's preferred
    "macro-averaged Type-accuracy" presentation. Never substitutes for either
    exact-set accuracy or Edge-F1 when ranking tools.

Protocol-accuracy and Typed-Edge-F1 remain diagnostics carried over from
evaluator 2.1 into 2.2.

Metric definitions: `evaluate.py`. Adapters preserve graph semantics.
