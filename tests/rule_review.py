"""Regression controls for pinned rules, test linkage and independent grading."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from business_rules import RuleIndex
from rule_regressions import freeze, replay
from rule_verify import additional, review


MODELS = """from . import values as opts
class Package(models.Model):
    color = models.CharField(choices=opts.COLORS, null=True, blank=True)
    size = models.IntegerField(blank=True)
"""
TEST = """
def test_roundtrip(client):
    url = reverse("packages-list")
    response = client.post(url, {})
    assert response.status_code == 201
    assert response.data['color'] is None
"""
PHP = """test('blank', function () {
    $r = $this->postJson(route('api.staff.tickets.store'), []);
    $r->assertStatus(422);
    $r->assertJsonPath('errors.0.meta.source_field', 'title');
    $r->assertJsonPath('errors.0.meta.rule', 'required');
});"""


class Proofs(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.index = RuleIndex()

    def put(self, file, text):
        f = self.root / file
        f.parent.mkdir(exist_ok=True, parents=True)
        f.write_text(text, encoding="utf8")
        return f

    def scan(self):
        return self.index.scan(self.root)

    def model(self):
        self.put("app/models.py", MODELS)
        self.put("app/values.py", "COLORS=[('r','Red'),('g','Green')]")
        self.put("app/tests/test_api.py", TEST)
        return self.scan()

    def test_imported_module_and_same_size_edit(self):
        initial = self.model()
        self.assertEqual(initial["rules"][1]["value"], ["r", "g"])
        self.put("app/values.py", "COLORS=[('r','Red'),('b','Black')]")
        changed = self.scan()
        self.assertEqual(changed["rules"][1]["value"], ["r", "b"])
        self.assertNotEqual(initial["rules"][1]["evidence"], changed["rules"][1]["evidence"])
        self.put("app/__init__.py", "values = factory()")
        self.assertNotIn("choices", [r["rule"] for r in self.scan()["rules"]])

    def test_projection_and_unsupported_filter(self):
        self.put("fields.py", """def pairs(items):
    return [(key,key) for key in items.split(';')]
class NewForm(forms.Form):
    lane = forms.ChoiceField(choices=pairs('east;west'))
""")
        row = self.scan()["rules"][0]
        self.assertEqual(row["value"], ["east", "west"])
        self.assertIn(2, [e["line"] for e in row["evidence"]])
        self.put("fields.py", (self.root/"fields.py").read_text().replace("')]", "') if key]"))
        self.assertNotIn("choices", [r["rule"] for r in self.scan()["rules"]])

    def test_group_label_cannot_be_a_key(self):
        self.put("fields.py", """class Item(models.Model):
    state=models.CharField(choices=[('Group',[('y','Yes'),('n','No')])])
""")
        self.assertEqual(self.scan()["rules"][0]["value"], ["y", "n"])

    def test_null_requires_unchanged_successful_response(self):
        self.model()
        for text in (TEST.replace("201", "400"), TEST.replace("packages", "unrelated"),
                     TEST.replace("{}", "{'color':'g'}"),
                     TEST.replace("    assert response.data", "    result = change(response)\n    assert response.data")):
            self.put("app/tests/test_api.py", text)
            self.assertFalse(any(r["test_candidates"] for r in self.scan()["rules"]))

    def test_error_paths_share_index_response_route_and_action(self):
        for scope in ("Staff", "Public"):
            self.put("app/Http/Requests/Api/" + scope + "/StoreTicketRequest.php",
                     "class StoreTicketRequest {function rules(){return ['title'=>'required'];}}")
        for body, count in ((PHP, 1), (PHP.replace("errors.0.meta.rule", "errors.1.meta.rule"), 0),
                            (PHP.replace("422", "200"), 0), (PHP.replace(".store", ".update"), 0),
                            (PHP.replace("$r->assertJsonPath", "$other->assertJsonPath", 1), 0),
                            (PHP.replace("[]", "['title'=>'x']"), 0)):
            self.put("tests/TicketTest.php", body)
            found = [x for x in self.scan()["rules"] if x["test_candidates"]]
            self.assertEqual(len(found), count)
            if count:
                self.assertIn("/Staff/", found[0]["file"])
                self.assertEqual(found[0]["test_candidates"][0]["scenario"]["expected"], "rejected")

    def test_django_explicit_exports_and_ambiguous_reexports(self):
        self.put("app/models/__init__.py", "from .stock import *\nfrom .extras import *")
        self.put("app/models/stock.py", """__all__=['Stock']
class Stock(models.Model):
    WIDTH = 32
    code = models.CharField(max_length=WIDTH)
""")
        self.put("app/forms.py", """from app import models
class RegisterForm(forms.Form):
    code = forms.CharField(max_length=models.Stock.WIDTH)
""")
        self.put("app/models/extras.py", "__all__ = []")
        rows = [x for x in self.scan()["rules"] if x["rule"] == "max_length"]
        self.assertEqual([r["value"] for r in rows], [32, 32])
        self.assertTrue(all(any(e["line"] == 3 and e["file"].endswith("stock.py")
                                for e in x["evidence"]) for x in rows))
        for extra in ("__all__ = ['Stock']", "__all__ = get_names()", "class Stock: pass"):
            self.put("app/models/extras.py", extra)
            self.assertFalse(any(r["owner"] == "RegisterForm" and r["rule"] == "max_length"
                                 for r in self.scan()["rules"]))

    def test_abstract_parent_and_local_shadowing(self):
        self.put("models.py", """from django.db import models
class Base(models.Model):
    class Meta:
        abstract = True
    region = models.CharField(null=True)
class Branch(Base, models.Model):
    LIMIT = 45
    if flag:
        LIMIT = 46
    code = models.CharField(max_length=LIMIT)
class Archive(Base, models.Model):
    region = None
class Mixed(Base, Other):
    pass
""")
        rows = self.scan()["rules"]
        self.assertNotIn("max_length", [x["rule"] for x in rows])
        self.assertEqual([(x["owner"], x["field"]) for x in rows if x["rule"] == "nullable"],
                         [("Base", "region"), ("Branch", "region")])

    def test_successful_examples_are_scoped_and_hide_values(self):
        self.put("app/TicketRequest.php",
                 "class TicketRequest {function rules(){return ['state'=>'in:held,done'];}}")
        body = """function data($record, array $fields=[]): array {
    return ['state'=>'held', ...$fields];
}
test('workflow', function(){
    $payload = data($this, ['state'=>'done']);
    $payload['meta']['key'] = 'private';
    $this->postJson('/tickets', $payload)
        ->assertSuccessful()
        ->assertJsonPath('data.state', 'held');
});"""
        for text, expected in (
            (body, ["input-member", "output-member"]),
            (body.replace("...$fields", "...$other"), ["output-member"]),
            (body.replace("['meta']['key']", "['state']"), ["output-member"]),
            (body.replace("done", "invalid"), ["output-member"]),
            (body.replace("tickets", "shipments"), []),
            (body.replace("assertSuccessful", "assertUnprocessable"), []),
            (body.replace("data.state", "data.other"), ["input-member"]),
        ):
            self.put("tests/TicketTest.php", text)
            links = next(x for x in self.scan()["rules"] if x["rule"] == "choices")["test_candidates"]
            self.assertEqual([l["signal"] for l in links], expected)
            self.assertNotRegex(json.dumps(links), "done|held|private")

    def test_review_batch_hides_predictions_and_matches_native_types(self):
        report = self.model()

        def observe(items):
            self.assertEqual(len(items), 1)
            self.assertEqual(set(items[0]), {"owner", "field", "file", "layer", "action", "id"})
            return {items[0]["id"]: {"choices": ["g", "r"], "nullable": 1}}

        response = review(self.root, report, observe, index=self.index)
        self.assertEqual(response["counts"], {"supported": 1, "different": 1})
        self.assertEqual(response["decision"], "review")
        self.assertEqual(additional(report, report["rules"][:1]), [1])

    def test_assignment_mutating_response_is_not_evidence(self):
        self.model()
        self.put("app/tests/test_api.py", TEST.replace("    assert response.data",
                                                      "    value = mutate(response)\n    assert response.data"))
        self.assertFalse(any(r["test_candidates"] for r in self.scan()["rules"]))

    def test_update_example_must_use_the_seeded_identifier(self):
        self.put("app/UpdateTicketRequest.php",
                 "class UpdateTicketRequest {function rules(){return ['title'=>'unique:tickets,title'];}}")
        body = """it('edit', function () {
            $row = Ticket::factory()->create(['title'=>'open']);
            $r = $this->putJson(route('tickets.update', ['ticket'=>$row->id]), ['title'=>'open']);
            $r->assertStatus(200);
        });"""
        for query, n in ((body, 1), (body.replace("$row->id", "$other->id"), 0),
                         (body.replace("'ticket'=>", "'project'=>"), 0)):
            self.put("tests/TicketTest.php", query)
            self.assertEqual(len(self.scan()["rules"][0]["test_candidates"]), n)

    def test_no_binding_no_verdict_and_bad_id_rejected(self):
        report = self.model()
        result = review(self.root, report, lambda items: {}, index=self.index)
        self.assertEqual(result["counts"], {"unverified": 2})
        with self.assertRaises(ValueError):
            review(self.root, report, lambda items: {"other": {}}, index=self.index)

    def test_source_drift_before_or_during_reader(self):
        report = self.model()

        def change(items):
            self.put("app/values.py", "COLORS=[]")
            return {}

        with self.assertRaises(ValueError):
            review(self.root, report, change, index=self.index)
        with self.assertRaises(ValueError):
            review(self.root, report, lambda items: self.fail("stale read"), index=self.index)

    def test_execution_cannot_jump_to_a_different_rule(self):
        report = self.model()
        ref = report["rules"][0]["test_candidates"][0]
        receipt = dict(file=ref["file"], line=ref["line"], test=2, case="test_roundtrip",
                       fields=["color"], sha256=ref["sha256"], kind="replay", owner="Package",
                       action="both", rule="nullable", revision=report["revision"], status="failed")
        def check(*entries):
            return review(self.root, report, lambda items: {}, receipts=entries, index=self.index)["test_links"]
        self.assertEqual(check()[0]["executions"], [])
        self.assertEqual(check(receipt)[0]["executions"][0]["status"], "failed")
        for k, v in {"rule":"choices", "owner":"Box", "line":9, "fields":["size"], "test":7,
                     "sha256":"wrong", "revision":"old", "status":"assumed"}.items():
            with self.assertRaises(ValueError):
                check(dict(receipt, **{k:v}))
        with self.assertRaises(ValueError):
            check(receipt, receipt)

    def test_frozen_lessons_keep_negative_controls_and_missing_proofs(self):
        report = self.model()
        positive = dict(report["rules"][0], present=True, test={"file":"app/tests/test_api.py", "line":6})
        negative = dict(positive, field="size", present=False)
        old = dict(report, rules=[])
        checks = freeze(old, [positive, negative])
        pin = checks["pin"]
        replayed = replay(report, json.loads(json.dumps(checks)), pin)
        self.assertEqual(replayed["counts"]["fixed"], 1)
        self.assertEqual(replayed["counts"]["retained"], 1)
        rejected = replay(dict(report, rules=[dict(positive, test_candidates=[]), negative]), checks, pin)
        self.assertEqual(rejected["counts"]["regressed"], 1)
        self.assertEqual(rejected["counts"]["unresolved"], 1)
        self.assertEqual(rejected["decision"], "review")
        with self.assertRaises(ValueError):
            replay(dict(report, revision="another"), checks, pin)
        checks["checks"].clear()
        with self.assertRaises(ValueError):
            replay(report, checks, pin)


if __name__ == "__main__":
    unittest.main()
