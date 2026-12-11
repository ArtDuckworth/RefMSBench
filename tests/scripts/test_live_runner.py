"""Exercise live startup and failure cleanup with fake Docker and HTTP commands."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class LiveRunnerTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        scripts = self.root / "repo/src/scripts"
        for file in ("benchmark/live.sh", "common/compose.sh", "common/runtime.sh", "common/ownership.sh"):
            destination = scripts / file
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / "src/scripts" / file, destination)
        self.script = scripts / "benchmark/live.sh"
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.trace = self.root / "calls.jsonl"
        self.executable("docker", '''#!/usr/bin/env python3
import json, os, sys
args=sys.argv[1:]
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(['docker', *args])+'\\n')
if args[0]=='run':
    with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(['seed', os.environ.get('LIVE_SEED'), os.environ.get('SCENARIO_SEED')])+'\\n')
if args[0]=='ps':
    if 'name=^/refmsbench-k6-live$' in args:
        print(os.environ.get('STOP_PRESENT', ''))
        sys.exit(int(os.environ.get('PS_EXIT', '0')))
    print('notification')
elif args[0]=='stop': sys.exit(int(os.environ.get('STOP_EXIT', '0')))
elif args[0]=='inspect':
    if any('.State.Running' in arg for arg in args):
        print('true' if args[-1]==os.environ.get('CONFLICT') else 'false')
    elif 'notification' in args:
        print('OFFER_ACCEPT_RATE=1\\nOFFER_DECLINE_RATE=0\\nOFFER_TIMEOUT_RATE=0')
    else: sys.exit(1)
elif args[0]=='run': sys.exit(int(os.environ.get('GENERATOR_EXIT', '0')))
''')
        self.executable("curl", '''#!/usr/bin/env python3
import json, os, sys
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(['curl', *sys.argv[1:]])+'\\n')
sys.exit(int(os.environ.get('READINESS_EXIT', '0')))
''')
        self.executable("sleep", "#!/bin/sh\nexit 0\n")
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("OFFER_", "LIVE_", "TOPOLOGY", "COMPOSE_", "REFMSBENCH_"))}
        self.env = {**env, "PATH": str(self.bin) + os.pathsep + os.environ["PATH"],
                    "TRACE": str(self.trace), "RUN_ID": "live-regression", "LIVE_READY_ATTEMPTS": "2",
                    "REFMSBENCH_SCENARIO_LOCK_ROOT": str(self.root / "locks")}
        self.lock = self.root / "locks" / (hashlib.sha256(b"refmsbench").hexdigest()[:24] + ".lock")

    def executable(self, name, source):
        path = self.bin / name
        path.write_text(source)
        path.chmod(0o755)

    def run_live(self, action='run', **env):
        result = subprocess.run(["bash", str(self.script), action], env={**self.env, **env},
                                capture_output=True, text=True, timeout=15)
        calls = [json.loads(line) for line in self.trace.read_text().splitlines()] if self.trace.exists() else []
        return result, calls

    def test_stop_is_idempotent_without_a_generator(self):
        result, calls = self.run_live('stop')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1], 'ps')

    def test_stop_uses_the_observed_id_and_preserves_errors_without_force_removal(self):
        for query_exit, stop_exit, expected in [('0', '0', 0), ('17', '0', 17), ('0', '23', 23)]:
            with self.subTest(query_exit=query_exit, stop_exit=stop_exit):
                self.trace.unlink(missing_ok=True)
                result, calls = self.run_live('stop', STOP_PRESENT='owned-id', PS_EXIT=query_exit, STOP_EXIT=stop_exit)
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertFalse(any(row[1] == 'rm' for row in calls))
                if query_exit == '0':
                    self.assertIn(['docker', 'stop', '-t', '45', 'owned-id'], calls)
                else:
                    self.assertEqual(len(calls), 1)

    def test_invalid_run_id_fails_before_lock_or_docker(self):
        result, calls = self.run_live(RUN_ID='../outside')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(calls, [])
        self.assertFalse(self.lock.exists())

    def test_foreign_lock_prevents_every_docker_mutation(self):
        self.lock.mkdir(parents=True)
        (self.lock / "owner").write_text("another owner")
        result, calls = self.run_live()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(calls, [])
        self.assertEqual((self.lock / "owner").read_text(), "another owner")

    def test_running_scored_generator_is_preserved_even_without_a_lock(self):
        result, calls = self.run_live(CONFLICT="refmsbench-k6")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(row[1] in ("run", "stop", "rm", "compose") for row in calls))
        self.assertFalse(self.lock.exists())

    def test_readiness_failure_prevents_generator_launch_and_releases_lock(self):
        result, calls = self.run_live(READINESS_EXIT="1")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertEqual(sum(row[0] == "curl" for row in calls), 2)
        self.assertFalse(any(row[:2] == ["docker", "run"] for row in calls))
        self.assertFalse(self.lock.exists())

    def test_generator_failure_is_retained_and_ownership_is_released(self):
        result, calls = self.run_live(GENERATOR_EXIT="23")
        self.assertEqual(result.returncode, 23, result.stderr)
        self.assertTrue(any(row[:2] == ["docker", "run"] for row in calls))
        self.assertFalse(self.lock.exists())

    def test_seed_reaches_the_live_model_and_recorded_context(self):
        result, calls = self.run_live(SEED="ukrainian-names")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(["seed", "ukrainian-names", "ukrainian-names"], calls)
        launch = next(row for row in calls if row[:2] == ["docker", "run"])
        self.assertIn("LIVE_SEED", launch)
