#!/usr/bin/env python3
"""Validate a RefMSBench run bundle before reconstruction."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tarfile
from pathlib import Path, PurePosixPath
from typing import BinaryIO

import jsonschema
import yaml

HERE = Path(__file__).resolve().parent
SCHEMA = HERE / "run-manifest.schema.json"
GROUND_TRUTH_PATTERNS = (
    "topology-v*.yaml", "scenarios-v*.yaml", "gateway-contract-mappings.yaml",
    "edge-activation-matrix*.yaml", "test_evaluator.py",
)
FORBIDDEN_NAME_PARTS = (
    "topology-v", "scenarios-v", "gateway-contract-mappings",
    "edge-activation-matrix", "expected-interaction", "golden",
)
SOURCE_KINDS = {"source", "contracts"}
TELEMETRY_KINDS = {"logs", "metrics", "traces"}
STATIC_KINDS = SOURCE_KINDS | {"deployment"}
DYNAMIC_KINDS = TELEMETRY_KINDS | {"deployment", "configuration", "image-lock", "workload"}
PROFILE_REQUIRED_KINDS = {"static": STATIC_KINDS, "dynamic": DYNAMIC_KINDS, "hybrid": STATIC_KINDS | DYNAMIC_KINDS}
PROFILE_FORBIDDEN_KINDS = {"static": TELEMETRY_KINDS, "dynamic": SOURCE_KINDS, "hybrid": set()}


def stream_digest(stream: BinaryIO) -> str:
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return stream_digest(stream)


def forbidden_name(name: str) -> bool:
    lower = name.lower()
    return any(part in lower for part in FORBIDDEN_NAME_PARTS)


def source_archive_errors(path: Path, forbidden_hashes: set[str]) -> list[str]:
    errors = []
    try:
        with tarfile.open(path, "r:gz") as archive:
            for member in archive:
                name = PurePosixPath(member.name)
                if name.is_absolute() or ".." in name.parts:
                    errors.append(f"source archive path escapes root: {name}")
                if forbidden_name(member.name):
                    errors.append(f"ground-truth-like source archive name is forbidden: {name}")
                if member.isfile():
                    with archive.extractfile(member) as stream:
                        if stream_digest(stream) in forbidden_hashes:
                            errors.append(f"source archive content matches withheld ground truth: {name}")
                elif not member.isdir():
                    errors.append(f"source archive must contain only files and directories: {name}")
    except (OSError, tarfile.TarError, EOFError) as exc:
        errors.append(f"source archive cannot be read: {exc}")
    return errors


def artifact_errors(bundle: Path, artifacts: list[dict]) -> list[str]:
    paths = set()
    errors = []
    forbidden_hashes = {sha256(path) for pattern in GROUND_TRUTH_PATTERNS
                        for path in HERE.glob(pattern) if path.is_file()}
    for artifact in artifacts:
        relative = artifact["path"]
        if relative in paths:
            errors.append(f"duplicate artifact path: {relative}")
            continue
        paths.add(relative)
        path = bundle / relative
        if not path.is_relative_to(bundle) or path.resolve() != path:
            errors.append(f"artifact path must stay inside the bundle without symlinks: {relative}")
            continue
        if not path.is_file():
            errors.append(f"artifact is missing or not a file: {relative}")
            continue
        digest = sha256(path)
        if digest != artifact["sha256"]:
            errors.append(f"checksum mismatch: {relative}")
        if forbidden_name(relative):
            errors.append(f"ground-truth-like artifact name is forbidden: {relative}")
        if digest in forbidden_hashes:
            errors.append(f"artifact content matches withheld ground truth: {relative}")
        if artifact["kind"] == "source" and digest == artifact["sha256"]:
            errors.extend(source_archive_errors(path, forbidden_hashes))

    for path in bundle.rglob("*"):
        relative = path.relative_to(bundle).as_posix()
        if path.is_symlink():
            errors.append(f"bundle symlink is forbidden: {relative}")
        elif path.is_file() and relative != "manifest.json" and relative not in paths:
            errors.append(f"unlisted bundle file: {relative}")
    return errors


def trace_error(trace: dict, run_id: str) -> str | None:
    if not isinstance(trace, dict):
        return "traces artifact contains a malformed trace"
    spans, processes = trace.get("spans"), trace.get("processes")
    if not isinstance(spans, list) or not spans or not isinstance(processes, dict):
        return "traces artifact requires spans and processes for every trace"
    for process in processes.values():
        tags = process.get("tags") if isinstance(process, dict) else None
        if not isinstance(tags, list):
            return "traces artifact contains an unscoped process"
        owners = [tag.get("value") for tag in tags
                  if isinstance(tag, dict) and tag.get("key") == "refmsbench.run.id"]
        if not owners:
            return "traces artifact contains an unscoped process"
        if any(owner != run_id for owner in owners):
            return "traces artifact contains other runs"
    for span in spans:
        process_id = span.get("processID") if isinstance(span, dict) else None
        if not isinstance(process_id, str) or process_id not in processes:
            return "traces artifact span refers to a missing process"
    return None


def trace_file_error(path: Path, run_id: str) -> str | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return f"traces artifact cannot be read: {exc}"
    if not isinstance(payload, dict):
        return "traces artifact must be a JSON object"
    if payload.get("runId") != run_id:
        return f"traces artifact declares run {payload.get('runId')!r}, manifest declares {run_id!r}"
    traces = payload.get("traces")
    if not isinstance(traces, list) or not traces:
        return "traces artifact contains no traces"
    for trace in traces:
        error = trace_error(trace, run_id)
        if error:
            return error
    return None


def workload_errors(path: Path, manifest: dict) -> list[str]:
    if not path.name.startswith("workloads-v"):
        return ["workload artifacts must be sanitized workloads-vN files"]
    try:
        workload = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, yaml.YAMLError) as exc:
        return [f"workload artifact cannot be read: {exc}"]
    rows = workload.get("scenarios") if isinstance(workload, dict) else None
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        return ["workload scenarios must be a list of objects"]
    matches = [row for row in rows if row.get("id") == manifest["scenarioId"]]
    if len(matches) != 1:
        return [f"workload must contain exactly one scenario {manifest['scenarioId']}"]
    scenario = matches[0]
    fields = {"workloadVersion": "version", "topologyVersion": "topologyVersion", "fixtureVersion": "fixtureVersion"}
    errors = [f"manifest {field} does not match workload artifact"
              for field, key in fields.items() if manifest[field] != workload.get(key)]
    seeds = scenario.get("seeds")
    if not isinstance(seeds, list) or not all(type(seed) is int for seed in seeds):
        errors.append("workload scenario seeds must be a list of integers")
    elif manifest["seed"] not in seeds:
        errors.append("manifest seed is not in the pre-published scenario seed list")
    if manifest["domainStartAt"] != scenario.get("domainStartAt"):
        errors.append("manifest domainStartAt does not match workload scenario")
    return errors


def profile_errors(manifest: dict) -> list[str]:
    profile = manifest["inputProfile"]
    artifacts = manifest["artifacts"]
    kinds = {artifact["kind"] for artifact in artifacts}
    errors = []
    missing = PROFILE_REQUIRED_KINDS[profile] - kinds
    if missing:
        errors.append(f"profile {profile} is missing artifact kinds: {sorted(missing)}")
    present = PROFILE_FORBIDDEN_KINDS[profile] & kinds
    if present:
        errors.append(f"profile {profile} must not carry artifact kinds: {sorted(present)}")
    workload_count = sum(artifact["kind"] == "workload" for artifact in artifacts)
    if profile in {"dynamic", "hybrid"} and workload_count != 1:
        errors.append("dynamic and hybrid bundles require exactly one workload artifact")
    return errors


def evidence_errors(bundle: Path, manifest: dict) -> list[str]:
    errors = []
    for artifact in manifest["artifacts"]:
        path = artifact["path"]
        if artifact["kind"] == "workload":
            errors.extend(f"{path}: {error}" for error in workload_errors(bundle / path, manifest))
        elif artifact["kind"] == "traces" and manifest["runStatus"] == "valid":
            error = trace_file_error(bundle / path, manifest["runId"])
            if error:
                errors.append(f"{path}: {error}")
    return errors


def validate_bundle(bundle: Path) -> list[str]:
    bundle = bundle.resolve()
    path = bundle / "manifest.json"
    if path.is_symlink():
        return ["bundle symlink is forbidden: manifest.json"]
    if not path.is_file():
        return ["manifest.json is missing"]
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return [f"manifest.json cannot be read: {exc}"]
    validator = jsonschema.Draft202012Validator(
        json.loads(SCHEMA.read_text(encoding="utf-8")),
        format_checker=jsonschema.FormatChecker(formats=["date-time"]),
    )
    errors = sorted(validator.iter_errors(manifest), key=lambda item: item.json_path)
    if errors:
        return [f"schema {error.json_path}: {error.message}" for error in errors]
    try:
        integrity = artifact_errors(bundle, manifest["artifacts"])
        if integrity:
            return integrity
        return profile_errors(manifest) + evidence_errors(bundle, manifest)
    except (OSError, RuntimeError, ValueError) as exc:
        return [f"bundle cannot be read: {exc}"]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    errors = validate_bundle(parser.parse_args().bundle)
    for error in errors:
        print(f"ERROR: {error}", file=sys.stderr)
    if errors:
        return 1
    print("OK: run bundle schema, checksums, profile, and ground-truth isolation pass")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
