"""Bounded overlapping submissions in disposable test environments only."""
from threading import Barrier, BrokenBarrierError, Lock, Thread, get_ident
from time import perf_counter_ns
import re


def race(workers, *, verify, timeout_s=45):
    """Workers prepare independent sessions in their own thread, then submit once.

    Each returns True on its predeclared expected outcome, including a handled
    conflict when appropriate. Verify the durable joint outcome after both close.
    Verification runs on the caller thread. Configure a separate read timeout
    on its connection. This function cannot cancel in-flight calls.
    """
    if (type(workers) is not dict or not 2 <= len(workers) <= 8 or
            not all(isinstance(k, str) and re.fullmatch(r"[\w.-]{1,64}", k) and callable(v)
                    for k, v in workers.items()) or not callable(verify) or
            type(timeout_s) not in (int, float) or not 0 < timeout_s <= 300):
        raise ValueError("Use two to eight independent workers and a bounded deadline")
    start = perf_counter_ns()
    deadline = start + int(timeout_s * 1e9)
    barrier = Barrier(len(workers))
    lock = Lock()
    problems, times, passed = set(), {}, {}

    def remaining():
        return max(0, (deadline - perf_counter_ns()) / 1e9)

    def worker(label, prepare):
        used, owner = False, get_ident()

        def submit(action):
            nonlocal used
            if get_ident() != owner or used or not callable(action):
                with lock:
                    problems.add("invalid-submit")
                barrier.abort()
                raise RuntimeError("Submit one operation from its owning thread")
            used = True
            barrier.wait(timeout=remaining())
            if not remaining():
                raise TimeoutError()
            began = perf_counter_ns()
            try:
                return action()
            finally:
                end = perf_counter_ns()
                with lock:
                    times[label] = (began - start, end - start)

        try:
            ok = prepare(submit)
            with lock:
                passed[label] = ok is True and used
                if not used:
                    problems.add("missing-submit")
                    barrier.abort()
        except (Exception, SystemExit) as error:
            barrier.abort()
            with lock:
                problems.add("barrier" if isinstance(error, BrokenBarrierError) else "worker-error")
                passed[label] = False

    threads = [Thread(target=worker, args=(key, fn), daemon=True) for key, fn in workers.items()]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(remaining())
    alive = any(thread.is_alive() for thread in threads)
    if alive:
        barrier.abort()
    with lock:
        issues, outcomes, intervals = problems.copy(), passed.copy(), times.copy()
    if alive or not remaining():
        issues.add("deadline")
    if not all(outcomes.get(name) for name in workers):
        issues.add("worker")
    overlap = 0
    if len(intervals) == len(workers):
        overlap = max(0, min(b for _, b in intervals.values()) - max(a for a, _ in intervals.values()))
    if not overlap:
        issues.add("no-overlap")
    checks = {}
    if not alive and remaining():
        try:
            result = verify()
            if (type(result) is dict and 0 < len(result) <= 256 and
                    all(type(k) is str and 0 < len(k) <= 128 and type(v) is bool for k, v in result.items())):
                checks = dict(result)
        except Exception:
            issues.add("verification-error")
    if not checks or not all(checks.values()):
        issues.add("control")
    if not remaining():
        issues.add("deadline")
    return {"decision": "review" if issues else "matched", "issues": sorted(issues),
            "overlap_ms": overlap / 1e6, "intervals_ns": intervals, "workers": outcomes,
            "checks": checks, "unjoined": alive, "elapsed_ms": (perf_counter_ns() - start) / 1e6}
