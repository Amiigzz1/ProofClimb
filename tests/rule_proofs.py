"""Regression tests for traceable declarations and scoped candidate assertions."""
from pathlib import Path
from tempfile import TemporaryDirectory
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from business_rules import RuleIndex


ENUM = """from enum import nonmember as skip
class States(models.TextChoices):
    OPEN = "op", _("Open request")
    READY = "ready", _("Ready to proceed")
    metadata = skip(("supplementary",))
    @classmethod
    def size(cls):
        return max(len(v) for v in cls.values)
"""
OWNER = """from .export import Status
class Ticket(models.Model):
    status = models.CharField(
        max_length=Status.size(),
        choices=Status.choices)
"""


class TraceTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.index = RuleIndex()

    def put(self, name, source):
        f = self.root / name
        f.parent.mkdir(exist_ok=True, parents=True)
        f.write_text(source, encoding="utf8")
        return f

    def scan(self):
        return self.index.scan(self.root)["rules"]

    def enum_files(self):
        self.put("models/ticket.py", OWNER)
        self.put("models/export.py", "from .codes import States as Status\n")
        return self.put("models/codes.py", ENUM)

    def test_reexported_enum_and_width_evidence(self):
        self.enum_files()
        rows = {r["rule"]: r for r in self.scan()}
        self.assertEqual(rows["choices"]["value"], ["op", "ready"])
        self.assertEqual(rows["max_length"]["value"], 5)
        locations = {(e["file"], e["line"]) for e in rows["max_length"]["evidence"]}
        self.assertTrue({("models/export.py", 1), ("models/codes.py", 8),
                         ("models/ticket.py", 4), ("models/codes.py", 4)} <= locations)

    def test_edit_import_without_editing_caller(self):
        path = self.enum_files()
        original = self.scan()
        path.write_text(ENUM.replace("ready", "queued"), encoding="utf8")
        current = self.scan()
        self.assertEqual(original[0]["sha256"], current[0]["sha256"])
        self.assertEqual(current[0]["value"], 6)
        self.assertNotEqual(original[0]["evidence"], current[0]["evidence"])
        path.unlink()
        self.assertEqual([r["rule"] for r in self.scan()], ["required"])

    def test_unsupported_computations_are_not_guessed(self):
        f = self.enum_files()
        for code in (ENUM.replace("v in cls.values", "v in cls.values if v"),
                     ENUM.replace("len(v)", "len(v)+1"), ENUM.replace("@classmethod", "@staticmethod"),
                     ENUM + "\nmax = fake\n", ENUM.replace("max(", "custom(")):
            f.write_text(code, encoding="utf8")
            self.assertNotIn("max_length", [r["rule"] for r in self.scan()])

    def test_no_project_code_even_on_multihop_calls(self):
        self.enum_files()
        self.put("models/size.py", "from .codes import States\ndef bound():\n    return States.size()")
        self.put("models/ticket.py", "from .size import bound\n" + OWNER.replace("Status.size()", "bound()"))
        self.assertEqual(self.scan()[0]["value"], 5)
        flag = self.root / "flag"
        self.put("models/size.py", f"def bound():\n    open({str(flag)!r}, 'w')\n    return 5")
        self.assertNotIn("max_length", [r["rule"] for r in self.scan()])
        self.assertFalse(flag.exists())

    def test_unresolved_enum_members_and_cycles(self):
        f = self.enum_files()
        f.write_text(ENUM.replace("from enum", "from other"), encoding="utf8")
        self.assertEqual([r["rule"] for r in self.scan()], ["required"])
        self.put("models/export.py", "from .other import Status")
        self.put("models/other.py", "from .export import Status")
        self.assertEqual([r["rule"] for r in self.scan()], ["required"])

    def test_duplicate_and_blank_have_different_assertions(self):
        self.put("src/event.py", "class Event(models.Model):\n    label=models.CharField(unique=True)")
        test = self.put("tests/test_event.py", """def test_event_label_duplicate():
    EventFactory(label='x')
    with pytest.raises(IntegrityError):
        Event.objects.create(label='x')

def test_empty():
    event = Event(label="")
    with pytest.raises(ValidationError) as error:
        event.full_clean()
    assert error.value.message_dict == {"label": ["invalid"]}
""")
        rows = {r["rule"]: r for r in self.scan()}
        self.assertEqual(rows["unique"]["test_candidates"][0]["line"], 3)
        self.assertEqual(rows["required"]["test_candidates"][0]["line"], 10)
        test.write_text(test.read_text().replace("Event(", "Another(").replace("Event.objects", "Another.objects"))
        self.assertFalse(any(r["test_candidates"] for r in self.scan()))

    def test_missing_field_does_not_cross_methods_or_actions(self):
        self.put("app/EditItemRequest.php", "class EditItemRequest {function rules(){return ['title'=>'required'];}}")
        case = """class ItemTest {
        function testEditMissingTitle() {
            $r=$this->patchJson('/Item',['qty'=>2]);
            $this->assertUnprocessable($r);
        }}"""
        f = self.put("tests/ItemTest.php", case)
        self.assertEqual(self.scan()[0]["test_candidates"][0]["signal"], "omitted-input")
        for old, new in [("patchJson", "postJson"), ("$r);", "$other);"), ("qty", "title"),
                         ("Item'", "Other'"), ("assertUnprocessable", "assertNotFound")]:
            f.write_text(case.replace(old, new))
            self.assertFalse(self.scan()[0]["test_candidates"])

    def test_imported_decimal_limit_is_exact_or_unresolved(self):
        self.put("rates.py", """from decimal import Decimal as Amount
class Rate(models.Model):
    units=models.DecimalField(validators=[MinValueValidator(Amount("0.00")),
        MaxValueValidator(limit_value=Amount("12.5"))])
    score=models.DecimalField(validators=[MinValueValidator(Amount("1.00000000000000001"))])
""")
        self.assertEqual([(r["rule"], r["value"]) for r in self.scan() if r["rule"] in ("min", "max")],
                         [("min", 0), ("max", 12.5)])

    def test_api_readback_is_limited_to_its_owner_and_valid_option(self):
        self.put("src/models.py", """class Batch(models.Model):
    tag=models.CharField(null=True, blank=True)
    status=models.CharField(choices=['new', 'done'])
class Another(models.Model):
    status=models.CharField(choices=['new'])
""")
        self.put("tests/test_export.py", """def test_state():
    row = Batch.objects.get(pk=2)
    assert row.tag is None
    assert row.status == "new"
    assert row.status == "invalid"
    row = unrelated()
    assert row.status == "new"
""")
        hits = [(r["owner"], r["rule"], e["line"]) for r in self.scan() for e in r["test_candidates"]]
        self.assertEqual(hits, [("Batch", "nullable", 3), ("Batch", "choices", 4)])

    def test_status_candidate_checks_body_response_and_operation(self):
        self.put("app/CreateTaskRequest.php", "class CreateTaskRequest {function rules(){return ['team_id'=>'required'];}}")
        code = """class TaskTest {function test_create_without_team_id_returns_422() {
             $res=$this->postJson('/api/tasks',['label'=>'test']);
             $res->assertStatus(422);
        }}"""
        f = self.put("tests/TaskTest.php", code)
        self.assertEqual(self.scan()[0]["test_candidates"][0]["line"], 3)
        for text in [code.replace("label", "team_id"), code.replace("$res->", "$other->"),
                     code.replace("(422)", "(201)"), code.replace("postJson", "patchJson")]:
            f.write_text(text)
            self.assertFalse(self.scan()[0]["test_candidates"])

    def test_session_errors_and_choice_examples_are_scoped(self):
        self.put("app/OrderRequest.php", """class OrderRequest {
            function rules() {return ['mode'=>'required|in:home,desk', 'ref'=>'required'];}}""")
        self.put("tests/OrderTest.php", """class OrderTest {
            function test_post() {
                $this->post('/orders', ['ref'=>'wrong'])->assertSessionHasErrors(['mode','ref']);
            }
            function test_saved() {
                $this->assertSame('home', $order->mode);
                $this->assertSame('absent', $order->mode);
            }
        }""")
        hits = [(r["field"], r["rule"], e["line"]) for r in self.scan() for e in r["test_candidates"]]
        self.assertEqual(hits, [("mode", "required", 3), ("mode", "choices", 6)])

    def test_multiline_validator_points_to_exact_check(self):
        self.put("src/item.py", """class Ticket(models.Model):
    title = models.CharField(
        validators=[
            MinLengthValidator(3),
        ])
""")
        hit = next(r for r in self.scan() if r["rule"] == "min_length")
        self.assertEqual(hit["line"], 2)
        self.assertEqual([ref["line"] for ref in hit["evidence"]], [4])

    def test_paired_requests_must_share_endpoint_and_actor(self):
        self.put("app/StoreBoxRequest.php", "class StoreBoxRequest {function rules(){return ['label'=>'required'];}}")
        test = """class BoxTest {function testCreate(){
        $r=$this->as($user)->postJson('/Boxes',[]);
        $this->assertUnprocessable($r);
        $r=$this->as($user)->postJson('/Boxes',['label'=>'sample']);
        $this->assertCreated($r);
        }}"""
        f = self.put("tests/BoxTest.php", test)
        self.assertEqual(self.scan()[0]["test_candidates"][0]["signal"], "paired-input")
        for replacement in (test.replace("$user", "$other", 1), test.replace("/Box", "/different/Box", 1)):
            f.write_text(replacement)
            self.assertFalse(self.scan()[0]["test_candidates"])


if __name__ == "__main__":
    unittest.main()
