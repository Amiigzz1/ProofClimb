"""Optional live Chromium tests. Intercept the loopback document in a fresh context."""
import os
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from browser_plan import discover, generate, perform

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None

FORM = """<form id="order" onsubmit="event.preventDefault();document.querySelector('output').textContent='saved'">
<label>Quantity <input required name="units" type="number"></label>
<textarea aria-label="Notes"></textarea>
<select name="place"><option value="here">Here</option><option value="away">Away</option></select>
<input id="priority" type="checkbox"><input name="hidden" type="hidden">
<input name="locked" disabled><input type="password">
<button type="submit">Save</button><output></output></form>"""


@unittest.skipUnless(sync_playwright, "Install Playwright and a Chromium browser for live checks")
class LiveBrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.addClassCleanup(cls.playwright.stop)
        cls.browser = cls.playwright.chromium.launch(channel=os.environ.get("PROOF_BROWSER_CHANNEL") or None)
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        context = self.browser.new_context(service_workers="block")
        self.addCleanup(context.close)
        context.route("**/*", lambda route: route.fulfill(status=200, body=FORM, content_type="text/html"))
        self.page = context.new_page()
        self.page.goto("http://127.0.0.1:9123/form")
        self.form = self.page.locator("#order")

    def test_fields_and_submit(self):
        plan = generate(self.form, ["Quantity", "Notes", "place", "priority"], submit="Save")
        result = perform(self.form, plan, {"Quantity": "3", "Notes": "example", "place": "away", "priority": True})
        self.assertEqual(result["count"], 5)
        self.assertEqual(self.page.locator("output").inner_text(), "saved")
        self.assertEqual(self.page.locator("select").input_value(), "away")
        self.assertTrue(self.page.locator("#priority").is_checked())
        self.assertNotIn("example", str(result))

    def test_auto_discovery_omits_hidden_fields_and_never_submits(self):
        self.assertEqual(len(discover(self.page)), 5)
        self.assertEqual(len(generate(self.form)["steps"]), 4)
        self.assertEqual(self.page.locator("output").inner_text(), "")

    def test_stale_later_control_blocks_all_edits(self):
        plan = generate(self.form, ["units", "Notes"], submit="Save")
        self.page.locator("textarea").evaluate("el=>el.remove()")
        with self.assertRaises(ValueError):
            perform(self.form, plan, {"units": "3", "Notes": "example"})
        self.assertEqual(self.page.locator("[name=units]").input_value(), "")

    def test_ambiguous_names_and_aliases(self):
        with self.assertRaises(ValueError):
            generate(self.page, ["units", "Quantity"])
        self.page.locator("textarea").evaluate("el=>el.after(el.cloneNode(true))")
        with self.assertRaises(ValueError):
            generate(self.page, ["Notes"])

    def test_override_must_still_point_at_the_same_named_control(self):
        self.page.set_content('<input name="title"><input name="subtitle">')
        args = generate(self.page, ["first"], overrides={"first": "input:first-child"})
        self.page.locator("body").evaluate("el => el.prepend(el.lastElementChild)")
        with self.assertRaises(ValueError):
            perform(self.page, args, {"first": "new"})
        self.assertEqual(self.page.locator("input").first.input_value(), "")

    def test_redirect_requires_review(self):
        self.page.set_content('<form action="http://localhost:9123/other"><button>Send</button></form>')
        plan = generate(self.page, [], submit="Send")
        with self.assertRaises(ValueError):
            perform(self.page, plan, {})

    def test_unlabelled_and_enter(self):
        self.page.set_content('<input onkeydown="if(event.key===\'Enter\') this.blur()">')
        self.page.locator("input").focus()
        args = generate(self.page, ["title"], overrides={"title": "input:focus"}, press="Enter")
        result = perform(self.page, args, {"title": "new"})
        self.assertEqual(result["performed"], ["fill", "press"])
        self.assertEqual(self.page.locator("input").input_value(), "new")

    def test_different_origin_or_edited_command(self):
        plan = generate(self.page, ["units"])
        plan["steps"][0]["op"] = "click"
        with self.assertRaises(ValueError):
            perform(self.page, plan, {"units": "2"})
        self.page.goto("http://localhost:9123/form")
        with self.assertRaises(ValueError):
            perform(self.page, plan, {"units": "2"})


if __name__ == "__main__":
    unittest.main()
