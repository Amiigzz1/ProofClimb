"""Bounded black-box checks of individual field rules against a trusted test adapter.

Generate a plan from a read-only scan. Only a caller-supplied adapter may run
application code. The adapter receives inputs without the expected verdicts.
"""
from collections import Counter
import hashlib
import json
import sys
from time import perf_counter

from business_rules import RuleIndex


def _digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, allow_nan=False,
                                     separators=(",", ":")).encode()).hexdigest()


def _cases(rule, value, field, *, types=None, default=False):
    # Each item specifies a test stimulus and a single-constraint expectation.
    if rule == "required" and value is True:
        good = 1 if field == "id" or field.endswith("_id") else "sample"
        missing = [] if default else [("omitted", None, False)]
        return [("present", good, True), *missing, ("blank", "", False)]
    if rule == "nullable" and value is True:
        return [("null", None, True)]
    if rule in ("min", "max", "min_length", "max_length") and type(value) is int:
        numbers = (value, value + (1 if rule.startswith("max") else -1))
        if rule.endswith("_length"):
            if min(numbers) < 0 or max(numbers) > 4096:
                return []
            return [("boundary", "x" * numbers[0], True), ("outside", "x" * numbers[1], False)]
        if max(map(abs, numbers)) <= 2 ** 53 - 1:
            return [("boundary", numbers[0], True), ("outside", numbers[1], False)]
    if rule == "choices" and type(value) is list and 0 < len(value) <= 128:
        # Restore explicit integer keys only. Ambiguous numeric text needs review.
        if types is not None:
            if (types != ["int"] * len(value) or not all(
                    type(v) is str and len(v) <= 16 and v.removeprefix("-").isascii()
                    and v.removeprefix("-").isdigit() and str(int(v)) == v
                    and abs(int(v)) < 2 ** 53 for v in value)):
                return []
            keys = dict.fromkeys(map(int, value))
            outside = next(n for n in range(len(keys) + 1) if n not in keys)
            return [("member", v, True) for v in keys] + [("nonmember", outside, False)]
        if not all(type(v) is str and v and len(v) <= 96 for v in value):
            return []
        if any(v.lstrip("-").isdigit() for v in value):
            return []
        outside = next("other" + str(n) for n in range(len(value) + 1) if "other" + str(n) not in value)
        return [("member", v, True) for v in dict.fromkeys(value)] + [("nonmember", outside, False)]
    return []


def changed_rules(previous, current):
    """Prioritize changes for a focused rerun. Never carry forward a pass.

    Match whole evidence records, including dependencies and candidate tests.
    Preserve multiplicity and surface removals separately by previous index.
    Caller must review gaps and unrelated runtime changes before selection.
    """
    from collections import defaultdict, deque
    prior = defaultdict(deque)
    for i, row in enumerate(previous["rules"]):
        prior[_digest(row)].append(i)
    changed = []
    for i, row in enumerate(current["rules"]):
        hits = prior.get(_digest(row))
        if hits:
            hits.popleft()
        else:
            changed.append(i)
    removed = sorted(i for group in prior.values() for i in group)
    review = ("conflicts", "reached", "gaps", "group_constraints")
    wider = any(previous.get(k) != current.get(k) for k in review)
    return dict(selected=list(range(len(current["rules"]))) if wider else changed,
                previous_only=removed, expanded=wider, decision="review")


def design(report, selected=None):
    """Use zero-based rule indices. No execution, shell commands or file writes."""
    rules = report["rules"]
    ids = list(range(len(rules))) if selected is None else list(selected)
    if (len(ids) > 8000 or not all(type(i) is int and 0 <= i < len(rules) for i in ids)
            or len(set(ids)) != len(ids)):
        raise ValueError("Choose distinct in-range rule indices")
    conflict = {i for group in report["conflicts"] for i in group}
    checks, skipped = [], []
    count = size = 0
    for i in ids:
        row = rules[i]
        probes = _cases(row["rule"], row["value"], row["field"],
                        types=row.get("choice_types"), default=row.get("has_default", False))
        if i in conflict or not probes:
            skipped.append(dict(source=i, reason="conflict" if i in conflict else "manual-probe"))
            continue
        check = {"source": i, "identity": {k: row[k] for k in
                 ("file", "owner", "field", "action", "layer", "rule")},
                 "rule_pin": _digest(row), "line": row["line"], "sha256": row["sha256"],
                 "evidence": row["evidence"], "test_candidates": row["test_candidates"],
                 "cases": [dict(probe=kind, value=value, accepted=expected)
                           for kind, value, expected in probes]}
        weight = len(json.dumps(check, allow_nan=False))
        if count + len(probes) > 2048 or size + weight > 4 * 1024 * 1024:
            skipped.append(dict(source=i, reason="budget"))
            continue
        count += len(probes)
        size += weight
        checks.append(check)
    result = dict(revision=report["revision"], selected=ids, checks=checks, skipped=skipped,
                  cases=count, reached=report["reached"], gaps=report["gaps"], decision="review")
    return dict(result, pin=_digest(result))


def run(root, plan, pin, validate, *, index=None):
    """Run a single reviewed batch against an independently configured validator.

    validate(inputs) must return an ordered list of booleans, one per input.
    No expected answers are sent. Configure the harness to isolate each rule.
    Never use it to submit requests to live accounts or persist real data.
    """
    if not callable(validate) or not isinstance(plan, dict) or not plan.get("cases"):
        raise ValueError("Provide a nonempty plan and a trusted validation adapter")
    index = index or RuleIndex()
    def intact():
        return plan.get("pin") == pin and _digest({k: v for k, v in plan.items() if k != "pin"}) == pin

    if not intact():
        raise ValueError("Plan or selected source changed before validation")
    before = index.scan(root)
    if design(before, plan["selected"])["pin"] != pin:
        raise ValueError("Plan or selected source changed before validation")
    inputs = [dict(check["identity"], value=case["value"], missing=case["probe"] == "omitted")
              for check in plan["checks"] for case in check["cases"]]
    start = perf_counter()
    outcomes = validate(inputs)
    elapsed = round((perf_counter() - start) * 1000, 3)
    if (type(outcomes) is not list or len(outcomes) != plan["cases"]
            or not all(type(v) is bool for v in outcomes)):
        raise ValueError("Expected exactly one boolean per case")
    # Re-read every file. The pinned plan was already derived before the
    # adapter ran, so the same snapshot does not need a second expansion.
    after = index.scan(root)
    if not intact() or dict(after, reused=0) != dict(before, reused=0):
        raise ValueError("Sources or plan changed during validation")
    results = []
    cursor = 0
    for check in plan["checks"]:
        cases = check["cases"]
        answers = outcomes[cursor:cursor+len(cases)]
        cursor += len(cases)
        expected = [c["accepted"] for c in cases]
        decision = ("mismatch" if answers != expected else
                    "matched" if set(expected) == {False, True} else "one-sided")
        results.append(dict(source=check["source"], rule_pin=check["rule_pin"],
                            decision=decision, observed=answers, cases=len(cases)))
    summary = dict(Counter(item["decision"] for item in results))
    return dict(pin=pin, revision=plan["revision"], results=results, counts=summary,
                elapsed_ms=elapsed, skipped=len(plan["skipped"]), cases=cursor,
                decision="matched" if (not plan["skipped"] and not plan["reached"]
                                       and not plan["gaps"] and set(summary) == {"matched"}) else "review",
                scope="Isolated rules only. Review one-sided checks, application behavior and test links.")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python -B rule_trials.py ROOT")
    print(json.dumps(design(RuleIndex().scan(sys.argv[1])), allow_nan=False))
