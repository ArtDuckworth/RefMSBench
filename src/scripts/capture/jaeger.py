"""Bounded, fail-closed Jaeger queries and run attribution.

Jaeger 1.58 memory storage copies all time-window matches before applying its
result limit. Query short windows first; subdivide saturated windows rather
than advancing a cursor past traces with identical start timestamps.
"""
from __future__ import annotations

from collections import deque
from datetime import datetime, timezone
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

JAEGER = f"http://{os.environ.get('BENCH_HOST', '127.0.0.1')}:16686/api/traces"
PAGE_LIMIT = 1500
QUERY_WINDOW_MICROS = 30 * 1_000_000
MAX_QUERIES = 2000
LOOKBACK_HOURS = 3
RUN_ID_TAG = "refmsbench.run.id"
WINDOW_LEAD_SECONDS = 60
WINDOW_LAG_SECONDS = 300


class TraceCaptureError(RuntimeError):
    """The backend could not provide the requested trace evidence."""

    def __init__(self, message, diagnostic=None):
        super().__init__(message)
        self.diagnostic = diagnostic


def micros(stamp: str) -> int | None:
    try:
        parsed = datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError):
        return None
    return int(parsed.replace(tzinfo=timezone.utc).timestamp() * 1_000_000)


def run_window(started_at: str, ended_at: str) -> tuple[int, int] | None:
    """Include setup and delayed asynchronous work around the measured run."""
    start, end = micros(started_at), micros(ended_at)
    if start is None or end is None or end < start:
        return None
    return (start - WINDOW_LEAD_SECONDS * 1_000_000,
            end + WINDOW_LAG_SECONDS * 1_000_000)


def process_run_ids(process: dict) -> set[str]:
    return {tag.get("value") for tag in process.get("tags") or []
            if tag.get("key") == RUN_ID_TAG}


def trace_run_ids(trace: dict) -> set[str]:
    return {owner for process in (trace.get("processes") or {}).values()
            for owner in process_run_ids(process)}


def scope_to_run(traces: list[dict], run_id: str) -> tuple[list[dict], int]:
    """Require every process, including otherwise untagged ones, to name this run."""
    kept = []
    for trace in traces:
        processes = trace.get("processes") or {}
        if processes and all([tag.get("value") for tag in p.get("tags") or []
                              if tag.get("key") == RUN_ID_TAG] == [run_id]
                             for p in processes.values()):
            kept.append(trace)
    return kept, len(traces) - len(kept)


def span_evidence(trace: dict, span: dict) -> tuple[dict, dict]:
    """Process aliases are response-local; compare their full resource payload."""
    process = (trace.get("processes") or {}).get(span.get("processID"))
    if not isinstance(process, dict):
        raise TraceCaptureError("Jaeger span references an absent process", {"trace": trace})
    return {key: value for key, value in span.items() if key not in ("processID", "warnings")}, process


def preserve_warnings(prior: dict, current: dict) -> dict:
    """Retain query-derived warning observations without treating them as payload."""
    warnings = list(dict.fromkeys((prior.get("warnings") or []) + (current.get("warnings") or [])))
    return {**current, "warnings": warnings} if warnings else current


def normalize_trace(trace: dict, duplicate_identities: set | None = None) -> dict:
    """Collapse identical delivery replays; conflicting span identities are errors."""
    trace_id, spans = trace.get("traceID"), trace.get("spans")
    if not isinstance(trace_id, str) or not trace_id or not isinstance(spans, list) or not spans:
        raise TraceCaptureError("Jaeger returned a trace without an ID or spans", {"trace": trace})
    unique = {}
    for span in spans:
        span_id = span.get("spanID") if isinstance(span, dict) else None
        if not isinstance(span_id, str) or not span_id:
            raise TraceCaptureError(f"Jaeger returned an invalid span ID in trace {trace_id}", {"trace": trace})
        evidence = span_evidence(trace, span)
        if span_id in unique and span_evidence(trace, unique[span_id]) != evidence:
            raise TraceCaptureError(f"Jaeger returned conflicting payloads for span {trace_id}/{span_id}", {"trace": trace})
        if span_id in unique and duplicate_identities is not None:
            duplicate_identities.add((trace_id, span_id))
        unique[span_id] = preserve_warnings(unique.get(span_id, {}), span)
    return {**trace, "spans": list(unique.values())}


def merge_trace(traces: dict[str, dict], trace: dict, duplicate_identities: set | None = None) -> None:
    """Require immutable existing spans and append-only complete snapshots."""
    trace = normalize_trace(trace, duplicate_identities)
    trace_id = trace["traceID"]
    spans = {span["spanID"]: span for span in trace["spans"]}
    prior = traces.get(trace_id)
    if prior is not None:
        old = {span["spanID"]: span for span in prior["spans"]}
        diagnostic = {"prior": prior, "received": trace}
        for span_id in old.keys() & spans.keys():
            if span_evidence(prior, old[span_id]) != span_evidence(trace, spans[span_id]):
                raise TraceCaptureError(f"Jaeger changed payload for span {trace_id}/{span_id} between queries", diagnostic)
        if not old.keys() <= spans.keys():
            raise TraceCaptureError(f"Jaeger trace {trace_id} lost spans between queries; retention changed", diagnostic)
        trace["spans"] = [preserve_warnings(old.get(span["spanID"], {}), span) for span in trace["spans"]]
    traces[trace_id] = trace


def fetch_traces(service: str, limit: int = PAGE_LIMIT,
                 start_us: int | None = None, end_us: int | None = None,
                 duplicate_identities: set | None = None) -> list[dict]:
    end = end_us if end_us is not None else int(time.time() * 1_000_000)
    start = start_us if start_us is not None else end - LOOKBACK_HOURS * 3600 * 1_000_000
    if limit < 1 or end <= start:
        raise TraceCaptureError("Jaeger query requires a positive limit and time window")
    traces: dict[str, dict] = {}
    queries = 0
    for left in range(start, end, QUERY_WINDOW_MICROS):
        # One microsecond of overlap covers boundary timestamps even when a
        # backend compares a bound strictly. Duplicates are merged by trace ID.
        pending = deque([(left, min(end, left + QUERY_WINDOW_MICROS + 1))])
        while pending:
            lo, hi = pending.popleft()
            queries += 1
            if queries > MAX_QUERIES:
                raise TraceCaptureError(f"Jaeger query budget exhausted for {service}; capture incomplete")
            batch = _query(service, lo, hi, limit)
            try:
                for trace in batch:
                    merge_trace(traces, trace, duplicate_identities)
            except TraceCaptureError as exc:
                exc.diagnostic = {"query": {"service": service, "start": lo, "end": hi},
                                  "evidence": exc.diagnostic}
                raise
            if len(batch) < limit:
                continue
            if hi - lo <= 2:
                raise TraceCaptureError(f"Jaeger page saturated at one timestamp for {service}; capture incomplete")
            middle = (lo + hi) // 2
            pending.extendleft([(middle, hi), (lo, middle + 1)])
    return list(traces.values())


def open_query(url):
    # Retry the same read when no response arrived. A backend response, even an
    # error response, belongs to this capture and is checked by the caller.
    for attempt in range(3):
        try:
            return urllib.request.urlopen(url, timeout=30)
        except urllib.error.HTTPError:
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == 2:
                raise
            time.sleep(0.5 * (attempt + 1))


def _query(service: str, start: int, end: int, limit: int) -> list[dict]:
    query = {"service": service, "limit": str(limit), "start": str(start), "end": str(end)}
    try:
        with open_query(JAEGER + "?" + urllib.parse.urlencode(query)) as response:
            payload = json.load(response)
    except (OSError, ValueError) as exc:
        raise TraceCaptureError(f"Jaeger query failed for {service} [{start}, {end}]: {exc}", {"query": query}) from exc
    if not isinstance(payload, dict) or "data" not in payload:
        raise TraceCaptureError(f"Jaeger returned an invalid response for {service}")
    if payload.get("errors"):
        raise TraceCaptureError(f"Jaeger reported errors for {service}: {payload['errors']}", {"query": query, "response": payload})
    data = payload["data"]
    if data is None:
        return []
    if not isinstance(data, list) or any(not isinstance(trace, dict) for trace in data):
        raise TraceCaptureError(f"Jaeger returned invalid trace data for {service}")
    return data
