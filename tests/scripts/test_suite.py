import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import yaml

from src.scripts.benchmark import suite


class SuiteTests(unittest.TestCase):
    def test_standalone_catalogs_publish_the_same_scenarios_with_release_metadata(self):
        directory = suite.ROOT / "src/benchmark/workloads"
        catalogs = []
        for version in ("v1", "v2"):
            catalog = yaml.safe_load((directory / f"workloads-{version}.yaml").read_text())
            self.assertEqual((catalog["version"], catalog["topologyVersion"], catalog["fixtureVersion"]),
                             (version, version, f"fixtures-{version}"))
            catalogs.append(catalog["scenarios"])
        self.assertEqual(*catalogs)

    def test_selection_uses_published_seeds_and_requested_order(self):
        workload = {"scenarios": [{"id": "S01", "seeds": [17, 23]}, {"id": "S08", "seeds": [71, 83]}]}
        self.assertEqual(suite.select_runs(workload, None, "primary"), [("S01", 17), ("S08", 71)])
        self.assertEqual(suite.select_runs(workload, ["S08", "S01"], "published"), [("S08", 71), ("S08", 83), ("S01", 17), ("S01", 23)])
        for ids in (["S09"], ["S08", "S08"], [""]):
            with self.assertRaises(ValueError):
                suite.select_runs(workload, ids, "primary")

    def test_export_failure_stops_before_the_next_reset_even_with_pending_manifest(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp)
            bundle = out / "suite-s08-1008-42/hybrid"
            bundle.mkdir(parents=True)
            (bundle / "manifest.json").write_text(json.dumps({"invalidReasons": ["architectural oracle has not passed"]}))
            with patch.object(suite.time, "time_ns", return_value=42), patch.object(suite, "source_identity", return_value={}), patch.object(suite.subprocess, "run", side_effect=[subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 1)]) as run:
                with self.assertRaisesRegex(RuntimeError, "exit 1"):
                    suite.run_suite([("S08", 1008), ("S08", 1108)], out, {})
            self.assertEqual(run.call_count, 2)
            self.assertEqual(json.loads((out / "suite.json").read_text())["capturedRuns"], [])

    def test_settings_follow_published_clock_and_offer_rates(self):
        workload = {"scenarios": [{"id": "S05", "domainStartAt": "2027-02-03T00:00:00Z",
                    "offerSimulation": {"accept": 0.6, "decline": 0.25, "timeout": 0.15}}]}
        self.assertEqual(suite.scenario_settings(workload, "S05"),
                         ["slice-match", "s05.js", "2027-02-03T00:00:00Z", "0.6", "0.25", "0.15"])
        with self.assertRaises(ValueError):
            suite.scenario_settings(workload, "S09")
