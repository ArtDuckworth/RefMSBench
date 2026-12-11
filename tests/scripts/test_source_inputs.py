import hashlib
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from src.scripts.capture.provenance import source_identity
from src.scripts.capture.source import GENERATED_BINDINGS, source_paths, write_service_archive


SERVICES = ['driver-service', 'location-service', 'matching-service']


def write(root, relative, content):
    path = root/relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    return path


def archive_contents(root, output, services=SERVICES):
    write_service_archive(root, services, output)
    with tarfile.open(output) as archive:
        return {member.name: archive.extractfile(member).read()
                for member in archive if member.isfile()}


class SourceInputsTests(unittest.TestCase):
    def test_excluded_trees_are_not_traversed_and_source_order_is_unchanged(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for directory in [*GENERATED_BINDINGS, 'src/services/demo/node_modules', 'src/services/demo/obj']:
                write(root, directory+'/deep/cache', 'ignored')
            kept = ['src/z.py', 'src/services/demo/session.log/source.py', 'src/a.py']
            for relative in kept:
                write(root, relative, 'source')
            with patch('os.scandir', wraps=os.scandir) as scan:
                self.assertEqual(list(source_paths(root)), sorted(root/path for path in kept))
            visited = [str(call.args[0]) for call in scan.call_args_list]
            for directory in [*GENERATED_BINDINGS, 'src/services/demo/node_modules', 'src/services/demo/obj']:
                self.assertFalse(any(path.startswith(str(root/directory)) for path in visited))

    def test_ui_build_outputs_do_not_change_source_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = 'src/uis/admin-ui/pages/index.vue'
            domain = 'src/services/demo/.output/schema.json'
            for path in (source, domain, 'src/uis/admin-ui/.nuxt/generated.js', 'src/uis/admin-ui/.output/server.js'):
                write(root, path, 'data')
            self.assertEqual(set(source_identity(root)), {source, domain})

    def test_generated_additions_and_edits_do_not_change_identity_or_export(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for service in SERVICES:
                write(root, f'src/services/{service}/main.go', 'package main\n')
            archive = root/'services.tar.gz'
            baseline = source_identity(root)
            exported = archive_contents(root, archive)
            for version in ['generated locally', 'regenerated with local tooling']:
                for directory in GENERATED_BINDINGS:
                    write(root, directory+'/api.pb.go', version)
                    write(root, directory+'/api_grpc.pb.go', version)
                self.assertEqual(source_identity(root), baseline)
                self.assertEqual(archive_contents(root, archive), exported)

    def test_domain_and_schema_edits_remain_identified_and_exported(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            paths = ['src/services/driver-service/domain.go',
                     'src/services/driver-service/schemas/driver.proto']
            for relative in paths:
                write(root, relative, 'original')
            for relative in paths:
                baseline = source_identity(root)
                write(root, relative, 'changed')
                changed = source_identity(root)
                self.assertNotEqual(changed, baseline)
                self.assertEqual(changed[relative], hashlib.sha256(b'changed').hexdigest())
                exported = archive_contents(root, root/'source.tar.gz', ['driver-service'])
                self.assertEqual(exported[relative.removeprefix('src/')], b'changed')

    def test_same_named_packages_outside_known_generated_roots_remain_inputs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            paths = ['src/services/driver-service/domain/driverpb/model.go',
                     'src/services/driver-service/locationpb/model.go',
                     'src/services/other-service/driverpb/model.go']
            for relative in paths:
                write(root, relative, 'owned domain source')
            self.assertEqual(set(source_identity(root)), set(paths))
            exported = archive_contents(root, root/'source.tar.gz', ['driver-service', 'other-service'])
            self.assertEqual(set(exported), {path.removeprefix('src/') for path in paths})

    def test_build_artifacts_are_excluded_and_archive_respects_selected_services(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            kept = 'src/services/driver-service/domain.go'
            write(root, kept, 'source')
            write(root, 'src/services/promo-service/main.js', 'v2 only')
            for suffix in ['node_modules/cache.js', 'bin/server', 'obj/cache', '__pycache__/cache.pyc',
                           '.DS_Store', '.git/config', 'debug.log']:
                write(root, 'src/services/driver-service/'+suffix, 'local artifact')
            self.assertEqual(set(source_identity(root)), {kept, 'src/services/promo-service/main.js'})
            exported = archive_contents(root, root/'source.tar.gz', ['driver-service'])
            self.assertEqual(exported, {'services/driver-service/domain.go': b'source'})


if __name__ == '__main__':
    unittest.main()
