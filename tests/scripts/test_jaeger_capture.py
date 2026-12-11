"""Regression contracts for bounded, complete baseline trace capture."""
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from src.scripts.capture import traces as export_traces
from src.scripts.capture import jaeger as jaeger_traces
from src.scripts.capture import provenance as run_provenance
from src.scripts.capture.jaeger import TraceCaptureError

RUN = "capture-test"


def trace(number, at=0, spans=None):
    return {"traceID": f"{number:032x}",
            "spans": spans or [{"spanID": f"{number:016x}", "startTime": at, "processID": "p1"}],
            "processes": {"p1": {"serviceName": "api-gateway", "tags": [
                {"key": "refmsbench.run.id", "value": RUN}]}}}


class QueryTests(unittest.TestCase):
    @patch.object(jaeger_traces.time, "sleep")
    def test_transient_connect_failure_retries_the_identical_window(self, sleep):
        responses = [URLError("network unreachable"), io.BytesIO(b'{"data":[]}')]
        with patch.object(jaeger_traces.urllib.request, "urlopen", side_effect=responses) as read:
            self.assertEqual(jaeger_traces._query("api-gateway", 100, 200, 10), [])
            self.assertEqual(read.call_count, 2)
            self.assertEqual(read.call_args_list[0], read.call_args_list[1])
        sleep.assert_called_once()

    def test_backend_and_decode_errors_are_not_empty_pages(self):
        errors = [URLError("connection refused"), TimeoutError("timed out"),
                  HTTPError("http://jaeger", 503, "backend unavailable", {}, None)]
        for error in errors:
            with self.subTest(error=error), patch("src.scripts.capture.jaeger.urllib.request.urlopen", side_effect=error):
                with self.assertRaisesRegex(TraceCaptureError, str(error)):
                    jaeger_traces._query("api-gateway", 10, 20, 2)
        for payload in (b"broken JSON", b'{}', b'{"data":{},"errors":null}',
                        b'{"data":[],"errors":[{"msg":"storage failed"}]}'):
            with self.subTest(payload=payload), patch("src.scripts.capture.jaeger.urllib.request.urlopen", return_value=io.BytesIO(payload)):
                with self.assertRaises(TraceCaptureError):
                    jaeger_traces._query("api-gateway", 10, 20, 2)

    def test_successful_empty_response_is_empty(self):
        for data in (None, []):
            with patch("src.scripts.capture.jaeger.urllib.request.urlopen", return_value=io.BytesIO(json.dumps({"data": data, "errors": None}).encode())):
                self.assertEqual(jaeger_traces._query("api-gateway", 10, 20, 2), [])


class PaginationTests(unittest.TestCase):
    def test_initial_queries_are_bounded_and_boundaries_are_not_lost(self):
        values = [trace(n, n) for n in (1, 9, 10, 11, 20, 29)]
        calls = []
        def query(service, start, end, limit):
            calls.append((start, end))
            # Strict bounds exercise the one-microsecond overlap.
            return sorted((t for t in values if start < t["spans"][0]["startTime"] < end),
                          key=lambda t: t["spans"][0]["startTime"], reverse=True)[:limit]
        with patch.object(jaeger_traces, "QUERY_WINDOW_MICROS", 10), patch.object(jaeger_traces, "_query", side_effect=query):
            result = jaeger_traces.fetch_traces("api-gateway", limit=3, start_us=0, end_us=30)
        self.assertEqual({t["traceID"] for t in result}, {t["traceID"] for t in values})
        self.assertTrue(all(end - start <= 11 for start, end in calls))
        self.assertGreater(len(calls), 3)  # A full initial page was subdivided.

    def test_old_child_timestamp_does_not_advance_past_unseen_requests(self):
        values = [trace(n, n * 1000) for n in range(1, 8)]
        # Search uses the gateway timestamp; another service's old span must not
        # be treated as a pagination cursor for this service.
        values[-1]["spans"].append({"spanID": "ffffffffffffffff", "startTime": -100, "processID": "p2"})
        values[-1]["processes"]["p2"] = {**values[-1]["processes"]["p1"], "serviceName": "other-service"}
        def query(service, start, end, limit):
            return [t for t in reversed(values) if start <= t["spans"][0]["startTime"] <= end][:limit]
        with patch.object(jaeger_traces, "_query", side_effect=query):
            result = jaeger_traces.fetch_traces("api-gateway", limit=2, start_us=0, end_us=10000)
        self.assertEqual(len(result), len(values))

    def test_same_timestamp_saturation_fails_instead_of_skipping_traces(self):
        with patch.object(jaeger_traces, "_query", return_value=[trace(1), trace(2)]):
            with self.assertRaisesRegex(TraceCaptureError, "saturated"):
                jaeger_traces.fetch_traces("api-gateway", limit=2, start_us=0, end_us=10)

    def test_budget_exhaustion_is_not_partial_success(self):
        with patch.object(jaeger_traces, "MAX_QUERIES", 1), patch.object(jaeger_traces, "_query", return_value=[trace(1), trace(2)]):
            with self.assertRaisesRegex(TraceCaptureError, "budget exhausted"):
                jaeger_traces.fetch_traces("api-gateway", limit=2, start_us=0, end_us=10)

    def test_error_after_a_successful_window_discards_partial_result(self):
        with patch.object(jaeger_traces, "QUERY_WINDOW_MICROS", 10), patch.object(jaeger_traces, "_query", side_effect=[[trace(1)], TraceCaptureError("HTTP 503")]):
            with self.assertRaisesRegex(TraceCaptureError, "HTTP 503"):
                jaeger_traces.fetch_traces("api-gateway", start_us=0, end_us=20)

    def test_later_complete_trace_snapshot_replaces_earlier_one(self):
        first = trace(1)
        second = trace(1, spans=first["spans"] + [{"spanID": "0000000000000002", "startTime": 2, "processID": "p1"}])
        result = {}
        for item in (first, second, second):
            jaeger_traces.merge_trace(result, item)
        self.assertEqual(len(result[first["traceID"]]["spans"]), 2)

    def test_later_strict_subset_of_spans_is_retention_loss(self):
        first = trace(1)
        complete = trace(1, spans=first["spans"] + [{"spanID": "0000000000000002", "processID": "p1"}])
        result = {}
        jaeger_traces.merge_trace(result, complete)
        with self.assertRaisesRegex(TraceCaptureError, "lost spans"):
            jaeger_traces.merge_trace(result, first)

    def test_reintroduced_partial_trace_after_eviction_fails(self):
        result = {}
        jaeger_traces.merge_trace(result, trace(1))
        with self.assertRaisesRegex(TraceCaptureError, "lost spans"):
            jaeger_traces.merge_trace(result, trace(1, spans=[{"spanID": "0000000000000002", "processID": "p1"}]))

    def test_identical_delivery_replays_are_normalized(self):
        value = trace(1)
        value["spans"].append(dict(value["spans"][0]))
        duplicates = set()
        self.assertEqual(len(jaeger_traces.normalize_trace(value, duplicates)["spans"]), 1)
        jaeger_traces.normalize_trace(value, duplicates)
        self.assertEqual(duplicates, {(value["traceID"], value["spans"][0]["spanID"])})

    def test_equivalent_process_aliases_are_not_payload_conflicts(self):
        value = trace(1)
        value["processes"]["other"] = dict(value["processes"]["p1"])
        value["spans"].append(dict(value["spans"][0], processID="other"))
        self.assertEqual(len(jaeger_traces.normalize_trace(value)["spans"]), 1)
        collected = {}
        jaeger_traces.merge_trace(collected, trace(1))
        value["spans"] = [value["spans"][1]]
        jaeger_traces.merge_trace(collected, value)
        self.assertEqual(len(collected), 1)

    def test_derived_warnings_are_preserved_but_not_identity_conflicts(self):
        value = trace(1)
        value["spans"].append({**value["spans"][0], "warnings": ["duplicate span ID"]})
        normalized = jaeger_traces.normalize_trace(value)
        self.assertEqual(normalized["spans"][0]["warnings"], ["duplicate span ID"])
        collected = {}
        jaeger_traces.merge_trace(collected, normalized)
        jaeger_traces.merge_trace(collected, trace(1))
        self.assertEqual(collected[value["traceID"]]["spans"][0]["warnings"], ["duplicate span ID"])

    def test_duplicate_id_conflicting_span_fields_are_rejected_with_raw_evidence(self):
        for field, changed in (("startTime", 5), ("operationName", "different"),
                               ("tags", [{"key": "result", "value": "error"}])):
            with self.subTest(field=field):
                value = trace(1)
                value["spans"].append({**value["spans"][0], field: changed})
                with self.assertRaisesRegex(TraceCaptureError, "conflicting payloads") as caught:
                    jaeger_traces.normalize_trace(value)
                self.assertEqual(caught.exception.diagnostic["trace"], value)

    def test_duplicate_id_conflicting_process_payload_is_rejected(self):
        value = trace(1)
        value["processes"]["other"] = {**value["processes"]["p1"], "serviceName": "other-service"}
        value["spans"].append(dict(value["spans"][0], processID="other"))
        with self.assertRaisesRegex(TraceCaptureError, "conflicting payloads"):
            jaeger_traces.normalize_trace(value)

    def test_same_ids_with_changed_payload_across_queries_are_rejected(self):
        collected = {}
        jaeger_traces.merge_trace(collected, trace(1))
        with self.assertRaisesRegex(TraceCaptureError, "changed payload") as caught:
            jaeger_traces.merge_trace(collected, trace(1, at=5))
        self.assertIn("prior", caught.exception.diagnostic)
        self.assertIn("received", caught.exception.diagnostic)

    def test_untagged_process_cannot_hide_in_an_attributed_trace(self):
        value = trace(1)
        value["processes"]["p2"] = {"serviceName": "ride-service"}
        self.assertEqual(jaeger_traces.scope_to_run([value], RUN), ([], 1))


    def test_duplicate_or_conflicting_process_run_tags_are_rejected(self):
        for owner in (RUN, "other"):
            with self.subTest(owner=owner):
                value = trace(1)
                value["processes"]["p1"]["tags"].append({"key": "refmsbench.run.id", "value": owner})
                self.assertEqual(jaeger_traces.scope_to_run([value], RUN), ([], 1))


class CoverageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.logs = self.root / "logs.ndjson"
        self.summary = self.root / "summary.json"
        self.out = self.root / "traces.json"
        self.values = [trace(1), trace(2)]
        self.rows = [{"service.name": "api-gateway", "run_id": RUN,
                      "operation": "/auth/login", "trace_id": t["traceID"],
                      "span_id": t["spans"][0]["spanID"]} for t in self.values]
        self.summary.write_text(json.dumps({"metrics": {"http_reqs": {"count": 2}}}))
        self.write_logs(self.rows)

    def write_logs(self, rows):
        self.logs.write_text("".join(json.dumps(row) + "\n" for row in rows))

    def capture(self, sampling="baseline"):
        export_traces.capture(self.out, self.logs, self.summary, RUN, "v1",
                              "2026-11-07T11:00:00Z", "2026-11-07T11:16:00Z", sampling)

    def test_complete_ingress_span_coverage_passes(self):
        with patch("src.scripts.capture.traces.fetch_traces", return_value=self.values):
            self.capture()
        self.assertEqual(len(json.loads(self.out.read_text())["traces"]), 2)

    def test_late_identity_span_does_not_substitute_for_earlier_setup_request(self):
        # Same service/operation remains present, but the initial request vanished.
        with patch("src.scripts.capture.traces.fetch_traces", return_value=self.values[1:]):
            with self.assertRaisesRegex(TraceCaptureError, "missing 1 of 2"):
                self.capture()
        self.assertFalse(self.out.exists())

    def test_log_loss_duplicate_or_extra_traffic_cannot_hide_missing_ingress(self):
        for rows in (self.rows[:1], self.rows + [self.rows[0]], self.rows + [dict(self.rows[0], span_id="0000000000000003")]):
            with self.subTest(rows=rows):
                self.write_logs(rows)
                with self.assertRaises(TraceCaptureError):
                    export_traces.gateway_requests(self.logs, self.summary, RUN)

    def test_other_run_and_startup_logs_are_not_requests(self):
        self.write_logs(self.rows + [dict(self.rows[0], run_id="other"),
                                    {"service.name": "api-gateway", "run_id": RUN, "operation": "startup"}])
        self.assertEqual(len(export_traces.gateway_requests(self.logs, self.summary, RUN)), 2)

    def test_malformed_ids_and_missing_generator_count_fail(self):
        self.write_logs([dict(self.rows[0], span_id="broken"), self.rows[1]])
        with self.assertRaisesRegex(TraceCaptureError, "invalid trace/span"):
            export_traces.gateway_requests(self.logs, self.summary, RUN)
        self.summary.write_text('{}')
        with self.assertRaisesRegex(TraceCaptureError, "http_reqs"):
            export_traces.gateway_requests(self.logs, self.summary, RUN)

    def test_backend_failure_leaves_no_success_payload(self):
        with patch("src.scripts.capture.traces.fetch_traces", side_effect=TraceCaptureError("connection refused")):
            with self.assertRaisesRegex(TraceCaptureError, "connection refused"):
                self.capture()
        self.assertFalse(self.out.exists())

    def test_conflict_diagnostic_is_operator_only_and_no_success_file_is_written(self):
        operator = self.root / "operator"
        argv = ["src.scripts.capture.traces.py", "--out", str(self.out), "--logs", str(self.logs),
                "--summary", str(self.summary), "--run-id", RUN, "--topology", "v1",
                "--started-at", "start", "--ended-at", "end", "--sampling", "baseline",
                "--diagnostic-dir", str(operator), "--provenance", str(operator / "provenance.json")]
        raw = {"trace": self.values[0]}
        with patch("sys.argv", argv), patch("src.scripts.capture.traces.verify_jaeger_config"), patch("src.scripts.capture.traces.capture", side_effect=TraceCaptureError("conflicting payload", raw)):
            with self.assertRaises(SystemExit) as caught:
                export_traces.main()
        self.assertEqual(caught.exception.code, 1)
        self.assertFalse(self.out.exists())
        diagnostic = json.loads(next(operator.glob("trace-capture-failure-*.json")).read_text())
        self.assertEqual(diagnostic["detail"], raw)
        self.assertEqual(diagnostic["runId"], RUN)

    def test_invalid_run_window_is_not_replaced_with_a_lookback(self):
        with self.assertRaisesRegex(TraceCaptureError, "Unusable run window"):
            export_traces.capture(self.out, self.logs, self.summary, RUN, "v1", "", "", "baseline")
        self.assertIsNone(jaeger_traces.run_window("2026-11-07T11:16:00Z", "2026-11-07T11:00:00Z"))

    def test_nonbaseline_mode_does_not_claim_full_ingress_coverage(self):
        with patch("src.scripts.capture.traces.fetch_traces", return_value=self.values[1:]), patch("builtins.print") as printed:
            self.capture("experimental")
        self.assertTrue(any("not applicable" in str(call) for call in printed.call_args_list))


class BackendIdentityTests(unittest.TestCase):
    def test_capture_rejects_missing_or_overridden_zero_skew_configuration(self):
        valid = {"Env": ["QUERY_MAX_CLOCK_SKEW_ADJUSTMENT=0s"], "Entrypoint": ["/all-in-one"], "Cmd": []}
        export_traces.require_zero_skew(valid)
        for command in (["--query.max-clock-skew-adjustment", "1s"],
                        ["--query.max-clock-skew-adjustment=1s"],
                        ["--query.max-clock-skew-adjustment"],
                        ["sh", "-c", "jaeger --query.max-clock-skew-adjustment=1s"]):
            with self.subTest(command=command), self.assertRaises(TraceCaptureError):
                export_traces.require_zero_skew({**valid, "Cmd": command})
        for environment in ([], ["QUERY_MAX_CLOCK_SKEW_ADJUSTMENT=1s"]):
            with self.subTest(environment=environment), self.assertRaises(TraceCaptureError):
                export_traces.require_zero_skew({**valid, "Env": environment})
        export_traces.require_zero_skew({**valid, "Cmd": ["--query.max-clock-skew-adjustment=0s"]})

    def test_postcapture_provenance_rejects_backend_restart_replacement_or_exit(self):
        original = {"sourceHash": "source", "loadGeneratorImage": "k6", "containers": {
            "jaeger": {"id": "original", "startedAt": "before", "restartCount": 0}}}
        changes = [{}, {"jaeger": {"id": "replacement", "startedAt": "after", "restartCount": 0}},
                   {"jaeger": {"id": "original", "startedAt": "after", "restartCount": 1}}]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "provenance.json"
            path.write_text(json.dumps(original))
            for containers in changes:
                with self.subTest(containers=containers), patch("src.scripts.capture.provenance.capture", return_value={**original, "containers": containers}), patch("sys.argv", ["src.scripts.capture.provenance.py", "verify", str(path)]):
                    with self.assertRaisesRegex(SystemExit, "containers"):
                        run_provenance.main()


if __name__ == "__main__":
    unittest.main()
