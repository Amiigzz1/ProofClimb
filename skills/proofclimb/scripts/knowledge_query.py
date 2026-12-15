"""Local graph queries and test proposals with separate reviewed expectations."""
from collections import defaultdict, deque
import re

from knowledge_facts import day, digest, label, valid, wire


def _index(snapshot, at="", allow_candidates=True):
    day(at)
    active = [e for e in snapshot["facts"] if valid(e, at) and (allow_candidates or e["support"])]
    adj = defaultdict(list)
    for fact in active:
        for side in ("subject", "object"):
            adj[fact[side]].append(fact)
    return active, adj


def _disputed(snapshot, at):
    return {c[key] for c in snapshot["conflicts"] if valid(c, at) for key in ("left", "right")}


def resolve(snapshot, name, at=""):
    if ":" in name:
        return name
    owners = {a["subject"] for a in snapshot["aliases"].get(label(name), []) if valid(a, at)}
    if len(owners) != 1:
        raise ValueError("supply a typed ID for an unknown or ambiguous name")
    return owners.pop()


def follow(snapshot, start, predicates, at=""):
    """Follow positive assertions in order. Expose unresolved alternatives together."""
    if not 1 <= len(predicates) <= 8:
        raise ValueError("expected one to eight predicates")
    _, adj = _index(snapshot, at, False)
    nodes = {resolve(snapshot, start, at)}
    disputed = _disputed(snapshot, at)
    evidence, uncertain = [], False
    for pred in predicates:
        rows = [r for n in sorted(nodes) for r in adj[n] if r["subject"] == n and r["predicate"] == pred]
        if len(predicates) > 1 and not at and any(r["valid_from"] or r["valid_to"] for r in rows):
            raise ValueError("supply --at for a temporal path")
        evidence.append(sorted({r["id"] for r in rows}))
        nodes = {r["object"] for r in rows if not r["negative"]}
        uncertain |= any(r["id"] in disputed for r in rows)
    return dict(targets=sorted(nodes), evidence=evidence,
                decision="review" if uncertain or not nodes or snapshot["conflict_scan_incomplete"] else "observed")


def impact(snapshot, start, depth=3, at="", direction="both", limit=160):
    if direction not in ("in", "out", "both") or not 1 <= depth <= 8 or not 1 <= limit <= 5000:
        raise ValueError("invalid traversal options")
    _, adj = _index(snapshot, at)
    first = resolve(snapshot, start, at)
    queue, visited, used, paths = deque([(first, [])]), {first}, set(), []
    while queue:
        node, trail = queue.popleft()
        if len(trail) == depth:
            continue
        for edge in adj[node]:
            out = edge["subject"] == node
            if edge["negative"] or edge["id"] in used:
                continue
            if (out and direction == "in") or (not out and direction == "out"):
                continue
            if len(paths) == limit:
                return dict(paths=paths, truncated=True)
            used.add(edge["id"])
            other = edge["object" if out else "subject"]
            steps = trail + [edge["id"]]
            paths.append(dict(node=other, via=steps, direction="out" if out else "in",
                              predicate=edge["predicate"], grade=edge["grade"]))
            if other not in visited:
                visited.add(other)
                queue.append((other, steps))
    return dict(paths=paths, truncated=False)


def _tokens(value):
    return set(re.findall(r"[^\W_]+", label(value)))


class SearchIndex:
    """Keep a single immutable snapshot and time slice for an interactive session."""
    def __init__(self, snapshot, at=""):
        self.snapshot, self.at = snapshot, at
        self.active, self.adj = _index(snapshot, at)
        self.words = defaultdict(set)
        self.relations = defaultdict(set)
        self.by_predicate = defaultdict(list)
        for key in self.adj:
            for word in _tokens(key):
                self.words[word].add(key)
        for row in self.active:
            self.by_predicate[row["predicate"]].append(row)
        for name in self.by_predicate:
            for word in _tokens(name):
                self.relations[word].add(name)

    def search(self, query, budget=5000):
        return retrieve(self.snapshot, query, budget, self.at, index=self)


def retrieve(snapshot, query, budget=5000, at="", index=None):
    """Rank direct entities, predicate matches and adjacent evidence under a byte cap."""
    if not query.strip() or len(query) > 500 or not 256 <= budget <= 1000000:
        raise ValueError("expected a query and a 256..1000000 byte budget")
    if index is not None and (index.snapshot is not snapshot or index.at != at):
        raise ValueError("different snapshot or time slice")
    adj = index.adj if index else _index(snapshot, at)[1]
    q, tokens = label(query), _tokens(query)
    aliases = snapshot["aliases"]
    seeds = {k for k in adj if k == query}
    ambiguous = []
    for alias, mentions in aliases.items():
        if query in adj or not alias or alias not in q:
            continue
        choices = {a["subject"] for a in mentions if valid(a, at)}
        if len(choices) == 1:
            seeds.update(choices)
        elif choices:
            ambiguous.append(alias)
    def rank(name):
        return len(_tokens(name) & tokens) + 5*int(name in seeds) + 3*int(name in query)
    # Explicit IDs do not match unrelated records of the same type or ID fragment.
    if seeds and (query in seeds or q in aliases):
        weights = {k: 12 for k in seeds}
        predicates = {}
        active = {r["id"]: r for k in seeds for r in adj[k]}.values()
    elif index:
        keys = seeds.union(*(index.words[t] for t in tokens if t in index.words))
        verbs = set().union(*(index.relations[t] for t in tokens if t in index.relations))
        weights = {k: rank(k) for k in keys}
        predicates = {k: len(_tokens(k) & tokens) for k in verbs}
        selected = {r["id"]: r for k in keys for r in adj[k]}
        selected.update({r["id"]: r for v in verbs for r in index.by_predicate[v]})
        active = selected.values()
    else:
        active = [e for e in snapshot["facts"] if valid(e, at)]
        weights = {k: rank(k) for k in adj}
        predicates = {k: len(_tokens(k) & tokens) for k in {e["predicate"] for e in active}}
    def score(row):
        return weights.get(row["subject"], 0) + weights.get(row["object"], 0) + 2*predicates.get(row["predicate"], 0)
    tops = [(score(e), e) for e in active if score(e)]
    tops.sort(key=lambda pair: (-pair[0], -min(pair[1]["support"], 2), pair[1]["id"]))
    ranked, seen = [], set()
    def add(edge):
        if edge["id"] not in seen:
            seen.add(edge["id"])
            ranked.append(edge)
    # Mix the best local hits with immediate context before lower-ranked hits.
    for _, e in tops[:5]:
        add(e)
    for _, e in tops[:5]:
        for side in ("subject", "object"):
            for neighbor in adj[e[side]][:3]:
                add(neighbor)
    for _, e in tops[5:]:
        add(e)
    context, spent = [], 2
    for e in ranked:
        if spent+120 > budget:
            break
        card = {k: v for k, v in e.items() if k != "evidence"}
        card["source"] = e["evidence"][0]
        n = len(wire(card).encode()) + int(bool(context))
        if spent + n <= budget:
            context.append(card)
            spent += n
    return dict(context=context, bytes=spent, omitted=len(ranked)-len(context),
                ambiguous=sorted(ambiguous)[:12], model_calls=0)


def difference(old, new):
    if old["root"] != new["root"]:
        raise ValueError("different projects")
    def by_id(s):
        return {f["id"]: f for f in s["facts"]}
    a, b = by_id(old), by_id(new)
    return dict(added=sorted(b.keys()-a.keys()), removed=sorted(a.keys()-b.keys()),
                revised=sorted(i for i in a.keys() & b.keys() if a[i] != b[i]))


def propose(snapshot, start, limit=50):
    """Ask for actual readings on both sides of every handoff. Do not encode answers."""
    from datetime import date, timedelta
    paths = impact(snapshot, start, limit=5000)
    rows = {r["id"]: r for r in snapshot["facts"]}
    cases = {}
    for path in paths["paths"]:
        row = rows[path["via"][-1]]
        for key in ("valid_from", "valid_to"):
            when = row[key]
            if when:
                boundary = date.fromisoformat(when)
                dates = [when]
                if boundary > date.min:
                    dates.insert(0, (boundary-timedelta(days=1)).isoformat())
            else:
                dates = [""]
            for point in dates:
                identity = (row["subject"], row["predicate"], point)
                if identity not in cases:
                    cases[identity] = dict(id=digest(identity)[:20], subject=identity[0],
                                           predicate=identity[1], at=point, facts=[], priority=0)
                case = cases[identity]
                if row["id"] not in case["facts"]:
                    case["facts"].append(row["id"])
                case["priority"] = max(case["priority"], 5*int(row["grade"] == "disputed")
                                       + 2*int(bool(point)) + int(len(path["via"]) == 1))
    ordered = sorted(cases.values(), key=lambda c: -c["priority"])
    if not ordered or not 1 <= limit <= 500:
        raise ValueError("no testable relations or invalid limit")
    plan = dict(revision=snapshot["revision"], cases=ordered[:limit], omitted=len(ordered[limit:]),
                truncated=paths["truncated"])
    return dict(plan, pin=digest(plan))


def check(plan, pin, expected, observed):
    core = {k: v for k, v in plan.items() if k != "pin"}
    if digest(core) != pin or pin != plan["pin"] or not plan["cases"]:
        raise ValueError("plan pin mismatch")
    ids = {row["id"] for row in plan["cases"]}
    if len(ids) != len(plan["cases"]):
        raise ValueError("duplicate cases")
    for payload in (expected, observed):
        if (payload["pin"] != pin or payload["revision"] != plan["revision"]
                or not isinstance(payload["evidence"], str) or not payload["evidence"].strip()
                or not isinstance(payload["answers"], dict) or set(payload["answers"]) - ids):
            raise ValueError("unbound evidence")
        for values in payload["answers"].values():
            if (not isinstance(values, list) or not all(isinstance(x, str) and x for x in values)
                    or len(values) != len(set(values))):
                raise ValueError("answers must be sets of strings")
    if expected["evidence"] == observed["evidence"]:
        raise ValueError("use an independent contract and a separate test run")
    missing, wrong = [], []
    for cid in sorted(ids):
        if cid not in expected["answers"] or cid not in observed["answers"]:
            missing.append(cid)
        elif set(expected["answers"][cid]) != set(observed["answers"][cid]):
            wrong.append(cid)
    return dict(decision="different" if wrong else "review" if (
        missing or plan["omitted"] or plan["truncated"]) else "sample-matched",
        missing=missing, different=wrong, matched=len(ids)-len(missing)-len(wrong))
