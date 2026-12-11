#!/usr/bin/env python3
"""Capture run-scoped traces and verify baseline public-request span coverage."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import time

from src.scripts.capture.jaeger import TraceCaptureError, fetch_traces, merge_trace, run_window, scope_to_run

from src.scripts.common.deployment import domain_services

TRACE_ID = re.compile(r"[0-9a-f]{32}")
SPAN_ID = re.compile(r"[0-9a-f]{16}")


def require_zero_skew(config: dict) -> None:
    setting = "QUERY_MAX_CLOCK_SKEW_ADJUSTMENT"
    values = [item.split("=", 1)[1] for item in config.get("Env") or [] if item.startswith(setting + "=")]
    if values != ["0s"]:
        raise TraceCaptureError(f"Jaeger capture requires explicit {setting}=0s")
    flag = "--query.max-clock-skew-adjustment"
    args = (config.get("Entrypoint") or []) + (config.get("Cmd") or [])
    for index, arg in enumerate(args):
        if flag not in arg:
            continue
        value = args[index + 1] if arg == flag and index + 1 < len(args) else arg[len(flag) + 1:] if arg.startswith(flag + "=") else None
        if value not in ("0", "0s"):
            raise TraceCaptureError("Jaeger command overrides zero clock-skew adjustment or uses an unsupported compound argument")


def verify_jaeger_config(provenance: Path) -> None:
    containers = json.loads(provenance.read_text())["containers"]
    backends = [row for name, row in containers.items() if name.endswith("-jaeger-1")]
    if len(backends) != 1:
        raise TraceCaptureError("Provenance must identify exactly one Jaeger container")
    row = json.loads(subprocess.check_output(["docker", "inspect", backends[0]["id"]], text=True, timeout=30))[0]
    require_zero_skew(row["Config"])
    print("run-bundle: Jaeger zero clock-skew adjustment verified against deployed environment and command")


def gateway_requests(logs: Path, summary: Path, run_id: str) -> set[tuple[str, str]]:
    """Match the isolated k6 HTTP count to completed public gateway request logs."""
    expected = json.loads(summary.read_text()).get("metrics", {}).get("http_reqs", {}).get("count")
    if isinstance(expected, bool) or not isinstance(expected, (int, float)) or expected <= 0 or int(expected) != expected:
        raise TraceCaptureError("Missing positive k6 http_reqs count for baseline coverage")
    requests = set()
    with logs.open() as stream:
        for line in stream:
            row = json.loads(line)
            if (row.get("service.name") != "api-gateway" or row.get("run_id") != run_id
                    or not row.get("operation", "").startswith("/")):
                continue
            trace_id, span_id = row.get("trace_id", ""), row.get("span_id", "")
            if (not isinstance(trace_id, str) or not isinstance(span_id, str)
                    or not TRACE_ID.fullmatch(trace_id) or not SPAN_ID.fullmatch(span_id)):
                raise TraceCaptureError("Public gateway request log has invalid trace/span IDs")
            pair = (trace_id, span_id)
            if pair in requests:
                raise TraceCaptureError(f"Duplicate public gateway request log for span {span_id}")
            requests.add(pair)
    if len(requests) != expected:
        raise TraceCaptureError(f"Public gateway request log count {len(requests)} does not match k6 http_reqs {expected}; request evidence incomplete or contaminated")
    return requests


def require_gateway_coverage(traces: list[dict], expected: set[tuple[str, str]]) -> None:
    captured = set()
    for trace in traces:
        processes = trace.get("processes") or {}
        for span in trace.get("spans") or []:
            if processes.get(span.get("processID"), {}).get("serviceName") == "api-gateway":
                captured.add((trace["traceID"], span.get("spanID")))
    missing = expected - captured
    if missing:
        examples = ", ".join(f"{trace}/{span}" for trace, span in sorted(missing)[:3])
        raise TraceCaptureError(f"Jaeger capture missing {len(missing)} of {len(expected)} logged public gateway request spans; window incomplete (examples: {examples})")


def capture(out: Path, logs: Path, summary: Path, run_id: str, topology: str,
            started_at: str, ended_at: str, sampling: str) -> None:
    window = run_window(started_at, ended_at)
    if window is None:
        raise TraceCaptureError(f"Unusable run window: {started_at!r}..{ended_at!r}")
    requests = gateway_requests(logs, summary, run_id) if sampling == "baseline" else None
    services = domain_services(topology)
    collected, duplicate_identities = {}, set()
    for service in services:
        for trace in fetch_traces(service, start_us=window[0], end_us=window[1], duplicate_identities=duplicate_identities):
            try:
                merge_trace(collected, trace, duplicate_identities)
            except TraceCaptureError as exc:
                exc.diagnostic = {"service": service, "window": window, "evidence": exc.diagnostic}
                raise
    traces, dropped = scope_to_run(list(collected.values()), run_id)
    if not traces:
        raise TraceCaptureError(f"Jaeger returned no traces attributed solely to {run_id}")
    if requests is not None:
        require_gateway_coverage(traces, requests)
        print(f"run-bundle: baseline ingress coverage {len(requests)}/{len(requests)} logged requests; child-span completeness is not inferred")
    else:
        print(f"run-bundle: ingress completeness check not applicable to sampling mode {sampling}")
    print(f"run-bundle: normalized identical repeated records for {len(duplicate_identities)} span identities across query responses; retry count is not inferred")
    print(f"run-bundle: {len(traces)} traces scoped to {run_id}; {dropped} other/untagged traces excluded")
    with out.open("x") as stream:
        json.dump({"runId": run_id, "traces": traces}, stream)
        stream.write("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("out", "logs", "summary"):
        parser.add_argument("--" + name, type=Path, required=True)
    for name in ("run-id", "topology", "started-at", "ended-at", "sampling"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--diagnostic-dir", type=Path, required=True)
    parser.add_argument("--provenance", type=Path, required=True)
    args = parser.parse_args()
    try:
        verify_jaeger_config(args.provenance)
        capture(args.out, args.logs, args.summary, args.run_id, args.topology,
                args.started_at, args.ended_at, args.sampling)
    except (OSError, ValueError, subprocess.SubprocessError, TraceCaptureError) as exc:
        diagnostic = {"runId": args.run_id, "error": str(exc),
                      "window": [args.started_at, args.ended_at],
                      "detail": getattr(exc, "diagnostic", None)}
        args.diagnostic_dir.mkdir(parents=True, exist_ok=True)
        failure = args.diagnostic_dir / f"trace-capture-failure-{time.time_ns()}.json"
        with failure.open("x") as stream:
            json.dump(diagnostic, stream, indent=2)
            stream.write("\n")
        print(f"run-bundle: operator diagnostic retained at {failure}")
        parser.exit(1, f"run-bundle: trace capture failed: {exc}\n")


if __name__ == "__main__":
    main()
