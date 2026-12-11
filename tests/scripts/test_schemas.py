"""Regression checks for invalid schema inputs; run by make validate-schemas."""
import unittest
from src.scripts.verify import schemas as checks


class SchemaChecks(unittest.TestCase):
    def setUp(self):
        checks.errors.clear()

    def test_unresolved_reference(self):
        checks.deep_resolve({}, {"$ref": "#/missing"})
        self.assertTrue(any("unresolved" in error for error in checks.errors))

    def test_recursive_reference_reports_without_recursing_forever(self):
        document = {"node": {"type": "object", "properties": {"child": {"$ref": "#/node"}}}}
        checks.deep_resolve(document, document)
        self.assertTrue(any("cyclic" in error for error in checks.errors))

    def test_invalid_schema_without_example_is_rejected(self):
        checks.check_json_examples("invalid", {}, {"schema": {"type": "unknown"}})
        self.assertTrue(any("invalid schema" in error for error in checks.errors))

    def test_example_must_match_schema(self):
        checks.check_json_examples("invalid", {}, {"schema": {"type": "integer"}, "example": "hello"})
        self.assertTrue(any("example 0" in error for error in checks.errors))

    def test_event_payload_drift_is_semantic(self):
        original = {"description": "producer", "type": "object", "required": ["rideId"]}
        consumer = {**original, "description": "consumer"}
        self.assertEqual(checks.canonical_schema(original), checks.canonical_schema(consumer))
        consumer["required"] = ["passengerId"]
        self.assertNotEqual(checks.canonical_schema(original), checks.canonical_schema(consumer))


if __name__ == "__main__":
    unittest.main()
