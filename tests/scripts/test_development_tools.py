import json
import os
from pathlib import Path
import subprocess
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

from src.scripts.common.deployment import ROOT, admin_endpoints, native_environment
from src.scripts.dev import component, doctor, images, sync
from src.scripts.deploy.fixtures import redis_payload, reporter_sql, verify


class ComponentTests(unittest.TestCase):
    def test_selection_and_contexts_remain_component_owned(self):
        for group, key in (("services", "SVC"), ("uis", "UI")):
            for name in component.components(group):
                path = component.select_component(name if key == "SVC" else "", name if key == "UI" else "")
                command = component.image_command(path, "test")
                self.assertEqual(command[-1], str(ROOT / "src" / group / name))
                self.assertIn("test", command)
        for service, ui in (("", ""), ("api-gateway", "user-ui"), ("../uis/user-ui", "")):
            with self.assertRaises(ValueError):
                component.select_component(service, ui)

    def test_ui_default_tests_use_docker_even_when_node_is_installed(self):
        path = component.select_component("", "user-ui")
        with patch.object(component.shutil, "which", return_value="installed"), patch.object(component.subprocess, "run") as run:
            component.execute(path, "test", "docker")
        self.assertEqual(run.call_args.args[0], component.image_command(path, "test"))

    def test_incomplete_go_toolchain_uses_the_self_contained_test_stage(self):
        path = component.select_component("matching-service", "")
        with patch.object(component.shutil, "which", side_effect=lambda tool: None if tool == "protoc" else tool), patch.object(component.subprocess, "run") as run:
            component.execute(path, "test", "auto")
        self.assertEqual(run.call_args.args[0][0], "docker")

    def test_native_environment_uses_published_store_ports_and_host_key_files(self):
        config = {"services": {
            "postgres-ride": {"ports": [{"target": 5432, "published": "5436"}]},
            "ride-service": {"environment": {"DATABASE_URL": "postgres://ride:ride@postgres-ride:5432/ride",
                "HTTP_PORT": "8086", "JWT_PRIVATE_KEY_FILE": "/run/secrets/key"},
                "ports": [{"target": 8086, "published": "18086"}],
                "volumes": [{"type": "bind", "source": "/host/key", "target": "/run/secrets/key"}]}}}
        env = native_environment(config, "ride-service", {"LOG_LEVEL": "debug"})
        self.assertEqual(env["DATABASE_URL"], "postgres://ride:ride@127.0.0.1:5436/ride")
        self.assertEqual(env["HTTP_PORT"], "18086")
        self.assertEqual(env["JWT_PRIVATE_KEY_FILE"], "/host/key")
        self.assertEqual(native_environment(config, "ride-service", {"HTTP_PORT": "8888"})["HTTP_PORT"], "8888")

    def test_admin_inventory_expands_replica_host_ports(self):
        config = {"services": {"fare-service": {"environment": {"ADMIN_PORT": "9085"},
                  "ports": [{"target": 9085, "published": "19085-19086"}]}}}
        self.assertEqual(list(admin_endpoints(config, ["fare-service"])), [("fare-service", 19085), ("fare-service", 19086)])


class ImageInventoryTests(unittest.TestCase):
    def test_array_object_and_json_lines_preserve_image_identity(self):
        rows = [{"ContainerName": "a", "Repository": "image", "Tag": "dev", "ID": "one"},
                {"Container": "b", "ImageID": "two"}]
        self.assertEqual(images.parse_image_rows(json.dumps(rows)), images.parse_image_rows("\n".join(map(json.dumps, rows))))
        self.assertEqual(images.parse_image_rows(json.dumps(rows[0]))[0]["id"], "one")
        for raw in ("", "[]", "{}", "broken", '[{"error":"Docker failed"}]'):
            with self.assertRaises(ValueError):
                images.parse_image_rows(raw)

    def test_failed_inventory_does_not_write_a_success_artifact(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp) / "images.json"
            with patch.object(images.subprocess, "check_output", side_effect=subprocess.CalledProcessError(1, "docker")):
                with self.assertRaises(subprocess.CalledProcessError):
                    images.snapshot(out, "full")
            self.assertFalse(out.exists())


class GeneratedInputTests(unittest.TestCase):
    def test_unknown_sync_mode_is_rejected_before_writing(self):
        result = subprocess.run(["python3", "-m", "src.scripts.dev.sync", "--chek"], cwd=ROOT, capture_output=True)
        self.assertEqual(result.returncode, 2)

    def test_templates_and_protocol_options_have_single_sources(self):
        self.assertEqual(sync.render_template("__SERVICE_NAME__", {"SERVICE_NAME": "owned"}), "owned")
        with self.assertRaises(ValueError):
            sync.render_template("__SERVICE_NAME__", {})
        actual = sync.render_proto('package refmsbench.fare.v1;\noption go_package = "old";\nmessage Fare {}\n', ['option csharp_namespace = "Fare";'])
        self.assertNotIn("go_package", actual)
        self.assertIn('package refmsbench.fare.v1;\noption csharp_namespace = "Fare";', actual)

    def test_location_reporters_exist_in_both_account_and_reservation_stores(self):
        for count in (1, 4, 12):
            identity = reporter_sql("identity", count)
            profiles = reporter_sql("driver", str(count))
            self.assertIn("d.user_id='drv_1001' AND d.role='driver'", identity)
            self.assertEqual(profiles.count("'available'"), count)
            for n in range(1, count + 1):
                key = f"'drv_reporter{n:04d}'"
                self.assertEqual(identity.count(key), 1)
                self.assertEqual(profiles.count(key), 1)
                self.assertEqual(identity.count(f"'reporter-{n:04d}@refmsbench.local'"), 1)

    def test_reporter_count_must_be_a_positive_integer(self):
        for raw in ["0", "-1", "1.5", "1;2", "1 a", ""]:
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                reporter_sql("identity", raw)
        with self.assertRaises(ValueError):
            reporter_sql("other", 4)

    def test_redis_seed_is_deterministic_and_uses_the_domain_clock(self):
        geography = json.loads((ROOT / "src/initial-state/geography-kyiv.json").read_text())
        payload = redis_payload(geography, "2026-01-01T00:00:00Z")
        self.assertEqual(payload.count(b"GEOADD"), 401)
        self.assertEqual(payload.count(b"ZADD"), 401)
        self.assertIn(b"1767225600000", payload)
        self.assertEqual(payload, redis_payload(geography, "2026-01-01T02:00:00+02:00"))
        with self.assertRaises(ValueError):
            redis_payload(geography, "2026-01-01T00:00:00")

    def test_fixture_corruption_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            shutil.copytree(ROOT / "src/initial-state", root, dirs_exist_ok=True)
            geography = root / "geography-kyiv.json"
            geography.write_text(geography.read_text() + "\n")
            with self.assertRaisesRegex(ValueError, "checksum mismatch: geography-kyiv"):
                verify(root)

    def test_unlisted_reset_input_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            shutil.copytree(ROOT / "src/initial-state", root, dirs_exist_ok=True)
            manifest = root / "checksums.sha256"
            manifest.write_text("".join(line for line in manifest.read_text().splitlines(keepends=True)
                                        if "postgres/payment.sql" not in line))
            with self.assertRaisesRegex(ValueError, "Missing checksum entries: postgres/payment.sql"):
                verify(root)


class CapacityTests(unittest.TestCase):
    def test_failed_inventory_and_unbounded_container_do_not_pass_precheck(self):
        info = {"NCPU": 4, "MemTotal": 8 * 1024**3}
        with patch.object(doctor.subprocess, "check_output", side_effect=subprocess.CalledProcessError(1, "docker")):
            with self.assertRaises(subprocess.CalledProcessError):
                doctor.running_capacity(info)
        rows = [{"Id": "running", "HostConfig": {"Memory": 0}}]
        with patch.object(doctor.subprocess, "check_output", side_effect=["running", json.dumps(rows)]):
            with self.assertRaisesRegex(ValueError, "no memory limit"):
                doctor.running_capacity(info)

    def test_capacity_reserves_generator_headroom(self):
        with self.assertRaisesRegex(ValueError, "headroom"):
            doctor.check_capacity({"services": {"service": {"mem_limit": 1024**3}}},
                                  {"NCPU": 4, "MemTotal": 1024**3})


class CommandCentreLauncherTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.repo = self.root/'repo'
        for file in ('ui/command-centre.sh', 'common/ownership.sh'):
            destination = self.repo/'src/scripts'/file
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT/'src/scripts'/file, destination)
        self.cc = self.repo/'tools/command-centre'
        for file in ('src/app.js', 'index.html', 'package.json', 'package-lock.json', 'vite.config.js',
                     'server/scenarios.mjs', 'Dockerfile', 'node_modules/.package-lock.json', 'dist/index.html'):
            path = self.cc/file
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        workloads = self.repo/'src/benchmark/workloads'
        workloads.mkdir(parents=True)
        (workloads/'workloads-v1.yaml').touch()
        for name in ('live-sizing.mjs', 'ride-model.mjs'):
            path = self.repo/'src/workloads/k6'/name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        for path in self.repo.rglob('*'):
            if path.is_file():
                os.utime(path, (100, 100))
        os.utime(self.cc/'dist/index.html', (200, 200))
        self.bin = self.root/'bin'
        self.bin.mkdir()
        # A closed PATH makes native and fallback cases independent of host Node.
        for name in ('dirname', 'mkdir', 'chmod', 'find', 'grep', 'seq', 'sleep'):
            (self.bin/name).symlink_to(shutil.which(name))
        self.trace = self.root/'calls.jsonl'
        self.env = {**os.environ, 'PATH': str(self.bin), 'TRACE': str(self.trace), 'OPEN': '0',
                    'REFMSBENCH_SCENARIO_LOCK_ROOT': str(self.root/'locks')}
        (self.bin/'python3').symlink_to(sys.executable)
        self.executable('docker', '''
import json, os, sys
args=sys.argv[1:]
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(args)+'\\n')
if args[0]=='ps': print(os.environ.get('EXISTING', ''))
if args[0]=='build': sys.exit(int(os.environ.get('BUILD_EXIT', '0')))
''')

    def executable(self, name, body):
        path = self.bin/name
        path.write_text('#!/usr/bin/env python3\n' + body)
        path.chmod(0o755)

    def launch(self, **env):
        result = subprocess.run(['/bin/bash', str(self.repo/'src/scripts/ui/command-centre.sh')],
                                env={**self.env, **env}, text=True, capture_output=True, timeout=10)
        calls = [json.loads(line) for line in self.trace.read_text().splitlines()] if self.trace.exists() else []
        return result, calls

    def test_existing_fallback_container_is_never_removed(self):
        result, calls = self.launch(EXISTING='another-operator')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('already exists', result.stderr)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], 'ps')

    def test_failed_fallback_build_never_starts_a_container(self):
        result, calls = self.launch(BUILD_EXIT='23')
        self.assertEqual(result.returncode, 23, result.stderr)
        self.assertEqual([row[0] for row in calls], ['ps', 'build'])

    def test_native_rebuild_observes_shared_inputs_and_preserves_custom_port(self):
        self.executable('node', '''
import json, os, sys
if sys.argv[1]=='-e': sys.exit(0)
else:
    with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(['server', os.environ['COMMAND_CENTRE_PORT']])+'\\n')
''')
        self.executable('npm', 'raise SystemExit("unexpected dependency install")\n')
        self.executable('npx', '''
import json, os, sys
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(sys.argv[1:])+'\\n')
''')
        result, calls = self.launch(COMMAND_CENTRE_PORT='4567')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls, [['server', '4567']])
        self.trace.unlink()
        os.utime(self.repo/'src/workloads/k6/live-sizing.mjs', (300, 300))
        result, calls = self.launch(COMMAND_CENTRE_PORT='4567')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls, [['vite', 'build'], ['server', '4567']])

    def test_invalid_port_fails_before_build_or_docker(self):
        for port in ('0', '65536', 'wrong'):
            result, calls = self.launch(COMMAND_CENTRE_PORT=port)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(calls, [])
