"""Build a typed collection of assertions. No source imports or remote services."""
import datetime
import hashlib
import json
import re
import unicodedata
from collections import Counter, defaultdict

TYPED = re.compile(r"([A-Za-z][\w-]{0,47}):([\w./@#:+-]{1,260})")
PRED = re.compile(r"[a-z][a-z0-9_]{0,63}")
TOKEN = r"[A-Za-z][\w-]{0,47}:[\w./@#:+-]{1,260}"
VERBS = {
    "is assigned to": "assigned_to", "assigned to": "assigned_to",
    "reports to": "reports_to", "works for": "works_for", "works at": "works_at",
    "is a member of": "member_of", "is supplied by": "supplied_by",
    "is owned by": "owned_by", "belongs to": "belongs_to",
    "depends on": "depends_on", "is managed by": "managed_by",
    "عضو في": "member_of", "يتبع": "reports_to", "يعمل لدى": "works_for",
    "يعتمد على": "depends_on", "مسند إلى": "assigned_to",
    "is part of": "part_of", "is responsible for": "responsible_for",
    "is located in": "located_in", "is linked to": "linked_to", "is included in": "included_in",
    "is supervised by": "supervised_by", "is approved by": "approved_by",
    "هو عضو في": "member_of", "ينتمي إلى": "belongs_to", "يعمل في": "works_at",
    "يتبع إداريا": "reports_to", "يشرف على": "supervises", "يمتلك": "owns",
    "يدير": "manages", "يضم": "includes", "يشمل": "includes", "يتضمن": "includes",
    "يحتوي على": "contains", "يستخدم": "uses", "يزود": "supplies", "يرتبط بـ": "linked_to",
    "يرفع تقاريره إلى": "reports_to", "مسؤول عن": "responsible_for",
    "يعمل لصالح": "works_for", "ينفذ": "executes", "يتعاون مع": "collaborates_with",
}
ACTIONS = set(("owns manages includes contains uses supplies creates edits reviews approves informs pays "
               "ships assigns transfers supervises supports tracks employs produces imports exports stores "
               "reads writes references reports handles processes requires provides runs hosts serves "
               "operates requests sells buys receives fulfills invoices oversees maintains leads sends "
               "controls covers implements funds depends executes").split())
PERIOD = re.compile(r"(.+?)\s+(?:from|من) (\d{4}-\d{2}-\d{2})(?: (?:until|إلى) (\d{4}-\d{2}-\d{2}))?$", re.I)
SENTENCE = re.compile(r"(" + TOKEN + r")\s+(!?[\w -]{1,64}?)\s+(" + TOKEN + r")", re.I)


def wire(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def digest(obj):
    return hashlib.sha256(wire(obj).encode()).hexdigest()


def label(value):
    return " ".join(unicodedata.normalize("NFC", value).casefold().split())


def typed(raw):
    m = TYPED.fullmatch(raw)
    return m[1].lower() + ":" + m[2] if m else None


def day(value):
    if not value:
        return ""
    if len(value) == 10 and datetime.date.fromisoformat(value).isoformat() == value:
        return value
    raise ValueError("expected YYYY-MM-DD")


def valid(row, date):
    return (not date or ((not row["valid_from"] or row["valid_from"] <= date)
            and (not row["valid_to"] or date < row["valid_to"])))


def overlaps(a, b):
    return max(a["valid_from"], b["valid_from"]) < min(a["valid_to"] or "~", b["valid_to"] or "~")


def _parts(text):
    text = re.sub(r"^(?://|#|--|\*|[-+])\s*", "", text.strip()).strip()
    if not text or len(text) > 950:
        return None
    if "|" in text:
        fields = [x.strip() for x in text.removeprefix("|").split("|")]
        if len(fields) in (4, 6) and not fields[-1]:
            fields.pop()
        if len(fields) in (3, 4, 5) and (typed(fields[0]) or typed(fields[2]) or (
                "_" in fields[1] and PRED.fullmatch(fields[1]) and fields[0].lower() != "subject")):
            return fields
        return None
    text = text.rstrip(".؛。")
    period = PERIOD.fullmatch(text)
    match = SENTENCE.fullmatch(period[1] if period else text)
    if match:
        left, relation, right = match.groups()
        name = VERBS.get(label(relation), label(relation))
        if "_" in name or name in VERBS.values() or name in ACTIONS:
            return [left, name, right] + ([period[2], period[3] or ""] if period else [])


def _entries(row, path):
    row = {str(key).strip().lower(): str(val).strip() if val is not None else ""
           for key, val in row.items() if not isinstance(val, (list, dict))}
    start = row.get("valid_from", "")
    end = row.get("valid_to", "")
    if "subject" in row and "object" in row:
        yield [row["subject"], row.get("predicate", row.get("relation", "")), row["object"], start, end]
        return
    # Preserve the column role. Do not infer that admin_id and creator_id mean the same thing.
    name = path.rsplit("/", 1)[-1].split(".")[0].lower().removesuffix("s")
    kind = row.get("entity_type") or row.get("type") or name
    key = row.get("id") or row.get(kind + "_id")
    if not key or not PRED.fullmatch(kind) or not typed(kind + ":" + key):
        return
    left = kind + ":" + key
    if row.get("alias"):
        yield [left, "alias", row["alias"], start, end]
    for col, val in row.items():
        if col.endswith("_id") and col != kind + "_id" and val and PRED.fullmatch(col):
            yield [left, col, typed(val) or col[:-3] + ":" + val, start, end]


def assertions(path, segments):
    for segment in segments:
        records = (segment["row"] if isinstance(segment.get("row"), dict) else None)
        if records is not None:
            inputs = _entries(records, path)
        else:
            inputs = (_parts(text) for text in segment["text"].splitlines())
        for fields in inputs:
            if not fields:
                continue
            left, verb, right, start, end = (fields + ["", ""])[:5]
            verb = verb.strip().lower()
            negative = verb.startswith("!")
            verb = verb.removeprefix("!")
            try:
                if (not PRED.fullmatch(verb) or not left or not right or max(len(left), len(right)) > 300
                        or (verb == "alias" and (not typed(left) or negative or typed(right)))
                        or (day(start) and day(end) and end <= start)):
                    raise ValueError
                day(end)
            except ValueError:
                yield dict(at=segment["at"], problem="invalid-statement")
                continue
            method = "statement" if records is None else "record"
            if records is not None and verb.endswith("_id") and not any(
                    str(k).strip().lower() == "subject" for k in records):
                method = "candidate"
                if not typed(left) or not typed(right):
                    yield dict(at=segment["at"], problem="unbound-id")
                    continue
                left, right = typed(left), typed(right)
            yield dict(subject=left, predicate=verb, object=right, at=segment["at"], valid_from=start,
                       valid_to=end, negative=negative, method=method)


def _lookup(text, aliases, claim):
    value = typed(text)
    if value:
        return value, []
    hits = [a for a in aliases.get(label(text), ()) if overlaps(claim, a)]
    # A name with multiple owners cannot bridge two IDs. A shorter validity
    # interval must not lend an identity outside its own time range.
    if len({a["subject"] for a in hits}) != 1:
        return None, []
    complete = [a for a in hits if a["valid_from"] <= claim["valid_from"] and
                (a["valid_to"] or "~") >= (claim["valid_to"] or "~")]
    if not complete:
        return None, []
    return complete[0]["subject"], [complete[0]["source"]]


def combine(documents, policy, supplemental=()):
    by_alias, held, inputs = defaultdict(list), [], []
    for path, doc in sorted(documents.items()):
        for raw in doc["claims"]:
            src = dict(file=path, at=raw["at"], sha256=doc["sha256"])
            if "problem" in raw:
                held.append(dict(source=src, reason=raw["problem"]))
            elif raw["predicate"] == "alias":
                by_alias[label(raw["object"])].append(dict(raw, subject=typed(raw["subject"]), source=src))
            else:
                inputs.append((raw, src))
    inputs.extend(supplemental)
    merged = {}
    for raw, src in inputs:
        a, b = raw["subject"], raw["object"]
        source = dict(src, method=raw["method"])
        if raw["method"] in ("record", "statement"):
            if any(len(by_alias.get(label(k), ())) > 512 for k in (a, b)):
                held.append(dict(source=src, reason="alias-limit"))
                continue
            a, left = _lookup(a, by_alias, raw)
            b, right = _lookup(b, by_alias, raw)
            if not a or not b:
                held.append(dict(source=src, reason="unresolved-or-ambiguous"))
                continue
            if left or right:
                source["via"] = left + right
        key = (a, raw["predicate"], b, raw.get("valid_from", ""), raw.get("valid_to", ""),
               raw.get("negative", False))
        if key not in merged:
            merged[key] = dict(zip(("subject", "predicate", "object", "valid_from", "valid_to", "negative"), key))
            merged[key].update(id=digest(key)[:24], evidence=[])
        merged[key]["evidence"].append(source)
    facts = list(merged.values())
    families, collisions, totals = defaultdict(list), [], Counter()
    grouped = policy.get("sources", {})
    kinds, shapes = defaultdict(set), Counter()
    for fact in facts:
        for name in (fact["subject"], fact["object"]):
            kinds[name.partition(":")[0]].add(name)
        shapes[(fact["subject"].partition(":")[0], fact["predicate"], fact["object"].partition(":")[0])] += 1
        evidence = fact["evidence"]
        # One vote per document family AND content hash. Multiple references
        # into one file and exact copies never add independent votes.
        used, families_seen = set(), set()
        for item in sorted(evidence, key=lambda e: e["file"]):
            needed = [item, *item.get("via", [])]
            hashes = {s["sha256"] for s in needed}
            labels = {grouped.get(s["file"], s["sha256"]) for s in needed}
            if item["method"] == "candidate" or hashes & used or labels & families_seen:
                continue
            used.update(hashes)
            families_seen.update(labels)
            fact["support"] = fact.get("support", 0) + 1
        n = fact.setdefault("support", 0)
        fact["grade"] = "corroborated" if n > 1 else "sourced" if n else "candidate"
        if n:
            families[(fact["subject"], fact["predicate"])].append(fact)
    incomplete = False
    work = 0
    unique = set(policy.get("functional", []))
    for (_, predicate), group in families.items():
        if predicate not in unique and not any(c["negative"] for c in group):
            continue
        group.sort(key=lambda f: f["valid_from"])
        for i, first in enumerate(group):
            for j in range(i+1, len(group)):
                second = group[j]
                if first["valid_to"] and second["valid_from"] >= first["valid_to"]:
                    break
                work += 1
                if work > 500000 or len(collisions) >= 10000:
                    incomplete = True
                    break
                opposite = first["object"] == second["object"] and first["negative"] != second["negative"]
                if not opposite and not (predicate in unique and first["object"] != second["object"]
                                         and not first["negative"] and not second["negative"]):
                    continue
                collisions.append(dict(left=first["id"], right=second["id"],
                                       valid_from=max(first["valid_from"], second["valid_from"]),
                                       valid_to=min(first["valid_to"] or "~", second["valid_to"] or "~").replace("~", "")))
            if incomplete:
                break
        if incomplete:
            break
    disputed = {x[k] for x in collisions for k in ("left", "right")}
    for fact in facts:
        if fact["id"] in disputed:
            fact["grade"] = "disputed"
        totals[fact["grade"]] += 1
    schema = dict(kinds={k: len(v) for k, v in kinds.items()},
                  relations=[dict(source=a, predicate=p, target=b, count=n) for (a, p, b), n in sorted(shapes.items())])
    return dict(facts=facts, aliases=dict(by_alias), conflicts=collisions, held=held, schema=schema,
                grades=dict(totals), conflict_scan_incomplete=incomplete)
