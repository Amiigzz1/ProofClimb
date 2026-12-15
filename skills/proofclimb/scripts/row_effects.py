"""Compare bounded row sets in disposable databases. Return counts, not row data."""
from collections import deque
import hashlib
import json
import re


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def _walk(rows, links, target, identity):
    # Only move from a parent to its dependants. Walking back through shared
    # parents would mark unrelated siblings as effects of this action.
    children = {}
    for edge in links:
        children.setdefault(edge["to"], []).append((edge["from"], edge["field"]))
    found = {name: set() for name in rows}
    if identity is None or identity not in rows[target]:
        return found
    queue = deque([(target, identity)])
    found[target].add(identity)
    indexed = {}
    while queue:
        parent, pk = queue.popleft()
        for table, field in children.get(parent, []):
            if table not in rows:
                continue
            if (table, field) not in indexed:
                by_key = {}
                for key, record in rows[table].items():
                    value = record.get(field)
                    if value is not None:
                        by_key.setdefault(value, []).append(key)
                indexed[table, field] = by_key
            for child in indexed[table, field].get(pk, []):
                if child not in found[table]:
                    found[table].add(child)
                    queue.append((table, child))
    return found


def snapshot_pin(rows, links, watch):
    return _digest([sorted((t, sorted((_digest(k), _digest(v)) for k, v in group.items()))
                           for t, group in rows.items()), links, watch])


def compare(before, after, links, target, identity, watch):
    if set(before) != set(after) or target not in before or not set(watch) <= set(before) - {target}:
        raise ValueError("Mismatched observation scope")
    earlier = _walk(before, links, target, identity)
    later = _walk(after, links, target, identity)
    connected = {target}
    for _ in range(len(after)):
        connected.update(x["from"] for x in links if x["to"] in connected)
    result = []
    for table in sorted(set(before) - {target}):
        old, new = before[table], after[table]
        created = new.keys() - old.keys()
        removed = old.keys() - new.keys()
        changed = {x for x in new.keys() & old.keys() if old[x] != new[x]}
        touched = created | removed | changed
        related = (created & later[table]) | (removed & earlier[table]) | (changed & (earlier[table] | later[table]))
        policy = watch.get(table, "observe")
        if policy == "observe":
            passed = None
        elif policy == "unchanged":
            passed = not touched
        else:
            m = re.fullmatch(r"(insert|update|delete):([1-9]\d{0,2})", policy)
            if not m:
                raise ValueError("Use observe, unchanged, insert:N, update:N or delete:N")
            expected = {"insert": created, "update": changed, "delete": removed}[m[1]]
            passed = len(touched) == len(expected) == int(m[2]) and related == touched
        result.append({"table": table, "policy": policy, "passed": passed, "linked": table in connected,
                       "inserted": len(created), "deleted": len(removed), "updated": len(changed),
                       "related": len(related), "unattributed": len(touched - related)})
    return result
