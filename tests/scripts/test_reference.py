"""Keep the standalone evaluator, reference graphs and public workloads in sync."""
from pathlib import Path
import subprocess
import sys
import unittest

import yaml

from evaluator.evaluate import evaluate, induced_reference_from_edges

ROOT = Path(__file__).resolve().parents[2]


class ReferenceTests(unittest.TestCase):
    def test_admission_manifests(self):
        # Use admission's own file checks in the standalone evaluator environment.
        subprocess.run([sys.executable, '-c',
                        "from pathlib import Path; from admit import check_package; "
                        "check_package(Path('.')); check_package(Path('../reference'))"],
                       cwd=ROOT / 'evaluator', check=True)

    def test_workload_targets(self):
        for version in ('v1', 'v2'):
            graph = yaml.safe_load((ROOT / f'reference/topology-{version}.yaml').read_text())
            targets = yaml.safe_load((ROOT / f'reference/scenarios-{version}.yaml').read_text())
            workloads = yaml.safe_load((ROOT / f'src/benchmark/workloads/workloads-{version}.yaml').read_text())
            self.assertEqual(version, graph['version'])
            self.assertEqual(version, targets['topologyVersion'])
            runs = {row['id']: row for row in workloads['scenarios']}
            self.assertCountEqual(list(runs), [row['id'] for row in targets['scenarios']])
            for target in targets['scenarios']:
                name = target['id']
                with self.subTest(topology=version, scenario=name):
                    self.assertIn(target['seed'], runs[name]['seeds'])
                    for key in ('ratePerSecond', 'durationSeconds'):
                        self.assertEqual(target[key], runs[name][key])
                    edges = target['expectedEdges']
                    scenario = induced_reference_from_edges(edges)
                    prediction = {'formatVersion': '1.0', 'tool': 'self-test',
                                  'services': [s['name'] for s in scenario['services']], 'edges': edges}
                    modes = evaluate(graph, prediction, induced_reference=scenario, scenario_id=name)['modes']
                    self.assertEqual(len(edges), modes['architectureFull']['typedEdge']['correct'])
                    self.assertEqual(1.0, modes['behaviorInduced']['typedEdge']['f1'])
