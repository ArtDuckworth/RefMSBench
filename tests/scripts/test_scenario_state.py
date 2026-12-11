"""Exercise the real Bash ownership/finalization functions without Docker."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

HELPER = (Path(__file__).resolve().parents[2] / "src/scripts/common/ownership.sh").resolve()
HEADER = 'set -euo pipefail\nsource "$STATE_HELPER"\nLOCK_OWNED=0\ntrap \'scenario_finish "$?"\' EXIT\nworkload_claim_lock\n'


class ScenarioStateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = self.environment("checkout-a")

    def environment(self, checkout, project="test-project"):
        repo = self.root / checkout
        out = repo / "artifacts/run"
        out.mkdir(parents=True)
        return {**os.environ, "TMPDIR": str(self.root), "STATE_HELPER": str(HELPER),
                "COMPOSE_PROJECT_NAME": project, "REPO_ROOT": str(repo), "OUT": str(out),
                "RUN_ID": "test-run", "SCENARIO_ID": "S08", "SEED": "1008",
                "DOMAIN_START_AT": "2026-01-08T00:00:00Z", "PROFILE": "full",
                "SAMPLING_MODE": "baseline", "STARTED_AT": "2026-11-07T12:00:00Z",
                "TOPOLOGY_VERSION": "v1", "WORKLOAD_VERSION": "v1", "FIXTURE_VERSION": "fixtures-v1"}

    def run_script(self, body, env=None):
        return subprocess.run(["bash", "-c", HEADER + body], env=env or self.env,
                              capture_output=True, text=True, timeout=10)

    def context(self, env=None):
        out = Path((env or self.env)["OUT"])
        return dict(line.split("=", 1) for line in (out / "run.env").read_text().splitlines())

    def test_invalid_seed_or_path_run_id_is_rejected_before_scenario_setup(self):
        script = HELPER.parent.parent/'benchmark/scenario.sh'
        for env, message in [({'SEED': '1;false'}, 'SEED must'), ({'RUN_ID': 'x/../../outside'}, 'RUN_ID must')]:
            with self.subTest(env=env):
                result = subprocess.run(['bash', str(script)], text=True, capture_output=True, timeout=10,
                                        env={**self.env, 'ID': 'S04', 'VENV': '/must-not-create', **env})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertFalse(self.lock_path().exists())


    def lock_path(self, env=None):
        return Path(subprocess.check_output(["bash", "-c", 'source "$STATE_HELPER"; workload_lock_path'],
                                           env=env or self.env, text=True).strip())

    def test_success_preserves_run_context_and_releases_lock(self):
        result = self.run_script("exit 0\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        context = self.context()
        self.assertEqual(context["SCENARIO_OK"], "1")
        self.assertEqual(context["EXECUTION_EXIT_STATUS"], "0")
        self.assertEqual(context["CLEANUP_EXIT_STATUS"], "0")
        self.assertFalse(Path(context["SCENARIO_LOCK"]).exists())
        self.assertTrue(Path(self.env["REPO_ROOT"], "artifacts/last-run.env").is_file())

    def test_export_uses_executed_seed_and_settings_with_a_different_shell_environment(self):
        selected = dict(OFFER_MODE="simulated", OFFER_ACCEPT_RATE="0.8", OFFER_DECLINE_RATE="0.1",
                        OFFER_TIMEOUT_RATE="0.1", REPLICAS="2", LOCK_IMAGES="1",
                        OTEL_SEMCONV_STABILITY_OPT_IN="http,rpc,messaging")
        result = self.run_script("exit 0\n", {**self.env, **selected})
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = {"SCENARIO_SEED": "1008", **selected}
        readback = subprocess.run(["bash", "-c", 'set -eu; source "$STATE_HELPER"; '
                                   'scenario_read_context "$OUT/run.env"; for key in "$@"; do '
                                   'printf "%s=%s\\n" "$key" "${!key}"; done', "check", *expected],
                                  env={**self.env, **dict.fromkeys(expected, "stale")},
                                  text=True, capture_output=True, timeout=10)
        self.assertEqual(readback.returncode, 0, readback.stderr)
        self.assertEqual(dict(x.split("=", 1) for x in readback.stdout.splitlines()), expected)

    def test_export_defaults_match_compose_for_non_offer_scenarios(self):
        keys = ["OFFER_MODE", "OFFER_ACCEPT_RATE", "OFFER_DECLINE_RATE", "OFFER_TIMEOUT_RATE"]
        env = {k: v for k, v in self.env.items() if k not in keys}
        result = self.run_script("exit 0\n", {**env, "SCENARIO_ID": "S01", "SEED": "1001"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([self.context()[k] for k in keys], ["simulated", "1", "0", "0"])

    def test_unknown_lock_files_are_preserved_and_cannot_prevent_run_records(self):
        result = self.run_script('printf stale > "$RUN_LOCK/owner 2"\nexit 0\n')
        self.assertEqual(result.returncode, 1)
        context = self.context()
        self.assertEqual((context["SCENARIO_OK"], context["EXECUTION_EXIT_STATUS"], context["CLEANUP_EXIT_STATUS"]), ("0", "0", "1"))
        lock = Path(context["SCENARIO_LOCK"])
        self.assertEqual((lock / "owner 2").read_text(), "stale")
        self.assertTrue((lock / "owner").is_file())
        self.assertEqual(Path(self.env["OUT"], "exit-status.txt").read_text(), "1\n")
        self.assertEqual(Path(self.env["OUT"], "execution-exit-status.txt").read_text(), "0\n")

    def test_original_execution_error_is_not_replaced_by_cleanup_error(self):
        result = self.run_script('printf stale > "$RUN_LOCK/owner 2"\nexit 23\n')
        self.assertEqual(result.returncode, 23)
        context = self.context()
        self.assertEqual(context["EXECUTION_EXIT_STATUS"], "23")
        self.assertEqual(context["CLEANUP_EXIT_STATUS"], "1")
        self.assertEqual(Path(self.env["OUT"], "exit-status.txt").read_text(), "23\n")

    def test_changed_owner_is_not_removed(self):
        result = self.run_script('printf foreign > "$RUN_LOCK/owner"\nexit 0\n')
        self.assertEqual(result.returncode, 1)
        self.assertEqual((self.lock_path() / "owner").read_text(), "foreign")
        self.assertEqual(self.context()["SCENARIO_OK"], "0")

    def test_same_project_across_checkouts_has_one_host_local_lock(self):
        other = self.environment("checkout-b")
        different = self.environment("checkout-c", "other-project")
        self.assertEqual(self.lock_path(), self.lock_path(other))
        self.assertNotEqual(self.lock_path(), self.lock_path(different))
        self.assertEqual(self.lock_path().parent, self.root / "refmsbench-scenario-locks")
        first = subprocess.Popen(["bash", "-c", HEADER + 'printf "ready\\n"\nread -r signal\n'],
                                 env=self.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True)
        try:
            self.assertEqual(first.stdout.readline(), "ready\n")
            blocked = self.run_script("exit 0\n", other)
            self.assertEqual(blocked.returncode, 1)
            self.assertIn("another scenario owns", blocked.stderr)
            self.assertEqual(self.context(other)["CLEANUP_EXIT_STATUS"], "0")
            self.assertTrue(self.lock_path().exists())
            first.communicate("finish\n", timeout=5)
            self.assertEqual(first.returncode, 0)
            self.assertFalse(self.lock_path().exists())
        finally:
            if first.poll() is None:
                first.kill()
                first.communicate()

    def test_owner_record_includes_namespace_and_absolute_override_root(self):
        root = self.root / "mounted-locks"
        env = {**self.env, "REFMSBENCH_SCENARIO_LOCK_ROOT": str(root)}
        result = self.run_script('cp "$RUN_LOCK/owner" "$OUT/owner-copy"\nexit 0\n', env)
        self.assertEqual(result.returncode, 0, result.stderr)
        owner = Path(env["OUT"], "owner-copy").read_text().strip().split("\t")
        self.assertEqual(len(owner), 4)
        self.assertEqual(owner[1:3], ["test-run", env["REPO_ROOT"]])
        namespace = subprocess.check_output(["bash", "-c", 'source "$STATE_HELPER"; workload_process_namespace'], env=env, text=True).strip()
        self.assertEqual(owner[3], namespace)
        self.assertEqual(self.lock_path(env).parent, root)
        invalid = self.run_script("exit 0\n", {**self.env, "REFMSBENCH_SCENARIO_LOCK_ROOT": "relative"})
        self.assertNotEqual(invalid.returncode, 0)

    def test_metadata_is_published_before_lock_release(self):
        body = 'eval "$(declare -f workload_release_lock | sed \"1s/workload_release_lock/original_release/\")"\nworkload_release_lock() { if ! { test -f "$OUT/run.env" && test -f "$REPO_ROOT/artifacts/last-run.env"; }; then return 99; fi; original_release; }\nexit 0\n'
        result = self.run_script(body)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_interruption_retains_generator_timing_and_exit(self):
        result = self.run_script('scenario_start_generator\nexit 130\n')
        self.assertEqual(result.returncode, 130)
        context = self.context()
        self.assertEqual(context["K6_EXIT_STATUS"], "130")
        self.assertTrue(context["K6_ENDED_AT"])
        self.assertEqual(int(context["K6_ELAPSED_MS"]), int(context["K6_END_MS"]) - int(context["K6_START_MS"]))

    def test_pointer_write_failure_does_not_leave_a_valid_run_context(self):
        Path(self.env["REPO_ROOT"], "artifacts/last-run.env").symlink_to(self.root / "missing/target")
        result = self.run_script("exit 0\n")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(self.context()["SCENARIO_OK"], "0")
        self.assertEqual(self.context()["METADATA_EXIT_STATUS"], "1")
        self.assertEqual(Path(self.env["OUT"], "exit-status.txt").read_text(), "1\n")


if __name__ == "__main__":
    unittest.main()
