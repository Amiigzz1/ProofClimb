"""Run with python -B tests/sql_plan.py. Requires only the standard library."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from sql_plan import build_row, inspect_schema, read_row


ENGINES = ("postgresql", "mysql")


class Catalog:
    """Small positional DB-API double. No transaction or write methods."""

    def __init__(self, engine):
        self.engine = engine
        self.schema = "library"
        self.calls = []
        self.cursors = []
        self.result = []
        text = "character varying" if engine == "postgresql" else "varchar"
        integer = "integer" if engine == "postgresql" else "int"
        # Table, field, native type, nullable, has default, max length, generated.
        self.columns = [
            ("authors", "code", text, "NO", False, 6, False),
            ("authors", "display", text, "NO", False, 10, False),
            ("authors", "email", text, "YES", False, 50, False),
            ("articles", "id", integer, "NO", False, None, True),
            ("articles", "author", text, "NO", False, 6, False),
            ("articles", "editor", text, "YES", False, 6, False),
            ("articles", "pages", integer, "NO", True, None, False),
            ("articles", "double_pages", integer, "YES", False, None, True),
        ]
        self.keys = [
            ("authors", "authors_pk", "PRIMARY KEY", "code", None, None, None),
            ("articles", "articles_pk", "PRIMARY KEY", "id", None, None, None),
            ("articles", "writer", "FOREIGN KEY", "author", "library", "authors", "code"),
            ("articles", "reviewer", "FOREIGN KEY", "editor", "library", "authors", "code"),
        ]

    def cursor(self):
        cur = Cursor(self)
        self.cursors.append(cur)
        return cur

    def inspect(self):
        return inspect_schema(self, self.engine, ["articles", "authors"], seed=9)


class Cursor:
    def __init__(self, db):
        self.db = db
        self.closed = False

    def execute(self, query, params=None):
        sql = " ".join(query.split())
        if self.closed or not sql.startswith("SELECT "):
            raise AssertionError(sql)
        self.db.calls.append((sql, params))
        if sql in ("SELECT DATABASE()", "SELECT current_schema()"):
            self.rows = [(self.db.schema,)]
        elif "FROM information_schema.tables " in sql:
            self.rows = [("authors",), ("articles",)]
        elif "FROM information_schema.columns " in sql:
            self.rows = self.db.columns
        elif "FROM information_schema.table_constraints " in sql:
            self.rows = self.db.keys
        elif "WHERE" in sql and "LIMIT 2" in sql:
            self.rows = self.db.result
        else:
            raise AssertionError(sql)

    def fetchone(self):
        return self.rows[0]

    def fetchall(self):
        return self.rows

    def close(self):
        self.closed = True


class SqlPlan(unittest.TestCase):
    def test_inspection_scopes_all_catalog_queries(self):
        for engine in ENGINES:
            with self.subTest(engine=engine):
                db = Catalog(engine)
                plan = db.inspect()
                self.assertEqual(plan["order"], ["authors", "articles"])
                self.assertEqual(plan["decision"], "review")
                self.assertEqual(plan["gaps"], [])
                self.assertEqual(len(db.calls), 4)
                self.assertTrue(db.cursors[0].closed)
                namespace = "DATABASE()" if engine == "mysql" else "current_schema()"
                self.assertEqual(db.calls[0], ("SELECT " + namespace, None))
                for sql, params in db.calls[1:]:
                    self.assertIn("information_schema.", sql)
                    self.assertEqual(params, ("library", "articles", "authors"))
                    self.assertEqual(sql.count("%s"), len(params))
                    for value in params:
                        self.assertNotIn(value, sql)
                self.assertIn("BASE TABLE", db.calls[1][0])
                if engine == "mysql":
                    self.assertIn("auto_increment", db.calls[2][0])
                    self.assertIn("referenced_column_name", db.calls[3][0])
                else:
                    self.assertIn("is_identity", db.calls[2][0])
                    self.assertIn("position_in_unique_constraint", db.calls[3][0])

    def test_required_and_nullable_links(self):
        for engine in ENGINES:
            with self.subTest(engine=engine):
                plan = Catalog(engine).inspect()
                before = deepcopy(plan)
                self.assertEqual(len(plan["relations"]), 2)
                self.assertNotIn("email", plan["tables"]["authors"]["fields"])
                self.assertEqual(len(build_row(plan, "authors", {})["code"]), 6)
                with self.assertRaises(ValueError):
                    build_row(plan, "articles", {})
                keys = {"authors": "a42"}
                self.assertEqual(build_row(plan, "articles", keys), {"author": "a42"})
                for editor in (None, "b12"):
                    proposal = build_row(plan, "articles", keys, overrides={"editor": editor})
                    self.assertEqual(proposal, {"author": "a42", "editor": editor})
                self.assertEqual(plan, before)

    def test_generated_fields_and_length_limits(self):
        plan = Catalog("mysql").inspect()
        for overrides in ({"id": 8}, {"double_pages": 6}, {"author": "too long"}, {"unknown": 4}):
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                build_row(plan, "articles", {"authors": "a42"}, overrides=overrides)
        row = build_row(plan, "articles", {"authors": "a42"}, overrides={"pages": 8})
        self.assertEqual(row, {"author": "a42", "pages": 8})

    def test_unresolved_reference_requires_manual_value(self):
        for target in (("external", "authors", "code"), ("library", "authors", "display"),
                       ("library", "others", "code"), (None, None, None)):
            with self.subTest(target=target):
                db = Catalog("postgresql")
                db.keys[2] = (*db.keys[2][:4], *target)
                plan = db.inspect()
                self.assertIn({"table": "articles", "field": "author",
                               "reason": "unresolved-reference"}, plan["gaps"])
                with self.assertRaises(ValueError):
                    build_row(plan, "articles", {"authors": "a42"})
                self.assertEqual(build_row(plan, "articles", {}, overrides={"author": "x"}),
                                 {"author": "x"})

    def test_composite_key_cannot_be_used_as_a_single_id(self):
        db = Catalog("mysql")
        db.keys.append(("authors", "authors_pk", "PRIMARY KEY", "display", None, None, None))
        plan = db.inspect()
        self.assertIn({"table": "authors", "reason": "manual-key"}, plan["gaps"])
        with self.assertRaises(ValueError):
            read_row(db, plan, "authors", "a42", fields=["display"])
        with self.assertRaises(ValueError):
            build_row(plan, "authors", {})

    def test_read_binds_key_and_quotes_each_identifier(self):
        for engine, quote in (("mysql", chr(96)), ("postgresql", '"')):
            with self.subTest(engine=engine):
                db = Catalog(engine)
                plan = db.inspect()
                db.result = [("Erin", "a42")]
                row = read_row(db, plan, "authors", "a42", fields=["display", "code"])
                self.assertEqual(row, {"display": "Erin", "code": "a42"})
                sql = 'SELECT "display", "code" FROM "library"."authors" WHERE "code"=%s LIMIT 2'
                self.assertEqual(db.calls[-1], (sql.replace('"', quote), ("a42",)))
                db.result = []
                self.assertIsNone(read_row(db, plan, "articles", 42, fields=["pages"]))
                self.assertEqual(db.calls[-1][1], (42,))
                db.result = [(3,), (5,)]
                with self.assertRaises(ValueError):
                    read_row(db, plan, "articles", 42, fields=["pages"])
                self.assertTrue(all(c.closed for c in db.cursors))

    def test_reject_coercion_and_compare_returned_key(self):
        for engine in ENGINES:
            db = Catalog(engine)
            plan = db.inspect()
            db.calls.clear()
            with self.assertRaises(ValueError):
                read_row(db, plan, "articles", "42", fields=["pages"])
            self.assertEqual(db.calls, [])
            db.result = [("Erin", "A42")]
            with self.assertRaises(ValueError):
                read_row(db, plan, "authors", "a42", fields=["display"])
            db.result = [("Erin", "a42")]
            self.assertEqual(read_row(db, plan, "authors", "a42", fields=["display"]), {"display": "Erin"})

    def test_changed_namespace_stops_before_projecting(self):
        for engine in ENGINES:
            with self.subTest(engine=engine):
                db = Catalog(engine)
                plan = db.inspect()
                db.calls.clear()
                db.schema = "archive"
                with self.assertRaises(ValueError):
                    read_row(db, plan, "authors", "a42", fields=["display"])
                self.assertEqual(len(db.calls), 1)
                self.assertTrue(db.cursors[-1].closed)

    def test_invalid_scope_rejected_before_read(self):
        db = Catalog("postgresql")
        plan = db.inspect()
        db.calls.clear()
        for key, fields in ((True, ["code"]), (None, ["code"]), ("a42", []),
                            ("a42", ["email"]), ("a42", ["code", "code"])):
            with self.subTest(key=key, fields=fields), self.assertRaises(ValueError):
                read_row(db, plan, "authors", key, fields=fields)
        for names in ([], ["authors", "authors"], ["missing.name"]):
            with self.subTest(names=names), self.assertRaises(ValueError):
                inspect_schema(db, "postgresql", names)
        self.assertEqual(db.calls, [])


if __name__ == "__main__":
    unittest.main()
