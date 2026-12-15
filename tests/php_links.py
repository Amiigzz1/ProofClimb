"""Cross-file PHP rule anchors without a PHP interpreter or a framework."""
import hashlib
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from business_rules import RuleIndex


class ConstantKeys(unittest.TestCase):
    def setUp(self):
        home = TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name)
        self.index = RuleIndex()

    def write(self, name, source):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source, encoding="utf8")
        return path

    def scan(self):
        return self.index.scan(self.root)

    def test_public_alias_and_precise_line(self):
        path = self.write("lib/Fields.php", r"""<?php namespace Library;
interface Fields {
    public const string HEADLINE = 'title';
    public const int WIDTH = 60;
}""")
        self.write("app/Form.php", r"""<?php namespace Inbox;
use Library\Fields as Keys;
class CreateArticleRequest {
    function rules() {
        return [
            Keys::HEADLINE => ['required','string','max:'.Keys::WIDTH],
        ];
    }
}""")
        rows = self.scan()["rules"]
        self.assertEqual([(r["field"], r["rule"], r["value"]) for r in rows],
                         [("title", "required", True), ("title", "max_length", 60)])
        self.assertEqual(rows[1]["line"], 6)
        self.assertEqual([a["line"] for a in rows[0]["evidence"]], [3])
        self.assertEqual(rows[1]["action"], "create")
        self.assertEqual([(a["file"], a["line"]) for a in rows[1]["evidence"]],
                         [("lib/Fields.php", 3), ("lib/Fields.php", 4)])
        self.assertTrue(all(a["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
                            for a in rows[1]["evidence"]))

    def test_key_change_relinks_same_size_then_deletion_blocks(self):
        initial = "class Inputs {const KEY='title';}"
        keys = self.write("Inputs.php", initial)
        self.write("Request.php", "class R {function rules(){return [Inputs::KEY=>'required'];}}")
        old = self.scan()["rules"][0]
        self.assertEqual(self.scan()["rules"][0], old)
        keys.write_text(initial.replace("title", "label"), encoding="utf8")
        changed = self.scan()["rules"][0]
        self.assertEqual(changed["field"], "label")
        self.assertNotEqual(old["evidence"], changed["evidence"])
        keys.unlink()
        report = self.scan()
        self.assertFalse(report["rules"])
        self.assertTrue(report["gaps"])

    def test_self_parent_and_chained_declarations(self):
        self.write("Base.php", r"""namespace Book;
class BaseForm { public const CAPTION = \Labels\Key::NAME; }""")
        self.write("Definitions.php", r"""namespace Labels;
class Key {const OTHER = 'other', NAME = 'caption';}""")
        self.write("Form.php", r"""namespace Book;
class StorePostRequest extends BaseForm {
    private const HEAD = parent::CAPTION;
    function rules() {return [self::HEAD => 'nullable'];}
}""")
        item, = self.scan()["rules"]
        self.assertEqual(item["field"], "caption")
        self.assertEqual({(r["file"], r["line"]) for r in item["evidence"]},
                         {("Base.php", 2), ("Form.php", 3), ("Definitions.php", 2)})

    def test_shadowing_and_unset(self):
        self.write("Definitions.php", "class Tags {const LABEL='title', VALUE='code';}")
        self.write("Form.php", """class UpdateRequest {
    function rules() {
        $r=['title'=>'required', Tags::LABEL=>'nullable', Tags::VALUE=>'required'];
        unset($r[Tags::VALUE]);
        return $r;
    }
}""")
        self.assertEqual([(r["field"], r["rule"]) for r in self.scan()["rules"]], [("title", "nullable")])

    def test_ambiguous_names_require_review(self):
        source = r"""namespace A; interface Rules {const CODE='name';}"""
        self.write("one/Definitions.php", source)
        self.write("two/Definitions.php", source.replace("'name'", "'note'"))
        self.write("one/Req.php", r"""namespace B;
use A\Rules;
class Change {function rules(){return [Rules::CODE=>'required'];}}""")
        self.assertFalse(self.scan()["rules"])

    def test_unavailable_and_late_bound_constants(self):
        self.write("Form.php", "class Change {function rules(){return [Fields::NAME=>'required'];}}")
        for declaration in ["private const NAME='label';", "protected const NAME='label';",
                            "const NAME=self::NEXT, NEXT=self::NAME;", "const NAME=static::CODE;",
                            "const NAME='prefix'.'suffix';", "const NAME='hidden_token';",
                            "const NAME='a', NAME='b';", "const NAME=read_config();"]:
            with self.subTest(declaration=declaration):
                self.write("Names.php", "class Fields {" + declaration + "}")
                self.assertFalse(self.scan()["rules"])

    def test_bound_on_deep_constant_chains(self):
        self.write("Form.php", "class Change {function rules(){return [Fields::K0=>'required'];}}")
        body = "".join(f"const K{i}=self::K{i+1};" for i in range(32))
        self.write("Definitions.php", "class Fields {" + body + "const K32='label';}")
        self.assertFalse(self.scan()["rules"])

    def test_delegated_scope_and_evidence(self):
        self.write("Definitions.php", r"""namespace Kit;
interface Keys {const ITEM='product';}""")
        self.write("rules/Shared.php", r"""namespace Rules;
use Kit\Keys as Input;
trait Shared {
    function base() {return [Input::ITEM=>'required'];}
}""")
        self.write("Form.php", r"""namespace App;
use Rules\Shared;
class Request {
    use Shared;
    function rules() {return $this->base();}
}""")
        item, = self.scan()["rules"]
        self.assertEqual(item["field"], "product")
        self.assertEqual(item["line"], 5)
        self.assertEqual([(r["file"], r["line"]) for r in item["evidence"]],
                         [("Definitions.php", 2), ("rules/Shared.php", 4)])

    def test_route_merge_is_bound_to_destination(self):
        self.write("UpdateRequest.php", """class UpdateRequest {
    function rules() {return ['product_id'=>'required', 'title'=>'required'];}
    function prepareForValidation() {
        $this->merge(['product_id'=>$this->route('product')]);
    }
}""")
        first, other = self.scan()["rules"]
        self.assertEqual(first["evidence"][0]["line"], 4)
        self.assertFalse(other["evidence"])

    def test_conditional_or_overwritten_route_is_not_evidence(self):
        for statement in ["if ($ok) {$this->merge(['code'=>$this->route('code')]);}",
                          "$this->merge(['code'=>$this->route('code'), 'code'=>'fixed']);",
                          "$this->merge(['code'=>$this->route($which)]);"]:
            with self.subTest(statement=statement):
                self.write("Form.php", """class R {
    function rules() {return ['code'=>'required'];}
    function prepareForValidation() {""" + statement + "}}")
                self.assertFalse(self.scan()["rules"][0]["evidence"])

    def test_namespace_prefix_and_absolute_consumer(self):
        self.write("Definitions.php", r"""namespace App\Forms;
class EditRowRequest { function rules(){return ['title'=>'required'];} }""")
        self.write("actions/Apply.php", r"""namespace Workers;
use App\Forms as Inputs;
class Apply {
    function edit(Inputs\EditRowRequest $form) {return $form;}
    function copy(\App\Forms\EditRowRequest $form) {return $form;}
    function wrong(Other\EditRowRequest $form) {return $form;}
}""")
        rule, = self.scan()["rules"]
        self.assertEqual([(ref["file"], ref["line"]) for ref in rule["consumers"]],
                         [("actions/Apply.php", 4), ("actions/Apply.php", 5)])

    def test_nested_branches_keep_only_common_directives(self):
        self.write("SaveRequest.php", """class SaveRequest {
    function rules() {
        $r = ['days'=>'nullable','code'=>['required','string','min:1'], 'owner'=>'required'];
        $account = Lookup::find($this->id);
        if ($account) {
            if ($account->active) { $r['days'] = 'required'; };
        }
        if ($this->urgent) {
            $r['code'] = [
                'required', 'string', 'min:2',
            ];
        }
        return $r;
    }
}""")
        report = self.scan()
        self.assertEqual([(r["field"], r["rule"]) for r in report["rules"]],
                         [("code", "required"), ("owner", "required")])
        self.assertIn(10, [r["line"] for r in report["rules"][0]["evidence"]])
        self.assertIn("check-branch-scope", [g["reason"] for g in report["gaps"]])

    def test_effectful_setup_is_not_ignored(self):
        for setup in ("$x = alter($r);", "$x = &$r;", "$r = rewrite();", "$x = ($r=[]);"):
            with self.subTest(setup=setup):
                self.write("Request.php", "class R {function rules() {$r=['x'=>'required'];"
                           + setup + "return $r;}}")
                self.assertFalse(self.scan()["rules"])

    def test_scoped_lookup_keeps_prefix_and_rejects_unknown_operators(self):
        self.write("Form.php", """class CreateCardRequest {
    function rules() {
        return [
            'team' => 'required|integer|exists:teams,id,unit,' . $this->office()->id,
            'desk' => 'required|exists:desks,id,unit,' . $future ? 'nullable' : 'required',
            'cost' => 'required|numeric|min:' . $this->dynamic(),
            'size' => 'sometimes|required|exists:sizes,id,zone,' . $this->branch,
        ];
    }
}""")
        report = self.scan()
        self.assertEqual([(r["field"], r["rule"]) for r in report["rules"]], [("team", "required")])
        self.assertTrue(report["gaps"])

    PARENT = r"""namespace Kit;
class ValidatorBase {
    private const HANDLERS = ['topic'=>true, 'area'=>true, 'owner'=>true];
    function supplement($input) {
        $result = $input;
        foreach ($this->all() as $column => $v) {
            if ($column === 'owner') {continue;}
            if (isset(self::HANDLERS[$column]) && !$this->provided($column, $result)) {
                $result = $this->{$column}($result);
            }
        }
        return $result;
    }
    private function provided($column, array $m) {
        return array_key_exists($column, $m);
    }
    private function topic($items) {
        $items['topic'] = [
            'nullable', 'sometimes',
        ];
        return $items;
    }
    private function area($items) {$items['area']='required'; return $items;}
    private function owner($items) {$items['owner']='nullable'; return $items;}
    private function other($items) {$items['other']='nullable'; return $items;}
}"""
    CHILD = r"""namespace Input;
use Kit\ValidatorBase;
class StorePostRequest extends ValidatorBase {
    function rules() {
        $fields = ['title'=>'required'];
        return $this->supplement($fields);
    }
}"""

    def test_missing_key_dispatch_is_scoped_and_anchored(self):
        self.write("ValidatorBase.php", self.PARENT)
        self.write("StorePostRequest.php", self.CHILD)
        report = self.scan()
        self.assertEqual([(r["field"], r["rule"]) for r in report["rules"]],
                         [("title", "required"), ("topic", "nullable")])
        item = report["rules"][1]
        self.assertEqual(item["line"], 6)
        self.assertIn(("ValidatorBase.php", 19), [(a["file"], a["line"]) for a in item["evidence"]])
        self.assertIn("input-dependent-dispatch", [g["reason"] for g in report["gaps"]])

    def test_dispatch_does_not_override_a_local_key(self):
        self.write("ValidatorBase.php", self.PARENT)
        self.write("StorePostRequest.php", self.CHILD.replace("'title'", "'topic'"))
        item, = self.scan()["rules"]
        self.assertEqual((item["field"], item["rule"]), ("topic", "required"))

    def test_unguarded_or_ambiguous_helper_causes_review(self):
        self.write("StorePostRequest.php", self.CHILD)
        for body in [self.PARENT.replace("!$this->", "$this->"),
                     self.PARENT.replace("array_key_exists($column, $m)", "false"),
                     self.PARENT.replace("return $result;", "return other($result);")]:
            with self.subTest(wrapper=body):
                self.write("ValidatorBase.php", body)
                report = self.scan()
                self.assertFalse(report["rules"])
                self.assertTrue(report["gaps"])

    def test_static_local_with_conditional_field(self):
        self.write("Form.php", """class LoanRequest {
    public static function listRules() {
        $state=lookup();
        $r=['loan'=>'required'];
        if ($state) {$r['duration']='required';}
        return $r;
    }
    function rules(){return static::listRules();}
}""")
        report = self.scan()
        entry, = report["rules"]
        self.assertEqual((entry["field"], entry["line"]), ("loan", 4))
        self.assertEqual(entry["evidence"][0]["line"], 8)
        self.assertIn("check-late-static-binding", {g["reason"] for g in report["gaps"]})

    def test_late_static_and_external_scope_must_be_resolved(self):
        scenarios = [
            "abstract class X {static function a(){return ['a'=>'required'];}"
            " function rules(){return static::a();}}",
            "class X {function a(){return ['a'=>'required'];} function rules(){return static::a();}}",
            "class X {function rules(){return static::missing();}}",
            "class A {private static function get(){return ['a'=>'required'];}}"
            "class X {function rules(){return A::get();}}",
            "class A {public static function get($v){return ['a'=>'required'];}}"
            "class X {function rules(){return A::get();}}",
        ]
        for source in scenarios:
            with self.subTest(source=source):
                self.write("Input.php", source)
                self.assertFalse(self.scan()["rules"])

    def test_merged_helper_optional_prefix_and_conditional_overwrite(self):
        self.write("Bounds.php", r"""namespace Lib;
class Bounds {
    public static function limits(string $part='row.'): array {
        return ["{$part}subject"=>'required','label'=>'nullable'];
    }
}""")
        self.write("Save.php", r"""namespace Input;
use Lib\Bounds as Checks;
class Save {
    function rules(){
        return array_merge($this->base(), Checks::limits(),
            $flag ? ['label'=>'required','side'=>'nullable'] : [],
            $flag ? ['tag'=>'required|string'] : ['tag'=>'required|integer']);
    }
    private function base(){return ['code'=>'required']+['code'=>'nullable'];}
}""")
        result = self.scan()["rules"]
        self.assertEqual({(r["field"],r["rule"]) for r in result},
                         {("row.subject","required"), ("code","required"), ("tag","required")})
        entry = next(x for x in result if x["field"] == "row.subject")
        self.assertTrue(any(ref["file"]=="Bounds.php" and ref["line"]==4 for ref in entry["evidence"]))

    def test_ternary_common_limits_only(self):
        self.write("Request.php", """class RateRequest {
    function rules(){
        $terms = option()?->active
            ? ['nullable','string','max:16']
            : ['required','string','max:16'];
        return ['rate'=>$terms, 'tag'=>$flag ? 'sometimes|required' : 'required'];
    }
}""")
        entry, = self.scan()["rules"]
        self.assertEqual((entry["field"],entry["rule"],entry["value"]), ("rate","max_length",16))
        self.assertEqual([r["line"] for r in entry["evidence"]], [4,5])


if __name__ == "__main__":
    unittest.main()
