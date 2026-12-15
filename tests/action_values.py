"""General PHP action and service chains. No PHP interpreter or framework required."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from business_rules import RuleIndex


class Actions(unittest.TestCase):
    def setUp(self):
        home = TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name)
        self.index = RuleIndex()

    def put(self, name, text):
        path = self.root / name
        path.write_text(text, encoding="utf8")
        return path

    def scan(self):
        return self.index.scan(self.root)

    def items(self, owner="UpdateCardRequest"):
        return [r for r in self.scan()["rules"] if r["owner"] == owner]

    def triples(self):
        return [(r["field"], r["rule"], r["value"]) for r in self.items()]

    def test_units_are_unambiguous(self):
        self.put("Request.php", """class UpdateCardRequest {
            function rules(){return [
                'text'=>'required|string|numeric|between:5,7',
                'rate'=>'decimal:1,2|min:0|max:100',
                'total'=>'decimal:2|between:1,4'
            ];}
        }""")
        self.assertCountEqual(self.triples(), [
            ("text", "required", True), ("rate", "min", 0), ("rate", "max", 100),
            ("total", "min", 1), ("total", "max", 4)])

    def test_spread_after_early_return_preserves_only_common_constraints(self):
        self.put("Request.php", """class UpdateCardRequest {
            function rules() {
                $rules = ['title'=>'required|string|max:20'];
                if ($this->draft()) {return $rules;}
                return [...$rules, 'preview'=>'required'];
            }
        }""")
        self.assertCountEqual(self.triples(), [("title", "required", True), ("title", "max_length", 20)])

    def test_dynamic_merge_shadows_only_proven_roots(self):
        self.put("Request.php", r"""
            use Illuminate\Validation\Rule;
            class UpdateCardRequest {
                function rules() {
                    return array_merge([
                        'steps.*.phase'=>['nullable', Rule::in(Phase::values())],
                        'rows.*.tag'=>'required',
                    ], Columns::expand($this->items()));
                }
            }""")
        enum = """enum Phase: string {
            case NEW_ITEM = 'new';
            case ACTIVE = 'active';
            public static function values() {return array_column(self::cases(), 'value');}
        }"""
        self.put("Phase.php", enum)
        helper = '''class Columns {
            public static function expand($items) {
                $out = [];
                foreach ($items as $item) {
                    $out = array_merge($out, self::build("rows.{$item}"));
                }
                return $out;
            }
            private static function build(string $prefix) {
                $map = [];
                $map["{$prefix}.tag"] = 'nullable';
                return $map;
            }
        }'''
        self.put("Columns.php", helper)
        self.assertCountEqual(self.triples(), [
            ("steps.*.phase", "nullable", True), ("steps.*.phase", "choices", ["new", "active"])])
        self.assertIn("partial-dynamic-map", [x["reason"] for x in self.scan()["gaps"]])
        self.put("Phase.php", enum.replace("self::cases()", "[self::ACTIVE]"))
        self.assertEqual(self.triples(), [("steps.*.phase", "nullable", True)])
        for unknown in (helper.replace("rows.{$item}", "{$item}"),
                        helper.replace("return $map;", "$map = other(); return $map;"),
                        helper.replace("$map = [];", "$prefix='steps'; $map = [];")):
            self.put("Columns.php", unknown)
            self.assertFalse(self.triples())

    def test_scalar_context_prefix_filter_and_last_write(self):
        self.put("Tags.php", """interface Tags {const A='alpha'; const B='beta';}""")
        self.put("Parts.php", r"""use Illuminate\Validation\Rule;
        class Parts {
            public static function build(int $site, string $prefix='tags') {
                return [
                    $prefix=>['required'],
                    "{$prefix}.*.label"=>['required'],
                    'rank'=>'integer|min:0',
                    'valid_until'=>'required',
                    'kind'=>[Rule::in([Tags::A, Tags::B])],
                ];
            }
        }""")
        request = r"""use Illuminate\Validation\Rule;
        class UpdateCardRequest {
            function rules(){return self::assemble((int) $this->header('site'));}
            static function assemble(int $id) {
                $rows = Parts::build($id);
                unset($rows['valid_until']);
                foreach (array_keys($rows) as $key) {
                    if (str_starts_with($key, 'tags')) {unset($rows[$key]);}
                }
                $rows['kind']=[Rule::in([Tags::B])];
                $rows['note']=['nullable','required_with:kind'];
                return $rows;
            }
        }"""
        self.put("Input.php", request)
        self.assertCountEqual(self.triples(), [
            ("rank", "min", 0), ("kind", "choices", ["beta"]), ("note", "nullable", True)])
        self.assertIn("Tags.php", [r["file"] for x in self.items() for r in x["evidence"]])
        self.put("Input.php", request.replace("build($id)", "build($id, 'fields')"))
        self.assertIn(("fields.*.label", "required", True), self.triples())
        self.put("Tags.php", """interface Tags {const A='alpha';}""")
        self.assertNotIn("choices", [rule for _, rule, _ in self.triples()])
        for a, b in [("str_starts_with", "other"), ("$rows[$key]", "$rows[$other]"),
                     ("build($id)", "build($id, getPrefix())"), ("$rows['kind']", "$rows[$field]")]:
            self.put("Input.php", request.replace(a, b))
            self.assertFalse(self.triples(), b)

    def test_scalar_context_does_not_create_record_binding(self):
        self.put("Input.php", r"""use Illuminate\Validation\Rule;
        class UpdateCardRequest {
            function rules(){return self::build((int) $this->input('group'), false);}
            static function build(int $id, bool $active=true) {
                return [
                    'color'=>['nullable', Rule::unique('cards','color')->ignore($id)],
                    'batch'=>[$active ? 'required' : 'sometimes', 'array'],
                ];
            }
        }""")
        self.assertEqual(self.triples(), [("color", "nullable", True)])

    def setup_record(self, override=None):
        self.put("Card.php", r"""namespace Store;
#[Visible([
    'label',
    'memo',
])]
class Card extends Model {}""")
        self.put("Save.php", r"""namespace Actions;
use Store\Card;
use Illuminate\Validation\Rule as Check;
class Save {
    public static function constraints(?Card $old = null) {
        return [
            'label'=>['required','string','between:2,30',Check::unique('cards','label')->ignore($old)],
            'memo'=>'nullable|string|between:1,90',
        ];
    }
}""")
        path = self.put("Pass.php", r"""namespace Actions;
use Store\Card as Note;
class PassThrough {
    static function forward(?Note $row=null) {
        return Save::constraints($row);
    }
}""")
        self.put("Request.php", r"""namespace Api;
use Store\Card as Entity;
use Actions\PassThrough as Gateway;
class UpdateCardRequest {
    function rules(){
        return Gateway::forward(""" + (override if override is not None else
                                       "$this->parameter('card', Entity::class)") + """);
    }
}""")
        return path

    def test_record_passes_through_alias_and_action(self):
        self.setup_record()
        self.assertEqual(self.triples(), [
            ("label", "required", True), ("label", "min_length", 2),
            ("label", "max_length", 30), ("label", "unique", True),
            ("memo", "nullable", True), ("memo", "min_length", 1), ("memo", "max_length", 90)])
        row = self.items()[3]
        self.assertEqual((row["unique_scope"], row["line"]), ("ignore-bound-model", 6))
        self.assertEqual({(v["file"], v["line"]) for v in row["evidence"]},
                         {("Card.php", 6), ("Pass.php", 4), ("Pass.php", 5),
                          ("Save.php", 5), ("Save.php", 7)})
        self.assertIn("verify-model-binding", {g["reason"] for g in self.scan()["gaps"]})

    def test_omitted_and_null_default_do_not_exempt_current_row(self):
        for expr in ("", "null"):
            self.setup_record(expr)
            unique, = [r for r in self.items() if r["rule"] == "unique"]
            self.assertNotIn("unique_scope", unique)

    def test_no_guessing_unknown_record_or_duplicate_type(self):
        for expr in ("$id", "$this->route('card')", "$this->parameter('card', Other::class)",
                     "$this->parameter($key, Entity::class)", "current()", "null, null"):
            self.setup_record(expr)
            self.assertFalse(self.items(), expr)
        self.setup_record()
        self.put("Duplicate.php", "namespace Store; class Card extends Model {}")
        self.assertFalse(self.items())

    def test_helper_mutation_and_named_binding_stop_propagation(self):
        path = self.setup_record()
        original = path.read_text(encoding="utf8")
        for replacement in ("$row=null;return Save::constraints($row);",
                            "return Save::constraints(old: $row);",
                            "return Save::constraints($other);",
                            "return self::forward($row);"):
            self.put("Pass.php", original.replace("return Save::constraints($row);", replacement))
            self.assertFalse(self.items(), replacement)

    def test_relink_rejects_foreign_builder_and_deleted_model(self):
        self.setup_record()
        self.assertTrue(self.items())
        path = self.root / "Save.php"
        self.put("Save.php", path.read_text(encoding="utf8").replace("Illuminate", "Library"))
        self.assertFalse(any(row["rule"] == "unique" for row in self.items()))
        (self.root / "Card.php").unlink()
        self.assertFalse(self.items())

    def test_ranges_follow_declared_unit_and_isolate_bad_ones(self):
        self.put("Card.php", """class UpdateCardRequest {
            function rules(){return [
                'age'=>'integer|between:-3,5', 'bad'=>'string|between:8,2',
                'cost'=>'numeric|between:1.5,2', 'missing'=>'between:2,10',
                'tags'=>'array|between:1,7', 'file'=>'file|between:1,5'
            ];}
        }""")
        self.assertEqual(self.triples(), [("age", "min", -3), ("age", "max", 5)])
        self.assertTrue({"dynamic-range", "ambiguous-measure"} <= {g["reason"] for g in self.scan()["gaps"]})

    def service(self, service="final", prop="private readonly", access="public"):
        self.put("Card.php", r"""namespace Catalog;
class Card {
    public const array BASE = ['kind'=>'required','label'=>'string|max:8'];
    public const OPTIONS = ['north','south'];
}""")
        self.put("Service.php", r"""namespace Catalog;
use Illuminate\Validation\Rule;
""" + service + " class Policy {\n    " + access + """ function fields(){
        return [...Card::BASE, 'kind'=>['nullable',Rule::in(Card::OPTIONS)]];
    }
}""")
        self.put("Request.php", r"""namespace Api;
use Catalog\Policy;
class UpdateCardRequest {
    function __construct(""" + prop + """ Policy $policy) {}
    function rules(){return $this->policy->fields();}
}""")

    def test_promoted_service_resolves_model_map_and_override(self):
        self.service()
        self.assertEqual(self.triples(), [("kind", "nullable", True),
                                          ("kind", "choices", ["north", "south"]),
                                          ("label", "max_length", 8)])
        item = self.items()[1]
        self.assertEqual({r["file"] for r in item["evidence"]}, {"Card.php", "Request.php", "Service.php"})
        self.assertIn("verify-injected-service", {g["reason"] for g in self.scan()["gaps"]})

    def test_unresolved_service_does_not_emit_inherited_guesses(self):
        for options in ({"service": ""}, {"prop": "private"}, {"access": "protected"},
                        {"access": "private"}, {"access": "public static"}):
            self.service(**options)
            self.assertFalse(self.items(), options)

    def test_model_array_constants_have_visibility_and_relink(self):
        self.put("Request.php", """class UpdateCardRequest {
            function rules(){return Source::FIELDS;}
        }""")
        self.put("Model.php", """class Source {
            const FIELDS=self::INNER;
            private const INNER=['label'=>'required'];
        }""")
        self.assertEqual(self.triples(), [("label", "required", True)])
        for declaration in ("private const FIELDS=['label'=>'required'];", "const FIELDS=self::FIELDS;",
                            "const FIELDS=[...self::FIELDS];", "const FIELDS=['label'=>'nullable', ...missing()];"):
            self.put("Model.php", "class Source {" + declaration + "}")
            self.assertFalse(self.items(), declaration)

    def test_attributes_neither_hide_the_class_nor_create_rules(self):
        self.put("Input.php", """#[Group(
    data: ['x'=>'required', 'y'=>['string','min:9']]
)] class UpdateCardRequest {
    # regular comment
    #[Inspect] function rules(){return ['code'=>'nullable'];}
}""")
        self.assertEqual(self.triples(), [("code", "nullable", True)])
        self.assertEqual(self.items()[0]["line"], 5)
        self.put("Input.php", "#[Bad([)] class UpdateCardRequest extends Form {}")
        self.assertEqual(self.scan()["gaps"][0]["reason"], "parse")


if __name__ == "__main__":
    unittest.main()
