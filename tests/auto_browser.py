"""Local Chrome tests for real DOM binding, independent intent, drift and stale UI."""
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest
from urllib.parse import parse_qs

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from autoflow import design, run, _visible

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None


@unittest.skipUnless(sync_playwright, "Use Python Playwright and Chromium")
class BrowserFlows(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.addClassCleanup(cls.driver.stop)
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get("PROOF_BROWSER_CHANNEL") or None)
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.db = sqlite3.connect(":memory:", isolation_level=None)
        self.addCleanup(self.db.close)
        self.db.execute("CREATE TABLE books(id INTEGER PRIMARY KEY,title TEXT,code TEXT,qty INT,limit_qty INT)")
        self.db.execute("INSERT INTO books(title) VALUES ('prior')")
        self.context = self.browser.new_context(service_workers="block")
        self.addCleanup(self.context.close)
        self.context.route("**/*", self.respond)
        self.count = 0
        self.fault = None
        self.page = self.context.new_page()
        self.page.goto("http://127.0.0.1:8313/books/create")

    def respond(self, route):
        req = route.request
        if req.method == "POST":
            self.count += 1
            values = parse_qs(req.post_data)
            self.db.execute("INSERT INTO books(title,code) VALUES(?,?)",
                            (values["title"][0].strip(), values["code"][0].upper()))
            if self.fault == "neighbor":
                self.db.execute("UPDATE books SET title='other' WHERE id=1")
            route.fulfill(status=200, body="saved", content_type="text/html")
            return
        if req.url.endswith("/read"):
            title, code = self.db.execute("SELECT title,code FROM books ORDER BY id DESC LIMIT 1").fetchone()
            if self.fault == "swap":
                title, code = code, title
            body = f'<input name="code" value="{code}"><input name="title" value="{title}">'
        else:
            body = ('<form method="post" action="/books/store"><input required name="title">'
                    '<input name="code" oninput="this.form.querySelector(\'button\').disabled=false">'
                    '<button disabled>Save</button></form>')
        route.fulfill(status=200, content_type="text/html", body=body)

    def policy(self):
        self.doc = self.root / "rules.md"
        self.doc.write_text("books.title must be trimmed before saving.\n"
                            "books.code must be stored in uppercase.\n", encoding="utf8")
        return design(self.page, self.db, root=self.root)

    def execute(self):
        plan = self.policy()
        self.assertEqual(plan["decision"], "ready")
        self.assertEqual(plan["mapping"], {"title": "title", "code": "code"})
        self.assertTrue(plan["deferred"])
        return run(self.page, self.db, plan, plan["pin"], root=self.root, timeout_ms=3500,
                   reload=lambda: self.page.goto("http://127.0.0.1:8313/books/read"))

    def test_automatic_single_submission_and_independent_transform(self):
        r = self.execute()
        self.assertEqual(r["decision"], "matched", r["issues"])
        self.assertEqual(r["basis"], "linked-evidence")
        self.assertEqual(self.count, 1)

    def test_wrong_neighbor(self):
        self.fault = "neighbor"
        r = self.execute()
        self.assertEqual(r["decision"], "review")
        self.assertFalse(r["controls"]["neighbors"])

    def test_wrong_field_order_is_not_a_match(self):
        self.fault = "swap"
        r = self.execute()
        self.assertEqual(r["decision"], "review")
        self.assertIn("visible-mismatch", r["issues"])

    def test_stale_document_and_plan_edit_stop_before_submission(self):
        plan = self.policy()
        self.doc.write_text("books.title must be stored unchanged.\n", encoding="utf8")
        with self.assertRaises(ValueError):
            run(self.page, self.db, plan, plan["pin"], root=self.root)
        plan["values"]["title"] = "edited"
        with self.assertRaises(ValueError):
            run(self.page, self.db, plan, plan["pin"], root=self.root)
        self.assertEqual(self.count, 0)

    def test_changed_record_blocks_submit(self):
        plan = design(self.page, self.db)
        self.db.execute("UPDATE books SET title='changed' WHERE id=1")
        with self.assertRaises(ValueError):
            run(self.page, self.db, plan, plan["pin"])
        self.assertEqual(self.count, 0)

    def test_manual_review_for_conflicting_requirements(self):
        self.policy()
        with self.doc.open("a", encoding="utf8") as f:
            f.write("books.title must be stored unchanged.\n")
        proposal = design(self.page, self.db, root=self.root)
        self.assertIn("conflicting-expectations", proposal["blockers"])
        self.assertEqual(self.count, 0)

    def test_ambiguous_table_does_not_choose_the_first(self):
        self.db.execute("CREATE TABLE volumes(id INTEGER PRIMARY KEY,title TEXT,code TEXT)")
        self.page.evaluate("history.replaceState(null,'','/create')")
        self.page.locator("form").evaluate("form=>form.action='/store'")
        self.assertEqual(design(self.page, self.db)["blockers"], ["ambiguous-table"])

    def test_wrong_action_or_endpoint(self):
        self.assertEqual(design(self.page, self.db, key=1)["decision"], "review")
        for button in ["<button name=save>Delete</button>",
                       "<button formaction='/books/delete'>Save</button>",
                       "<button formmethod=get>Save</button>"]:
            self.page.set_content("<form><input name=title>" + button + "</form>")
            self.assertEqual(design(self.page, self.db)["decision"], "review")
        self.assertEqual(self.count, 0)

    def test_numbers_differ_and_unknown_intent_stays_unknown(self):
        self.page.set_content("<form><input name=qty type=number><input name=limit_qty type=number>"
                              "<button>Save</button></form>")
        proposal = design(self.page, self.db)
        self.assertEqual(len(set(proposal["values"].values())), 2)
        self.assertTrue(all(x["decision"] == "unknown" for x in proposal["rules"]["rules"].values()))

    def test_missing_control_is_not_evidence_of_disagreement(self):
        plan = self.policy()
        report = run(self.page, self.db, plan, plan["pin"], root=self.root,
                     timeout_ms=2000, visible=lambda: None,
                     reload=lambda: self.page.goto("http://127.0.0.1:8313/books/read"))
        self.assertEqual(report["decision"], "review")
        self.assertIn("missing-ui-evidence", report["issues"])
        self.assertNotIn("ui-db-disagree", report["issues"])

    def test_named_control_preserves_an_unexpected_value(self):
        self.page.set_content('<input name="title" value="other">')
        actual = _visible(self.page, {"title": "expected"}, {"title": "title"}, 150, capture_actual=True)
        self.assertEqual(actual, {"title": "other"})

    def test_decimal_scale_only_for_numeric_columns(self):
        self.page.set_content('<input name="qty" value="17.00">')
        args = self.page, {"qty": "17"}, {"qty": "qty"}, 250
        self.assertIsNone(_visible(*args))
        self.assertEqual(_visible(*args, numeric=["qty"]), {"qty": "17"})

    def test_alias_cannot_hide_a_destructive_button(self):
        self.page.set_content("<form><input name=title><button>Delete</button></form>")
        plan = design(self.page, self.db, selectors={"Save": "button"}, submit="Save")
        self.assertEqual(plan["decision"], "review")

    def test_unrelated_marker_cannot_mask_a_wrong_named_control(self):
        self.page.set_content('<div>sample-d3a61bce</div><input name="title" value="wrong">')
        self.assertIsNone(_visible(self.page, {"title": "sample-d3a61bce"}, {"title": "title"}, 150))


if __name__ == "__main__":
    unittest.main()
