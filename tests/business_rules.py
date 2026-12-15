"""Offline source tests. No framework, third party parser or project runtime required."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"
sys.path.insert(0, str(SCRIPTS))

from business_rules import RuleIndex, challenges, extract


class Rules(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.index = RuleIndex()

    def put(self, rel, source):
        file = self.root / rel
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(source, encoding="utf8")
        return file

    def scan(self):
        report = self.index.scan(self.root)
        self.assertEqual(report["decision"], "review")
        return report

    def test_imported_bounds_cache_and_deletion(self):
        self.put("app/records.py", """from .limits import SIZE as N
class Item(models.Model):
    name = models.CharField(max_length=N)
""")
        limits = self.put("app/limits.py", "SIZE = 30\n")
        a = self.scan()
        self.assertEqual(a["rules"][0]["value"], 30)
        self.assertEqual(a["rules"][0]["evidence"][0]["file"], "app/limits.py")
        a["rules"].clear()
        again = self.scan()
        self.assertEqual(again["reused"], 2)
        self.assertEqual(again["rules"][0]["value"], 30)
        limits.write_text("SIZE = 12\n", encoding="utf8")
        changed = self.scan()
        self.assertEqual(changed["rules"][0]["value"], 12)
        self.assertNotEqual(changed["revision"], again["revision"])
        limits.unlink()
        removed = self.scan()
        self.assertEqual([x["rule"] for x in removed["rules"]], ["required"])
        self.assertEqual(removed["gaps"][0]["reason"], "dynamic-option")

    def test_no_execution_and_no_private_literals(self):
        flag = self.root / "flag"
        self.put("forms.py", f"""open({str(flag)!r}, 'w').close()
class AddressForm(forms.Form):
    password = forms.CharField(max_length=200)
    email = forms.EmailField(max_length=80, choices=[('not-public', 'Label')])
    value = forms.CharField(required=check())
""")
        report = self.scan()
        self.assertFalse(flag.exists())
        self.assertNotIn("not-public", json.dumps(report))
        self.assertEqual([(r["field"], r["action"], r["rule"]) for r in report["rules"]],
                         [("email", "both", "max_length"), ("email", "both", "required")])

    def test_field_validation_does_not_mean_database_validation(self):
        self.put("fields.py", """class Item(models.Model):
    owner = models.ForeignKey(User, null=True, blank=True)
    stamp = models.DateTimeField(auto_now=True)
    amount = models.IntegerField(editable=False, validators=[MinValueValidator(-2)])
""")
        report = self.scan()
        self.assertEqual([x["rule"] for x in report["rules"]], ["nullable", "min"])
        self.assertEqual([p.get("value") for p in challenges(report)], [None, -2, -3])

    def test_custom_field_with_declared_input(self):
        self.put("app/fields.py", "class TitleField(BaseField): pass")
        self.put("app/models.py", """from django.db import models
from .fields import TitleField
class Item(mixin(Abstract)):
    title = TitleField(populate_from='name', max_length=20, blank=False)
""")
        report = self.scan()
        self.assertEqual(report["rules"][0]["value"], "name")
        self.assertEqual(report["rules"][0]["evidence"][0]["file"], "app/fields.py")
        self.assertEqual(report["gaps"][0]["reason"], "custom-field")

    def test_choices_and_ambiguous_import(self):
        self.put("app/models.py", """from kinds import Colors
class Item(models.Model):
    label = models.CharField(choices=Colors.choices)
""")
        self.put("a/kinds.py", "class Colors(models.TextChoices):\n    GREEN = 'g', 'Green'")
        self.assertEqual(self.scan()["rules"][0]["value"], ["g"])
        self.put("b/kinds.py", "class Colors(models.TextChoices):\n    RED = 'r', 'Red'")
        self.assertNotIn("choices", [r["rule"] for r in self.scan()["rules"]])

    def test_conflicts_block_boundary_proposals(self):
        self.put("forms.py", """class EditForm(forms.Form):
    qty = forms.IntegerField(min_value=2, validators=[MinValueValidator(3)])
""")
        report = self.scan()
        self.assertEqual(len(report["conflicts"]), 1)
        self.assertEqual([p["probe"] for p in challenges(report)], ["empty"])

    def test_conditional_presence_and_types(self):
        self.put("app/StoreItemRequest.php", """<?php
class StoreItemRequest {
function rules() {return [
    'name' => 'sometimes|required|string|max:6',
    'list' => 'required_if:type,1|array|min:2',
    'code' => ['string', Rule::in(['A','B'])],
    'qty' => 'integer|max:30',
];}}
""")
        report = self.scan()
        self.assertEqual([(x["action"], x["rule"], x["value"]) for x in report["rules"]],
                         [("create", "max_length", 6), ("create", "choices", ["A", "B"]),
                          ("create", "max", 30)])
        self.assertEqual([p["value"] for p in challenges(report) if p["probe"] == "length"], [6, 7])

    def test_parent_and_test_evidence_are_distinct(self):
        self.put("app/Base.php", """class Base {function bounds(){return ['integer','max:22'];}}""")
        self.put("app/UpdateItemRequest.php", """class UpdateItemRequest extends Base {
function rules() {return ['count' => $this->bounds()];}}""")
        test = self.put("tests/ItemTest.php", """function test_update_item() {
   $r->assertJsonValidationErrors(['count' => 'greater than 22']);}""")
        rule = self.scan()["rules"][0]
        self.assertEqual(rule["evidence"][0]["file"], "app/Base.php")
        self.assertEqual(rule["test_candidates"][0]["line"], 2)
        test.write_text(test.read_text().replace("update", "store"), encoding="utf8")
        self.assertFalse(self.scan()["rules"][0]["test_candidates"])

    def test_unsupported_cycles_and_bad_syntax(self):
        self.put("broken.py", "x = (")
        self.put("forms.py", "X = [X]*10\nclass Item(forms.Form):\n    title=forms.CharField(choices=X)")
        report = self.scan()
        self.assertEqual({x["reason"] for x in report["gaps"]}, {"dynamic-option", "parse"})

    def test_trait_merge_override_and_unset(self):
        helper = self.put("src/checks.php", r"""<?php namespace Domain;
trait Checks {
    function base() {return ['qty'=>'required|integer|min:2', 'summary'=>'required'];}
    function shared() {
        $limit = unknown();
        return array_merge($this->base(), ['summary'=>'nullable', 'title'=>'string|max:7']);
    }
}""")
        self.put("app/requests.php", r"""<?php namespace Input;
use Domain\Checks as Shared;
class CreateRowRequest {
    use Shared;
    function rules() {return $this->shared();}
}
class UpdateRowRequest {
    use Shared;
    function rules() {$r = $this->shared(); unset($r['summary'], $r['qty']); return $r;}
}""")
        report = self.scan()
        self.assertEqual([(r["field"], r["rule"], r["action"]) for r in report["rules"]],
                         [("qty", "required", "create"), ("qty", "min", "create"),
                          ("summary", "nullable", "create"), ("title", "max_length", "create"),
                          ("title", "max_length", "update")])
        self.assertTrue(all("src/checks.php" in [e["file"] for e in row["evidence"]]
                            for row in report["rules"]))
        helper.write_text(helper.read_text().replace("max:7", "max:8"))
        self.assertEqual(self.scan()["rules"][-1]["value"], 8)
        helper.unlink()
        self.assertEqual(self.scan()["rules"], [])

    def test_recursion_and_dynamic_removal_are_not_trusted(self):
        self.put("input.php", """class A {
            function rules() {return $this->rules();}
        }
        class B {
            function rules() {$a=['code'=>'required']; unset($a[$key]); return $a;}
        }""")
        report = self.scan()
        self.assertEqual(len(report["gaps"]), 2)
        self.assertFalse(report["rules"])

    def test_enum_case_name_and_only_a_review_candidate(self):
        self.put("app/types.php", r"""<?php namespace Domain; enum Side {case LEFT; case RIGHT;}""")
        self.put("app/CardRequest.php", r"""<?php namespace Api;
use Domain\Side;
class CardRequest {function rules() {
return ['side'=>[Rule::in([Side::LEFT->name,Side::RIGHT->name])]];}}""")
        self.put("tests/CardTest.php", """function test_invalid_side(){
            $this->post(['side'=>'other'])->assertJsonValidationErrors(['side']);}""")
        report = self.scan()
        entry = report["rules"][0]
        self.assertEqual(entry["value"], ["LEFT", "RIGHT"])
        self.assertEqual(entry["test_candidates"][0]["line"], 2)
        self.assertEqual(entry["evidence"][0]["file"], "app/types.php")
        self.put("app/UseCard.php", r"""<?php namespace Action;
use Api\CardRequest;
class CheckCard {function inspect(CardRequest $input) {return false;}}""")
        self.assertEqual(self.scan()["rules"][0]["consumers"][0]["line"], 3)

    def test_nested_enum_uses_codes_not_labels(self):
        self.put("model.py", """class Area(models.Model):
    class Compass(models.TextChoices):
        EAST = 'E', _('East')
        WEST = 'W', _('West')
    heading = models.CharField(choices=Compass.choices)
""")
        self.assertEqual(self.scan()["rules"][0]["value"], ["E", "W"])

    def test_conversion_and_unique_exception_need_review(self):
        self.put("app/UpdateCodeRequest.php", """class UpdateCodeRequest {
function getAll() {
   if ($condition) {$fields = ['code' => ['code','convertString']];}
   return $this->getAllData($fields);
}
function rules() {
   if ($lookup) {$entity = Item::first();}
   return ['code'=>sprintf('min:2|max:10|unique:cards,code,%d',$entity->id),
           'extra'=>sprintf('max:%d',$entity->id)];
}}""")
        report = self.scan()
        self.assertEqual([(r["rule"], r["value"]) for r in report["rules"]],
                         [("min_length", 2), ("max_length", 10), ("unique", True)])
        self.assertIn("check-unique-exception", {g["reason"] for g in report["gaps"]})
        self.assertIn("check-conversion-scope", {g["reason"] for g in report["gaps"]})

    def test_conditional_return_requires_review(self):
        self.put("request.php", """class StoreRequest {
function rules() {
    if ($condition) {return [];}
    return ['code'=>'required'];
}}""")
        self.assertFalse(self.scan()["rules"])

    def test_local_choice_constants(self):
        self.put("forms.py", """class SortForm(forms.Form):
    RED, BLUE = ('r', 'b')
    COLORS = ((RED, 'Red'), (BLUE, 'Blue'))
    color = forms.ChoiceField(choices=COLORS, required=False)
""")
        self.assertEqual(self.scan()["rules"][0]["value"], ["r", "b"])

    def test_two_paths_keep_only_shared_constraints(self):
        self.put("app/RateRequest.php", """class RateRequest {
function rules() {
  $r = ['amount' => 'required|numeric'];
  if ($byWeight) {$r = array_merge($r, ['amount' => 'required|numeric|min:2']);}
  return $r;
}}""")
        report = self.scan()
        self.assertEqual([(r["rule"], r["action"]) for r in report["rules"]], [("required", "both")])
        self.assertTrue(report["gaps"])

    def test_early_return_distinguishes_create_and_nested_key(self):
        self.put("app/Length.php", """class Length {public const SIZE = 16;}""")
        self.put("app/CodeRequest.php", """class CodeRequest {
function rules() {
   $r = ['rows.*.code'=>['string','max:'.Length::SIZE]];
   if ($this->id) {return $r;}
   $r['reference'] = 'required';
   return $r;
}}""")
        result = self.scan()["rules"]
        self.assertEqual({(r["field"],r["value"],r["action"]) for r in result},
                         {("rows.*.code", 16, "both"), ("reference", True, "create")})
        self.assertTrue(any(r["evidence"] for r in result))

    def test_class_constants_exported_from_a_package(self):
        self.put("app/kinds/__init__.py", """class Direction:
    UP='up'
    CHOICES=[(UP,'Up')]
""")
        self.put("app/kinds/models.py", """from . import Direction
class Arrow(models.Model):
    direction = models.CharField(choices=Direction.CHOICES)
""")
        row = self.scan()["rules"][0]
        self.assertEqual(row["value"], ["up"])
        self.assertEqual(row["evidence"][0]["file"], "app/kinds/__init__.py")

    def test_cli_produces_auditable_cases(self):
        self.put("model.py", "class Item(models.Model):\n    title=models.CharField(max_length=6)")
        output = subprocess.check_output([sys.executable, "-B", SCRIPTS / "business_rules.py", self.root])
        result = json.loads(output)
        self.assertEqual(result["rules"], extract(self.root)["rules"])
        self.assertEqual(list(challenges(result)), result["challenges"])


if __name__ == "__main__":
    unittest.main()
