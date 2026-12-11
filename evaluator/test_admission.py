import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import admit as admission


class AdmissionTests(unittest.TestCase):
    def test_receipt_rejects_changed_bundle(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); bundle = root/'bundle'; bundle.mkdir()
            file = bundle/'manifest.json'; file.write_text('{}')
            (root/'admission.json').write_text(json.dumps({'admittedArtifacts': admission.hashes(bundle)}))
            with patch.object(admission, 'validate_bundle', return_value=[]):
                admission.verify_receipt(root)
                file.write_text('{"runId":"different"}')
                with self.assertRaisesRegex(ValueError, 'changed'):
                    admission.verify_receipt(root)

    def test_reference_package_tampering_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); (root/'reference.yaml').write_text('version: v1')
            (root/'version.json').write_text(json.dumps({'files': admission.hashes(root)}))
            admission.check_package(root)
            (root/'reference.yaml').write_text('version: v2')
            with self.assertRaisesRegex(ValueError, 'version manifest'):
                admission.check_package(root)

    def test_receipt_input_tree_rejects_symlink(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); (root/'link').symlink_to('/tmp')
            with self.assertRaisesRegex(ValueError, 'symlink'):
                admission.hashes(root)
