"""Controls for bounded, file-scoped source evidence and dependency matching."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from knowledge_code import extract, links


def triples(path, text):
    return {(r["subject"], r["predicate"], r["object"]): (r["at"], r["method"]) for r in extract(path, text)}


def dependencies(files):
    docs = {k: dict(sha256="a"*64, claims=extract(k, body)) for k, body in files.items()}
    result = []
    for row, source in links(docs):
        assert row["method"] == "candidate" and row["predicate"] == "depends_on"
        assert row["subject"] == "file:" + source["file"] and source["sha256"] == "a"*64
        result.append((source["file"], source["at"], row["object"]))
    return result


class CodeEvidence(unittest.TestCase):
    def test_identical_symbols_are_local(self):
        text = """class Root: pass
class Basket(Root):
    def recalc(self): return self.price()
    def price(self): pass
"""
        x = triples("v1/a.py", text)
        y = triples("v2/a.py", text)
        self.assertFalse(x.keys() & y.keys())
        self.assertEqual(x["class:v1/a.py#Basket", "extends", "class:v1/a.py#Root"], ("line:2", "syntax"))
        self.assertEqual(x["method:v1/a.py#Basket.recalc", "calls", "method:v1/a.py#Basket.price"],
                         ("line:3", "candidate"))

    def test_python_never_imports_or_executes(self):
        text = '''from . import repo
raise RuntimeError()
async def transfer():
    """class Example: pass"""
    return await process()
async def process(): pass
'''
        x = triples("work.py", text)
        self.assertIn(("file:work.py", "imports", "module:.repo"), x)
        self.assertIn(("function:work.py#transfer", "calls", "function:work.py#process"), x)
        self.assertFalse(any("Example" in o for _, _, o in x))

    def test_model_relationships_and_table(self):
        text = """from app.money import Rate as LocalRate
class Group(models.Model):
    leader = models.ForeignKey('self')
    rate = models.ForeignKey(to=LocalRate)
    boxes = models.ManyToManyField(Box)
    class Meta:
        db_table = "biz.groups"
class Box(models.Model): pass
"""
        rows = triples("cart.py", text)
        name = "class:cart.py#Group"
        self.assertIn((name, "belongs_to", name), rows)
        self.assertIn((name, "belongs_to", "class:app.money.Rate"), rows)
        self.assertIn((name, "many_to_many", "class:cart.py#Box"), rows)
        self.assertIn((name, "maps_to", "table:biz.groups"), rows)

    def test_sql_composite_keys_and_qualification(self):
        text = """CREATE TABLE IF NOT EXISTS "sale"."line" (
            id INTEGER, client_id INTEGER, tenant INTEGER,
            cost NUMERIC(12, 4) CHECK(cost > 0),
            CONSTRAINT tenant_fk FOREIGN KEY (client_id,tenant)
             REFERENCES core.accounts(id, tenant_key),
            [unit_id] INT REFERENCES [units]([id])
        );"""
        rows = triples("store.sql", text)
        self.assertIn(("table:sale.line", "has_column", "column:sale.line.cost"), rows)
        refs = {s: o for s, p, o in rows if p == "references"}
        self.assertEqual(refs, {"column:sale.line.client_id": "column:core.accounts.id",
                                "column:sale.line.tenant": "column:core.accounts.tenant_key",
                                "column:sale.line.unit_id": "column:units.id"})
        self.assertFalse(any(p == "possible_reference" for s, p, o in rows))

    def test_sql_name_is_only_a_hint(self):
        text = """-- CREATE TABLE ghost(x INT);
CREATE TABLE item (id INT, label TEXT DEFAULT 'CREATE TABLE demo(z int)', team_id INT);"""
        rows = triples("x.sql", text)
        self.assertEqual(rows["column:item.team_id", "possible_reference", "table:teams"],
                         ("line:2", "candidate"))
        self.assertFalse(any(p == "references" or "demo" in o or "ghost" in o for s, p, o in rows))

    def test_php_explicit_and_implicit_links(self):
        text = """Schema::create('work', function(Blueprint $fields) {
            $fields->foreignId('state_id')->constrained('states');
            $fields->foreign('payment')->references('key')->on('ledger');
            $fields->foreignId('team_id')->index();
            $fields->index(['team_id']);
        });"""
        x = triples("migration.php", text)
        self.assertIn(("column:work.state_id", "references", "column:states.id"), x)
        self.assertIn(("column:work.payment", "references", "column:ledger.key"), x)
        self.assertIn(("column:work.team_id", "possible_reference", "table:teams"), x)
        self.assertFalse(any(s == "column:work.team_id" and p == "references" for s, p, o in x))

    def test_php_model_uses_import_alias(self):
        text = """<?php
use Shop\\Client as Owner;
class Order extends Model {
  protected $table = 'orders';
  public function owner() { return $this->belongsTo(Owner::class); }
}"""
        x = triples("Order.php", text)
        name = "class:Order.php#Order"
        self.assertIn((name, "belongs_to", "class:Shop.Client"), x)
        self.assertIn((name, "maps_to", "table:orders"), x)
        self.assertIn((name, "defines", "method:Order.php#Order.owner"), x)

    def test_js_and_typescript(self):
        text = """import type { Bill } from './schema'
/* require('wrong') */
const note = "function ghost() {}"
function price(n: number): number { return n; }
class Sale extends Basket {
  apply(n: number) { return price(n) }
}
const total = (x) => { return price(x); }
"""
        x = triples("sale.ts", text)
        self.assertIn(("file:sale.ts", "imports", "module:./schema"), x)
        self.assertIn(("method:sale.ts#Sale.apply", "calls", "function:sale.ts#price"), x)
        self.assertIn(("function:sale.ts#total", "calls", "function:sale.ts#price"), x)
        self.assertFalse(any("wrong" in o or "ghost" in o for s, p, o in x))

    def test_relative_and_ambiguous_resolution(self):
        files = {"src/a.ts": "import {create} from './add'", "src/add.ts": "",
                 "other/add.ts": "", "src/init.py": "from .models import Bill", "src/models.py": ""}
        self.assertEqual(dependencies(files), [("src/a.ts", "line:1", "file:src/add.ts"),
                                               ("src/init.py", "line:1", "file:src/models.py")])
        files.update({"src/add/index.js": "", "src/models/__init__.py": ""})
        self.assertEqual(dependencies(files), [])

    def test_package_namespace_is_required(self):
        files = {"src/Service.php": "use Shop\\Model\\Line;",
                 "src/Line.php": "namespace Inventory\\Model; class Line {}"}
        self.assertEqual(dependencies(files), [])
        files["src/Shop/Line.php"] = "namespace Shop\\Model; class Line {}"
        self.assertEqual(dependencies(files), [("src/Service.php", "line:1", "file:src/Shop/Line.php")])
        files["tests/Line.php"] = files["src/Shop/Line.php"]
        self.assertEqual(dependencies(files), [])

    def test_dotted_suffix_and_retraction(self):
        files = {"checkout.py": "import shop.orders", "a/shop/orders.py": "", "other/orders.py": ""}
        self.assertEqual(dependencies(files), [("checkout.py", "line:1", "file:a/shop/orders.py")])
        files["b/shop/orders.py"] = ""
        self.assertEqual(dependencies(files), [])
        del files["b/shop/orders.py"], files["a/shop/orders.py"]
        self.assertEqual(dependencies(files), [])

    def test_short_arrow_has_own_calls(self):
        src = """const get = async x => release(x)
function release(arg) { return arg }
"""
        x = triples("a.js", src)
        self.assertIn(("function:a.js#get", "calls", "function:a.js#release"), x)
        self.assertNotIn(("file:a.js", "calls", "function:a.js#release"), x)

    def test_embedded_code_is_not_a_declaration(self):
        sql = """DO $text$
CREATE TABLE demo(id INT);
$text$;
CREATE TABLE records (id INT);"""
        php = """$help = <<<'EXAMPLE'
class A {}
EXAMPLE;
class B {}
"""
        self.assertEqual([r["object"] for r in extract("snapshot.sql", sql) if r["predicate"] == "defines"],
                         ["table:records"])
        self.assertEqual([r["object"] for r in extract("book.php", php) if r["predicate"] == "defines"],
                         ["class:book.php#B"])

    def test_python_import_names_and_chains(self):
        src = """from cart.store import Basket as Box, Price
class Store:
    def open(self):
        return (super().load()
                .select(active=True))
"""
        x = triples("app.py", src)
        self.assertIn(("file:app.py", "imports", "module:cart.store"), x)
        self.assertIn(("file:app.py", "imports", "symbol:cart.store#Basket"), x)
        self.assertIn(("file:app.py", "imports", "symbol:cart.store#Price"), x)
        self.assertIn(("symbol:app.py#Box", "binds_to", "symbol:cart.store#Basket"), x)
        self.assertEqual(x["method:app.py#Store.open", "calls", "symbol:app.py#super.load.select"],
                         ("line:5", "candidate"))

    def test_package_import_map_is_a_specifier_not_a_file(self):
        x = triples("view.mjs", "import Render from '#ui/card'\nimport Other from '#/invalid'")
        self.assertIn(("file:view.mjs", "imports", "module:#ui/card"), x)
        self.assertIn(("file:view.mjs", "imports", "symbol:view.mjs#Render"), x)
        self.assertIn(("symbol:view.mjs#Render", "binds_to", "symbol:#ui/card#default"), x)
        self.assertFalse(any("invalid" in obj for _, _, obj in x))

    def test_named_default_and_type_only(self):
        src = """import Card, {
  type Money, add as plus
} from './pay'
import type { Shop } from '@lib/app'
import './effects'
function render() { return run().show() }
"""
        x = triples("cart.ts", src)
        self.assertIn(("file:cart.ts", "imports", "symbol:./pay#default"), x)
        self.assertIn(("symbol:cart.ts#Card", "binds_to", "symbol:./pay#default"), x)
        self.assertEqual(x["file:cart.ts", "imports", "symbol:./pay#Money"], ("line:2", "syntax"))
        self.assertIn(("symbol:cart.ts#plus", "binds_to", "symbol:./pay#add"), x)
        self.assertIn(("file:cart.ts", "imports", "symbol:@lib/app#Shop"), x)
        self.assertFalse(any(o.endswith(("#type", "#plus", "./effects#default")) for s, p, o in x))
        self.assertIn(("function:cart.ts#render", "calls", "symbol:cart.ts#run.show"), x)

    def test_limits(self):
        self.assertEqual(extract("unknown.txt", "class A: pass"), [])
        with self.assertRaises(ValueError):
            extract("unknown.py", " "*2_000_001)
        with self.assertRaises(SyntaxError):
            extract("unknown.py", "class A")


if __name__ == "__main__":
    unittest.main()
