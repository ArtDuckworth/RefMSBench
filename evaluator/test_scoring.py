import unittest
from evaluate import evaluate

class SyntheticScoringTests(unittest.TestCase):
    def test_missing_edge_is_penalized(self):
        reference = {"version": "toy", "services": [{"name": "alpha"}, {"name": "beta"}],
                     "edges": [{"source": "alpha", "target": "beta", "type": "rest"}]}
        recovered = {"formatVersion": "1.0", "tool": "toy", "services": ["alpha", "beta"], "edges": reference["edges"]}
        self.assertEqual(evaluate(reference, recovered)["edge"]["f1"], 1.0)
        recovered["edges"] = []
        self.assertEqual(evaluate(reference, recovered)["edge"]["recall"], 0.0)
