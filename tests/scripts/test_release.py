import os
import tempfile
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock, patch
from src.scripts.verify.quick import cleanup_stack, owned_stack, capture_exit, require_idle, require_sources_unchanged
from src.scripts.capture.provenance import capture, source_identity
from src.scripts.verify import quick


class ReleaseTests(unittest.TestCase):
    def test_empty_quick_from_make_uses_short_schedule(self):
        with patch.dict(os.environ, QUICK=''), \
                patch('sys.argv', ['quick', '--out', 'capture', '--revision', 'HEAD']), \
                patch.object(quick, 'verify_revision', return_value=0) as verify:
            self.assertEqual(quick.main(), 0)
            verify.assert_called_once_with('HEAD', Path('capture'), ['S04', 'S07', 'S08'])

    def test_cleanup_checks_all_resources_and_still_shuts_down_after_generator_error(self):
        for resources, removal_error, expected in [
            (['', '', 'bridge\n', ''], None, True),
            (['generator', '', 'bridge\n', ''], subprocess.CalledProcessError(1, 'docker rm'), False),
            (['', 'leftover-container'], None, False),
            (['', '', 'refmsbench\n', ''], None, False),
            (['', '', 'bridge\n', 'refmsbench-k6\n'], None, False),
        ]:
            with self.subTest(resources=resources), \
                    patch('src.scripts.verify.quick.subprocess.check_output', side_effect=resources), \
                    patch('src.scripts.verify.quick.subprocess.run', side_effect=removal_error), \
                    patch('src.scripts.verify.quick.command', return_value=0) as down:
                result = cleanup_stack(Path('shutdown.log'), {})
                self.assertEqual(result['cleanupComplete'], expected)
                down.assert_called_once()

    def test_failed_shutdown_is_not_success_even_when_inventory_is_empty(self):
        with patch('src.scripts.verify.quick.subprocess.check_output', side_effect=['', '', '', '']), \
                patch('src.scripts.verify.quick.command', return_value=2):
            self.assertFalse(cleanup_stack(Path('shutdown.log'), {})['cleanupComplete'])

    def test_build_source_drift_is_rejected_before_capture(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            service = root / 'src' / 'service'
            service.mkdir(parents=True)
            source = service / 'main.js'
            source.write_text('tested implementation')
            snapshot = source_identity(root)
            require_sources_unchanged(snapshot, root)
            source.write_text('changed during image build')
            with self.assertRaisesRegex(RuntimeError, 'rebuild and rerun'):
                require_sources_unchanged(snapshot, root)

    def test_partial_start_and_work_failure_both_cleanup(self):
        for during_start in [True, False]:
            stop = Mock()
            start = Mock(side_effect=RuntimeError('start') if during_start else None)
            with self.assertRaises(RuntimeError):
                with owned_stack(start, stop):
                    raise RuntimeError('work')
            stop.assert_called_once()

    def test_interrupt_cleans_up(self):
        stop = Mock()
        with self.assertRaises(KeyboardInterrupt):
            with owned_stack(Mock(), stop):
                raise KeyboardInterrupt()
        stop.assert_called_once()

    def test_existing_stack_is_rejected_before_ownership(self):
        with patch('src.scripts.verify.quick.subprocess.check_output', return_value='existing-id'):
            with self.assertRaisesRegex(RuntimeError, 'refusing'):
                require_idle()

    def test_pending_admission_does_not_hide_other_export_failures(self):
        capture_exit(3, {'invalidReasons': ['architectural oracle has not passed']})
        for code, reasons in [(1, ['architectural oracle has not passed']), (3, ['missing traces']), (0, [])]:
            with self.assertRaises(RuntimeError):
                capture_exit(code, {'invalidReasons': reasons})

    def test_unusable_custom_venv_preserves_unrelated_files(self):
        with tempfile.TemporaryDirectory() as temp:
            sentinel = Path(temp)/'keep'; sentinel.write_text('important')
            script = (Path(__file__).resolve().parents[2] / 'src/scripts/common/python.sh')
            result = subprocess.run(['bash', '-c', 'source "$1"; ensure_venv', 'test', str(script)],
                                    env={'PATH': '/usr/bin:/bin', 'VENV': temp}, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(sentinel.read_text(), 'important')

    def test_empty_deployment_is_rejected(self):
        with patch('src.scripts.capture.provenance.subprocess.check_output', return_value=''):
            with self.assertRaisesRegex(RuntimeError, 'no running benchmark containers'):
                capture(Path('.'))
