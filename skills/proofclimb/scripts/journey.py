"""Verify one local Playwright submission with fresh UI, independent DB and optional queue evidence."""
import hashlib
import json
import math
import re
from time import monotonic
from urllib.parse import urlsplit


def _need(ok, message):
    if not ok:
        raise ValueError(message)


def _origin(url):
    parsed = urlsplit(url)
    _need(parsed.scheme in ("http", "https") and parsed.hostname in ("127.0.0.1", "::1", "localhost")
          and not parsed.username and not parsed.password, "Use an isolated loopback origin")
    return parsed.scheme, parsed.hostname, parsed.port


def _fingerprint(values):
    if values is None:
        return None
    _need(type(values) is dict and 0 < len(values) <= 128, "Provide a bounded projection")
    for key, value in values.items():
        _need(type(key) is str and 0 < len(key) <= 128, "Invalid projection key")
        _need(value is None or type(value) in (bool, int, str) or
              (type(value) is float and math.isfinite(value)), "Use exact scalar projections")
    raw = json.dumps(values, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()
    _need(len(raw) <= 131072, "Split large projections")
    return hashlib.sha256(raw).hexdigest()


def observe(page, *, case, action, visible, stored, expected, checks, reload=None,
            trace=None, timeout_ms=5000, response_match=None, require_change=True,
            background_match=None):
    """Submit once. A read-only poll can repeat, the business action cannot.

    Use an offline, loopback-only browser context and a disposable test DB.
    The callbacks own their own timeouts. Only digests of projected values leave this function.
    """
    _need(type(case) is str and re.fullmatch(r"[\w.-]{1,128}", case), "Use a stable case name")
    _need(type(timeout_ms) is int and 0 < timeout_ms <= 60000 and type(require_change) is bool,
          "Invalid comparison options")
    _need(trace is None or trace.case == case, "Trace case mismatch")
    origin = _origin(page.url)
    target = _fingerprint(expected)
    _need(target is not None, "Provide independent expected values")
    start = monotonic()
    before = _fingerprint(stored())
    writes, loads, background, issues = [], [], [], set()
    reading = False

    def on_response(response):
        verb = response.request.method
        if verb not in ("POST", "PATCH", "PUT", "DELETE", "GET"):
            return
        try:
            same = _origin(response.url) == origin
        except ValueError:
            same = False
        if not same:
            if verb != "GET":
                issues.add("unexpected-origin")
            return
        if verb == "GET":
            if (reading and response.request.is_navigation_request() and
                    response.request.frame == page.main_frame and 200 <= response.status < 300):
                loads.append(response.status)
            return
        if background_match is not None and background_match(response):
            if len(background) >= 128:
                issues.add("response-limit")
            else:
                background.append({"verb": verb, "status": response.status,
                                   "phase": "read" if reading else "submit"})
            if not 200 <= response.status < 400:
                issues.add("background-failure")
            return
        if reading:
            issues.add("write-during-read")
        if response_match is None or response_match(response):
            if len(writes) >= 128:
                issues.add("response-limit")
            else:
                writes.append({"verb": verb, "status": response.status})

    page.on("response", on_response)
    try:
        action()
        submitted = monotonic()
        _need(_origin(page.url) == origin, "Submission left the test origin")
        deadline = submitted + timeout_ms / 1000
        polls = 0
        while True:
            polls += 1
            observed = _fingerprint(stored())
            queue = trace.report() if trace is not None else None
            if observed == target and (queue is None or queue["decision"] == "complete"):
                break
            remaining = deadline - monotonic()
            if remaining <= 0:
                issues.add("settle-timeout")
                break
            page.wait_for_timeout(min(remaining * 1000, 25 * 2 ** min(polls - 1, 4)))
        settled = monotonic()
        reading = True
        if reload is not None:
            reload()
        else:
            # Force a new GET even when a form returned HTML directly to a POST.
            page.goto(page.url, wait_until="domcontentloaded", timeout=timeout_ms)
        _need(_origin(page.url) == origin, "Read left the test origin")
        ui = _fingerprint(visible())
        db = _fingerprint(stored())
        controls = checks()
        _need(type(controls) is dict and len(controls) <= 256 and
              all(type(k) is str and 0 < len(k) <= 160 and type(v) is bool for k, v in controls.items()),
              "Use named boolean controls")
        if trace is not None:
            queue = trace.report()
    finally:
        page.remove_listener("response", on_response)

    if not writes or any(not 200 <= x["status"] < 400 for x in writes):
        issues.add("submission")
    if len(writes) > 1:
        issues.add("multiple-writes")
    if not loads:
        issues.add("no-fresh-navigation")
    if require_change and before == db:
        issues.add("unchanged-storage")
    if observed != db:
        issues.add("storage-drift")
    if ui != target:
        issues.add("visible-mismatch")
    if db != target:
        issues.add("stored-mismatch")
    if ui != db:
        issues.add("ui-db-disagree")
    if not controls or not all(controls.values()):
        issues.add("control")
    if queue is not None and queue["decision"] != "complete":
        issues.add("queue")
    end = monotonic()
    return {"case": case, "decision": "review" if issues else "matched", "issues": sorted(issues),
            "before": before, "expected": target, "visible": ui, "stored": db,
            "controls": controls, "writes": writes, "background": background, "fresh_reads": len(loads), "queue": queue,
            "polls": polls, "ms": {"action": round((submitted - start) * 1000, 2),
                                  "settle": round((settled - submitted) * 1000, 2),
                                  "reload": round((end - settled) * 1000, 2),
                                  "total": round((end - start) * 1000, 2)}}
