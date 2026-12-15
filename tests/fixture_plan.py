"""Run with python -B tests/fixture_plan.py. No browser or external database."""
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import sqlite3
import unittest


source = Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts/fixture_plan.py"
spec = spec_from_file_location("fixture_planner", source)
planner = module_from_spec(spec)
spec.loader.exec_module(planner)


class Locator:
    """The only available operations are inspection of structure and safe attributes."""

    def __init__(self, *items):
        self.items = items

    def count(self):
        return len(self.items)

    def nth(self, index):
        return self.items[index]


class Form(Locator):
    def locator(self, selector):
        if selector != "input, textarea, select":
            raise AssertionError(selector)
        return self.items[0]


class Control:
    def __init__(self, name, *, visible=True, enabled=True, select=False, **attributes):
        self.attributes = dict(attributes, name=name)
        self.visible, self.enabled, self.select = visible, enabled, select

    def is_visible(self):
        return self.visible

    def is_enabled(self):
        return self.enabled

    def get_attribute(self, key, *, timeout):
        if not self.visible or not self.enabled or key not in {
            "type", "name", "required", "readonly", "maxlength", "minlength",
            "min", "max", "pattern",
        }:
            raise AssertionError(f"Unexpected attribute read: {key}")
        return self.attributes.get(key)

    def locator(self, selector):
        if selector != "xpath=self::select":
            raise AssertionError(selector)
        return Locator(self) if self.select else Locator()


class FixturePlan(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA foreign_keys = ON;
            CREATE TABLE palette (
                id INTEGER PRIMARY KEY, title VARCHAR(7) NOT NULL,
                kind TEXT NOT NULL DEFAULT 'neutral', api_key TEXT,
                size INTEGER GENERATED ALWAYS AS (length(title)) STORED
            );
            CREATE TABLE swatch (
                code TEXT PRIMARY KEY, palette_id INTEGER NOT NULL REFERENCES palette,
                label TEXT NOT NULL, weight REAL NOT NULL, chosen DATE NOT NULL,
                stamp TIMESTAMP NOT NULL, note TEXT, rank INTEGER
            ) WITHOUT ROWID;
            CREATE TABLE dot (
                id INTEGER PRIMARY KEY, color TEXT NOT NULL REFERENCES swatch(code),
                alternate TEXT REFERENCES swatch(code)
            );
        """)
        self.assertEqual(self.db.execute("PRAGMA foreign_keys").fetchone()[0], 1)

    def test_proposals_insert_in_dependency_order(self):
        # The harness, never the planner, owns writes and passes actual inserted keys.
        self.db.execute("INSERT INTO palette(id, title) VALUES (40, 'zero')")
        plan = planner.schema_plan(self.db, ["dot", "palette", "swatch"], seed=7)
        self.assertEqual(plan["decision"], "review")
        self.assertEqual(plan["gaps"], [])
        self.assertEqual(plan["order"], ["palette", "swatch", "dot"])
        self.assertEqual(len(plan["relations"]), 3)
        original = json.dumps(plan, sort_keys=True)
        keys = {}
        with self.assertRaises(ValueError):
            planner.materialize(plan, "swatch", keys)
        for table in plan["order"]:
            row = planner.materialize(plan, table, keys)
            fields = ", ".join(f'"{name}"' for name in row)
            marks = ", ".join("?" for _ in row)
            cursor = self.db.execute(
                f'INSERT INTO "{table}" ({fields}) VALUES ({marks})', tuple(row.values())
            )
            keys[table] = row.get(plan["tables"][table]["key"], cursor.lastrowid)
        self.assertEqual(keys["palette"], 41)
        self.assertEqual(self.db.execute("""
            SELECT p.id, p.kind, p.size, s.weight, length(s.chosen), length(s.stamp), d.alternate
            FROM palette p JOIN swatch s ON s.palette_id=p.id JOIN dot d ON d.color=s.code
        """).fetchall(), [(41, "neutral", 7, 7.0, 10, 19, None)])
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO dot(color) VALUES ('missing')")
        self.assertEqual(original, json.dumps(plan, sort_keys=True))

    def test_planning_only_reads_metadata(self):
        self.db.execute("INSERT INTO palette(title) VALUES ('stored')")
        before = self.db.total_changes
        self.db.row_factory = sqlite3.Row

        def authorize(action, name, column, database, trigger):
            if action == sqlite3.SQLITE_READ and name not in {"sqlite_master", "sqlite_schema"}:
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        self.db.set_authorizer(authorize)
        first = planner.schema_plan(self.db, ["swatch", "palette"], seed=2)
        self.assertEqual(first, planner.schema_plan(self.db, ("palette", "swatch"), seed=2))
        self.assertNotEqual(first["tables"]["palette"]["row"],
                            planner.schema_plan(self.db, ["palette"], seed=3)["tables"]["palette"]["row"])
        self.assertEqual(self.db.total_changes, before)
        self.assertEqual(first["tables"]["palette"]["omitted"], 2)
        for withheld in ("api_key", "neutral", "stored"):
            self.assertNotIn(withheld, json.dumps(first))

    def test_required_gaps_and_reviewed_overrides(self):
        self.db.executescript("""
            CREATE TABLE mystery(id INTEGER PRIMARY KEY, shade BLOB NOT NULL);
            CREATE TABLE restricted(id INTEGER PRIMARY KEY, password TEXT NOT NULL);
            CREATE TABLE no_key(shade TEXT);
            CREATE TABLE pair(a TEXT, b TEXT, PRIMARY KEY(a,b));
        """)
        plan = planner.schema_plan(self.db, ["mystery", "restricted", "no_key", "pair"])
        self.assertEqual({(g["table"], g["reason"]) for g in plan["gaps"]}, {
            ("mystery", "manual-value"), ("restricted", "private-required"),
            ("no_key", "manual-key"), ("pair", "manual-key"),
        })
        self.assertNotIn("password", json.dumps(plan))
        for name in plan["tables"]:
            with self.subTest(table=name), self.assertRaises(ValueError):
                planner.materialize(plan, name, {})
        for overrides in ({"other": 1}, {"shade": []}, {"shade": None}, {"shade": {"ref": "a"}}):
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                planner.materialize(plan, "mystery", {"a": 3}, overrides=overrides)
        self.assertEqual(planner.materialize(plan, "mystery", {}, overrides={"shade": "blue"}),
                         {"shade": "blue"})

    def test_unselected_parent_needs_an_explicit_key(self):
        plan = planner.schema_plan(self.db, ["swatch"])
        self.assertEqual(plan["gaps"], [
            {"table": "swatch", "field": "palette_id", "reason": "unresolved-reference"}
        ])
        with self.assertRaises(ValueError):
            planner.materialize(plan, "swatch", {})
        row = planner.materialize(plan, "swatch", {}, overrides={"palette_id": 9})
        self.assertEqual(row["palette_id"], 9)

    def test_non_rowid_integer_keys_and_explicit_null_defaults(self):
        self.db.executescript("""
            CREATE TABLE descending (
                id INTEGER PRIMARY KEY DESC, title TEXT NOT NULL DEFAULT (NULL)
            );
            CREATE TABLE compact (id INTEGER PRIMARY KEY) WITHOUT ROWID;
            CREATE TABLE private_value (id INTEGER PRIMARY KEY, token TEXT NOT NULL DEFAULT NULL);
        """)
        plan = planner.schema_plan(self.db, ["descending", "compact", "private_value"], seed=42)
        self.assertEqual(plan["gaps"], [{"table": "private_value", "reason": "private-required"}])
        row = planner.materialize(plan, "descending", {})
        self.db.execute("INSERT INTO descending(id, title) VALUES (:id, :title)", row)
        self.assertEqual(self.db.execute("SELECT id, title FROM descending").fetchone(), (42, row["title"]))
        self.db.execute("INSERT INTO compact(id) VALUES (:id)", planner.materialize(plan, "compact", {}))
        self.assertEqual(self.db.execute("SELECT id FROM compact").fetchone(), (42,))

    def test_composite_and_non_primary_references_require_review(self):
        self.db.executescript("""
            CREATE TABLE pigment (id INTEGER PRIMARY KEY, part TEXT UNIQUE, batch TEXT,
                                  UNIQUE(part,batch));
            CREATE TABLE mix (id INTEGER PRIMARY KEY, part TEXT NOT NULL, batch TEXT NOT NULL,
                              tint TEXT NOT NULL REFERENCES pigment(part),
                              FOREIGN KEY(part,batch) REFERENCES pigment(part,batch));
        """)
        plan = planner.schema_plan(self.db, ["mix", "pigment"])
        self.assertEqual(plan["relations"], [])
        self.assertEqual({(g["field"], g["reason"]) for g in plan["gaps"]},
                         {(f, "unresolved-reference") for f in ("part", "batch", "tint")})
        with self.assertRaises(ValueError):
            planner.materialize(plan, "mix", {"pigment": 1})

    def test_cycles_block_dependents_but_optional_references_do_not(self):
        self.db.executescript("""
            CREATE TABLE a(id INTEGER PRIMARY KEY, b_id INTEGER NOT NULL REFERENCES b);
            CREATE TABLE b(id INTEGER PRIMARY KEY, a_id INTEGER NOT NULL REFERENCES a);
            CREATE TABLE c(id INTEGER PRIMARY KEY, a_id INTEGER NOT NULL REFERENCES a);
            CREATE TABLE d(id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a);
        """)
        plan = planner.schema_plan(self.db, ["d", "b", "a", "c"])
        self.assertEqual(plan["order"], ["d"])
        self.assertEqual(plan["gaps"], [{"table": t, "reason": "cycle-or-dependent"} for t in "abc"])
        self.assertEqual(planner.materialize(plan, "d", {}), {})
        for table in "abc":
            with self.assertRaises(ValueError):
                planner.materialize(plan, table, {})

    def test_schema_bounds(self):
        for seed in (False, 0, 100001, 1.5):
            with self.subTest(seed=seed), self.assertRaises(ValueError):
                planner.schema_plan(self.db, ["palette"], seed=seed)
        for names in ([], "dot", ["dot", "dot"], ["missing"], ["sqlite_schema"],
                      ["a.b"], [f"t{i}" for i in range(129)]):
            with self.subTest(names=names), self.assertRaises(ValueError):
                planner.schema_plan(self.db, names)
        self.db.execute("CREATE TABLE wide(" + ",".join(f"c{i}" for i in range(257)) + ")")
        with self.assertRaises(ValueError):
            planner.schema_plan(self.db, ["wide"])

    def test_form_proposals_are_bounded_and_ambiguous_fields_stay_manual(self):
        plan = planner.schema_plan(self.db, ["palette", "swatch"], seed=17)
        form = Form(Locator(
            Control("label", maxlength="5", minlength="3", required=""),
            Control("weight", type="number", min="1", max="10"),
            Control("chosen", type="date"), Control("note"), Control("note"),
            Control("rank", type="number", min="4", max="1"),
            Control("stamp", pattern=".*"), Control("palette_id"),
            Control("code"), Control("unmapped"),
        ))
        proposal = planner.form_plan(form, plan, table="swatch")
        self.assertEqual(proposal["decision"], "review")
        fields = proposal["fields"]
        self.assertTrue(fields["label"]["required"])
        self.assertEqual(len(fields["label"]["value"]), 5)
        self.assertEqual(fields["weight"]["value"], "10")
        self.assertRegex(fields["chosen"]["value"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertEqual(fields["note"]["reason"], "ambiguous")
        for name in ("note", "rank", "stamp", "palette_id", "code", "unmapped"):
            self.assertIsNone(fields[name]["value"], name)

    def test_hidden_disabled_and_unsupported_controls_are_omitted(self):
        plan = planner.schema_plan(self.db, ["palette"])
        excluded = [
            Control("hidden", visible=False), Control("disabled", enabled=False),
            Control("other", type="hidden"), Control("email"), Control(None),
            Control("upload", type="file"), Control("kind", select=True),
            Control("copy", readonly=""), Control("login", type="password"),
        ]
        report = planner.form_plan(Form(Locator(*excluded, Control("title", maxlength="15"))),
                                   plan, table="palette")
        self.assertEqual(report["omitted"], len(excluded))
        self.assertEqual(list(report["fields"]), ["title"])
        self.assertEqual(len(report["fields"]["title"]["value"]), 7)

    def test_formsets_preserve_row_identity_and_filter_both_name_parts(self):
        plan = planner.schema_plan(self.db, ["palette"])
        form = Form(Locator(
            Control("tiles-0-title", type="search", maxlength="4"),
            Control("tiles-1-title"), Control("tiles-2-title", maxlength="-1"),
            Control("tiles-3-title", minlength="8"), Control("tiles-0-id"),
            Control("token-0-title"), Control("tiles-0-api_key"), Control("tiles-TOTAL_FORMS"),
        ))
        report = planner.form_plan(form, plan, table="palette")
        fields = report["fields"]
        self.assertEqual(report["omitted"], 3)
        for i, size in enumerate((4, 7)):
            item = fields[f"tiles-{i}-title"]
            self.assertEqual(item["column"], "title")
            self.assertEqual(len(item["value"]), size)
        for name in ("tiles-2-title", "tiles-3-title", "tiles-0-id"):
            self.assertIsNone(fields[name]["value"], name)

    def test_form_scope_and_control_limit(self):
        plan = planner.schema_plan(self.db, ["palette"])
        for form in (Form(), Form(Locator(), Locator()), Form(Locator(*([None] * 513)))):
            with self.assertRaises(ValueError):
                planner.form_plan(form, plan, table="palette")
        with self.assertRaises(ValueError):
            planner.form_plan(Form(Locator()), plan, table="unknown")


if __name__ == "__main__":
    unittest.main()
