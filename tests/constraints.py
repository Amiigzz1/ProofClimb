"""Source contracts and negative controls, using only the standard library."""
from pathlib import Path
from tempfile import TemporaryDirectory
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from business_rules import RuleIndex, extract
from rule_trials import changed_rules, design, run


class Constraints(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.index = RuleIndex()

    def put(self, text, file="models.py"):
        (self.root / file).write_text(text, encoding="utf8")

    def scan(self):
        return self.index.scan(self.root)

    def values(self, name, rule):
        return [r["value"] for r in self.scan()["rules"] if r["field"] == name and r["rule"] == rule]

    def test_imported_configuration_and_branch_changes(self):
        self.put("SIZES={'bar':7}\n", "settings.py")
        self.put("""from settings import SIZES as sizes
class Menu(models.Model):
    a = models.CharField(max_length=sizes['bar']*3+1)
    b = models.CharField(max_length=8 if enabled else 8)
    c = models.CharField(max_length=8 if enabled else 9)
""")
        first = self.scan()
        self.assertEqual(self.values("a", "max_length"), [22])
        self.assertEqual(self.values("b", "max_length"), [8])
        self.assertFalse(self.values("c", "max_length"))
        self.put("SIZES={'bar':8}\n", "settings.py")
        after = self.scan()
        delta = changed_rules(first, after)
        self.assertEqual(len(delta["selected"]), 1)
        self.assertEqual(len(delta["previous_only"]), 1)
        row = after["rules"][delta["selected"][0]]
        self.assertEqual(row["value"], 25)
        self.assertEqual(row["evidence"][0]["file"], "settings.py")

    def test_deleted_reference_expands_review(self):
        self.put("class Limits:\n    WIDTH=15\n", "bounds.py")
        self.put("from bounds import Limits\nclass Product(models.Model):\n    label = models.CharField(max_length=Limits.WIDTH)")
        before = self.scan()
        self.assertEqual(self.values("label", "max_length"), [15])
        (self.root / "bounds.py").unlink()
        self.assertTrue(changed_rules(before, self.scan())["expanded"])
        self.assertFalse(self.values("label", "max_length"))

    def test_dynamic_config_does_not_leak_or_guess(self):
        for change in ("if active: SIZE['tag']=10", "SIZE.update(other)", "SIZE = {}"):
            self.put("SIZE={'tag':7}\n" + change + "\nclass Box(models.Model):\n    label=models.CharField(max_length=SIZE['tag'])")
            self.assertFalse(self.values("label", "max_length"))
        for expr in ("1 // 0", "2**999", "True + 5", "1 << 20", "1.5 * 4", "None + 3"):
            self.put("class Bin(models.Model):\n    label = models.CharField(max_length=" + expr + ")")
            self.assertFalse(self.values("label", "max_length"))

    def test_abstract_overrides_and_chain_assignment(self):
        self.put("""class Line(models.Model):
    width=models.IntegerField(null=True)
    class Meta:
        abstract=True
""", "base.py")
        self.put("""from base import Line
class Block(Line): pass
class Other(Line): width=length=None
class Small(Line): width=models.IntegerField(blank=True)
""")
        rows = [r for r in self.scan()["rules"] if r["rule"] == "nullable"]
        self.assertEqual({r["owner"] for r in rows}, {"Line", "Block"})
        derived = next(r for r in rows if r["owner"] == "Block")
        self.assertEqual(derived["line"], 2)
        self.assertEqual({e["file"] for e in derived["evidence"]}, {"base.py"})

    def test_joint_and_conditional_are_not_single_column(self):
        self.put("""class Batch(models.Model):
    row = models.IntegerField()
    lot = models.IntegerField()
    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['lot','row'], name='pair'),
            models.UniqueConstraint(fields=['row'], condition=active, name='maybe'),
            models.UniqueConstraint(fields=['lot'], name='global_key'),
        ]
        unique_together=(('missing','row'),)
""")
        report = self.scan()
        self.assertEqual(self.values("lot", "unique"), [True])
        self.assertFalse(self.values("row", "unique"))
        self.assertEqual([x["fields"] for x in report["group_constraints"]], [["lot", "row"]])
        self.assertEqual({g["reason"] for g in report["gaps"]}, {"unknown-unique-field", "conditional-unique"})

    def test_numeric_choices_and_blank_default(self):
        self.put("""class Unit(models.Model):
    ONE=1
    TWO=2
    kind=models.IntegerField(choices=((ONE, 'One'),(TWO, 'Two')), default=1, null=True)
""")
        report = self.scan()
        row = next(r for r in report["rules"] if r["rule"] == "required")
        self.assertTrue(row["has_default"] and row["allows_null"])
        checks = {c["identity"]["rule"]: c["cases"] for c in design(report)["checks"]}
        self.assertFalse(any(c["probe"] == "omitted" for c in checks["required"]))
        self.assertEqual([c["value"] for c in checks["choices"]], [1, 2, 0])

    def test_typed_conflicts_do_not_generate_probes(self):
        self.put("""class Unit(models.Model):
    kind=models.IntegerField(choices=[(1,'One')])
    kind=models.CharField(choices=[('1','First')])
""")
        report = self.scan()
        self.assertTrue(report["conflicts"])
        self.assertNotIn("choices", [x["identity"]["rule"] for x in design(report)["checks"]])

    def test_owner_and_operation_on_readback(self):
        self.put("""class Shared(models.Model):
    class Stage(models.TextChoices):
        GREEN = 'go', 'Go'
class Ramp(models.Model):
    stage=models.CharField(choices=Shared.Stage.choices)
    rank=models.IntegerField(null=True)
""")
        self.put("""class Check(TestCase):
    def test_status(self):
        result=Ramp.objects.get()
        self.assertEqual(result.stage, Shared.Stage.GREEN)
        self.assertEqual(result.stage, Other.Stage.GREEN)
        result.rank=None
        self.assertIsNone(result.rank)
        result.refresh_from_db()
        self.assertIsNone(result.rank)
""", "tests.py")
        rows = {r["rule"]: r for r in self.scan()["rules"] if r["test_candidates"]}
        self.assertEqual([v["line"] for v in rows["choices"]["test_candidates"]], [4])
        self.assertEqual([v["line"] for v in rows["nullable"]["test_candidates"]], [9])

    def test_seed_has_to_be_live(self):
        self.put("class Box(models.Model):\n    label=models.CharField(unique=True)")
        for statement, count in (("seed.delete()", 0), ("x=1", 1)):
            self.put("""class Checks(TestCase):
    def test_create(self):
        seed=Box.objects.create(label='sample')
        %s
        r=self.client.post('/boxes/', {'label':'sample'})
        self.assertEqual(r.status_code, 400)
""".replace("        %s", "        " + statement), "tests.py")
            unique = next(r for r in self.scan()["rules"] if r["rule"] == "unique")
            self.assertEqual(len(unique["test_candidates"]), count)

    def test_roundtrip_needs_the_actual_posted_field(self):
        self.put("class Page(models.Model):\n    color=models.CharField(choices=['red','blue'])")
        for assign, code, count in (("", 201, 1), ("c='green'", 201, 0), ("", 400, 0)):
            self.put(f"""class Checks(TestCase):
    def test_create(self):
        for c in ['red','blue']:
            {assign or "x=1"}
            r=self.client.post('/pages/', data={{'color':c}})
            self.assertEqual(r.status_code, {code})
            d=r.json()
            self.assertEqual(d['color'], c)
""", "tests.py")
            choice = next(r for r in self.scan()["rules"] if r["rule"] == "choices")
            self.assertEqual(len(choice["test_candidates"]), count)

    def test_php_null_response_matches_route_and_action(self):
        self.put("""class UpdateBoardRequest {
            function rules(){return ['parent_id'=>'nullable'];}
        }""", "Requests.php")
        for verb, route, value, n in (("put", "boards", "null", 1), ("post", "boards", "null", 0),
                                      ("put", "pages", "null", 0), ("put", "boards", "1", 0)):
            self.put("""class BoardTest {
              function testMove(){
                $this->%s('/%s', ['parent_id'=>%s])
                     ->assertJsonPath('parent_id', null);
              }
            }""" % (verb, route, value), "BoardTest.php")
            self.assertEqual(len(self.scan()["rules"][0]["test_candidates"]), n)

    def test_too_deep_base_is_not_followed(self):
        self.put("class C(" + "x."*1100 + "Y): pass")
        self.assertFalse(self.scan()["rules"])

    def test_mutated_snapshot_invalidates_verification(self):
        self.put("class Product(models.Model):\n    size=models.IntegerField(max_value=7)")
        report = extract(self.root)
        plan = design(report)
        class Mutated:
            calls = 0

            def scan(self, root):
                self.calls += 1
                result = extract(root)
                if self.calls > 1:
                    result["rules"][0]["value"] = 42
                return result

        with self.assertRaises(ValueError):
            run(self.root, plan, plan["pin"], lambda items: [True]*len(items), index=Mutated())


if __name__ == "__main__":
    unittest.main()
