"""Exercise command construction without starting Docker or changing fixtures."""
import os
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[2]


class ComposeProfileTests(unittest.TestCase):
    def command(self, profile, replicas):
        return subprocess.check_output(
            ["bash", "-c", 'source src/scripts/common/compose.sh; compose() { printf "%s\\n" "$@"; }; compose_up_stack'],
            cwd=ROOT, text=True,
            env={**os.environ, "PROFILE": profile, "REPLICAS": str(replicas), "BUILD_IMAGES": "0"},
        ).splitlines()

    def test_ui_start_and_reset_include_domain_and_requested_fare_scale(self):
        for replicas in (1, 2):
            with self.subTest(replicas=replicas):
                args = self.command("uis", replicas)
                self.assertIn("full", args[:args.index("up")])
                self.assertIn("uis", args[:args.index("up")])
                self.assertIn(f"fare-service={replicas}", args)
                self.assertIn("--no-build", args)

    def test_small_slice_does_not_start_full_application(self):
        args = self.command("slice-s03", 1)
        self.assertNotIn("full", args)
        self.assertNotIn("--scale", args)


if __name__ == "__main__":
    unittest.main()


class DeploymentLifecycleTests(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.bin = Path(self.temporary.name)
        self.trace = self.bin / 'calls.jsonl'
        self.env = {**os.environ, 'PATH': str(self.bin) + os.pathsep + os.environ['PATH'],
                    'TRACE': str(self.trace), 'TOPOLOGY': 'v1', 'TOPOLOGY_VERSION': 'v1',
                    'ENV': 'compose', 'WIPE': '0', 'KIND_DELETE': '0', 'KIND_CLUSTER': ''}
        self.executable('docker', '''#!/usr/bin/env python3
import json, os, sys
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(['docker', *sys.argv[1:]])+'\\n')
''')
        self.executable('kubectl', '''#!/usr/bin/env python3
import json, os, sys, time
args=sys.argv[1:]
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(['kubectl', *args])+'\\n')
if 'configmap' in args and 'refmsbench-runtime' in args: print('v1')
if 'deployments' in args:
    print(json.dumps({'items':[{'metadata':{'name':name},'spec':{'replicas':count,'selector':{'matchLabels':{'app':name}}}}
                              for name,count in [('fare-service',2),('ride-service',1)]]}))
if 'exec' in args:
    if '-i' in args:
        data = sys.stdin.buffer.read().decode()
        if 'deploy/postgres-payment' in args:
            with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(['payment-sql', data])+'\\n')
    if os.environ.get('FAIL_POSTGRES')=='1' and 'deploy/postgres-identity' in args: sys.exit(17)
if 'port-forward' in args:
    print('Forwarding from 127.0.0.1:32123 -> 15672', flush=True)
    time.sleep(15)
''')
        self.executable('curl', '#!/bin/sh\nexit 0\n')
        # Only broker HTTP is substituted; checksums and Redis generation run normally.
        import sys
        self.env['PYTHON_REAL'] = sys.executable
        self.executable('python3', '''#!/bin/sh
if [ "$1" = "-m" ] && [ "$2" = "src.scripts.deploy.fixtures" ] && [ "$3" = "broker" ]; then
  printf '%s\n' '["broker-reset"]' >> "$TRACE"
else
  exec "$PYTHON_REAL" "$@"
fi
''')

    def executable(self, name, source):
        path = self.bin / name
        path.write_text(source)
        path.chmod(0o755)

    def invoke(self, script, *args, **env):
        import json
        result = subprocess.run(['bash', 'src/scripts/' + script, *args], cwd=ROOT,
                                env={**self.env, **env}, capture_output=True, text=True, timeout=20)
        calls = [json.loads(row) for row in self.trace.read_text().splitlines()] if self.trace.exists() else []
        return result, calls

    def test_selected_service_honors_profile_build_and_replica_options(self):
        result, calls = self.invoke('deploy/compose.sh', 'up', SVC='fare-service', UI='',
                                    PROFILE='uis', BUILD_IMAGES='0', REPLICAS='2')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(calls), 1)
        args = calls[0]
        self.assertEqual(args[args.index('--profile'):], [
            '--profile', 'infra', '--profile', 'uis', '--profile', 'full',
            'up', '-d', '--no-build', '--scale', 'fare-service=2', 'fare-service'])

    def test_selected_ui_honors_build_flag_for_both_steps(self):
        result, calls = self.invoke('deploy/compose.sh', 'up', UI='driver-ui', PROFILE='full', BUILD_IMAGES='0')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(calls), 2)
        self.assertTrue(all('--no-build' in row for row in calls))
        self.assertNotIn('--remove-orphans', calls[-1])
        self.assertEqual(calls[-1][-1], 'driver-ui')

    def test_compose_down_preserves_volumes_and_observability_down_preserves_network(self):
        result, calls = self.invoke('deploy/compose.sh', 'down')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('down', calls[0])
        self.assertNotIn('-v', calls[0])
        self.trace.unlink()
        result, calls = self.invoke('observability/stack.sh', 'down')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(any('stop' in row for row in calls))
        self.assertFalse(any('down' in row for row in calls))
        self.assertFalse(any('api-gateway' in row for row in calls))

    def test_invalid_topology_fails_before_docker_mutation(self):
        result, calls = self.invoke('deploy/compose.sh', TOPOLOGY='v3')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(calls, [])

    def test_invalid_backend_or_replica_count_fails_before_mutation(self):
        for env in ({'ENV': 'typo'}, {'REPLICAS': '3'}):
            with self.subTest(env=env):
                result, calls = self.invoke('deploy/compose.sh', **env)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(calls, [])

    def test_health_propagates_inventory_and_configuration_failures(self):
        self.executable('docker', '''#!/usr/bin/env python3
import json, os, sys
args=sys.argv[1:]
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(args)+'\\n')
if os.environ['FAIL_COMMAND'] in args: sys.exit(23)
if 'config' in args: print('api-gateway')
''')
        for command in ('ps', 'config'):
            with self.subTest(command=command):
                self.trace.unlink(missing_ok=True)
                result, calls = self.invoke('deploy/compose.sh', 'health', FAIL_COMMAND=command)
                self.assertEqual(result.returncode, 23, result.stderr)
                self.assertNotIn('health OK', result.stdout)
                self.assertFalse(any('exec' in row for row in calls))

    def test_health_requires_selected_services_and_reads_running_inventory_once(self):
        self.executable('docker', '''#!/usr/bin/env python3
import json, os, sys
args=sys.argv[1:]
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(args)+'\\n')
if 'config' in args: print('api-gateway')
if 'ps' in args and '--services' in args: print(os.environ.get('RUNNING', ''))
''')
        self.executable('python3', '''#!/bin/sh
if [ "$1" = "-m" ] && [ "$2" = "src.scripts.common.deployment" ]; then
  echo api-gateway:9080
else
  exec "$PYTHON_REAL" "$@"
fi
''')
        self.executable('curl', '''#!/usr/bin/env python3
import json, os, sys
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(['curl', *sys.argv[1:]])+'\\n')
''')
        for running in ('', 'api-gateway'):
            with self.subTest(running=running):
                self.trace.unlink(missing_ok=True)
                result, calls = self.invoke('deploy/compose.sh', 'health', RUNNING=running)
                self.assertEqual(result.returncode, 0 if running else 1, result.stderr)
                self.assertEqual(sum('ps' in row and '--services' in row for row in calls), 1)
                for row in calls:
                    if row[0] == 'curl':
                        self.assertIn('--max-time', row)

    def test_observability_preserves_reused_pid_and_ownership_file(self):
        state = self.bin/'obs-state'
        state.mkdir()
        pid_file = state/'grafana-pf.pid'
        child = subprocess.Popen(['/bin/sleep', '30'])
        self.addCleanup(child.wait)
        self.addCleanup(child.terminate)
        pid_file.write_text(str(child.pid))
        self.executable('ps', '#!/bin/sh\necho /bin/sleep 30\n')
        result, calls = self.invoke('observability/stack.sh', 'down', ENV='k8s', OBS_STATE_DIR=str(state))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('preserving process', result.stderr)
        self.assertIsNone(child.poll())
        self.assertTrue(pid_file.exists())
        self.assertEqual(calls, [])

    def test_observability_stops_only_matching_forwards(self):
        state = self.bin/'obs-state'
        state.mkdir()
        pid_file = state/'grafana-pf.pid'
        child = subprocess.Popen(['/bin/sleep', '30'])
        try:
            pid_file.write_text(str(child.pid))
            self.executable('ps', '#!/bin/sh\necho "/usr/bin/kubectl -n refmsbench port-forward svc/grafana 30030:3000"\n')
            result, calls = self.invoke('observability/stack.sh', 'down', ENV='k8s', OBS_STATE_DIR=str(state))
            self.assertEqual(result.returncode, 0, result.stderr)
            child.wait(timeout=5)
            self.assertFalse(pid_file.exists())
            self.assertTrue(any('delete' in row for row in calls))
        finally:
            if child.poll() is None:
                child.terminate()
                child.wait()

    def test_failed_first_outbox_claimant_is_not_hidden_by_successful_second(self):
        self.executable('docker', '''#!/usr/bin/env python3
import os, sys
from pathlib import Path
if '-i' not in sys.argv: sys.exit(0)
sql=sys.stdin.read()
if 'RETURNING message_id' in sql:
    try:
        fd=os.open(os.environ['TRACE'], os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.close(fd)
    except FileExistsError:
        sys.exit(0)
    sys.exit(23)
''')
        self.executable('sleep', '#!/bin/sh\nexit 0\n')
        result, calls = self.invoke('verify/integration.sh')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('outbox claimant failed', result.stderr)
        self.assertNotIn('integration OK', result.stdout)

    def test_kubernetes_reset_quiesces_before_writes_and_restores_replica_counts(self):
        result, calls = self.invoke('deploy/kubernetes.sh', 'reset')
        self.assertEqual(result.returncode, 0, result.stderr)
        scales = [row for row in calls if 'scale' in row]
        self.assertEqual([row[-1] for row in scales], ['--replicas=0', '--replicas=0', '--replicas=2', '--replicas=1'])
        first_write = next(i for i, row in enumerate(calls) if 'exec' in row)
        self.assertLess(calls.index(scales[1]), first_write)
        self.assertTrue(any('pods' in row for row in calls[:first_write]))
        self.assertIn(['broker-reset'], calls)
        self.assertLess(calls.index(['broker-reset']), calls.index(scales[2]))
        payment_sql, = [row[1] for row in calls if row[0] == 'payment-sql']
        self.assertIn('payment.outbox', payment_sql.split(';', 1)[0])

    def test_kubernetes_reset_failure_restores_replicas_and_retains_failure(self):
        result, calls = self.invoke('deploy/kubernetes.sh', 'reset', FAIL_POSTGRES='1')
        self.assertEqual(result.returncode, 17, result.stderr)
        self.assertEqual([row[-1] for row in calls if 'scale' in row][-2:], ['--replicas=2', '--replicas=1'])
        self.assertNotIn(['broker-reset'], calls)
        self.assertNotIn('reset OK', result.stdout)

    def bootstrap(self, action):
        return subprocess.run(['sh', 'src/deployment/observability/kibana/bootstrap.sh', action],
                              cwd=ROOT, env=self.env, capture_output=True, text=True, timeout=10)

    def test_kibana_bootstrap_preserves_current_mapping_and_imports_objects(self):
        import json
        self.executable('curl', '''#!/usr/bin/env python3
import json, os, sys
with open(os.environ['TRACE'], 'a') as output: output.write(json.dumps(sys.argv[1:])+'\\n')
if any(arg.endswith('/_mapping') for arg in sys.argv): print('{"subobjects":false}')
''')
        for action in ('template', 'import'):
            result = self.bootstrap(action)
            self.assertEqual(result.returncode, 0, result.stderr)
        calls = [json.loads(row) for row in self.trace.read_text().splitlines()]
        self.assertFalse(any('DELETE' in row for row in calls))
        self.assertTrue(any('POST' in row and any('/_import?' in arg for arg in row) for row in calls))

    def test_bootstrap_retries_are_bounded_and_unknown_actions_do_nothing(self):
        self.executable('curl', '#!/bin/sh\nprintf "attempt\\n" >> "$TRACE"\nexit 22\n')
        self.executable('sleep', '#!/bin/sh\nexit 0\n')
        for action in ('template', 'import'):
            result = self.bootstrap(action)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(len(self.trace.read_text().splitlines()), 40)
            self.trace.unlink()
        self.assertEqual(self.bootstrap('unknown').returncode, 2)
        self.assertFalse(self.trace.exists())

    def test_make_forwards_component_and_environment_options(self):
        import json
        self.executable('python3', '''#!/bin/sh
exec "$PYTHON_REAL" -c 'import json,os,sys; print(json.dumps({"args":sys.argv[1:],"env":{key:os.environ.get(key) for key in ["SVC","UI","TEST_BACKEND","PROFILE","TOPOLOGY"]}}))' "$@"
''')
        result = subprocess.run(['make', '--no-print-directory', 'test', 'SVC=promo-service',
                                 'TEST_BACKEND=auto', 'PROFILE=slice-s03', 'TOPOLOGY=v2'],
                                cwd=ROOT, env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        record = json.loads(result.stdout)
        self.assertEqual(record['args'], ['-m', 'src.scripts.dev.component', 'test'])
        self.assertEqual(record['env']['SVC'], 'promo-service')
        self.assertEqual(record['env']['TEST_BACKEND'], 'auto')
        self.assertEqual(record['env']['PROFILE'], 'slice-s03')
        self.assertEqual(record['env']['TOPOLOGY'], 'v2')
