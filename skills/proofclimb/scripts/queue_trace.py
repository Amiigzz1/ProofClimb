"""Local lifecycle observations. No broker connection or worker control."""
from hashlib import sha256
from threading import Lock
from time import monotonic_ns


def _tag(value):
    if type(value) is not str or not 0 < len(value) <= 160 or value.strip() != value:
        raise ValueError("Use bounded stable identifiers")
    return value


def _pin(value):
    return sha256(value.encode()).hexdigest()


class QueueTrace:
    """One trace per isolated business operation. Only record observed transitions."""

    def __init__(self, case, *, expected=None, delivery=False, max_attempts=5):
        self.case = _tag(case)
        if (type(max_attempts) is not int or not 1 <= max_attempts <= 100 or
                type(delivery) is not bool or
                expected is not None and (type(expected) is not int or not 1 <= expected <= 4096)):
            raise ValueError("Check trace limits")
        self._expected = expected
        self._delivery = delivery
        self._attempts = max_attempts
        self._lock = Lock()
        self._errors, self._events, self._jobs = set(), [], {}
        self._start = monotonic_ns()

    def note(self, job, stage, *, attempt=1, correlation=None, parent=None):
        """A retry is recorded with the failed attempt number. The next start increments it."""
        job = _tag(job)
        if parent is not None:
            parent = _tag(parent)
        if stage not in ("queued", "started", "succeeded", "failed", "retry", "delivered"):
            raise ValueError("Unknown stage")
        if type(attempt) is not int or attempt < 1:
            raise ValueError("Invalid attempt")
        with self._lock:
            if len(self._events) >= 16384 or (job not in self._jobs and len(self._jobs) >= 4096):
                self._errors.add("limit")
                return
            now = monotonic_ns() - self._start
            self._events.append({"job": _pin(job), "stage": stage, "attempt": attempt,
                                 "parent": _pin(parent) if parent else None, "ns": now})
            if correlation != self.case:
                self._errors.add("correlation")
                return
            if attempt > self._attempts:
                self._errors.add("attempt-limit")
                return
            record = self._jobs.get(job)
            if record is None:
                if stage != "queued" or attempt != 1:
                    self._errors.add("missing-queue")
                    return
                if parent and (parent not in self._jobs or
                               self._jobs[parent]["stage"] not in ("started", "succeeded", "delivered")):
                    self._errors.add("unknown-parent")
                    return
                self._jobs[job] = {"job": _pin(job), "parent": _pin(parent) if parent else None,
                                   "stage": stage, "attempt": 1, "queued": now, "wait_ns": 0, "work_ns": 0}
                return
            if parent and _pin(parent) != record["parent"]:
                self._errors.add("parent-drift")
                return
            previous = record["stage"]
            allowed = {"queued": ("started",), "started": ("failed", "succeeded"),
                       "failed": ("retry",), "retry": ("started",), "succeeded": ("delivered",)}
            if stage not in allowed.get(previous, ()):
                self._errors.add("duplicate" if stage == previous else "out-of-order")
                return
            if attempt != record["attempt"] + int(previous == "retry"):
                self._errors.add("attempt-order")
                return
            if stage == "started":
                record["wait_ns"] += now - record["queued"]
                record["started"] = now
            elif stage == "retry":
                record["queued"] = now
            elif stage in ("succeeded", "failed"):
                record["work_ns"] += now - record["started"]
            record.update(stage=stage, attempt=attempt)

    def report(self):
        with self._lock:
            issues = set(self._errors)
            jobs = [dict(row) for row in self._jobs.values()]
            if not jobs:
                issues.add("no-observations")
            if self._expected is not None and len(jobs) != self._expected:
                issues.add("job-count")
            for row in jobs:
                if row["stage"] == "failed":
                    issues.add("failed")
                elif row["stage"] not in ("succeeded", "delivered"):
                    issues.add("pending")
                elif self._delivery and row["stage"] != "delivered":
                    issues.add("delivery-unconfirmed")
            return {"decision": "review" if issues else "complete", "issues": sorted(issues),
                    "jobs": jobs, "events": [dict(e) for e in self._events],
                    "expected": self._expected, "delivery_required": self._delivery,
                    "retries": sum(e["stage"] == "retry" for e in self._events)}
