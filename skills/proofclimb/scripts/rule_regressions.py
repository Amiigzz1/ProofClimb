"""Keep reviewed failures as repeatable checks on the same source snapshot."""
from collections import defaultdict

from rule_verify import _digest, _key


def _anchor(ref):
    if ref is None:
        return None
    if (type(ref.get("file")) is not str or type(ref.get("line")) is not int or ref["line"] < 1):
        raise ValueError("Expected an exact source reference")
    return ref["file"], ref["line"]


def _predictions(report):
    result = defaultdict(list)
    for i, row in enumerate(report["rules"]):
        result[_key(row)].append((i, row))
    return result


def _state(matches, origin, test, ambiguous):
    if not matches:
        return "absent"
    if len(matches) != 1 or matches[0][0] in ambiguous:
        return "ambiguous"
    _, row = matches[0]
    if origin and tuple(origin) not in map(_anchor, row["evidence"] + row.get("consumers", [])):
        return "missing-origin"
    if test and tuple(test) not in map(_anchor, row["test_candidates"]):
        return "missing-test"
    return "present"


def freeze(baseline, reviewed):
    """Store hashes and anchors only. Never derive truth from a scanner guess."""
    seen, checks = set(), []
    predictions = _predictions(baseline)
    ambiguous = {i for group in baseline["conflicts"] for i in group}
    for truth in reviewed:
        key = _key(truth)
        present = truth["present"]
        if type(present) is not bool or key in seen:
            raise ValueError("Review distinct positive and negative facts")
        seen.add(key)
        origin = _anchor(truth.get("linked")) if present else None
        test = _anchor(truth.get("test")) if present else None
        state = _state(predictions.get(key), origin, test, ambiguous)
        checks.append(dict(key=key, origin=origin, test=test, before=state,
                           expected="present" if present else "absent"))
    if not checks:
        raise ValueError("Provide independent reference observations")
    bundle = dict(revision=baseline["revision"], checks=checks, limits=baseline["reached"])
    return dict(bundle, pin=_digest(bundle))


def replay(current, frozen, pin):
    """Score regressions separately. A missing assertion never counts as a fix."""
    if (frozen.get("pin") != pin or _digest({k: v for k, v in frozen.items() if k != "pin"}) != pin
            or current["revision"] != frozen["revision"]):
        raise ValueError("Changed source or review bundle. Review and freeze again")
    result = {"fixed": [], "regressed": [], "retained": [], "unresolved": []}
    predictions = _predictions(current)
    ambiguous = {i for group in current["conflicts"] for i in group}
    for i, check in enumerate(frozen["checks"]):
        observed = _state(predictions.get(check["key"]), check["origin"], check["test"], ambiguous)
        passed = observed == check["expected"]
        if check["before"] == check["expected"]:
            bucket = "retained" if passed else "regressed"
        else:
            bucket = "fixed" if passed else "unresolved"
        result[bucket].append({"check": i, "observed": observed})
    clear = not (result["regressed"] or result["unresolved"] or current["reached"] or frozen["limits"])
    return dict(pin=pin, revision=current["revision"], results=result,
                counts={k: len(v) for k, v in result.items()},
                decision="sample-matched" if clear else "review")
