"""Duration regressions: declared schedules cannot admit suspended/truncated runs."""
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from src.scripts.benchmark.duration import duration_ms, duration_validation, public_duration_receipt, schedule_budget

START = 1_794_055_784_000


def context(elapsed=966_000, *, quick=False):
    def iso(ms):
        return datetime.fromtimestamp(ms / 1000, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    return {'RUN_ID': 'run-duration-test', 'SCENARIO_ID': 'S08', 'SEED': '1008',
            'QUICK': '1' if quick else '0', 'BENCHMARK_VERSION': 'sha256:example',
            'K6_START_MS': str(START), 'K6_END_MS': str(START + elapsed),
            'K6_ELAPSED_MS': str(elapsed), 'K6_STARTED_AT': iso(START),
            'K6_ENDED_AT': iso(START + elapsed), 'K6_EXIT_STATUS': '0',
            # Fixture preparation deliberately took an hour. It is outside k6.
            'STARTED_AT': iso(START - 3_600_000)}


def effective(duration=964_000, *, quick=False):
    start, warmup, scored = ('5s', '5s', '10s') if quick else ('30s', '30s', '15m')
    def scenario(at, length, grace):
        return {'executor': 'constant-arrival-rate', 'startTime': at,
                'duration': length, 'gracefulStop': grace}
    return {'runId': 'run-duration-test', 'scenarioId': 'S08', 'seed': '1008',
            'executionMode': 'quick' if quick else 'full', 'testRunDurationMs': duration,
            'options': {'setupTimeout': '3m', 'teardownTimeout': None, 'scenarios': {
                'warmup_mix': scenario('0s', warmup, '60s'),
                'scored_mix': scenario(start, scored, '1m'),
                'scored_location': scenario(start, scored, '1s')}}}


class RunDurationTests(unittest.TestCase):
    def test_full_schedule_uses_overlapping_executors_and_ignores_fixture_setup(self):
        result = duration_validation(effective(), context())
        self.assertEqual(result['status'], 'passed', result)
        budget = result['budget']
        self.assertEqual(budget['minimumTestDurationMs'], 960_000)
        self.assertEqual(budget['maximumTestDurationMs'], 1_230_000)
        self.assertEqual(budget['maximumGeneratorElapsedMs'], 1_350_000)

    def test_quick_has_its_own_short_schedule_and_drain(self):
        result = duration_validation(effective(22_000, quick=True), context(24_000, quick=True))
        self.assertEqual(result['status'], 'passed', result)
        self.assertEqual(result['budget']['minimumTestDurationMs'], 20_000)
        self.assertEqual(result['budget']['maximumTestDurationMs'], 315_000)

    def test_recorded_host_pause_is_rejected_even_with_successful_k6_exit(self):
        result = duration_validation(effective(1_552_469), context(1_556_000))
        self.assertEqual(result['status'], 'failed')
        self.assertTrue(any('k6 duration exceeds' in r for r in result['reasons']))
        self.assertTrue(any('host generator duration exceeds' in r for r in result['reasons']))

    def test_host_pause_is_rejected_when_vm_clock_does_not_advance(self):
        result = duration_validation(effective(), context(1_556_000))
        self.assertEqual(result['status'], 'failed')
        self.assertTrue(any('host generator duration exceeds' in r for r in result['reasons']))

    def test_truncated_run_does_not_pass_a_maximum_only_check(self):
        result = duration_validation(effective(955_000), context(958_000))
        self.assertEqual(result['status'], 'failed')
        self.assertIn('shorter than the scenario schedule', result['reasons'][0])

    def test_missing_nonfinite_and_inconsistent_evidence_fail_closed(self):
        variants = []
        for value in (None, 0, -1, True, float('nan'), float('inf'), '960000'):
            item = effective(); item['testRunDurationMs'] = value
            variants.append((item, context()))
        for field, value in (('K6_START_MS', ''), ('K6_ELAPSED_MS', '123'),
                             ('K6_END_MS', str(START - 1)), ('K6_EXIT_STATUS', '99'),
                             ('K6_STARTED_AT', '2026-01-01T00:00:00Z'),
                             ('K6_ENDED_AT', '2026-11-07T12:00:00')):
            last = context(); last[field] = value
            variants.append((effective(), last))
        for evidence, last in variants:
            with self.subTest(evidence=evidence['testRunDurationMs'], last=last):
                self.assertEqual(duration_validation(evidence, last)['status'], 'failed')

    def test_foreign_run_or_mode_and_old_summary_only_options_are_rejected(self):
        for key, value in (('runId', 'other'), ('scenarioId', 'S01'), ('seed', '1108'),
                           ('executionMode', 'quick'), ('options', {'summaryTimeUnit': ''})):
            item = effective(); item[key] = value
            with self.subTest(key=key):
                self.assertEqual(duration_validation(item, context())['status'], 'failed')

    def test_host_clock_cannot_claim_less_time_than_k6(self):
        result = duration_validation(effective(), context(960_000))
        self.assertEqual(result['status'], 'failed')
        self.assertTrue(any('shorter than k6' in r for r in result['reasons']))

    def test_static_validity_metadata_withholds_observed_generator_performance(self):
        result = duration_validation(effective(), context())
        for profile in ('dynamic', 'hybrid'):
            self.assertEqual(public_duration_receipt(result, profile), result)
        static = public_duration_receipt(result, 'static')
        self.assertEqual(static['status'], 'passed')
        self.assertEqual(static['budget'], result['budget'])
        self.assertNotIn('observed', static)
        self.assertIn('observed', result)  # Operator evidence remains complete.

    def test_default_timeout_limits_and_duration_units(self):
        options = effective()['options']; options['setupTimeout'] = None
        self.assertEqual(schedule_budget(options, False)['maximumTestDurationMs'], 1_110_000)
        self.assertEqual(duration_ms('1m0.25s500ms'), 60_750)
        for value in ('-1s', 'Infinitys', '1e3s', '1 s', 30, None):
            with self.subTest(value=value), self.assertRaises(ValueError):
                duration_ms(value)

    def test_unsupported_missing_or_disabled_schedules_are_rejected(self):
        for value in (None, [], {}, {1: {}}, {'scored': {'executor': 'shared-iterations'}},
                      {'scored': {'executor': 'constant-arrival-rate', 'duration': '10s'}}):
            item = effective(); item['options']['scenarios'] = value
            with self.subTest(scenarios=value):
                self.assertEqual(duration_validation(item, context())['status'], 'failed')
        for key in ('paused', 'noSetup', 'noTeardown'):
            item = effective(); item['options'][key] = True
            self.assertEqual(duration_validation(item, context())['status'], 'failed')

    def test_cli_receipt_and_manifest_both_reject_long_run_including_static_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); config = root / 'configuration'; config.mkdir()
            evidence = config / 'effective-workload.json'
            evidence.write_text(json.dumps(effective(1_552_469)))
            last = context(1_556_000)
            last.update({'SCENARIO_OK': '1', 'DOMAIN_START_AT': '2026-01-08T00:00:00Z'})
            env_path = root / 'run.env'
            env_path.write_text(''.join(f'{k}={v}\n' for k, v in last.items()))
            receipt = root / 'operator-timing.json'
            result = subprocess.run(['python3', '-m', 'src.scripts.benchmark.duration',
                '--effective-workload', str(evidence), '--last-run', str(env_path),
                '--out', str(receipt)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(receipt.read_text())['status'], 'failed')
            result = subprocess.run(['python3', '-m', 'src.scripts.capture.manifest',
                '--bundle', str(root), '--last-run', str(env_path), '--input-profile', 'static'],
                capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            manifest = json.loads((root / 'manifest.json').read_text())
            self.assertTrue(any('k6 duration exceeds' in r for r in manifest['invalidReasons']))
            self.assertTrue(any(a['path'] == 'configuration/run-timing.json' for a in manifest['artifacts']))
            self.assertNotIn('observed', json.loads((config / 'run-timing.json').read_text()))
            self.assertNotIn('testRunDurationMs', json.loads(evidence.read_text()))


if __name__ == '__main__':
    unittest.main()
