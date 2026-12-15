"""Adapter checks with independently implemented validation and mutation controls."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"
sys.path.insert(0, str(SCRIPTS))
from business_rules import extract
from rule_trials import design, run


def validate(items):
    outcomes = []
    for item in items:
        if {"accepted", "expected", "limit", "probe", "answer"}.intersection(item):
            raise AssertionError("Leaked expected answer")
        value = item["value"]
        if item["rule"] == "required":
            outcomes.append(not item["missing"] and bool(value))
        elif item["rule"] == "max_length":
            outcomes.append(len(value) <= 5)
        elif item["rule"] == "choices":
            outcomes.append(value in ("open", "closed"))
        else:
            raise AssertionError(item["rule"])
    return outcomes


class Trials(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.file = self.root / "item.py"
        self.file.write_text("""class Item(models.Model):
    title = models.CharField(max_length=5)
    stage = models.CharField(choices=['open', 'closed'], blank=True)
""", encoding="utf8")
        self.plan = design(extract(self.root))
        self.pin = self.plan["pin"]

    def test_all_directions_and_private_expectations(self):
        result = run(self.root, self.plan, self.pin, validate)
        self.assertEqual(result["decision"], "matched")
        self.assertEqual(result["counts"], {"matched": 3})
        self.assertEqual(result["cases"], 8)
        self.assertNotIn("closed", json.dumps(result))

    def test_permissive_validator_fails_controls(self):
        result = run(self.root, self.plan, self.pin, lambda inputs: [True] * len(inputs))
        self.assertEqual(result["counts"], {"mismatch": 3})
        self.assertEqual(result["decision"], "review")

    def test_single_direction_and_unhandled_choice(self):
        self.file.write_text("""class Item(models.Model):
    score = models.IntegerField(null=True, blank=True, unique=True)
""")
        plan = design(extract(self.root))
        result = run(self.root, plan, plan["pin"], lambda items: [items[0]["value"] is None])
        self.assertEqual(result["counts"], {"one-sided": 1})
        self.assertEqual(result["skipped"], 1)
        self.assertEqual(result["decision"], "review")

    def test_stale_and_edited_trials_stop_before_callback(self):
        def abort(_):
            self.fail("Invalid plan reached adapter")
        with self.assertRaises(ValueError):
            run(self.root, self.plan, "wrong", abort)
        altered = json.loads(json.dumps(self.plan))
        altered["checks"][0]["cases"][0]["accepted"] = 1
        with self.assertRaises(ValueError):
            run(self.root, altered, self.pin, abort)
        self.file.write_text(self.file.read_text().replace("5", "6"))
        with self.assertRaises(ValueError):
            run(self.root, self.plan, self.pin, abort)

    def test_drift_during_callback_invalidates_result(self):
        def change(items):
            self.file.write_text("# drift")
            return validate(items)
        with self.assertRaises(ValueError):
            run(self.root, self.plan, self.pin, change)

    def test_result_types_and_count(self):
        for bad in ([], [1]*8, [False]*7, [True]*9, None):
            with self.assertRaises(ValueError):
                run(self.root, self.plan, self.pin, lambda items: bad)

    def test_limits_and_conflicting_indices(self):
        self.file.write_text("""class Ticket(forms.Form):
    title=forms.CharField(max_length=999999)
    units=forms.IntegerField(min_value=1, validators=[MinValueValidator(2)])
""")
        report = extract(self.root)
        plan = design(report)
        self.assertEqual({r["reason"] for r in plan["skipped"]}, {"conflict", "manual-probe"})
        for bad in ([0,0], [False], [-1], [10000]):
            with self.assertRaises(ValueError):
                design(report, bad)

    def test_selection_and_plan_cli(self):
        got = json.loads(subprocess.check_output([sys.executable, "-B", SCRIPTS / "rule_trials.py", self.root]))
        self.assertEqual(got, self.plan)
        plan = design(extract(self.root), [0])
        self.assertEqual(run(self.root, plan, plan["pin"], validate)["cases"], 2)


if __name__ == "__main__":
    unittest.main()
