"""Trace scoped lookups, variable assignments, config keys and inherited forms."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from business_rules import RuleIndex


class Values(unittest.TestCase):
    def setUp(self):
        home = TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name)
        self.index = RuleIndex()

    def put(self, path, text):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf8")
        return target

    def form(self, statements, entries):
        self.put("app/Input.php", "class CreateInputRequest {function rules(){\n" +
                 statements + "\nreturn [" + entries + "];}}")

    def scan(self):
        return self.index.scan(self.root)

    def pairs(self):
        return [(row["field"], row["rule"]) for row in self.scan()["rules"]]

    def test_complete_prefix_only(self):
        self.form("$team = current();", """
            'office'=>'nullable|exists:offices,id,region,' . region() . ',end,NULL',
            'label'=>'required|string|unique:labels,tag,' . ($id ?? 'null') . ',team,' . $team,
            'dept'=>'sometimes|required|exists:teams,id,key,' . $key . ',end,NULL',
            'unknown'=>'required|unique:jobs,id,' . $who . '|sometimes',
            'choice'=>'required|exists:teams,id,' . $key ? 'nullable' : 'required',
        """)
        self.assertEqual(self.pairs(), [("office", "nullable"), ("label", "required")])
        self.assertIn("dynamic-rule", {g["reason"] for g in self.scan()["gaps"]})

    def test_branch_with_preparatory_assignments(self):
        self.form("""
            $kind='required|string|in:blue,green';
            if ($flags) {
                $owner='required';
                $kind .= '|unique:rooms,id,' . ($room ?? 'null') . ',region,' . $zone;
            } else { $owner = 'nullable'; }
            $region = $this->current();
        """, "'kind'=>$kind, 'owner'=>$owner, 'title'=>'required'")
        self.assertEqual(self.pairs(), [("kind", "required"), ("kind", "choices"), ("title", "required")])
        choices = self.scan()["rules"][1]
        self.assertEqual(choices["value"], ["blue", "green"])
        self.assertEqual([r["line"] for r in choices["evidence"]], [3, 6])

    def test_nested_reassignment_and_alias(self):
        self.form("""
            $base='required|string|max:6';
            $saved=$base;
            if ($change) {
                if ($other) { $base='nullable|string|max:6'; }
            }
            if ($option) { $mode='required'; }
        """, "'code'=>$base, 'old'=>$saved, 'option'=>$mode")
        self.assertEqual(self.pairs(), [("code", "max_length"), ("old", "required"), ("old", "max_length")])

    def test_unknown_append_or_opaque_read_loses_certainty(self):
        for operation in ("$x .= $unknown;", "$x .= '|sometimes';", "$v=mutate($x);",
                          "$v=&$x;", "$x = $conditional ? 'sometimes|required' : 'required';"):
            with self.subTest(operation=operation):
                self.form("$x='required'; if ($test) {" + operation + "}", "'label'=>$x")
                self.assertFalse(self.pairs())

    def test_alternative_return_blocks_unconditional_map(self):
        self.form("if ($read) { return []; } $x = 1;", "'other'=>'required'")
        self.assertFalse(self.pairs())

    def test_append_after_partial_join_does_not_assume_presence(self):
        self.form("""
            $x='string|sometimes';
            if ($active) {$x='string';}
            $x .= '|required';
        """, "'label'=>$x")
        self.assertFalse(self.pairs())

    def test_collection_keys_use_only_source_keys_and_refresh(self):
        model = self.put("app/Tags.php", r"""namespace Domain;
class Tags {
    public const ONE='manager';
    public const TWO='member';
}""")
        self.put("config/catalog.php", r"""<?php
use Domain\Tags as Group;
return [
    'teams'=>[
        Group::ONE=>['label'=>'do-not-emit'],
        Group::TWO=>[env('UNREAD')],
    ],
];""")
        self.form("$keys=collect(config('catalog.teams'))->keys();",
                  "'group'=>'required|string|in:' . $keys->implode(',')")
        report = self.scan()
        choices = report["rules"][1]
        self.assertEqual(choices["value"], ["manager", "member"])
        self.assertIn("check-config-overrides", [v["reason"] for v in report["gaps"]])
        self.assertEqual({(r["file"], r["line"]) for r in choices["evidence"]},
                         {("app/Tags.php", 3), ("app/Tags.php", 4), ("app/Input.php", 2),
                          ("config/catalog.php", 4), ("config/catalog.php", 5), ("config/catalog.php", 6)})
        self.assertNotIn("do-not-emit", json.dumps(report))
        self.assertEqual(report["rules"], self.scan()["rules"])
        model.write_text(model.read_text().replace("member", "writer"))
        self.assertEqual(self.scan()["rules"][1]["value"], ["manager", "writer"])
        model.unlink()
        self.assertFalse(self.pairs())

    def test_native_keys_and_deleted_config(self):
        self.form("", "'kind'=>'in:'.implode(',',array_keys(config('ui.tabs')))")
        self.put("other/config/ui.php", "return ['tabs'=>['wrong'=>1]];")
        self.assertFalse(self.pairs())
        config = self.put("config/ui.php", "return ['tabs'=>['front'=>1,'back'=>2]];")
        self.assertEqual(self.scan()["rules"][0]["value"], ["front", "back"])
        config.unlink()
        self.assertFalse(self.pairs())

    def test_unsafe_or_ambiguous_keys_are_omitted(self):
        self.form("$keys=collect(config('ui.tabs'))->keys();", "'group'=>'in:'.$keys->implode(',')")
        for body in ["'tabs'=>['secret_key'=>1]", "'tabs'=>[$dynamic=>1]",
                     "'tabs'=>['x'=>1,'x'=>2]", "'tabs'=>['y'=>1], 'tabs'=>$external",
                     "'tabs'=>['x'=>1,...$more]", "'tabs'=>['left,right'=>1]"]:
            with self.subTest(body=body):
                self.put("config/ui.php", "return [" + body + "];")
                self.assertFalse(self.pairs())
        for source in ("run(); return ['tabs'=>['a'=>1]];", "return [", "return [];"):
            self.put("config/ui.php", source)
            self.assertFalse(self.pairs())

    def test_config_requires_known_separator_path_and_receiver(self):
        self.put("config/ui.php", "return ['tabs'=>['front'=>1,'back'=>2]];")
        for call in ("collect(config($id))->keys()->implode(',')",
                     "collect(config('ui.tabs'))->keys()->implode(':')",
                     "collect(config('ui.tabs'))->values()->implode(',')",
                     "collect(config('ui.tabs'))->keys()->implode(',') . $extra",
                     "implode(',',collect(config('ui.tabs'))->keys())"):
            with self.subTest(call=call):
                self.form("", "'kind'=>'in:'. " + call)
                self.assertFalse(self.pairs())

    def test_untyped_bounds_need_matching_string_accessor(self):
        self.put("app/Input.php", """class Form {
    function rules(){return [
        'summary'=>'max:35', 'n'=>'numeric|max:10', 'file'=>'image|max:24',
        'x'=>'max:2', 'other'=>'max:3', 'note'=>'max:4',
    ];}
    function summary(): ?string {return $this->get('summary');}
    function n(): string {return (string) $this->get('n');}
    function file(): string {return $this->get('file');}
    function x(): string {return $this->get('note');}
    function other(): int {return $this->get('other');}
}""")
        self.assertEqual(self.pairs(), [("summary", "max_length"), ("n", "max")])
        self.assertEqual(self.scan()["rules"][0]["evidence"][0]["line"], 6)

    def test_update_account_exception_and_no_contact_choices(self):
        source = r"""namespace A;
use Illuminate\Support\Facades\Auth as Current;
class UpdateRequest {
    function rules(){return [
        'username'=>'required|max:15|in:do-not-emit|unique:people,username,'.Current::id(),
        'email'=>'nullable|unique:people,email,'.Current::id(),
        'other'=>'nullable|unique:people,other,'.Current::id().',team,3',
        'password'=>'required', 'api_token'=>'nullable',
    ];}
    function username(): string {return (string)$this->get('username');}
}"""
        self.put("app/Input.php", source)
        self.assertEqual(self.pairs(), [("username", "required"), ("username", "max_length"),
                                       ("username", "unique"), ("email", "nullable"), ("email", "unique")])
        report = self.scan()
        self.assertNotIn("do-not-emit", json.dumps(report))
        self.assertEqual(report["rules"][2]["unique_scope"], "ignore-current")
        self.put("app/Input.php", source.replace("Illuminate", "Different"))
        self.assertFalse(self.pairs())
        self.put("app/Input.php", source.replace("Update", "Store"))
        self.assertFalse(self.pairs())

    def test_constant_directive_uses_declared_scalar(self):
        self.put("app/Names.php", r"""namespace Catalog;
class Table {const CATEGORY='books';}
""")
        self.put("app/Input.php", r"""namespace Actions;
use Catalog\Table as Entry;
class Save {
    function rules(){return ['item'=>'required|in:'.Entry::CATEGORY];}
}""")
        entry = self.scan()["rules"][1]
        self.assertEqual(entry["value"], ["books"])
        self.assertEqual(entry["evidence"][0]["file"], "app/Names.php")
        self.put("app/Names.php", r"""namespace Catalog;
class Table {const CATEGORY='books|sometimes';}""")
        self.assertFalse(self.pairs())

    def test_exclusions_are_not_unconditional_requirements(self):
        self.put("app/Input.php", r"""namespace Actions;
use Illuminate\Validation\Rule;
class Save {
    function rules(){return [
        'plain'=>[Rule::exclude(),Rule::required()],
        'conditional'=>[Rule::required(),Rule::excludeIf(true)],
        'other'=>['exclude_if:flag,yes', Rule::required()],
        'mixed'=>$test ? 'required|exclude_unless:state,ok' : 'required',
        'base'=>'required',
    ];}
}""")
        self.assertEqual(self.pairs(), [("base", "required")])
        self.assertIn("conditional-presence", {g["reason"] for g in self.scan()["gaps"]})

    def test_framework_builders_require_exact_imports(self):
        source = r"""namespace Actions;
use Illuminate\Validation\Rule as R;
class Save {
    function rules(){return [
        'label'=>[R::required(), R::string()->max(150)],
        'rank'=>[R::sometimes(), R::required(), R::numeric()->integer()->min(1)->max(10_000)],
        'flags'=>[R::nullable(),R::array()],
        'unknown'=>[R::requiredIf($ok),R::string()->max(limit())],
        'dynamic'=>R::string()->max(5)->when($flag, $callback),
        'bad'=>R::numeric()->max(0_12),
        'nonexistent'=>R::integer()->min(1),
    ];}
}"""
        self.put("app/Input.php", source)
        self.assertEqual(self.pairs(), [("label", "required"), ("label", "max_length"),
                                       ("rank", "min"), ("rank", "max"), ("flags", "nullable")])
        self.assertEqual(self.scan()["rules"][3]["value"], 10000)
        self.put("app/Input.php", source.replace("Illuminate", "Different"))
        self.assertFalse(self.pairs())

    def test_trait_spread_shadowing_and_backed_enum(self):
        self.put("lib/Side.php", r"""namespace Catalog;
enum Side: string {
    case LEFT = 'west';
    case RIGHT = 'east';
}""")
        self.put("lib/Part.php", r"""namespace Catalog;
use Illuminate\Validation\Rule;
trait Part {
    private function fields(){
        return [
            'path.side'=>[Rule::enum(Side::class)],
            'title'=>'required',
        ];
    }
}""")
        self.put("app/Input.php", r"""namespace Actions;
use Catalog\Part;
class Save {
    use Part;
    function rules(){return [...$this->fields(), 'title'=>'nullable'];}
}""")
        self.assertEqual(self.pairs(), [("path.side", "choices"), ("title", "nullable")])
        entry = self.scan()["rules"][0]
        self.assertEqual(entry["value"], ["west", "east"])
        self.assertEqual(entry["line"], 5)
        self.assertEqual({r["file"] for r in entry["evidence"]}, {"lib/Part.php", "lib/Side.php"})
        self.put("lib/Side.php", "namespace Catalog; enum Side: string {case X='x'; case Y=Options::Y;}")
        self.assertEqual(self.pairs(), [("title", "nullable")])

    def test_unknown_spread_is_not_safe_to_flatten(self):
        self.form("", "'title'=>'required', ...$this->unknown()")
        self.assertFalse(self.pairs())

    def test_trait_constraints_scoped_uniqueness_and_static_helper(self):
        self.put("lib/Part.php", r"""namespace Catalog;
use Illuminate\Validation\Rule;
trait Part {
    private static function picture(){return ['sometimes','nullable',new Photo];}
    private function checks(?Row $item = null) {
        $owner = $this->user()->id;
        return [
            'required',
            Rule::unique('names')
                ->where(static fn (Builder $q) => $q->where('team_id', $owner))
                ->when($item, static fn (Unique $u) => $u->ignore($item)),
        ];
    }
}""")
        self.put("app/Input.php", r"""namespace Actions;
use Catalog\Part;
class UpdateRequest {
    use Part;
    function rules(){return ['icon'=>self::picture(),'title'=>$this->checks($item)];}
}""")
        self.assertEqual(self.pairs(), [("icon","nullable"), ("title","required"), ("title","scoped_unique")])
        entry = self.scan()["rules"][2]
        self.assertEqual({r["line"] for r in entry["evidence"]}, {9, 10, 11})

    def test_unknown_filter_does_not_assert_uniqueness(self):
        self.put("app/Input.php", r"""namespace Actions;
use Illuminate\Validation\Rule;
class UpdateRequest {
    function rules(){return [
        'a'=>Rule::unique('names')->where(static fn ($query) => $query),
        'b'=>Rule::unique('names')->where($dynamic),
        'c'=>Rule::unique('names')->where('area', $id)->when($flag, $callback),
        'd'=>Rule::unique('names')->where('area', $id),
    ];}
}""")
        self.assertEqual(self.pairs(), [("d", "scoped_unique")])

    def children(self):
        return [(x["field"], x["rule"], x["value"]) for x in self.scan()["rules"]
                if x["owner"] == "CreateInputRequest"]

    def test_inherited_rules_resolve_aliases_and_closest_override(self):
        self.put("lib/Base.php", r"""namespace Shared;
abstract class BaseForm {
    function rules(){return ['title'=>$this->constraint()];}
    protected function constraint(){return 'required';}
}""")
        self.put("lib/Intermediate.php", r"""namespace Kit;
class Intermediate extends \Shared\BaseForm {
    protected function constraint(){return 'nullable';}
}""")
        self.put("app/Input.php", r"""namespace Input;
use Kit\Intermediate as ParentForm;
class CreateInputRequest extends ParentForm {}""")
        self.assertEqual(self.children(), [("title", "nullable", True)])
        row, = [x for x in self.scan()["rules"] if x["owner"] == "CreateInputRequest"]
        self.assertEqual(row["action"], "create")
        self.assertEqual({r["file"] for r in row["evidence"]}, {"lib/Base.php", "lib/Intermediate.php"})

    def test_parent_map_and_child_override(self):
        self.put("lib/Base.php", r"""namespace Shared;
class Root {protected function form(){return ['label'=>'required', 'zone'=>'nullable'];}}
class BaseForm extends Root {}
""")
        self.put("app/Input.php", r"""class CreateInputRequest extends \Shared\BaseForm {
    function rules(){return array_merge(parent::form(), ['zone'=>'required']);}
}""")
        self.assertEqual(self.children(), [("label", "required", True), ("zone", "required", True)])

    def test_grandchild_uses_nearest_override_in_inherited_map(self):
        self.put("app/Root.php", """abstract class Root {
    function rules(){return $this->fields();}
    protected function fields(){return ['label'=>'required'];}
}""")
        self.put("app/Middle.php", """class Middle extends Root {
    protected function fields(){return ['label'=>'nullable'];}
}""")
        self.put("app/Input.php", "class CreateInputRequest extends Middle {}")
        self.assertEqual(self.children(), [("label", "nullable", True)])
        row, = [r for r in self.scan()["rules"] if r["owner"] == "CreateInputRequest"]
        self.assertIn(("app/Middle.php", 2), {(e["file"], e["line"]) for e in row["evidence"]})

    def test_lexical_self_is_not_dispatched_to_a_subclass(self):
        self.put("app/Forms.php", """abstract class Root {
    function rules(){return self::fields();}
    protected function fields(){return ['label'=>'required'];}
}
class Middle extends Root {protected function fields(){return ['label'=>'nullable'];}}
class CreateInputRequest extends Middle {}""")
        self.assertEqual(self.children(), [("label", "required", True)])

    def test_private_unavailable_or_ambiguous_ancestor(self):
        self.put("app/Input.php", r"""namespace Forms;
use Shared\BaseForm;
class CreateInputRequest extends BaseForm {
    function rules(){return ['note'=>$this->bounds()];}
}""")
        base = "namespace Shared; class BaseForm {private function bounds(){return 'required';}}"
        self.put("app/Base.php", base)
        self.put("app/Other.php", base.replace("Shared", "Elsewhere").replace("private", "public"))
        self.assertFalse(self.children())
        self.put("app/Base.php", base.replace("private", "protected"))
        self.assertEqual(self.children(), [("note", "required", True)])
        self.put("app/Duplicate.php", base.replace("private", "protected"))
        self.assertFalse(self.children())

    def test_ancestor_cycle_and_trait_override(self):
        self.put("lib/Root.php", "class Root extends Link {} class Link extends Root {}")
        self.put("app/Input.php", "class CreateInputRequest extends Link {}")
        self.assertFalse(self.children())
        self.put("lib/Root.php", "class Link {function rules(){return ['note'=>'required'];}}")
        self.put("app/Input.php", "class CreateInputRequest extends Link {use Other;}")
        self.assertFalse(self.children())
        self.put("app/Input.php", "class CreateInputRequest extends Link {function Rules(){}}")
        self.assertFalse(self.children())


if __name__ == "__main__":
    unittest.main()
