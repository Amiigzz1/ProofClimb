"""Object rule extraction must follow the array supplied to the validator."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from business_rules import RuleIndex


HEADER = r"""<?php
use SimpleValidator\Validator;
use SimpleValidator\Validators;
class ParcelValidator {
"""

EXAMPLE = HEADER + r"""
    private function limits() {
        return [
            new Validators\Range('quantity', 'Quantity', -2, 10),
            new Validators\MaxLength('label', t('Too long'), 24),
            new Validators\Unique('code', 'Duplicate', $this->db, 'parcels'),
        ];
    }
    public function validateCreation(array $data) {
        $rules = [new Validators\Required('label', 'Required')];
        $check = new Validator($data, array_merge($rules, $this->limits()));
        return [$check->execute(), $check->getErrors()];
    }
    public function validateModification(array $data) {
        $check = new Validator($data, [
            new Validators\NotEmpty('label', 'Empty'),
            new Validators\AlphaNumeric('code', 'Invalid'),
        ]);
        $ok = $check->execute();
        return [$ok, $check->getErrors()];
    }
}
"""


class ObjectRules(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.index = RuleIndex()

    def scan(self, source):
        (self.root / "ParcelValidator.php").write_text(source, encoding="utf-8")
        return self.index.scan(self.root)

    def test_links_and_scopes(self):
        report = self.scan(EXAMPLE)
        self.assertEqual(report["gaps"], [])
        self.assertCountEqual([(r["action"], r["field"], r["rule"], r["value"]) for r in report["rules"]], [
            ("create", "quantity", "min", -2), ("create", "quantity", "max", 10),
            ("create", "label", "required", True), ("create", "label", "max_length", 24),
            ("create", "code", "unique", True), ("update", "code", "alphanumeric", True),
            ("update", "label", "not_empty_if_present", True),
        ])
        for rule in report["rules"]:
            self.assertEqual(rule["layer"], "validator")
            self.assertEqual(rule["owner"], "ParcelValidator")
            self.assertIn("new Validators", EXAMPLE.splitlines()[rule["line"] - 1])
            self.assertIn("new Validator(", EXAMPLE.splitlines()[rule["evidence"][0]["line"] - 1])
        self.assertEqual(self.scan(EXAMPLE)["reused"], 1)
        changed = self.scan(EXAMPLE.replace("24", "18"))
        self.assertEqual(changed["reused"], 0)
        self.assertEqual([r["value"] for r in changed["rules"] if r["rule"] == "max_length"], [18])

    def test_unverified_library_or_execution(self):
        for source in (EXAMPLE.replace("SimpleValidator", "AnotherLibrary"),
                       EXAMPLE.replace("->execute()", "->prepare()"),
                       EXAMPLE.replace("$check->execute()", "$other->execute()"),
                       EXAMPLE.replace("$data, ", "$other, "),
                       EXAMPLE.replace("$check->execute()", "true"),
                       EXAMPLE.replace("validateCreation", "validateImport").replace("[$ok,", "[true,")):
            with self.subTest(source=source):
                self.assertEqual(self.scan(source)["rules"], [])

    def test_conditional_rules_are_not_mandatory(self):
        for edit in ("if ($flag) $rules", "$rules", "$rules[]"):
            source = EXAMPLE.replace("$rules =", edit + " =")
            if edit == "$rules":
                source = source.replace("$check = new Validator($data, array_merge",
                                        "if ($flag) { $rules = []; } $check = new Validator($data, array_merge")
            report = self.scan(source)
            self.assertTrue(report["gaps"])
            self.assertFalse(any(r["action"] == "create" for r in report["rules"]))

    def test_dynamic_limits_and_unsafe_fields(self):
        report = self.scan(HEADER + r"""
            public function validateCreate($values) {
                $unused = [new Validators\Required('tag', 'Required')];
                $set = [
                    new Validators\MaxLength('description', 'Length 99', $this->max()),
                    new Validators\Length('title', 'Length', 1, 8 + 2),
                    new Validators\Integer('source_id', 'Integer'),
                    new Validators\GreaterThan('count', 'Positive', 0),
                    new Validators\Required('password', 'Required'),
                ];
                $validator = new Validator($values, $set);
                return $validator->execute();
            }
        }""")
        self.assertEqual([(r["field"], r["rule"], r["value"]) for r in report["rules"]],
                         [("source_id", "integer", True), ("count", "greater_than", 0)])
        self.assertEqual(len(report["gaps"]), 2)


if __name__ == "__main__":
    unittest.main()
