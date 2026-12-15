"""Optional Django integration suite. Run directly, outside other projects."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "examples/continuity"))
# The demo and this suite have different module names at the entry point.
import importlib.util
spec = importlib.util.spec_from_file_location("flow_example", Path(sys.path[0]) / "create_flow.py")
app = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = app
spec.loader.exec_module(app)


class GeneratedFlow(unittest.TestCase):
    def setUp(self):
        self.plan = app.discover(app.fresh, app.revision())

    def run_plan(self, **kwargs):
        return app.exercise(app.fresh, self.plan, self.plan["pin"], **kwargs)

    def tearDown(self):
        self.assertEqual(app.Request.objects.count(), 0)

    def test_native_validation_and_storage(self):
        result = self.run_plan()
        self.assertTrue(result["complete"])
        self.assertEqual(len(result["links"]), 1)
        self.assertEqual(result["links"][0]["source"][0]["field"], "subject")
        outcomes = {r["kind"]: r["first"]["status"] for r in result["details"]}
        self.assertEqual(outcomes["limit"], "created")
        self.assertEqual(outcomes["over"], "rejected")
        self.assertEqual(outcomes["omit"], "rejected")
        self.assertEqual(result, self.run_plan())

    def test_drift_blocks_writes(self):
        with patch.object(app.Entry.base_fields["subject"], "strip", False):
            with self.assertRaises(ValueError):
                self.run_plan()
        self.plan["tests"].pop()
        with self.assertRaises(ValueError):
            self.run_plan()

    def test_cleaning_is_independent_of_persistence(self):
        good = self.run_plan()

        def save_raw(form):
            app.Request.objects.create(description=form.data["subject"])

        with patch.object(app.Entry, "submit", save_raw):
            bad = self.run_plan()
        self.assertNotEqual(good["receipt"], bad["receipt"])
        facts = {x["id"].split(".")[-1]: x for x in bad["judgments"] if ".padded." in x["id"]}
        self.assertEqual(facts["field"]["observations"]["right"], "trimmed")
        self.assertEqual(facts["storage"]["observations"]["right"], "literal")
        self.assertFalse(facts["storage"]["rules"])

    def test_failed_control_does_not_activate_tests(self):
        with patch.object(app.Entry, "submit", return_value=None):
            result = self.run_plan()
        self.assertFalse(result["control"])
        self.assertFalse(result["complete"])
        self.assertEqual(result["details"], [])

    def test_budget_exposes_omissions(self):
        result = self.run_plan(max_cases=1)
        self.assertEqual(result["omitted"], 4)
        self.assertFalse(result["complete"])

    def test_competing_writes_are_ambiguous(self):
        def replace(form):
            value = form.cleaned_data["subject"]
            app.Request.objects.create(description=value[:20])

        with patch.object(app.Entry, "submit", replace):
            result = self.run_plan()
        self.assertTrue(result["ambiguous"])
        self.assertFalse(result["links"])
        self.assertFalse(result["complete"])

    def test_hidden_controls_are_excluded(self):
        with patch.object(app.Entry.base_fields["subject"], "widget", app.forms.HiddenInput()):
            self.assertEqual(app.discover(app.fresh, app.revision())["tests"], [])


if __name__ == "__main__":
    unittest.main()
