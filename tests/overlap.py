import sys
from pathlib import Path
import unittest
from threading import Barrier, Lock, Event
from time import sleep

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from overlap import race


class ConcurrentTest(unittest.TestCase):
    def run_stock(self, guarded):
        at_read = Barrier(2)
        stock = {"available": 1, "claims": 0}
        lock = Lock()

        def worker(submit):
            def reserve():
                before = stock["available"]
                at_read.wait(2)
                with lock:
                    if not guarded or stock["available"] == before:
                        stock["available"] = before - 1
                        stock["claims"] += 1
                return True
            return submit(reserve)

        return race({"first": worker, "second": worker},
                    verify=lambda: {"count": stock["available"] == 0, "claims": stock["claims"] == 1})

    def test_overlap_and_joint_control(self):
        safe = self.run_stock(True)
        self.assertEqual(safe["decision"], "matched")
        self.assertGreater(safe["overlap_ms"], 0)
        stale = self.run_stock(False)
        self.assertEqual(stale["issues"], ["control"])
        self.assertEqual(stale["checks"], {"count": True, "claims": False})

    def test_no_replay(self):
        calls = []
        def bad(submit):
            submit(lambda: calls.append(1))
            try:
                submit(lambda: calls.append(2))
            except RuntimeError:
                pass
            return True
        result = race({"a": bad, "b": lambda submit: submit(lambda: True)}, verify=lambda: {"ok": True})
        self.assertEqual(calls, [1])
        self.assertIn("invalid-submit", result["issues"])

    def test_missing_submission_releases_waiter(self):
        result = race({"a": lambda submit: True, "b": lambda submit: submit(lambda: True)},
                      verify=lambda: {"checked": True}, timeout_s=2)
        self.assertIn("missing-submit", result["issues"])
        self.assertFalse(result["unjoined"])

    def test_worker_failure_never_claims_overlap(self):
        def failed(submit):
            raise ValueError("private")
        result = race({"a": failed, "b": lambda submit: submit(lambda: True)}, verify=lambda: {})
        self.assertIn("worker-error", result["issues"])
        self.assertIn("no-overlap", result["issues"])
        self.assertNotIn("private", str(result))

    def test_unjoined_work_cannot_be_verified(self):
        hold, verified = Event(), []
        def slow(submit):
            hold.wait(2)
            return True
        try:
            result = race({"a": slow, "b": slow}, verify=lambda: verified.append(True), timeout_s=.05)
            self.assertTrue(result["unjoined"])
            self.assertIn("deadline", result["issues"])
            self.assertFalse(verified)
        finally:
            hold.set()

    def test_empty_and_non_boolean_assertions_stay_open(self):
        workers = {k: lambda submit: submit(lambda: sleep(.02) or True) for k in ("one", "two")}
        for bad in [{}, {"count": 1}]:
            self.assertIn("control", race(workers, verify=lambda: bad)["issues"])
        with self.assertRaises(ValueError):
            race({}, verify=lambda: {})


if __name__ == "__main__":
    unittest.main()
