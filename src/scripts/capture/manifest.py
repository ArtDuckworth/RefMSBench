#!/usr/bin/env python3
"""Write a blinded run-bundle manifest.json and checksum every collected artifact."""
from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from src.scripts.benchmark.duration import check_duration, public_duration_receipt, read_run_env


PENDING_ADMISSION = "architectural oracle has not passed"


def pending_admission(manifest):
    return manifest.get("invalidReasons") == [PENDING_ADMISSION]


def capture_exit(code, manifest):
    """Only the dedicated pending-admission status is a successful public capture."""
    if code != 3 or not pending_admission(manifest):
        raise RuntimeError(f'Evidence capture failed (exit {code}): {manifest.get("invalidReasons")}')

KIND_BY_SUFFIX = {
    "source/services.tar.gz": ("source", "application/gzip"),
    "deployment/compose.yaml": ("deployment", "application/yaml"),
    "deployment/images.lock.json": ("image-lock", "application/json"),
    "configuration/redacted.env": ("configuration", "text/plain"),
    "configuration/effective-workload.json": ("configuration", "application/json"),
    "configuration/run-timing.json": ("configuration", "application/json"),
    "telemetry/logs.ndjson": ("logs", "application/x-ndjson"),
    "telemetry/metrics.openmetrics": ("metrics", "application/openmetrics-text"),
    "telemetry/traces.json": ("traces", "application/json"),
}

# Kinds excluded by the public run-bundle profile contract.
PROFILE_EXCLUDED_KINDS = {
    "static": {"logs", "metrics", "traces"},
    "dynamic": {"source", "contracts"},
    "hybrid": set(),
}

# The benchmark's own metric families. Their absence means the scrape caught
# processes that had restarted since the run: the counters live in process
# memory, so a restart silently empties them and leaves only refmsbench_up.
DOMAIN_METRIC_FAMILIES = (
    "refmsbench_http_server_requests_total",
    "refmsbench_grpc_server_requests_total",
    "refmsbench_broker_messages_published_total",
    "refmsbench_datastore_operations_total",
)

EVALUATOR_VERSION = "2.2"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def artifacts_for(bundle: Path, profile: str) -> list[dict[str, str]]:
    excluded = PROFILE_EXCLUDED_KINDS[profile]
    items: list[dict[str, str]] = []
    for relative, (kind, media) in KIND_BY_SUFFIX.items():
        path = bundle / relative
        if not path.is_file():
            continue
        if kind in excluded:
            continue
        items.append(
            {"kind": kind, "path": relative, "mediaType": media, "sha256": sha256(path)}
        )
    for path in sorted((bundle / "scenario").glob("workloads-v*.yaml")):
        rel = path.relative_to(bundle).as_posix()
        items.append(
            {
                "kind": "workload",
                "path": rel,
                "mediaType": "application/yaml",
                "sha256": sha256(path),
            }
        )
    if "contracts" not in excluded:
        for path in sorted((bundle / "schemas").rglob("*")):
            if not path.is_file():
                continue
            rel = path.relative_to(bundle).as_posix()
            media = "application/x-protobuf" if path.suffix == ".proto" else "application/yaml"
            items.append(
                {"kind": "contracts", "path": rel, "mediaType": media, "sha256": sha256(path)}
            )
    return items


def telemetry_problems(bundle: Path, profile: str, run_id: str) -> list[str]:
    """Reasons the collected telemetry is not evidence about this run."""
    if profile == "static":
        return []

    problems: list[str] = []

    traces = bundle / "telemetry/traces.json"
    if not traces.is_file() or traces.stat().st_size <= 2:
        problems.append("trace export is empty")
    else:
        try:
            payload = json.loads(traces.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            problems.append(f"trace export cannot be read: {exc}")
        else:
            if not isinstance(payload, dict):
                problems.append("trace export must be a JSON object")
                payload = {}
            if payload.get("runId") != run_id:
                problems.append("trace export runId does not match the run")
            if not payload.get("traces"):
                problems.append("trace export contains no traces")
            foreign = {
                value
                for trace in payload.get("traces") or []
                for process in (trace.get("processes") or {}).values()
                for tag in process.get("tags") or []
                if tag.get("key") == "refmsbench.run.id"
                for value in [tag.get("value")]
                if value != run_id
            }
            if foreign:
                problems.append(
                    "trace export contains other runs: "
                    + ", ".join(sorted(foreign)[:5])
                )

    metrics = bundle / "telemetry/metrics.openmetrics"
    if metrics.is_file():
        text = metrics.read_text()
        if not any(family in text for family in DOMAIN_METRIC_FAMILIES):
            problems.append(
                "metrics carry no benchmark counters, so they were scraped "
                "from processes that restarted after the run"
            )

    return problems


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--last-run", type=Path, required=True)
    parser.add_argument("--input-profile", required=True)
    args = parser.parse_args()

    last = read_run_env(args.last_run)
    invalid: list[str] = []
    if not last.get("BENCHMARK_VERSION", "").startswith("sha256:"):
        invalid.append("missing source identity captured before execution")
    # Capture cannot grant admission. The separate evaluator verifies frozen
    # artifacts and creates an admitted copy with a bound receipt.
    invalid.append(PENDING_ADMISSION)
    if last.get("SCENARIO_OK") != "1":
        invalid.append("scenario workload did not complete successfully")
    timing = check_duration(args.bundle / "configuration/effective-workload.json", last)
    timing_path = args.bundle / "configuration/run-timing.json"
    timing_path.parent.mkdir(parents=True, exist_ok=True)
    timing_path.write_text(json.dumps(public_duration_receipt(timing, args.input_profile), indent=2) + "\n")
    if args.input_profile == "static":
        effective_path = args.bundle / "configuration/effective-workload.json"
        try:
            effective = json.loads(effective_path.read_text())
        except (OSError, ValueError):
            pass  # Already invalidated by check_duration.
        else:
            if isinstance(effective, dict):
                effective.pop("testRunDurationMs", None)
                effective_path.write_text(json.dumps(effective, indent=2) + "\n")
    invalid.extend(timing["reasons"])
    artifacts = artifacts_for(args.bundle, args.input_profile)
    invalid.extend(
        telemetry_problems(args.bundle, args.input_profile, last["RUN_ID"])
    )
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    topology_version = last.get("TOPOLOGY_VERSION", "v1")
    workload_version = last.get("WORKLOAD_VERSION", topology_version)
    fixture_version = last.get("FIXTURE_VERSION", f"fixtures-{topology_version}")
    manifest = {
        "runId": last["RUN_ID"],
        "scenarioId": last["SCENARIO_ID"],
        "topologyVersion": topology_version,
        "workloadVersion": workload_version,
        "domainStartAt": last["DOMAIN_START_AT"],
        "inputProfile": args.input_profile,
        "executionMode": "quick" if last.get("QUICK") == "1" else "full",
        "seed": int(last["SEED"]),
        "samplingMode": last.get("SAMPLING_MODE", "baseline"),
        "startedAt": last.get("STARTED_AT") or now,
        "endedAt": last.get("ENDED_AT") or now,
        "benchmarkVersion": last.get("BENCHMARK_VERSION") or "unverified",
        "evaluatorVersion": EVALUATOR_VERSION,
        "groundTruthBlinded": True,
        "fixtureVersion": fixture_version,
        "runStatus": "valid" if not invalid else "invalid",
        "invalidReasons": invalid,
        "artifacts": artifacts,
    }
    (args.bundle / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
