#!/usr/bin/env python3
"""Normative RefMSBench Service-F1, Edge-F1, and Type-accuracy evaluator.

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
"""

from __future__ import annotations

import argparse
import json
import re
from collections import defaultdict
from pathlib import Path
from typing import Iterable

import jsonschema
import yaml

HERE = Path(__file__).resolve().parent
DEFAULT_REFERENCE = HERE / "topology-v1.yaml"
DEFAULT_SCENARIOS = HERE / "scenarios-v1.yaml"
RECOVERED_SCHEMA = HERE / "recovered-topology.schema.json"
FORMAT_VERSION = "2.2"
PRIMARY_PACKAGE_ID = "refmsbench-v1-primary"
CLASSES = ("synchronous-call", "async-command-response", "event")
TYPE_CLASS = {
    "rest": "synchronous-call",
    "grpc": "synchronous-call",
    "async-command-response": "async-command-response",
    "event": "event",
}
PROTOCOL_TYPES = ("rest", "grpc", "async-command-response", "event")

# Fixed identity of the default leaderboard experiment (D-014).
PRIMARY_PACKAGE = {
    "id": PRIMARY_PACKAGE_ID,
    "topologyVersion": "v1",
    "workloadVersion": "v1",
    "scenarioId": "S08",
    "inputProfile": "hybrid",
    "samplingMode": "baseline",
    "seedPolicy": "all-five-published-seeds",
    "scoringMode": "architecture-full",
    "evaluatorFormatVersion": FORMAT_VERSION,
    "claims": (
        "Only architecture-full Service-F1, pair-based Edge-F1, and exact-set "
        "Type-accuracy (with paper-aligned macro Type-F1 diagnostics) on this "
        "package may be presented as default RefMSBench v1 rankings. Partial "
        "scenarios (S01–S07) and degraded sampling require explicit mode labels."
    ),
}


def topology_delta(previous: dict, current: dict) -> dict:
    """Machine-readable vN → vM add/remove/type-change report (NFR-15)."""
    prev_services = {service["name"] for service in previous["services"]}
    cur_services = {service["name"] for service in current["services"]}
    prev_edges = {(e["source"], e["target"], e["type"]) for e in previous["edges"]}
    cur_edges = {(e["source"], e["target"], e["type"]) for e in current["edges"]}
    prev_pairs: dict[tuple[str, str], set[str]] = defaultdict(set)
    cur_pairs: dict[tuple[str, str], set[str]] = defaultdict(set)
    for source, target, edge_type in prev_edges:
        prev_pairs[(source, target)].add(edge_type)
    for source, target, edge_type in cur_edges:
        cur_pairs[(source, target)].add(edge_type)
    type_changed = []
    for pair in sorted(set(prev_pairs) & set(cur_pairs)):
        if prev_pairs[pair] != cur_pairs[pair]:
            type_changed.append(
                {
                    "source": pair[0],
                    "target": pair[1],
                    "previousTypes": sorted(prev_pairs[pair]),
                    "currentTypes": sorted(cur_pairs[pair]),
                }
            )
    return {
        "addedServices": sorted(cur_services - prev_services),
        "removedServices": sorted(prev_services - cur_services),
        "addedEdges": [
            {"source": source, "target": target, "type": edge_type}
            for source, target, edge_type in sorted(cur_edges - prev_edges)
        ],
        "removedEdges": [
            {"source": source, "target": target, "type": edge_type}
            for source, target, edge_type in sorted(prev_edges - cur_edges)
        ],
        "typeChangedPairs": type_changed,
    }


def normalize_service_name(value: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-")
    return re.sub(r"-+", "-", normalized)


def prf(correct: int, recovered_count: int, reference_count: int) -> dict[str, float]:
    precision = correct / recovered_count if recovered_count else 0.0
    recall = correct / reference_count if reference_count else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {"precision": precision, "recall": recall, "f1": f1}


def typed_pair_classes(
    edges: Iterable[tuple[str, str, str]],
) -> dict[tuple[str, str], set[str]]:
    result: dict[tuple[str, str], set[str]] = defaultdict(set)
    for source, target, edge_type in edges:
        result[(source, target)].add(TYPE_CLASS[edge_type])
    return result


def typed_pair_protocols(
    edges: Iterable[tuple[str, str, str]],
) -> dict[tuple[str, str], set[str]]:
    result: dict[tuple[str, str], set[str]] = defaultdict(set)
    for source, target, edge_type in edges:
        result[(source, target)].add(edge_type)
    return result


def class_set_label(classes: set[str]) -> str:
    return "+".join(sorted(classes)) if classes else "none"


def normalize_recovered(recovered: dict) -> tuple[set[str], set[tuple[str, str, str]], dict]:
    """Apply the deterministic pre-scoring normalization rules."""
    merged: dict[str, list[str]] = defaultdict(list)
    dropped_empty_names = 0
    for raw in recovered["services"]:
        name = normalize_service_name(raw)
        if not name:
            dropped_empty_names += 1
            continue
        merged[name].append(raw)
    services = set(merged)

    typed_edges: set[tuple[str, str, str]] = set()
    implicit_services: set[str] = set()
    duplicate_typed_edges = 0
    dropped_invalid_edges = 0
    self_edge_pairs: set[tuple[str, str]] = set()
    for edge in recovered["edges"]:
        source = normalize_service_name(edge["source"])
        target = normalize_service_name(edge["target"])
        if not source or not target:
            dropped_invalid_edges += 1
            continue
        for endpoint in (source, target):
            if endpoint not in services:
                services.add(endpoint)
                implicit_services.add(endpoint)
        if source == target:
            self_edge_pairs.add((source, target))
        key = (source, target, edge["type"])
        if key in typed_edges:
            duplicate_typed_edges += 1
            continue
        typed_edges.add(key)

    normalization = {
        "mergedServiceNames": {
            name: sorted(raw_names)
            for name, raw_names in sorted(merged.items())
            if len(raw_names) > 1
        },
        "implicitServices": sorted(implicit_services),
        "selfEdgePairs": sorted(f"{s} -> {t}" for s, t in self_edge_pairs),
        "duplicateTypedEdges": duplicate_typed_edges,
        "droppedEmptyServiceNames": dropped_empty_names,
        "droppedInvalidEdges": dropped_invalid_edges,
    }
    return services, typed_edges, normalization


def induced_reference_from_edges(edges: list[dict]) -> dict:
    """Build a reference subgraph from scenario expectedEdges."""
    services: set[str] = set()
    for edge in edges:
        services.add(normalize_service_name(edge["source"]))
        services.add(normalize_service_name(edge["target"]))
    return {
        "services": [{"name": name} for name in sorted(services)],
        "edges": [
            {
                "source": normalize_service_name(edge["source"]),
                "target": normalize_service_name(edge["target"]),
                "type": edge["type"],
            }
            for edge in edges
        ],
    }


def load_scenario_expected_edges(scenarios_path: Path, scenario_id: str) -> list[dict]:
    document = yaml.safe_load(scenarios_path.read_text())
    for scenario in document.get("scenarios", []):
        if scenario["id"] == scenario_id:
            return list(scenario["expectedEdges"])
    known = ", ".join(s["id"] for s in document.get("scenarios", []))
    raise SystemExit(f"Unknown scenario id {scenario_id!r}. Known: {known}")


def score_against(reference: dict, recovered: dict) -> tuple[dict, dict]:
    """Score recovered graph against one reference graph. Returns (metrics, normalization)."""
    ref_services = {normalize_service_name(s["name"]) for s in reference["services"]}
    rec_services, rec_typed_edges, normalization = normalize_recovered(recovered)
    service_correct = len(ref_services & rec_services)

    ref_typed = {
        (normalize_service_name(e["source"]), normalize_service_name(e["target"]), e["type"])
        for e in reference["edges"]
    }
    ref_types = typed_pair_classes(ref_typed)
    rec_types = typed_pair_classes(rec_typed_edges)
    ref_protocols = typed_pair_protocols(ref_typed)
    rec_protocols = typed_pair_protocols(rec_typed_edges)
    ref_pairs = set(ref_types)
    rec_pairs = set(rec_types)
    correct_pairs = ref_pairs & rec_pairs

    typed_correct = len(ref_typed & rec_typed_edges)
    typed_edge_metrics = {
        **prf(typed_correct, len(rec_typed_edges), len(ref_typed)),
        "correct": typed_correct,
        "recovered": len(rec_typed_edges),
        "reference": len(ref_typed),
    }

    class_metrics: dict[str, dict[str, float | int | None]] | None = None
    confusion_matrix: dict[str, dict[str, int]] | None = None
    exact_set_accuracy: float | None = None
    protocol_accuracy: float | None = None
    macro_precision: float | None = None
    macro_recall: float | None = None
    macro_f1: float | None = None
    if correct_pairs:
        exact = sum(ref_types[pair] == rec_types[pair] for pair in correct_pairs)
        exact_set_accuracy = exact / len(correct_pairs)
        protocol_exact = sum(
            ref_protocols[pair] == rec_protocols[pair] for pair in correct_pairs
        )
        protocol_accuracy = protocol_exact / len(correct_pairs)

        matrix: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
        for pair in correct_pairs:
            matrix[class_set_label(ref_types[pair])][class_set_label(rec_types[pair])] += 1
        confusion_matrix = {
            ref_label: dict(sorted(row.items())) for ref_label, row in sorted(matrix.items())
        }

        class_metrics = {}
        precisions: list[float] = []
        recalls: list[float] = []
        f1s: list[float] = []
        for interaction_class in CLASSES:
            tp = fp = fn = tn = 0
            for pair in correct_pairs:
                expected = interaction_class in ref_types[pair]
                actual = interaction_class in rec_types[pair]
                if expected and actual:
                    tp += 1
                elif actual:
                    fp += 1
                elif expected:
                    fn += 1
                else:
                    tn += 1
            precision = tp / (tp + fp) if tp + fp else None
            recall = tp / (tp + fn) if tp + fn else None
            f1 = 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None
            class_metrics[interaction_class] = {
                "tp": tp,
                "fp": fp,
                "fn": fn,
                "tn": tn,
                "precision": precision,
                "recall": recall,
                "f1": f1,
            }
            if precision is not None:
                precisions.append(precision)
            if recall is not None:
                recalls.append(recall)
            if f1 is not None:
                f1s.append(f1)
        # Macro diagnostics are true-negative-free: classes absent from both
        # the reference and recovered class sets do not contribute.
        macro_precision = sum(precisions) / len(precisions) if precisions else None
        macro_recall = sum(recalls) / len(recalls) if recalls else None
        macro_f1 = sum(f1s) / len(f1s) if f1s else None

    metrics = {
        "service": {
            **prf(service_correct, len(rec_services), len(ref_services)),
            "correct": service_correct,
            "recovered": len(rec_services),
            "reference": len(ref_services),
        },
        "edge": {
            **prf(len(correct_pairs), len(rec_pairs), len(ref_pairs)),
            "correct": len(correct_pairs),
            "recovered": len(rec_pairs),
            "reference": len(ref_pairs),
        },
        "typedEdge": typed_edge_metrics,
        "type": {
            "evaluatedPairs": len(correct_pairs),
            # Multi-label RefMSBench headline (exact class-set equality).
            "typeAccuracy": exact_set_accuracy,
            "exactSetTypeAccuracy": exact_set_accuracy,
            # Paper-aligned class-balanced diagnostic (macro-averaged Type-F1).
            "paperMacroTypeF1": macro_f1,
            "protocolAccuracy": protocol_accuracy,
            "macroPrecision": macro_precision,
            "macroRecall": macro_recall,
            "macroF1": macro_f1,
            "exactSetAccuracy": exact_set_accuracy,
            "classMetrics": class_metrics,
            "confusionMatrix": confusion_matrix,
            "protocolTypes": list(PROTOCOL_TYPES),
            "paperAlignment": {
                "sourceTypeAccuracyPreference": "macro-averaged by interaction class",
                "refmsbenchExactSetTypeAccuracy": (
                    "strict multi-label class-set equality; preferred headline when "
                    "parallel typed edges exist (D-002)"
                ),
                "paperMacroTypeF1": (
                    "unweighted mean of per-class F1 on correctly recovered pairs; "
                    "report beside exact-set; do not present as identical to Source.pdf "
                    "single-label Type-accuracy without this mapping"
                ),
            },
        },
    }
    return metrics, normalization


def evaluate(
    reference: dict,
    recovered: dict,
    *,
    induced_reference: dict | None = None,
    scenario_id: str | None = None,
    input_profile: str | None = None,
    sampling_mode: str | None = None,
) -> dict:
    """Score recovered graph; top-level metrics are always architecture-full."""
    architecture_full, normalization = score_against(reference, recovered)

    behavior_induced = None
    if induced_reference is not None:
        behavior_metrics, _ = score_against(induced_reference, recovered)
        behavior_induced = {
            "scoringMode": "behavior-induced",
            "scenarioId": scenario_id,
            "referenceServiceCount": behavior_metrics["service"]["reference"],
            "referenceEdgePairCount": behavior_metrics["edge"]["reference"],
            "referenceTypedEdgeCount": behavior_metrics["typedEdge"]["reference"],
            **behavior_metrics,
        }

    topology_version = reference.get("version", "v1")
    is_primary = (
        topology_version == PRIMARY_PACKAGE["topologyVersion"]
        and scenario_id == PRIMARY_PACKAGE["scenarioId"]
        and (input_profile is None or input_profile == PRIMARY_PACKAGE["inputProfile"])
        and (sampling_mode is None or sampling_mode == PRIMARY_PACKAGE["samplingMode"])
    )

    report = {
        "formatVersion": FORMAT_VERSION,
        "tool": recovered["tool"],
        "normalization": normalization,
        "primaryPackage": PRIMARY_PACKAGE,
        "runContext": {
            "topologyVersion": topology_version,
            "scenarioId": scenario_id,
            "inputProfile": input_profile,
            "samplingMode": sampling_mode,
            "matchesPrimaryPackage": is_primary if scenario_id else False,
            "scoringModesPresent": (
                ["architecture-full", "behavior-induced"]
                if behavior_induced is not None
                else ["architecture-full"]
            ),
        },
        "modes": {
            "architectureFull": {
                "scoringMode": "architecture-full",
                **architecture_full,
            },
            "behaviorInduced": behavior_induced,
        },
        # Convenience aliases: architecture-full only. Scripts that omit mode
        # context must not treat these as behavior-induced scores.
        **architecture_full,
    }
    return report


def main() -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Score a recovered graph. Always reports architecture-full metrics. "
            "With --scenario-id, also reports behavior-induced metrics from the "
            "scenario expectedEdges oracle."
        )
    )
    parser.add_argument("recovered", type=Path)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument(
        "--scenarios",
        type=Path,
        default=None,
        help="Withheld scenarios file (used only with --scenario-id)",
    )
    parser.add_argument(
        "--scenario-id",
        help="Scenario ID (e.g. S01). Enables behavior-induced scoring mode.",
    )
    parser.add_argument(
        "--input-profile",
        choices=("static", "dynamic", "hybrid"),
        help="Recorded in runContext; hybrid+S08 is the primary package profile.",
    )
    parser.add_argument(
        "--sampling-mode",
        choices=("baseline", "degraded"),
        help="Recorded in runContext; baseline (full trace sampling) is required for primary package claims.",
    )
    parser.add_argument("--output", type=Path)
    parser.add_argument(
        "--previous-reference",
        type=Path,
        help="Prior topology YAML; when set, the report includes evolutionDelta.",
    )
    args = parser.parse_args()

    reference = yaml.safe_load(args.reference.read_text())
    recovered = json.loads(args.recovered.read_text())
    schema = json.loads(RECOVERED_SCHEMA.read_text())
    jsonschema.Draft202012Validator(schema).validate(recovered)

    induced = None
    if args.scenario_id and args.scenarios is None:
        parser.error("--scenarios is required with --scenario-id")
    if args.scenario_id:
        expected_edges = load_scenario_expected_edges(args.scenarios, args.scenario_id)
        induced = induced_reference_from_edges(expected_edges)

    report = evaluate(
        reference,
        recovered,
        induced_reference=induced,
        scenario_id=args.scenario_id,
        input_profile=args.input_profile,
        sampling_mode=args.sampling_mode,
    )
    if args.previous_reference:
        previous = yaml.safe_load(args.previous_reference.read_text())
        report["evolutionDelta"] = topology_delta(previous, reference)
    rendered = json.dumps(report, indent=2, sort_keys=True) + "\n"
    if args.output:
        args.output.write_text(rendered)
    else:
        print(rendered, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
