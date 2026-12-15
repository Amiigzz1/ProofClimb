"""Run directly with CPython. Each test owns a fresh, disposable database."""
from pathlib import Path
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from capture import Capture


class ProjectionTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA foreign_keys = ON;
            CREATE TABLE a(id INTEGER PRIMARY KEY, n INTEGER UNIQUE, UNIQUE(id,n));
            CREATE TABLE b(id TEXT PRIMARY KEY, a_id INTEGER REFERENCES a, v, token TEXT);
            INSERT INTO a VALUES (1, 10), (2, 20);
            INSERT INTO b(id,a_id,v) VALUES ('1',1,0);
        """)
        self.projection = {"a": ["n"], "b": ["id", "a_id", "v"]}
        self.root = {"table": "b", "id": "1"}

    def test_nested_rollback_and_observation(self):
        self.db.row_factory = sqlite3.Row
        self.db.execute("UPDATE a SET n=15 WHERE id=1")
        lab = Capture(self.db, self.projection, max_rows=3)
        self.assertEqual(lab.relations, [{"from": "b", "field": "a_id", "to": "a"}])
        self.assertEqual(lab.gaps, [])
        state = lab.snapshot()
        self.assertEqual(state["b"], [{"id": "1", "a_id": 1, "v": 0}])

        def action():
            changed = self.db.execute("UPDATE b SET a_id=2").rowcount
            return [{"name": "changed", "pass": changed == 1}], [
                {"service": "b", "action": "update", "correlation": "c"}
            ]

        case = lab.observe("c", "transfer", self.root, action)
        self.assertEqual(case["before"], state)
        self.assertEqual(case["after"]["b"][0]["a_id"], 2)
        self.assertEqual(case["events"][0]["correlation"], "c")
        self.assertTrue(case["checks"][0]["pass"])
        self.assertTrue(case["rollback"])
        self.assertEqual(lab.snapshot(), state)
        self.assertTrue(self.db.in_transaction)
        self.db.rollback()
        self.assertEqual(lab.snapshot()["a"][0]["n"], 10)

    def test_callback_error_and_failed_validation_restore_state(self):
        lab = Capture(self.db, self.projection)
        before = lab.snapshot()

        def fail():
            self.db.execute("DELETE FROM b")
            raise LookupError()

        with self.assertRaises(LookupError):
            lab.observe("c", "delete", self.root, fail)
        self.assertEqual(lab.snapshot(), before)

        def invalid():
            self.db.execute("UPDATE b SET v=1")
            return [{"name": "x", "pass": 1}], []

        with self.assertRaises(ValueError):
            lab.observe("c", "update", self.root, invalid)
        self.assertEqual(lab.snapshot(), before)
        self.assertFalse(self.db.in_transaction)

    def test_unprojected_relationships_are_counted(self):
        self.db.executescript("""
            CREATE TABLE c(id INTEGER PRIMARY KEY,
                x REFERENCES a(n), y, z,
                w REFERENCES a(id) REFERENCES b(id),
                FOREIGN KEY(y,z) REFERENCES a(id,n));
        """)
        lab = Capture(self.db, {"a": [], "b": [], "c": ["x", "y", "z", "w"]})
        self.assertEqual(lab.relations, [])
        self.assertEqual({gap["reason"] for gap in lab.gaps},
                         {"omitted-column", "composite-key", "ambiguous-column", "alternate-key"})
        lab = Capture(self.db, {"b": ["a_id"]})
        self.assertEqual(lab.gaps, [{"table": "b", "reason": "omitted-table", "count": 1}])

    def test_limits_are_not_truncation(self):
        with self.assertRaises(ValueError):
            Capture(self.db, self.projection, max_rows=2).snapshot()
        lab = Capture(self.db, self.projection, max_rows=3)

        def overflow():
            self.db.execute("INSERT INTO a VALUES (3,30)")
            return [], []

        with self.assertRaises(ValueError):
            lab.observe("c", "update", self.root, overflow)
        self.assertEqual(len(lab.snapshot()["a"]), 2)

    def test_exact_values_and_identity(self):
        lab = Capture(self.db, self.projection)
        for value in (b"x", 2**53, float("inf"), -0.0):
            self.db.execute("UPDATE b SET v=?", (value,))
            with self.assertRaises(ValueError):
                lab.snapshot()
        self.db.rollback()
        with self.assertRaises(ValueError):
            lab.observe("c", "delete", {"table": "b", "id": 1}, lambda: ([], []))

    def test_invalid_tables_and_fields(self):
        self.db.executescript("""
            CREATE TABLE c(id INTEGER, n, PRIMARY KEY(id,n));
            CREATE TABLE d(id INTEGER);
            CREATE VIEW e AS SELECT id FROM a;
        """)
        for projection in ({"a": ["absent"]}, {"b": ["token"]}, {"a": ["n", "n"]},
                           {"a": ["*"]}, {"main.a": []}, {"c": []}, {"d": []},
                           {"e": []}, {"a": "n"}, {}):
            with self.assertRaises(ValueError):
                Capture(self.db, projection)

    def test_disallow_connection_strings_or_attached_databases(self):
        with self.assertRaises(ValueError):
            Capture(":memory:", self.projection)
        lab = Capture(self.db, self.projection)
        self.db.execute("ATTACH DATABASE ':memory:' AS other")
        with self.assertRaises(ValueError):
            lab.snapshot()


if __name__ == "__main__":
    unittest.main()
