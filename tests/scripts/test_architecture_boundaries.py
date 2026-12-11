"""Guard repository and deployment boundaries; not a security isolation proof.

These checks deliberately enforce the supported local benchmark's service-owned
build inputs and stores. Runtime network access and credentials need a separate
security deployment policy; sharing a broker is an intentional architecture edge.
"""
import json
from pathlib import Path
import re
import unittest
import xml.etree.ElementTree as ET

import yaml

ROOT = Path(__file__).resolve().parents[2] / 'src'
SERVICES = ROOT / 'services'
COMPOSE = ROOT / 'deployment/compose'
K8S = ROOT / 'deployment/k8s/base'
SQL_OWNERS = ('identity', 'fare', 'ride', 'payment', 'passenger', 'driver')


def service_block(text, name):
    match = re.search(rf'^  {re.escape(name)}:\n.*?(?=^  [\w-]+:|\Z)', text, re.M | re.S)
    if not match:
        raise AssertionError(f'missing Compose service {name}')
    return match.group()


def inside(path, directory):
    return path.resolve() == directory.resolve() or directory.resolve() in path.resolve().parents


class ArchitectureBoundaries(unittest.TestCase):
    def test_service_build_contexts_and_contracts_are_local(self):
        compose = (COMPOSE / 'docker-compose.yml').read_text() + '\n' + (COMPOSE / 'docker-compose.v2.yml').read_text()
        for service in sorted(SERVICES.iterdir()):
            if not service.is_dir():
                continue
            with self.subTest(service=service.name):
                self.assertTrue((service / 'Dockerfile').is_file())
                self.assertRegex((service / 'Dockerfile').read_text(), r'(?mi)^FROM .+ AS test$')
                self.assertTrue(any((service / 'schemas').glob('*')))
                block = service_block(compose, service.name)
                context = re.search(r'^      context: (.+)$', block, re.M).group(1)
                self.assertEqual((COMPOSE / context).resolve(), service.resolve())
                for line in (service / 'Dockerfile').read_text().splitlines():
                    if re.match(r'^(COPY|ADD)\s', line) and '--from=' not in line:
                        self.assertNotRegex(line, r'(^|\s)\.\./', 'build reaches outside its service')

    def test_no_sibling_runtime_or_project_imports(self):
        for service in sorted(SERVICES.iterdir()):
            if not service.is_dir():
                continue
            for file in (service / 'src').rglob('*.js'):
                for dependency in re.findall(r'(?:from\s+|import\s*\(|require\s*\()\s*[\'"]([^\'"]+)', file.read_text()):
                    if dependency.startswith('.'):
                        self.assertTrue(inside(file.parent / dependency, service), f'{file}: {dependency}')
            for project in service.rglob('*.csproj'):
                for element in ET.parse(project).iter():
                    if element.tag in ('ProjectReference', 'Compile', 'Protobuf') and element.get('Include'):
                        self.assertTrue(inside(project.parent / element.get('Include'), service), str(project))
            for file in (service / 'cmd').rglob('*.go'):
                for owner in re.findall(r'"github\.com/refmsbench/([^/\"]+)', file.read_text()):
                    self.assertEqual(owner, service.name, f'sibling Go import in {file}')
            package = service / 'package.json'
            if package.exists():
                for section, dependencies in json.loads(package.read_text()).items():
                    if section.endswith('Dependencies') or section == 'dependencies':
                        for dependency in dependencies.values():
                            if dependency.startswith(('file:', 'link:')):
                                self.assertTrue(inside(service / dependency.split(':', 1)[1], service), str(package))

    def test_compose_migration_is_owned_and_not_a_global_startup_gate(self):
        compose = (COMPOSE / 'docker-compose.yml').read_text()
        for owner in SQL_OWNERS:
            kind = 'mysql' if owner in ('driver', 'passenger') else 'postgres'
            with self.subTest(owner=owner):
                migration = service_block(compose, f'migrate-{owner}')
                dependencies = re.search(r'    depends_on:\n(.*?)(?=^    \w|\Z)', migration, re.M | re.S).group(1)
                self.assertEqual(re.findall(r'^      ([\w-]+):', dependencies, re.M), [f'{kind}-{owner}'])
                self.assertIn(f'../../services/{owner}-service/migrations:/migrations:ro', migration)
                runtime = service_block(compose, f'{owner}-service')
                self.assertEqual(re.findall(r'^      (migrate[\w-]*):', runtime, re.M), [f'migrate-{owner}'])
                self.assertIn(f'@{kind}-{owner}:', runtime)
        for name in ('redis', 'redis-location', 'redis-matching'):
            self.assertRegex(service_block((COMPOSE / 'docker-compose.digests.yml').read_text(), name), r'image: redis@sha256:')

    def test_v2_promo_is_enabled_in_every_fare_profile(self):
        base = yaml.safe_load((COMPOSE / 'docker-compose.yml').read_text())['services']
        v2 = yaml.safe_load((COMPOSE / 'docker-compose.v2.yml').read_text())['services']
        self.assertIn('promo-service', v2['fare-service']['depends_on'])
        self.assertEqual(set(base['fare-service']['profiles']), set(v2['promo-service']['profiles']))

    def test_kubernetes_waits_use_only_owner_runtime_credentials(self):
        deployments = {doc['metadata']['name']: doc['spec']['template']['spec']
                       for doc in yaml.safe_load_all((K8S / 'domain.yaml').read_text())
                       if doc['kind'] == 'Deployment'}
        for owner in SQL_OWNERS:
            with self.subTest(owner=owner):
                wait, = deployments[f'{owner}-service']['initContainers']
                self.assertEqual(wait['name'], 'wait-owned-schema')
                variable = 'MYSQL_PWD' if owner in ('driver', 'passenger') else 'PGPASSWORD'
                self.assertEqual(wait['env'], [{'name': variable, 'value': owner}])
                command = ' '.join(wait['command'])
                self.assertNotRegex(command, r'-uroot|-U postgres')
                for other in SQL_OWNERS:
                    if other != owner:
                        self.assertNotRegex(command, rf'(?:postgres|mysql)-{other}\b|\b{other}\.[a-z]')
        gateway, = deployments['api-gateway']['initContainers']
        self.assertEqual(gateway['name'], 'wait-identity')
        self.assertNotIn('env', gateway)
        self.assertNotRegex(' '.join(gateway['command']), r'PGPASSWORD|MYSQL_PWD|postgres-|mysql-')

    def test_kubernetes_migration_snapshots_match_owner_sources(self):
        for owner in SQL_OWNERS:
            self.assertEqual((K8S / f'config/migrations/{owner}.sql').read_bytes(),
                             (SERVICES / f'{owner}-service/migrations/001-initial.sql').read_bytes(), owner)

    def test_kubernetes_migration_jobs_mount_only_their_owner_schema(self):
        jobs = (K8S / 'jobs.yaml').read_text().split('---\n')
        self.assertEqual(len(jobs), len(SQL_OWNERS))
        for owner in SQL_OWNERS:
            job = next(part for part in jobs if f'  name: migrate-{owner}\n' in part)
            self.assertEqual(re.findall(r'- key: ([\w.-]+)', job), [f'{owner}.sql'])
            for other in SQL_OWNERS:
                if other != owner:
                    self.assertNotRegex(job, rf'(?:postgres|mysql)-{other}\b')


if __name__ == '__main__':
    unittest.main()
