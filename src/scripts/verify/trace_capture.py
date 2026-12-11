#!/usr/bin/env python3
"""Verify replay and conflict capture against digest-pinned, isolated Jaeger."""
import argparse
import json
from pathlib import Path
import signal
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
import uuid

from src.scripts.capture import jaeger as jaeger_traces
from src.scripts.capture.jaeger import TraceCaptureError, merge_trace, normalize_trace

ROOT = Path(__file__).resolve().parents[3]


def command(args, timeout=30):
    return subprocess.check_output(args, text=True, timeout=timeout).strip()


def post(url, payload):
    request = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as response:
        json.load(response)


def payload(service, trace_id, span_id, start, duration, parent=None):
    span = {"traceId": trace_id, "spanId": span_id, "name": "capture-probe",
            "kind": 2 if parent else 3, "startTimeUnixNano": str(start),
            "endTimeUnixNano": str(start + duration)}
    if parent:
        span["parentSpanId"] = parent
    return {"resourceSpans": [{"resource": {"attributes": [
        {"key": "service.name", "value": {"stringValue": service}},
        {"key": "refmsbench.run.id", "value": {"stringValue": trace_id}}]},
        "scopeSpans": [{"scope": {"name": "capture-regression"}, "spans": [span]}]}]}


def await_trace(service, start, end, trace_id, count):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        rows = jaeger_traces._query(service, start, end, 10)
        found = next((trace for trace in rows if trace["traceID"] == trace_id), None)
        if found and len(found["spans"]) >= count:
            return found
        time.sleep(0.1)
    raise AssertionError(f"Jaeger did not expose {count} span records")


def run_probe(query_url, otlp_url, out):
    jaeger_traces.JAEGER = query_url + "/api/traces"
    trace_id, parent_id, child_id = uuid.uuid4().hex, "0000000000000001", "0000000000000002"
    now = time.time_ns() // 1000 * 1000
    # Deliberately skew the downstream clock to exercise Jaeger's query-side
    # representation while retrieving the same complete trace by both services.
    root = payload("capture-gateway", trace_id, parent_id, now, 100_000_000)
    child = payload("capture-downstream", trace_id, child_id, now - 60_000_000_000, 20_000_000, parent_id)
    for row in (root, root, child):
        post(otlp_url + "/v1/traces", row)
    start, end = now // 1000 - 65_000_000, now // 1000 + 1_000_000
    first = await_trace("capture-gateway", start, end, trace_id, 3)
    other = await_trace("capture-downstream", start, end, trace_id, 3)
    (out / "replayed-gateway-trace.json").write_text(json.dumps(first, indent=2) + "\n")
    (out / "replayed-downstream-trace.json").write_text(json.dumps(other, indent=2) + "\n")
    duplicates, collected = set(), {}
    merge_trace(collected, first, duplicates)
    merge_trace(collected, other, duplicates)
    assert len(collected[trace_id]["spans"]) == 2
    assert duplicates == {(trace_id, parent_id)}
    print("PASS: identical replay normalizes to two spans; cross-service/skewed query snapshots agree", flush=True)

    late_id = uuid.uuid4().hex
    late_child = payload("capture-downstream", late_id, child_id, now - 60_000_000_000, 20_000_000, parent_id)
    post(otlp_url + "/v1/traces", late_child)
    before = await_trace("capture-downstream", start, end, late_id, 1)
    post(otlp_url + "/v1/traces", payload("capture-gateway", late_id, parent_id, now, 100_000_000))
    after = await_trace("capture-gateway", start, end, late_id, 2)
    (out / "late-parent-before.json").write_text(json.dumps(before, indent=2) + "\n")
    (out / "late-parent-after.json").write_text(json.dumps(after, indent=2) + "\n")
    child_before = next(span for span in before["spans"] if span["spanID"] == child_id)
    child_after = next(span for span in after["spans"] if span["spanID"] == child_id)
    assert child_before.get("warnings"), "Pinned Jaeger did not expose the missing-parent warning"
    assert child_before["startTime"] == child_after["startTime"] == (now - 60_000_000_000) // 1000
    late_collected = {}
    merge_trace(late_collected, before)
    merge_trace(late_collected, after)
    assert len(late_collected[late_id]["spans"]) == 2
    print("PASS: late parent changes derived warnings without changing zero-skew timestamps or span identity", flush=True)

    conflict = payload("capture-gateway", trace_id, parent_id, now, 200_000_000)
    post(otlp_url + "/v1/traces", conflict)
    conflicting = await_trace("capture-gateway", start, end, trace_id, 4)
    (out / "conflicting-trace.json").write_text(json.dumps(conflicting, indent=2) + "\n")
    try:
        normalize_trace(conflicting)
    except TraceCaptureError as error:
        assert "conflicting payloads" in str(error)
        assert error.diagnostic["trace"] == conflicting
        print("PASS: same-ID changed duration is rejected with complete raw conflict evidence", flush=True)
    else:
        raise AssertionError("Conflicting same-ID span was accepted")
    return {"traceId": trace_id, "rawReplaySpanCount": len(first["spans"]),
            "normalizedSpanCount": 2, "duplicateIdentities": len(duplicates),
            "conflictRejected": True, "crossServiceSkewComparison": "passed",
            "lateParentWarningComparison": "passed", "timestampAdjustment": "disabled"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    out = args.out or Path(tempfile.mkdtemp(prefix="refmsbench-trace-capture-"))
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        parser.error("--out must be new or empty")
    images = json.loads((ROOT / "src/deployment/images.lock.json").read_text())["images"]
    image = next(row["digest"] for row in images if row["tag"] == "jaegertracing/all-in-one:1.58")
    name = "refmsbench-capture-test-" + uuid.uuid4().hex[:12]
    result = {"image": image, "container": name, "status": "failed"}
    def interrupted(signum, frame):
        raise KeyboardInterrupt(f"signal {signum}")
    signal.signal(signal.SIGTERM, interrupted)
    try:
        command(["docker", "run", "-d", "--name", name, "--label", "refmsbench.test=trace-capture", "--memory", "256m",
                 "-e", "COLLECTOR_OTLP_ENABLED=true", "-e", "MEMORY_MAX_TRACES=1000",
                 "-e", "GOMEMLIMIT=192MiB", "-e", "QUERY_MAX_CLOCK_SKEW_ADJUSTMENT=0s", "-p", "127.0.0.1::16686", "-p", "127.0.0.1::4318", image], timeout=180)
        query = "http://" + command(["docker", "port", name, "16686/tcp"])
        otlp = "http://" + command(["docker", "port", name, "4318/tcp"])
        deadline = time.monotonic() + 30
        while True:
            try:
                with urllib.request.urlopen(query + "/api/services", timeout=2):
                    break
            except OSError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.2)
        result.update(run_probe(query, otlp, out), status="passed")
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        try:
            logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True, timeout=15)
            (out / "jaeger.log").write_text(logs.stdout + logs.stderr)
        except Exception as error:
            result["logCaptureError"] = str(error)
        finally:
            try:
                subprocess.run(["docker", "rm", "-fv", name], capture_output=True, timeout=30)
                names = command(["docker", "ps", "-a", "--format", "{{.Names}}"])
                result["cleanupComplete"] = name not in names.splitlines()
            except Exception as error:
                result.update(cleanupComplete=False, cleanupError=str(error))
        (out / "receipt.json").write_text(json.dumps(result, indent=2) + "\n")
        print(f"Pinned Jaeger capture evidence: {out}", flush=True)
        if not result["cleanupComplete"]:
            raise RuntimeError("Owned test container cleanup failed")
    print("test-capture OK", flush=True)


if __name__ == "__main__":
    main()
