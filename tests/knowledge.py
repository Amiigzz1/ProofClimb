"""Evidence, handoffs and snapshot regressions for the local knowledge commands."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]/"skills/proofclimb/scripts"
sys.path.insert(0, str(SCRIPTS))
from knowledge_store import build, load, status
from knowledge_query import follow, impact, retrieve, SearchIndex, check, propose, difference
from knowledge_facts import wire
from knowledge_view import render


class Knowledge(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)/"input"
        self.root.mkdir()
        self.store = self.root.parent/"index"

    def put(self, path, body):
        (self.root/path).write_text(body, encoding="utf8")

    def scan(self, **opts):
        return build(self.root, self.store, **opts)[0]

    def handoff(self):
        self.put("routes.csv", "subject,predicate,object,valid_from,valid_to\n"
                 "job:01,assigned_to,rep:r1,2021-01-01,2021-05-01\n"
                 "job:01,assigned_to,rep:r2,2021-05-01,\n")
        self.put("log.txt", "rep:r2 | reports_to | user:9\nrep:r1 | reports_to | user:8")
        return self.scan(policy={"functional": ["assigned_to"]})

    def test_half_open_reassignment_changes_two_hop_lookup(self):
        s = self.handoff()
        chain = ["assigned_to", "reports_to"]
        self.assertFalse(s["conflicts"])
        self.assertEqual(follow(s, "job:01", chain, "2021-04-30")["targets"], ["user:8"])
        self.assertEqual(follow(s, "job:01", chain, "2021-05-01")["targets"], ["user:9"])
        self.assertEqual(follow(s, "job:01", chain, "2020-01-01")["decision"], "review")
        with self.assertRaises(ValueError):
            follow(s, "job:01", chain, "2021-04-31")
        with self.assertRaises(ValueError):
            follow(s, "job:01", chain)

    def test_conflict_retains_both_and_distinguishes_many(self):
        self.handoff()
        self.put("rule.md", "job:01 | assigned_to | rep:r3 | 2021-04-11 | 2021-04-13")
        self.assertFalse(self.scan()["conflicts"])
        snap = self.scan(policy={"functional": ["assigned_to"]})
        self.assertEqual(len(snap["conflicts"]), 1)
        result = follow(snap, "job:01", ["assigned_to"], "2021-04-12")
        self.assertEqual(result["targets"], ["rep:r1", "rep:r3"])
        self.assertEqual(result["decision"], "review")
        self.assertEqual(follow(snap, "job:01", ["assigned_to"], "2021-04-13")["decision"], "observed")

    def test_alias_join_relinked_on_edit_and_removal(self):
        self.put("people.txt", "user:5 | alias | علي")
        self.put("book.tsv", "subject\tpredicate\tobject\nعلي\tmember_of\tteam:A\n")
        snap = self.scan()
        self.assertEqual(follow(snap, "علي", ["member_of"])["targets"], ["team:A"])
        self.assertEqual(snap["facts"][0]["evidence"][0]["via"][0]["file"], "people.txt")
        self.put("names.md", "user:6 | alias | علي")
        two, counts = build(self.root, self.store)
        self.assertEqual(counts["reused"], 2)
        self.assertEqual(len(two["held"]), 1)
        self.assertFalse(two["facts"])
        self.assertEqual(len(difference(snap, two)["removed"]), 1)
        (self.root/"people.txt").unlink()
        three = self.scan()
        self.assertEqual(three["facts"][0]["subject"], "user:6")
        self.assertEqual(load(self.store, snap["revision"])["facts"][0]["subject"], "user:5")

    def test_alias_time_scope_and_false_dependency(self):
        self.put("names.txt", "user:A | alias | Pat | 2022-01-01 | 2023-01-01\n"
                 "Pat | reports_to | user:B\nPat | reports_to | user:C | 2022-02-01 | 2022-05-01\n"
                 "user:Z | reports_to | user:D | 2022-04-01 | 2021-01-01")
        self.put("details.json", '{"subject":"Pat","predicate":"admin_id","object":"Unknown"}')
        s = self.scan()
        self.assertEqual(len(s["held"]), 3)
        self.assertEqual([e["object"] for e in s["facts"]], ["user:C"])

    def test_deduplicate_by_hash_and_source_family(self):
        a = "product:1 | supplied_by | vendor:A"
        self.put("a.md", a)
        self.put("b.md", a)
        self.put("c.txt", a+"\n")
        self.assertEqual(self.scan()["grades"], {"corroborated": 1})
        snap = self.scan(policy={"sources": {"a.md": "policy", "b.md": "policy", "c.txt": "policy"}})
        self.assertEqual(snap["grades"], {"sourced": 1})
        self.assertEqual(len(snap["facts"][0]["evidence"]), 3)

    def test_negation_and_candidate_do_not_override_assertion(self):
        self.put("a.txt", "order:9 | admin_id | admin:1\norder:9 | !admin_id | admin:1")
        self.put("orders.csv", "id,admin_id\n9,2")
        snap = self.scan(policy={"functional": ["admin_id"]})
        self.assertEqual(snap["grades"], {"candidate": 1, "disputed": 2})
        self.assertEqual(len(snap["conflicts"]), 1)
        self.assertEqual(follow(snap, "order:9", ["admin_id"])["targets"], ["admin:1"])

    def test_reuse_digest_status_and_tamper(self):
        first = self.handoff()
        self.assertTrue(status(self.root, self.store)["current"])
        self.put("log.txt", "rep:r2 | reports_to | user:8\nrep:r1 | reports_to | user:8")
        self.assertEqual(status(self.root, self.store)["changed"], ["log.txt"])
        second, stats = build(self.root, self.store, {"functional": ["assigned_to"]})
        self.assertEqual(stats["parsed"], 1)
        self.assertNotEqual(first["revision"], second["revision"])
        self.assertEqual(second["revision"], self.scan(policy={"functional": ["assigned_to"]})["revision"])
        (self.store/(second["revision"]+".json")).write_bytes(b"{}")
        with self.assertRaises(ValueError):
            load(self.store)

    def test_budget_and_pinned_search(self):
        s = self.handoff()
        idx = SearchIndex(s, "2021-05-01")
        for query in ("job:01", "assigned to", "rep:r2"):
            found = idx.search(query, 700)
            self.assertTrue(found["context"])
            self.assertLessEqual(found["bytes"], 700)
            self.assertEqual(len(wire(found["context"]).encode()), found["bytes"])
            self.assertNotIn("rep:r1", wire(found))
        with self.assertRaises(ValueError):
            retrieve(s, "rep:r1", index=idx)

    def test_relation_verbs_and_negative_controls(self):
        self.put("notes.md", "project:4 includes job:X.\nproject:4 might include job:Y.\n"
                 "job:X مسند إلى user:9 من 2025-04-01 إلى 2025-08-01\n"
                 "job:X is not assigned to user:8\njob:X reports to user:3 from 2025-13-01")
        s = self.scan()
        self.assertEqual(len(s["facts"]), 2)
        self.assertEqual(len(s["held"]), 1)
        self.assertEqual(follow(s, "project:4", ["includes", "assigned_to"], "2025-04-01")["targets"], ["user:9"])
        self.assertFalse(follow(s, "job:X", ["assigned_to"], "2025-08-01")["targets"])

    def test_impact_cycle_direction_and_budget(self):
        self.put("deps.txt", "team:A depends on team:B\nteam:B depends on team:C\nteam:C depends on team:A")
        s = self.scan()
        self.assertEqual(impact(s, "team:A", 1, direction="in")["paths"][0]["node"], "team:C")
        self.assertEqual(len(impact(s, "team:A", 6)["paths"]), 3)
        self.assertTrue(impact(s, "team:A", limit=1)["truncated"])

    def test_plan_checks_boundary_coverage_and_separate_receipts(self):
        plan = propose(self.handoff(), "job:01")
        self.assertTrue({"2021-04-30", "2021-05-01"} <= {c["at"] for c in plan["cases"]})
        answers = {c["id"]: [] for c in plan["cases"]}
        ref = dict(pin=plan["pin"], revision=plan["revision"], answers=answers, evidence="contract")
        run = dict(ref, evidence="independent-run", answers=dict(answers))
        with self.assertRaises(ValueError):
            check(plan, plan["pin"], ref, ref)
        self.assertEqual(check(plan, plan["pin"], ref, run)["decision"], "sample-matched")
        cid = next(iter(answers))
        run["answers"][cid] = ["rep:X"]
        self.assertEqual(check(plan, plan["pin"], ref, run)["different"], [cid])
        del run["answers"][cid]
        self.assertEqual(check(plan, plan["pin"], ref, run)["missing"], [cid])
        plan["cases"].pop()
        with self.assertRaises(ValueError):
            check(plan, plan["pin"], ref, run)

    def test_docs_are_data_and_stay_private(self):
        self.put("book.csv", "subject,predicate,object\nuser:4,owns,order:1\n")
        self.put("demo.png", "example")
        self.put("demo.png.vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nuser:4 owns order:1\n")
        self.put(".env", "unused")
        self.put("secret.json", "{}")
        with self.assertRaises(ValueError):
            build(self.root, self.root/"db")
        s = self.scan()
        self.assertEqual(len(s["documents"]), 3)
        self.assertEqual(s["captions"]["demo.png"], ["demo.png.vtt"])
        self.assertEqual(s["facts"][0]["support"], 2)
        page = render(s, arabic=True)
        self.assertIn('dir="rtl"', page)
        self.assertIn("Content-Security-Policy", page)

    def test_rules_join_declarations_and_files(self):
        self.put("models.py", "class Parcel(models.Model):\n    size=models.CharField(max_length=12)\n")
        s = self.scan(rules=True)
        self.assertTrue(any(f["predicate"] == "constrained_by" and f["object"].startswith("constraint:both.max_length.")
                            for f in s["facts"]))

    def test_cli_and_history(self):
        s = self.handoff()
        command = [sys.executable, "-I", "-B", str(SCRIPTS/"knowledge.py")]
        for args in (["schema", self.store], ["status", self.root, self.store],
                     ["follow", self.store, "job:01", "assigned_to", "--at", "2022-01-01"]):
            self.assertEqual(json.loads(subprocess.check_output(command + args))["revision"], s["revision"])


if __name__ == "__main__":
    unittest.main()
