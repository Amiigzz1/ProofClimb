"""Real SQLite backups and synthetic flow checks using only the standard library."""
import copy
from contextlib import closing
import sqlite3
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from trial_space import fresh, ready
from workflow_chain import plan_chain
from autoflow import _project


class TrialSpace(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.base = Path(work.name)
        self.seed = self.base / "seed.db"
        self.db = sqlite3.connect(self.seed)
        self.addCleanup(self.db.close)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT)")
        self.db.execute("INSERT INTO items(name) VALUES ('seed')")
        self.db.commit()

    def test_fresh_is_independent_and_includes_wal(self):
        for i in range(2):
            with fresh(self.seed, self.base) as dest, closing(sqlite3.connect(dest)) as trial:
                self.assertEqual(trial.execute("SELECT name FROM items").fetchall(), [("seed",)])
                trial.execute("DELETE FROM items")
                trial.commit()
            self.assertFalse(dest.exists())
        self.assertEqual(self.db.execute("SELECT count(*) FROM items").fetchone(), (1,))

    def test_failed_trial_cleans_temporary_copy(self):
        with self.assertRaises(RuntimeError):
            with fresh(self.seed, self.base) as path:
                raise RuntimeError()
        self.assertFalse(path.parent.exists())

    def test_bad_seed_not_created_and_size_bounded(self):
        path = self.base / "missing.db"
        with self.assertRaises(ValueError), fresh(path, self.base):
            self.fail()
        self.assertFalse(path.exists())
        with self.assertRaises(ValueError), fresh(self.seed, self.base, max_bytes=4096):
            self.fail()

    def test_ready_rejects_nonlocal_or_ambiguous_targets(self):
        with patch("trial_space.build_opener") as opener:
            for addr in ("https://example.org/", "http://localhost", "http://127.0.0.1:88/path?x=y"):
                with self.assertRaises(ValueError):
                    ready(addr)
            opener.assert_not_called()

    def test_date_preserves_non_midnight_and_explicit_intent(self):
        expected = {"date": "2025-02-21"}
        for typ, rule, value, equal in [
            ("date", "unknown", " 00:00:00", True), ("date", "unknown", " 11:00:00", False),
            ("datetime", "unknown", " 00:00:00", False), ("date", "unknown", " 00:00:00Z", False),
            ("date", "supported", " 00:00:00", False)
        ]:
            projection, normalized = _project({"date": expected["date"] + value}, expected,
                                              {"columns": {"date": {"type": typ}}},
                                              {"rules": {"date": {"decision": rule}}})
            self.assertEqual(projection == expected, equal)
            self.assertEqual(bool(normalized), equal)

    def test_route_requirements(self):
        scan = {"gaps": [], "reached": [], "revision": "a" * 64, "flows": []}
        for action, entry, write in (("create", "create", "store"), ("update", "edit/{id}", "update/{id}")):
            proof = [dict(role=role, file="routes.php", hash="a" * 64, method=verb, path="/items/" + path)
                     for role, verb, path in [("entry", "GET", entry), ("write", "POST", write), ("form", "", "")]]
            scan["flows"].append(dict(resource="items", action=action, evidence=proof))
        self.assertEqual(plan_chain(scan, "items")["decision"], "ready")
        ambiguous = copy.deepcopy(scan)
        ambiguous["flows"][0]["evidence"].append(scan["flows"][0]["evidence"][1])
        for item in (ambiguous, dict(scan, gaps=["parse"]), dict(scan, reached=["limit"])):
            self.assertEqual(plan_chain(item, "items")["decision"], "review")
        scan["flows"][1]["evidence"][0]["path"] = "/other/items/edit/{id}"
        self.assertEqual(plan_chain(scan, "items")["decision"], "review")


if __name__ == "__main__":
    unittest.main()
