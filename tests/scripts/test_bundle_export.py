"""Run-scoped export, literal metadata and immutable bundle outputs."""

from importlib import import_module
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from src.scripts.capture.logs import parse
from src.scripts.capture.provenance import container_identity
from src.scripts.capture.jaeger import micros, run_window, scope_to_run, trace_run_ids
from src.scripts.capture.manifest import artifacts_for, sha256, telemetry_problems

RUN = "run-S08-1008-1786991335"
OTHER = "run-S05-1305-1786995685"


class ManifestTelemetryTests(unittest.TestCase):
    def test_empty_or_wrong_run_trace_exports_invalidate_the_manifest(self):
        for payload in ({"runId": RUN, "traces": []}, {"runId": OTHER, "traces": []}, []):
            with self.subTest(payload=payload), tempfile.TemporaryDirectory() as directory:
                bundle = Path(directory)
                (bundle / "telemetry").mkdir()
                (bundle / "telemetry/traces.json").write_text(json.dumps(payload))
                self.assertTrue(telemetry_problems(bundle, "dynamic", RUN))

    def test_static_bundle_needs_no_runtime_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(telemetry_problems(Path(directory), "static", RUN), [])


class ManifestSchemaTests(unittest.TestCase):
    def test_service_schemas_are_checksummed_and_withheld_from_dynamic_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory)
            schemas = bundle / "schemas/fare-service"
            schemas.mkdir(parents=True)
            (schemas / "openapi.yaml").write_text("openapi: 3.0.3\n")
            (schemas / "fare.proto").write_text('syntax = "proto3";\n')
            for profile in ("static", "hybrid"):
                with self.subTest(profile=profile):
                    items = artifacts_for(bundle, profile)
                    self.assertEqual(len(items), 2)
                    self.assertEqual({item["kind"] for item in items}, {"contracts"})
                    self.assertEqual({item["mediaType"] for item in items},
                                     {"application/yaml", "application/x-protobuf"})
                    for item in items:
                        self.assertEqual(item["sha256"], sha256(bundle / item["path"]))
                        self.assertTrue(item["path"].startswith("schemas/fare-service/"))
            self.assertEqual(artifacts_for(bundle, "dynamic"), [])


class BundleOutputTests(unittest.TestCase):
    def test_provenance_retains_actual_workload_parameters_but_hashes_private_values(self):
        row = {"Id": "a", "Image": "b", "State": {"StartedAt": "t"}, "RestartCount": 0,
               "HostConfig": {"Memory": 1024},
               "Config": {"Env": ["SCENARIO_SEED=1005", "OFFER_DECLINE_RATE=0.3",
                                   "OTEL_SEMCONV_STABILITY_OPT_IN=", "DB_PASSWORD=private=value"]}}
        first = container_identity(row)
        self.assertEqual(first["runEnvironment"], {"SCENARIO_SEED": "1005", "OFFER_DECLINE_RATE": "0.3",
                                                    "OTEL_SEMCONV_STABILITY_OPT_IN": ""})
        self.assertNotIn("private", json.dumps(first))
        row["Config"]["Env"][-1] = "DB_PASSWORD=different"
        self.assertNotEqual(first["environmentHash"], container_identity(row)["environmentHash"])

    def test_export_refuses_to_delete_an_existing_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "previous-bundle"
            output.mkdir()
            sentinel = output / "evidence.txt"
            sentinel.write_text("preserve prior evidence\n")
            last = root / "last-run.env"
            last.write_text(f"RUN_ID={RUN}\nSCENARIO_ID=S08\nDOMAIN_START_AT=2026-01-08T00:00:00Z\nSAMPLING_MODE=baseline\n")
            script = (Path(__file__).resolve().parents[2] / "src/scripts/capture/export.sh")
            result = subprocess.run(
                ["bash", str(script)], capture_output=True, text=True,
                env={**os.environ, "OUT": str(output), "LAST_RUN": str(last),
                     "INPUT_PROFILE": "static", "SEMCONV": "legacy"},
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("refusing to overwrite", result.stderr)
            self.assertEqual(sentinel.read_text(), "preserve prior evidence\n")

    def test_run_context_is_literal_allowlisted_data_including_paths_with_spaces(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            canary = root/'must-not-exist'
            last = root/'run with spaces.env'
            value = f'$(touch "{canary}") `touch "{canary}"` = literal'
            last.write_text(f'RUN_ID={RUN}\nSCENARIO_ID=S04\nDOMAIN_START_AT={value}\n'
                            f'SAMPLING_MODE=baseline\nSCENARIO_LOCK={root}/lock with spaces\n'
                            'OUT=overridden\nPATH=overridden\n')
            helper = Path(__file__).resolve().parents[2]/'src/scripts/common/ownership.sh'
            result = subprocess.run(['bash', '-c',
                                     'set -eu; source "$1"; scenario_read_context "$2"; printf "%s\\n" "$DOMAIN_START_AT" "$OUT" "$PATH"',
                                     'test', str(helper), str(last)], text=True, capture_output=True,
                                    env={**os.environ, 'OUT': 'preserved'})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.splitlines(), [value, 'preserved', os.environ['PATH']])
            self.assertFalse(canary.exists())

    def test_invalid_or_inherited_metadata_fails_before_creating_output(self):
        script = Path(__file__).resolve().parents[2]/'src/scripts/capture/export.sh'
        for context in ('', 'RUN_ID=../../escape\n', f'RUN_ID={RUN}\nSCENARIO_ID=S99\n'):
            with self.subTest(context=context), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                last = root/'run.env'
                last.write_text(context)
                out = root/'bundle'
                result = subprocess.run(['bash', str(script)], text=True, capture_output=True,
                                        env={**os.environ, 'OUT': str(out), 'LAST_RUN': str(last),
                                             'RUN_ID': RUN, 'SCENARIO_ID': 'S04', 'DOMAIN_START_AT': 'inherited',
                                             'SAMPLING_MODE': 'baseline'})
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(out.exists())


def trace(*owners: str) -> dict:
    """A Jaeger-shaped trace whose processes belong to the given runs."""
    return {
        "traceID": "abc",
        "processes": {
            f"p{index}": {
                "serviceName": "api-gateway",
                "tags": [{"key": "refmsbench.run.id", "value": owner}],
            }
            for index, owner in enumerate(owners)
        },
    }


class BundleValidationTests(unittest.TestCase):
    validator = import_module("src.benchmark.run-bundle.validate_run_bundle")

    def test_every_trace_file_belongs_to_a_valid_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            artifacts = []
            for filename, owner in (("first.json", RUN), ("second.json", OTHER)):
                sample = {**trace(owner), "spans": [{"processID": "p0"}]}
                (root / filename).write_text(json.dumps({"runId": RUN, "traces": [sample]}))
                artifacts.append({"path": filename, "kind": "traces"})
            for order in (artifacts, list(reversed(artifacts))):
                manifest = {"runId": RUN, "artifacts": order, "runStatus": "valid"}
                self.assertEqual(self.validator.evidence_errors(root, manifest),
                                 ["second.json: traces artifact contains other runs"])
                self.assertEqual(self.validator.evidence_errors(root, {**manifest, "runStatus": "invalid"}), [])
            (root / "second.json").write_bytes((root / "first.json").read_bytes())
            self.assertEqual(self.validator.evidence_errors(root, manifest), [])

    def test_workload_requires_one_matching_scenario_and_integer_seeds(self):
        manifest = {"workloadVersion": "v1", "topologyVersion": "v1", "fixtureVersion": "fixtures-v1",
                    "scenarioId": "S01", "seed": 1001, "domainStartAt": "2026-01-01T00:00:00Z"}
        row = {"id": "S01", "seeds": [1001], "domainStartAt": manifest["domainStartAt"]}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "workloads-v1.yaml"
            for rows, accepted in (([row], True), ([row, row], False), ([], False),
                                   ([None], False), ([{**row, "seeds": [1001.0]}], False)):
                with self.subTest(rows=rows):
                    path.write_text(json.dumps({"version": "v1", "topologyVersion": "v1",
                                                "fixtureVersion": "fixtures-v1", "scenarios": rows}))
                    errors = self.validator.workload_errors(path, manifest)
                    self.assertEqual(errors == [], accepted)

    def test_manifest_rejects_an_impossible_date(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "manifest.json").write_text(json.dumps({"startedAt": "2026-02-30T12:00:00Z"}))
            self.assertTrue(any("$.startedAt" in e for e in self.validator.validate_bundle(root)))


class ScopeToRunTests(unittest.TestCase):
    def test_keeps_only_the_declared_run(self):
        traces = [trace(RUN), trace(OTHER), trace(RUN, RUN)]
        kept, dropped = scope_to_run(traces, RUN)
        self.assertEqual(len(kept), 2)
        self.assertEqual(dropped, 1)

    def test_drops_a_trace_that_spans_two_runs(self):
        kept, dropped = scope_to_run([trace(RUN, OTHER)], RUN)
        self.assertEqual(kept, [])
        self.assertEqual(dropped, 1)

    def test_drops_a_trace_with_no_run_attribute(self):
        untagged = {"traceID": "abc", "processes": {"p0": {"serviceName": "api-gateway"}}}
        kept, dropped = scope_to_run([untagged], RUN)
        self.assertEqual(kept, [])
        self.assertEqual(dropped, 1)

    def test_run_ids_reads_the_resource_attribute(self):
        self.assertEqual(trace_run_ids(trace(RUN, OTHER)), {RUN, OTHER})


class RunWindowTests(unittest.TestCase):
    def test_window_brackets_the_run(self):
        start, end = run_window("2026-08-17T18:00:00Z", "2026-08-17T18:16:00Z")
        self.assertEqual(start, micros("2026-08-17T18:00:00Z") - 60 * 1_000_000)
        self.assertEqual(end, micros("2026-08-17T18:16:00Z") + 300 * 1_000_000)

    def test_unusable_timestamps_yield_no_window(self):
        self.assertIsNone(run_window("", ""))
        self.assertIsNone(run_window("2026-08-17 18:00:00", "2026-08-17T18:16:00Z"))


class BundleLogTests(unittest.TestCase):
    services = {"api-gateway", "ride-service"}

    def test_infrastructure_containers_are_dropped(self):
        line = 'mongo-1  | {"t":{"$date":"2026-08-17T18:47:19Z"},"msg":"WiredTiger message"}'
        self.assertIsNone(parse(line, self.services))

    def test_structured_service_json_is_unwrapped(self):
        line = (
            'api-gateway-1  | 2026-08-17T18:47:22.255Z '
            '{"level":"info","message":"healthz","trace_id":"b890","run_id":"' + RUN + '"}'
        )
        record = parse(line, self.services, RUN)
        self.assertEqual(record["trace_id"], "b890")
        self.assertEqual(record["service.name"], "api-gateway")

    def test_unstructured_service_line_is_kept(self):
        line = "ride-service-1  | 2026-08-17T18:47:19.265Z warn: retrying outbox claim"
        record = parse(line, self.services)
        self.assertEqual(record["service.name"], "ride-service")
        self.assertEqual(record["message"], "warn: retrying outbox claim")
        self.assertEqual(record["timestamp"], "2026-08-17T18:47:19.265Z")

    def test_records_naming_another_run_are_dropped(self):
        line = 'api-gateway-1  | {"message":"healthz","run_id":"' + OTHER + '"}'
        self.assertIsNone(parse(line, self.services, RUN))

    def test_records_without_a_run_are_kept(self):
        line = 'api-gateway-1  | {"message":"listening on 8080"}'
        self.assertEqual(parse(line, self.services, RUN)["message"], "listening on 8080")


if __name__ == "__main__":
    unittest.main()
