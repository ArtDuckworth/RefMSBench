import io
import json
import unittest
from unittest.mock import patch

from src.scripts.common.deployment import domain_services
from src.scripts.observability import telemetry


class TelemetryProofTests(unittest.TestCase):
    service = "promo-service"
    metric = "refmsbench_http_server_requests_total"

    def test_counter_catalog_covers_every_domain_service(self):
        self.assertEqual(set(telemetry.COMMON), set(domain_services("v2")))

    def test_value_and_service_label_must_match_on_one_sample(self):
        for labels in ('service="ride-service"', 'other_service="promo-service"',
                       r'note="embedded service=\"promo-service\""'):
            with self.subTest(labels=labels):
                body = f'{self.metric}{{service="promo-service"}} 0 123\n{self.metric}{{{labels}}} 2'
                with self.assertRaisesRegex(ValueError, self.metric):
                    telemetry.check_metrics(body, self.service)
        telemetry.check_metrics(f'{self.metric}{{route="a}}b",service="promo-service"}} 1 123', self.service)

    def test_export_failures_fail_the_proof(self):
        with self.assertRaisesRegex(ValueError, "OTLP export failures"):
            telemetry.check_metrics("refmsbench_otlp_export_failures_total{reason=\"queue\"} 2", self.service)

    def test_large_jaeger_response_requires_an_attributed_span(self):
        process = {"serviceName": self.service, "tags": [{"key": "refmsbench.run.id", "value": "some-run"}]}
        trace = {"processes": {"p1": process}, "spans": [{"processID": "p1", "operationName": "x" * 180000}]}
        payload = json.dumps({"data": [trace]}).encode()
        with patch.object(telemetry, "urlopen", return_value=io.BytesIO(payload)):
            data = telemetry.jaeger_data("localhost", "traces", service=self.service)
        self.assertTrue(telemetry.has_span(data, self.service, "some-run"))
        self.assertFalse(telemetry.has_span(data, self.service, "other-run"))
        self.assertFalse(telemetry.has_span([{**trace, "spans": []}], self.service, "some-run"))

    def test_correlated_log_requires_explicit_service_run_and_valid_ids(self):
        record = {"service.name": self.service, "operation": "quote", "run_id": "run",
                  "correlation_id": "request", "trace_id": "a" * 32, "span_id": "2" * 16}
        self.assertTrue(telemetry.correlated(record, self.service, "run"))
        for key, value in (("service.name", ""), ("run_id", "other"), ("trace_id", None), ("span_id", "0" * 16)):
            self.assertFalse(telemetry.correlated({**record, key: value}, self.service, "run"))
