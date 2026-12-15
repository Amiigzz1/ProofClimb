"""Generate *proposals* from a trusted SQLite test schema and visible Playwright fields.
No INSERT, no submission, no row reads, and no form values in the report.
"""
import hashlib
import re
import sqlite3

_IDENT = re.compile(r"[a-zA-Z_][a-zA-Z_0-9]{0,127}")
_PRIVATE = re.compile(
    r"secret|password|passwd|token|cookie|session|credential|api.?key|private.?key|"
    r"authenticat|csrf|email|e_mail|phone|mobile|address|social_security|"
    r"credit.?card|(?:^|_)(?:pwd|ssn|cvv|dob|iban|pin|jwt)(?:_|$)", re.I)


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _safe(name):
    return (isinstance(name, str) and bool(_IDENT.fullmatch(name))
            and not name.lower().startswith(("sqlite_", "__")) and not _PRIVATE.search(name))


def _kind(sql):
    sql = sql.lower()
    if "int" in sql or "bool" in sql:
        return "integer"
    if any(x in sql for x in ("char", "text", "clob")):
        return "text"
    if any(x in sql for x in ("decimal", "numeric", "real", "float", "double")):
        return "number"
    if sql in ("date", "datetime", "timestamp"):
        return "date" if sql == "date" else "datetime"
    return "unknown"


def _candidate(name, kind, limit, seed):
    if kind in ("integer", "number"):
        return seed
    if kind == "date":
        return "2025-01-15"
    if kind == "datetime":
        return "2025-01-15 12:00:00"
    if kind not in ("text", "search") or limit <= 0:
        return None
    suffix = hashlib.sha256(f"{seed}/{name}".encode()).hexdigest()[:8]
    return ("sample-" + suffix if limit >= 15 else suffix)[:limit]


def schema_plan(db, tables, *, seed=1):
    """Inspect selected tables only. Required unresolved values block automatic use."""
    _require(isinstance(db, sqlite3.Connection), "Supply a trusted test SQLite handle")
    _require(type(seed) is int and 1 <= seed <= 100000, "Invalid seed")
    _require(type(tables) in (list, tuple) and 0 < len(tables) <= 128 and
             all(_safe(t) for t in tables) and len(set(tables)) == len(tables), "Bad table list")
    result, gaps, links, parents = {}, [], [], {}
    cur = db.cursor()
    cur.row_factory = None
    try:
        for table in sorted(tables):
            definition = cur.execute(
                "SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?", (table,)
            ).fetchone()
            _require(definition and re.match(r"CREATE\s+TABLE\b", definition[0], re.I), "Expected table")
            info = cur.execute(f'PRAGMA main.table_xinfo("{table}")').fetchall()
            _require(0 < len(info) <= 256, "Unsupported column count")
            pk = [c[1] for c in info if c[5]]
            pk_index = any(row[3] == "pk" for row in cur.execute(f'PRAGMA main.index_list("{table}")'))
            columns, sample, omitted = {}, {}, 0
            parents[table] = set()
            if len(pk) != 1 or not _safe(pk[0]):
                gaps.append({"table": table, "reason": "manual-key"})
            for _, name, declared, required, default, key, generated in info:
                if isinstance(default, str) and default.strip().strip("() ").upper() == "NULL":
                    default = None
                if not _safe(name) or generated:
                    omitted += 1
                    if required and default is None and not generated:
                        gaps.append({"table": table, "reason": "private-required"})
                    continue
                size = re.search(r"\((\d{1,6})\)", declared)
                limit = int(size[1]) if size else 256
                kind = _kind(declared)
                columns[name] = {"type": kind, "required": bool(required or key),
                                 "limit": limit, "default": default is not None}
                auto = key and len(pk) == 1 and declared.upper() == "INTEGER" and not pk_index
                if (required or key) and not auto and default is None:
                    sample[name] = _candidate(table + "." + name, kind, limit, seed)
            result[table] = {"fields": list(columns), "columns": columns, "row": sample,
                             "key": pk[0] if len(pk) == 1 and _safe(pk[0]) else None, "omitted": omitted}
        by_name = {t.lower(): t for t in result}
        for table, meta in result.items():
            rows = cur.execute(f'PRAGMA main.foreign_key_list("{table}")').fetchall()
            _require(len(rows) <= 512, "Too many foreign keys")
            for number, _, target, field, dest, *_ in rows:
                parent = by_name.get(target.lower())
                if field not in meta["columns"]:
                    continue
                column = meta["columns"][field]
                column["reference"] = True
                manual = (not parent or not result[parent]["key"] or
                          (dest is not None and dest.lower() != result[parent]["key"].lower()) or
                          sum(1 for r in rows if r[0] == number or r[3] == field) != 1)
                if manual:
                    gaps.append({"table": table, "field": field, "reason": "unresolved-reference"})
                    if column["required"]:
                        meta["row"][field] = None
                    continue
                links.append({"from": table, "field": field, "to": parent})
                if column["required"]:
                    parents[table].add(parent)
                    meta["row"][field] = {"ref": parent, "column": result[parent]["key"]}
            for name, value in meta["row"].items():
                if value is None and not meta["columns"][name].get("reference"):
                    gaps.append({"table": table, "field": name, "reason": "manual-value"})
    finally:
        cur.close()
    order = []
    while parents:
        ready = sorted(t for t, deps in parents.items() if not deps)
        if not ready:
            gaps.extend({"table": t, "reason": "cycle-or-dependent"} for t in sorted(parents))
            break
        for t in ready:
            order.append(t)
            del parents[t]
        for deps in parents.values():
            deps.difference_update(ready)
    return {"tables": result, "order": order, "relations": links, "gaps": gaps,
            "seed": seed, "decision": "review"}


def materialize(plan, table, inserted, *, overrides=None):
    """Resolve a single proposal using only keys supplied by the test harness."""
    _require(table in plan["order"], "Table needs a reviewed setup order")
    meta = plan["tables"][table]
    row = dict(meta["row"])
    if overrides is not None:
        _require(type(overrides) is dict and set(overrides) <= set(meta["fields"]), "Unknown field")
        row.update(overrides)
    for field, value in row.items():
        if isinstance(value, dict):
            _require(value.get("ref") in inserted and value == meta["row"].get(field), "Supply parent key")
            value = row[field] = inserted[value["ref"]]
        _require(type(value) in (int, float, str, bool) or
                 (value is None and not meta["columns"][field]["required"]), "Supply concrete value")
    _require(not any(g["table"] == table and g["reason"] in ("manual-key", "private-required")
                     for g in plan["gaps"]), "Use a trusted factory for this table")
    return row


def _integer(value, fallback):
    return int(value) if value and re.fullmatch(r"-?\d{1,8}", value) else fallback


def form_plan(form, plan, *, table):
    """Read visible ordinary controls in a Playwright form locator, without filling them."""
    _require(table in plan["tables"] and form.count() == 1, "Choose one form and a known table")
    controls = form.locator("input, textarea, select")
    n = controls.count()
    _require(n <= 512, "Scope to a smaller form")
    fields, omitted = {}, 0
    columns = plan["tables"][table]["columns"]
    for i in range(n):
        control = controls.nth(i)
        if not control.is_visible() or not control.is_enabled():
            omitted += 1
            continue
        attr = lambda key: control.get_attribute(key, timeout=1500)
        name = attr("name")
        kind = (attr("type") or "text").lower()
        group = re.fullmatch(r"([A-Za-z_]\w{0,48})-\d{1,6}-([A-Za-z_]\w{0,60})", name or "")
        field = group[2] if group and _safe(group[1]) and _safe(group[2]) else name
        if (not _safe(field) or kind not in ("text", "number", "date", "search") or
                attr("readonly") is not None or control.locator("xpath=self::select").count()):
            omitted += 1
            continue
        if name in fields:
            fields[name]["value"] = None
            fields[name]["reason"] = "ambiguous"
            continue
        column = field if field in columns else None
        detail = columns.get(field, {})
        limit = min(256, detail.get("limit", 256), _integer(attr("maxlength"), 256))
        minimum = max(0, _integer(attr("minlength"), 0))
        value = _candidate(name, kind, limit, plan["seed"])
        if kind == "number":
            low, high = _integer(attr("min"), 1), _integer(attr("max"), 100000)
            value = str(min(high, max(low, plan["seed"]))) if low <= high else None
        elif value and minimum <= limit and kind in ("text", "search"):
            value = value.ljust(minimum, "x")
        if (not column or detail.get("reference") or field == plan["tables"][table]["key"] or
                attr("pattern") is not None or limit < minimum):
            value = None
        fields[name] = {"column": column, "value": value, "required": attr("required") is not None,
                        "reason": "proposal" if value is not None else "manual"}
    return {"fields": fields, "omitted": omitted, "decision": "review"}
