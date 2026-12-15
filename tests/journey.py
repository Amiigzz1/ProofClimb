import sys
from pathlib import Path
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from journey import observe
from queue_trace import QueueTrace
from journey_pair import compare_runs
from copy import deepcopy


class Page:
    url = "http://127.0.0.1:8765/orders"
    main_frame = object()

    def __init__(self):
        self.listener = None

    def on(self, event, handler):
        assert event == "response"
        self.listener = handler

    def remove_listener(self, event, handler):
        assert self.listener == handler
        self.listener = None

    def send(self, method, status=200, url=None):
        request = SimpleNamespace(method=method, frame=self.main_frame,
                                  is_navigation_request=lambda: True)
        self.listener(SimpleNamespace(url=url or self.url, request=request, status=status))

    def goto(self, url, **kwargs):
        self.send("GET", url=url)

    def wait_for_timeout(self, timeout):
        import time
        time.sleep(timeout / 1000)


class BoundaryTest(unittest.TestCase):
    def setUp(self):
        self.page = Page()
        self.calls = 0
        self.value = None

    def submit(self):
        self.calls += 1
        self.page.send("POST", 302)
        self.value = {"title": "new title"}

    def run_case(self, **changes):
        args = dict(case="demo", visible=lambda: self.value, stored=lambda: self.value,
                    action=self.submit, expected={"title": "new title"},
                    checks=lambda: {"sibling": True}, timeout_ms=10)
        args.update(changes)
        return observe(self.page, **args)

    def test_expected_fresh_read_and_no_raw_values(self):
        r = self.run_case()
        self.assertEqual(r["decision"], "matched")
        self.assertEqual(r["stored"], r["visible"])
        self.assertNotIn("new title", str(r))
        self.assertEqual(r["fresh_reads"], 1)
        self.assertEqual(self.calls, 1)
        self.assertIsNone(self.page.listener)

    def test_visible_success_can_hide_bad_storage(self):
        r = self.run_case(stored=lambda: {"title": "old title"})
        self.assertIn("unchanged-storage", r["issues"])
        self.assertIn("ui-db-disagree", r["issues"])
        self.assertEqual(self.calls, 1)

    def test_mismatch_can_be_entirely_in_ui(self):
        r = self.run_case(visible=lambda: {"title": "old title"})
        self.assertEqual(set(r["issues"]), {"ui-db-disagree", "visible-mismatch"})

    def test_two_consistent_layers_can_disagree_with_contract(self):
        r = self.run_case(expected={"title": "different"})
        self.assertTrue({"stored-mismatch", "visible-mismatch"} <= set(r["issues"]))
        self.assertNotIn("ui-db-disagree", r["issues"])

    def test_background_is_observed_separately_and_does_not_prove_submission(self):
        def read():
            self.page.send("PATCH", 204)
            self.page.send("GET")
        r = self.run_case(reload=read, background_match=lambda res: res.status == 204)
        self.assertEqual(r["decision"], "matched")
        self.assertEqual(r["background"], [{"verb": "PATCH", "status": 204, "phase": "read"}])
        self.assertIn("submission", self.run_case(background_match=lambda res: True)["issues"])

    def test_failed_background_request_blocks_approval(self):
        def read():
            self.page.send("PATCH", 503)
            self.page.send("GET")
        r = self.run_case(reload=read, background_match=lambda res: res.status == 503)
        self.assertEqual(r["issues"], ["background-failure"])

    def test_read_cannot_replay_write(self):
        r = self.run_case(reload=lambda: self.page.send("POST"))
        self.assertTrue({"no-fresh-navigation", "multiple-writes", "write-during-read"} <= set(r["issues"]))

    def test_partial_queue_is_open_and_poll_never_replays_submit(self):
        q = QueueTrace("demo")
        q.note("task", "queued", correlation="demo")
        r = self.run_case(trace=q)
        self.assertIn("queue", r["issues"])
        self.assertEqual(self.calls, 1)

    def test_pair_replays_queue_and_rejects_missing_transitions(self):
        q = QueueTrace("demo", expected=2)
        for name, parent in [("first", None), ("child", "first")]:
            for stage in ("queued", "started", "succeeded"):
                q.note(name, stage, correlation="demo", parent=parent)
        a = [self.run_case(trace=q)]
        b = deepcopy(a)
        b[0]["ms"]["total"] += 1
        self.assertEqual(compare_runs(a, b)["decision"], "matched")
        b[0]["queue"]["events"].pop()
        self.assertEqual(compare_runs(a, b)["decision"], "review")

    def test_pair_requires_repeat_agreement_on_expected_values_and_controls(self):
        a = [self.run_case()]
        for key, value in [("controls", {"other": True}), ("stored", "f" * 64), ("writes", []),
                           ("fresh_reads", 0), ("decision", "review")]:
            b = deepcopy(a)
            b[0][key] = value
            self.assertEqual(compare_runs(a, b)["decision"], "review")
        with self.assertRaises(ValueError):
            compare_runs(a + a, a + a)

    def test_control_and_response_evidence(self):
        r = self.run_case(checks=lambda: {}, response_match=lambda r: False)
        self.assertEqual(set(r["issues"]), {"submission", "control"})

    def test_allow_local_only_and_cleanup_on_error(self):
        self.page.url = "https://example.invalid/"
        with self.assertRaises(ValueError):
            self.run_case()
        self.assertEqual(self.calls, 0)
        self.page.url = "http://localhost:8000/"
        with self.assertRaises(RuntimeError):
            self.run_case(visible=lambda: (_ for _ in ()).throw(RuntimeError()))
        self.assertIsNone(self.page.listener)

    def test_drift_during_reload(self):
        def reload():
            self.page.send("GET")
            self.value = {"title": "changed"}
        self.assertIn("storage-drift", self.run_case(reload=reload)["issues"])

    def test_different_number_types_remain_distinct(self):
        self.assertIn("visible-mismatch",
                      self.run_case(expected={"n": 1}, visible=lambda: {"n": True})["issues"])


if __name__ == "__main__":
    unittest.main()
