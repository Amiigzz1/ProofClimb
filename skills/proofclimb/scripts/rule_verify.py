"""Verify additional declarations and link executed tests in a trusted harness.

Never load a project by path from the report. Callers register loaded models or
supply a metadata callback and provide execution records from their own runner.
"""
from collections import Counter, defaultdict
import hashlib
import json
from time import perf_counter

from business_rules import RuleIndex


def _digest(item):
    return hashlib.sha256(json.dumps(item, ensure_ascii=True, allow_nan=False,
                                     sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _value(row):
    if row["rule"] != "choices":
        return row["value"]
    keys = row["value"]
    types = row.get("choice_types", ["str"] * len(keys))
    if len(types) != len(keys) or set(types) - {"str", "int"}:
        raise ValueError("Invalid choice types")
    return [int(key) if kind == "int" else key for key, kind in zip(keys, types)]


def _typed(value):
    if type(value) is list:
        return ("choices", tuple(sorted(set(_typed(v) for v in value))))
    if type(value) not in (str, int, float, bool):
        raise ValueError("Unsupported observation")
    return type(value).__name__, value


def _identity(row):
    return {k: row[k] for k in ("file", "owner", "action", "layer", "field")}


def _key(row):
    return _digest([_identity(row), row["rule"], _typed(_value(row)), row.get("unique_scope")])


def additional(report, graded):
    """Exclude only exact previously graded declarations on this snapshot."""
    known = {_key(r) for r in graded}
    return [i for i, row in enumerate(report["rules"]) if _key(row) not in known]


def django_reader(models):
    """Build a reader for registered (file, class) pairs in an isolated Django app."""
    from django.core.exceptions import FieldDoesNotExist
    from django.core.validators import (MaxLengthValidator, MinLengthValidator,
                                        MaxValueValidator, MinValueValidator)
    from django.db.models import UniqueConstraint

    limits = {MinLengthValidator: "min_length", MaxLengthValidator: "max_length",
              MinValueValidator: "min", MaxValueValidator: "max"}

    def read(items):
        observations = {}
        for item in items:
            model = models.get((item["file"], item["owner"]))
            if model is None or item["layer"] != "model" or item["action"] != "both":
                continue
            meta = model._meta
            try:
                field = meta.get_field(item["field"])
            except FieldDoesNotExist:
                continue
            if field.auto_created or field.name != item["field"]:
                continue
            unique = (field.unique or any(
                isinstance(c, UniqueConstraint) and not c.condition and not c.expressions
                and tuple(c.fields) == (field.name,) for c in meta.constraints)
                or any(tuple(g) == (field.name,) for g in meta.unique_together))
            result = {"unique": bool(unique), "required": bool(field.editable and not field.blank),
                      "nullable": bool(field.null)}
            options = field.choices
            # Never call dynamic choices or invoke arbitrary validators.
            if type(options) in (list, tuple) and len(options) <= 128:
                values = []
                for pair in options:
                    if type(pair) not in (tuple, list) or len(pair) != 2:
                        break
                    group = pair[1] if type(pair[1]) in (tuple, list) else [pair]
                    if len(group) + len(values) > 128 or any(
                            type(q) not in (list, tuple) or len(q) != 2 or type(q[0]) not in (str, int)
                            or isinstance(q[1], (list, tuple)) for q in group):
                        break
                    values.extend(q[0] for q in group)
                else:
                    result["choices"] = values
            bounds = defaultdict(set)
            if type(field.max_length) is int:
                bounds["max_length"].add(field.max_length)
            for validator in field.validators:
                kind = limits.get(type(validator))
                if kind and type(validator.limit_value) in (int, float):
                    bounds[kind].add(validator.limit_value)
            for k, values in bounds.items():
                if len(values) == 1:
                    result[k] = next(iter(values))
            observations[item["id"]] = result
        return observations
    return read


def _receipts(records, rules, revision):
    matches = defaultdict(list)
    seen = set()
    for record in records:
        if (record.get("revision") != revision or record.get("kind") not in ("replay", "project")
                or record.get("status") not in ("passed", "failed", "skipped")
                or type(record.get("case")) is not str or not record["case"].strip()
                or not isinstance(record.get("fields"), list) or not record["fields"]
                or not all(type(k) is str for k in record["fields"])):
            raise ValueError("Incomplete or stale test receipt")
        key = tuple(record.get(k) for k in ("file", "sha256", "line", "test", "owner", "action", "rule"))
        if not all(type(k) is str and k for k in (*key[:2], *key[4:])):
            raise ValueError("Receipt needs the caller, action, rule and file digest")
        if type(key[2]) is not int or type(key[3]) is not int or not 0 < key[3] <= key[2]:
            raise ValueError("Invalid execution location")
        for field in record["fields"]:
            marker = key + (field, record["case"], record["kind"])
            if marker in seen:
                raise ValueError("Duplicate receipt")
            seen.add(marker)
            matches[key + (field,)].append(record)

    used = Counter()
    links = []
    for i, row in enumerate(rules):
        for ref in row["test_candidates"]:
            scenario = ref.get("scenario")
            if not scenario:
                continue
            key = (ref["file"], ref["sha256"], ref["line"], scenario["test"],
                   row["owner"], row["action"], row["rule"], row["field"])
            records = matches.get(key, [])
            used[key] += 1
            outcomes = [{"case_pin": _digest(r), "kind": r["kind"], "status": r["status"]} for r in records]
            links.append(dict(source=i, file=ref["file"], line=ref["line"], scenario=scenario,
                              executions=outcomes))
    if any(used[key] != 1 for key in matches):
        raise ValueError("Receipt does not match a pinned candidate, field and test")
    return links


def review(root, report, observe, *, selected=None, receipts=(), index=None):
    """Recheck source digests, then compare typed declarations with native metadata.

    observe receives one record per field and no expected values. It returns a
    mapping of the opaque field IDs to independently measured rule dictionaries.
    Missing answers remain unknown. Never infer a test pass from a declaration.
    """
    start = perf_counter()
    index = index or RuleIndex()
    fingerprint = _digest(dict(report, reused=0))

    def current():
        return (_digest(dict(report, reused=0)) == fingerprint and
                _digest(dict(index.scan(root), reused=0)) == fingerprint)

    if not current():
        raise ValueError("Stale source report")
    rules = report["rules"]
    ids = list(range(len(rules))) if selected is None else list(selected)
    if (not all(type(i) is int and 0 <= i < len(rules) for i in ids)
            or len(set(ids)) != len(ids)):
        raise ValueError("Expected distinct rule indices")
    ambiguous = {i for conflict in report["conflicts"] for i in conflict}
    subjects = {}
    for i in ids:
        identity = _identity(rules[i])
        token = _digest(identity)
        subjects[token] = dict(identity, id=token)
    answers = observe(list(subjects.values())) if subjects else {}
    if type(answers) is not dict or set(answers) - set(subjects) or not all(
            type(x) is dict for x in answers.values()):
        raise ValueError("Expected only registered field observations")
    verdicts = []
    for i in ids:
        row = rules[i]
        observed = answers.get(_digest(_identity(row)), {})
        kind = row["rule"]
        result = "unverified"
        if (i not in ambiguous and kind in observed and kind != "scoped_unique"
                and not row.get("unique_scope")):
            result = "supported" if _typed(observed[kind]) == _typed(_value(row)) else "different"
        verdicts.append(dict(source=i, rule_pin=_digest(row), outcome=result))
    links = _receipts(receipts, rules, report["revision"])
    if not current():
        raise ValueError("Report or source changed during review")
    return dict(revision=report["revision"], pin=fingerprint, fields=len(subjects), results=verdicts,
                counts=dict(Counter(v["outcome"] for v in verdicts)), test_links=links,
                elapsed_ms=round((perf_counter() - start)*1000, 3), decision="review",
                scope="Isolated declarations only. Replays and project runs are reported separately.")
