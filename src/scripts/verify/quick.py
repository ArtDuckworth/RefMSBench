#!/usr/bin/env python3
"""Single-owner, QUICK-only release verification. No reference data required."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
from src.scripts.capture.provenance import source_identity

ROOT = Path(__file__).resolve().parents[3]
from src.scripts.capture.manifest import capture_exit


@contextmanager
def owned_stack(start, stop):
    # Even a partially failed startup needs cleanup. Call only after exclusivity checks.
    try:
        start()
        yield
    finally:
        stop()


def command(args, log, env, timeout=1800):
    with log.open('w') as stream:
        process = subprocess.Popen(args, cwd=ROOT, env=env, stdout=stream,
                                   stderr=subprocess.STDOUT, start_new_session=True)
        try:
            return process.wait(timeout=timeout)
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()


def require_idle():
    ids = subprocess.check_output(['docker', 'ps', '-aq', '--filter',
                                  'label=com.docker.compose.project=refmsbench'], text=True, timeout=30).strip()
    if ids:
        raise RuntimeError('Existing benchmark containers: refusing to take ownership')
    networks = subprocess.check_output(['docker', 'network', 'ls', '--format', '{{.Name}}'], text=True, timeout=30).splitlines()
    names = subprocess.check_output(['docker', 'ps', '-a', '--format', '{{.Names}}'], text=True, timeout=30).splitlines()
    if 'refmsbench' in networks or any(n in names for n in ['refmsbench-k6', 'refmsbench-k6-live']):
        raise RuntimeError('Existing benchmark network/generator: refusing to take ownership')


def cleanup_stack(log, env):
    """Release an owned stack; verify containers, generators and network are gone."""
    result = {'cleanupComplete': False}
    errors = []
    try:
        generator = subprocess.check_output(
            ['docker', 'ps', '-aq', '--filter', 'name=^/refmsbench-k6$'], text=True, timeout=30).strip()
        if generator:
            subprocess.run(['docker', 'rm', '-f', generator], capture_output=True, timeout=30, check=True)
    except Exception as exc:
        errors.append(str(exc))
    try:
        result['cleanupExit'] = command(['make', 'down'], log, env, timeout=120)
        require_idle()
        result['cleanupComplete'] = result['cleanupExit'] == 0 and not errors
    except Exception as exc:
        errors.append(str(exc))
    if errors:
        result['cleanupError'] = '; '.join(errors)
    return result


def require_sources_unchanged(expected, root=ROOT):
    if source_identity(root) != expected:
        raise RuntimeError('Source changed after verification started; rebuild and rerun in a new OUT directory')


def wait_for_verification(args, cwd, env):
    # Keep the checkout alive while the child handles a catchable interruption.
    # Otherwise TemporaryDirectory could remove it before `make down` executes.
    child = subprocess.Popen(args, cwd=cwd, env=env, start_new_session=True)
    previous = {}
    def forward(signum, frame):
        if child.poll() is None:
            child.send_signal(signum)
    try:
        for signum in (signal.SIGINT, signal.SIGTERM):
            previous[signum] = signal.signal(signum, forward)
        return child.wait()
    finally:
        for signum, handler in previous.items():
            signal.signal(signum, handler)



def verify_revision(revision, output, scenarios):
    repo = ROOT
    commit = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', revision+'^{commit}'], text=True).strip()
    out = output.resolve()
    with tempfile.TemporaryDirectory(prefix='refmsbench-release-') as temporary:
        clone = Path(temporary)/'public'
        subprocess.run(['git', 'clone', '--no-hardlinks', str(repo), str(clone)], check=True)
        subprocess.run(['git', '-C', str(clone), 'checkout', '--detach', commit], check=True)
        env = {**os.environ, 'QUICK': '1', 'TEST_NO_CACHE': '1', 'PYTHONNOUSERSITE': '1',
               'VENV': str(Path(temporary)/'validator-env')}
        env.pop('PYTHONPATH', None)
        rc = wait_for_verification(['python3', '-m', 'src.scripts.verify.quick', '--out', str(out), '--scenarios', *scenarios], clone, env)
        if out.is_dir():
            (out/'release.json').write_text(json.dumps({'commit': commit, 'cleanClone': True, 'verificationExit': rc}, indent=2)+'\n')
        return rc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--revision', help='Verify this Git revision in a disposable clean clone')
    parser.add_argument('--cleanup-only', action='store_true', help='CI fallback; requires this run\'s ownership marker')
    parser.add_argument('--scenarios', nargs='+', choices=['S04', 'S07', 'S08'], default=['S04', 'S07', 'S08'])
    args = parser.parse_args()
    if str(args.out) == '.' or os.environ.get('QUICK') not in (None, '', '1'):
        parser.error('provide a new OUT directory; QUICK must be 1')
    if args.revision:
        if args.cleanup_only:
            parser.error('--revision cannot be combined with --cleanup-only')
        return verify_revision(args.revision, args.out, args.scenarios)
    out = args.out.resolve()
    lock = Path(tempfile.gettempdir()) / 'refmsbench-verify.lock'
    if args.cleanup_only:
        owner = lock/'owner'
        if not owner.is_file() or owner.read_text() != str(out):
            print('No stack ownership for this output; nothing to clean')
            return 0
        env = {**os.environ, 'WIPE': '0', 'TOPOLOGY': 'v1', 'COMPOSE_PROJECT_NAME': 'refmsbench'}
        cleanup = cleanup_stack(out/'fallback-shutdown.log', env)
        if cleanup['cleanupComplete']:
            owner.unlink()
            lock.rmdir()
        print(json.dumps(cleanup), flush=True)
        return 0 if cleanup['cleanupComplete'] else 1
    out.mkdir(parents=True, exist_ok=False)
    lock.mkdir()  # Host-wide serialization, independent of checkout path.
    env = {**os.environ, 'QUICK': '1', 'TOPOLOGY': 'v1', 'TOPOLOGY_VERSION': 'v1',
           'WORKLOAD_VERSION': 'v1', 'FIXTURE_VERSION': 'fixtures-v1', 'PROFILE': 'full',
           'COMPOSE_PROJECT_NAME': 'refmsbench', 'TEST_BACKEND': 'docker', 'WIPE': '0',
           'BUILD_IMAGES': '1', 'LOCK_IMAGES': '1', 'REPLICAS': '1', 'SEMCONV': 'legacy'}
    for key in ['SCENARIO_ID', 'SCENARIO_SEED', 'RUN_ID', 'DOMAIN_START_AT',
                'OFFER_ACCEPT_RATE', 'OFFER_DECLINE_RATE', 'OFFER_TIMEOUT_RATE', 'SVC', 'UI',
                'SKIP_CAPACITY_CHECK', 'OTEL_SEMCONV_STABILITY_OPT_IN']:
        env.pop(key, None)
    result = {'executionMode': 'quick', 'status': 'failed', 'admission': 'pending', 'runs': [], 'lockPath': str(lock)}
    def run(args, name, accepted=(0,)):
        rc = command(args, out / name, env)
        if rc not in accepted:
            raise RuntimeError(f'{name}: exit {rc}')
        return rc
    def stop():
        # Signals are deferred during bounded cleanup; original failure remains visible.
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        current_run = env.get('RUN_ID')
        if current_run:
            source = ROOT/'artifacts'/('k6-'+current_run)
            if source.is_dir():
                try:
                    shutil.copytree(source, out/current_run/'operator', dirs_exist_ok=True)
                except Exception as exc:
                    result['operatorRetentionError'] = str(exc)
        try:
            command(['make', 'logs'], out/'service-diagnostics.log', env, timeout=30)
        except Exception as exc:
            result['diagnosticsError'] = str(exc)
        result.update(cleanup_stack(out/'shutdown.log', env))
    def interrupted(signum, frame):
        raise KeyboardInterrupt(f'interrupted by signal {signum}')
    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGTERM, interrupted)
    try:
        require_idle()
        run(['make', 'doctor', 'CHECK_PORTS=1'], 'doctor.log')
        run(['make', 'validate'], 'validate.log')
        run(['make', 'validate-schemas'], 'validate-schemas.log')
        verified_sources = source_identity(ROOT)
        run(['make', 'test-all'], 'test-all.log')
        run(['make', 'test-telemetry'], 'test-telemetry.log')
        run(['make', 'test-workloads'], 'test-workloads.log')
        run(['make', 'test-capture'], 'test-capture.log')
        (lock/'owner').write_text(str(out))
        with owned_stack(lambda: run(['make', 'up'], 'build-up.log'), stop):
            run(['make', 'health'], 'health.log')
            run(['make', 'smoke'], 'smoke.log')
            # Exercise real store/broker guarantees before a scenario resets the
            # fixtures. Coverage alone cannot prove exclusive claims or dedup.
            run(['make', 'integration'], 'integration.log')
            require_sources_unchanged(verified_sources)
            for scenario in args.scenarios:
                require_sources_unchanged(verified_sources)
                seed = '100' + scenario[-1]
                run_id = f'release-{scenario.lower()}-{time.time_ns()}'
                env.update(RUN_ID=run_id, BUILD_IMAGES='0')
                workload_code = command(['make', 'scenario', 'ID='+scenario, 'SEED='+seed], out/(scenario+'-workload.log'), env)
                run_dir = out / run_id
                source = ROOT / 'artifacts' / ('k6-'+run_id)
                if source.exists():
                    shutil.copytree(source, run_dir / 'operator')
                record = {'runId': run_id, 'scenarioId': scenario, 'seed': int(seed), 'workloadExit': workload_code}
                result['runs'].append(record)
                if not (run_dir/'operator/provenance.json').is_file():
                    raise RuntimeError(f'{scenario}: workload failed before provenance capture (exit {workload_code})')
                env['LAST_RUN'] = str(run_dir / 'operator/run.env')
                time.sleep(10)  # Allow exporters to drain before freezing telemetry.
                for profile in ['hybrid', 'static', 'dynamic']:
                    bundle = run_dir / profile
                    env.update(OUT=str(bundle), INPUT_PROFILE=profile)
                    rc = command(['bash', 'src/scripts/capture/export.sh'], out/(scenario+'-'+profile+'.log'), env)
                    record[profile+'ExportExit'] = rc
                    if workload_code == 0:
                        capture_exit(rc, json.loads((bundle/'manifest.json').read_text()))
                if workload_code:
                    raise RuntimeError(f'{scenario}: workload exit {workload_code}; failed-run evidence retained')
            require_sources_unchanged(verified_sources)
            result['status'] = 'captured'
    except (Exception, KeyboardInterrupt) as exc:
        result['error'] = str(exc)
    finally:
        if result.get('cleanupComplete') is False:
            result['status'] = 'failed'
        (out/'verification.json').write_text(json.dumps(result, indent=2)+'\n')
        if result.get('cleanupComplete', True):
            (lock/'owner').unlink(missing_ok=True)
            lock.rmdir()
    print(json.dumps(result), flush=True)
    return 0 if result['status'] == 'captured' else 1


if __name__ == '__main__':
    raise SystemExit(main())
