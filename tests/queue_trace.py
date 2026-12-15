import sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from queue_trace import QueueTrace


def send(trace, name, *stages, attempt=1, parent=None):
    for stage in stages:
        trace.note(name, stage, correlation=trace.case, parent=parent, attempt=attempt)


class JobsTest(unittest.TestCase):
    def test_retry_wait_and_work(self):
        q = QueueTrace("dispatch", expected=1)
        send(q, "first", "queued", "started", "failed")
        self.assertIn("failed", q.report()["issues"])
        send(q, "first", "retry")
        self.assertIn("pending", q.report()["issues"])
        send(q, "first", "started", "succeeded", attempt=2)
        result = q.report()
        self.assertEqual(result["decision"], "complete")
        self.assertEqual(result["retries"], 1)
        self.assertGreaterEqual(result["jobs"][0]["work_ns"], 0)
        self.assertGreaterEqual(result["jobs"][0]["wait_ns"], 0)

    def test_nested_job_and_delivery(self):
        q = QueueTrace("order", expected=2, delivery=True)
        send(q, "root", "queued", "started")
        send(q, "child", "queued", parent="root")
        send(q, "root", "succeeded", "delivered")
        send(q, "child", "started", "succeeded")
        self.assertEqual(q.report()["issues"], ["delivery-unconfirmed"])
        send(q, "child", "delivered")
        self.assertEqual(q.report()["decision"], "complete")
        send(q, "child", "delivered")
        self.assertIn("duplicate", q.report()["issues"])

    def test_partial_foreign_and_empty_traces(self):
        q = QueueTrace("local", expected=1)
        self.assertIn("no-observations", q.report()["issues"])
        q.note("root", "queued", correlation="other")
        send(q, "job", "succeeded")
        self.assertEqual(set(q.report()["issues"]),
                         {"missing-queue", "correlation", "job-count", "no-observations"})

    def test_order_attempts_and_parent(self):
        q = QueueTrace("case", max_attempts=2)
        send(q, "a", "queued", parent="later")
        send(q, "b", "queued", "succeeded")
        send(q, "b", "started", attempt=2)
        send(q, "b", "started", attempt=3)
        self.assertTrue({"unknown-parent", "out-of-order", "attempt-order", "attempt-limit"} <=
                        set(q.report()["issues"]))

    def test_threaded_jobs_and_output_isolation(self):
        q = QueueTrace("case", expected=20)
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda i: send(q, f"private-{i}", "queued", "started", "succeeded"), range(20)))
        snapshot = q.report()
        self.assertNotIn("private-", str(snapshot))
        snapshot["jobs"][0]["stage"] = "failed"
        self.assertEqual(q.report()["decision"], "complete")
        self.assertEqual(len(q.report()["events"]), 60)

    def test_declarations_and_shapes(self):
        with self.assertRaises(ValueError):
            QueueTrace("case", expected=True)
        for stage, attempt in [("unknown", 1), ("queued", False), ("started", -1)]:
            with self.assertRaises(ValueError):
                QueueTrace("order").note("id", stage, attempt=attempt)


if __name__ == "__main__":
    unittest.main()
