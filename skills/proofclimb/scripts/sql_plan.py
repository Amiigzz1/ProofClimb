"""Metadata-only fixture proposals and scoped reads for disposable test databases."""
from fixture_plan import _safe, _candidate, _require, materialize

# SQL fragments below are fixed. All catalog values are query parameters.
_COLUMNS = {
    "postgresql": """SELECT table_name,column_name,data_type,is_nullable,
        column_default IS NOT NULL,character_maximum_length,
        (is_identity = 'YES' OR is_generated <> 'NEVER' OR
        COALESCE(column_default LIKE 'nextval(%%', FALSE))
        FROM information_schema.columns WHERE table_schema=%s""",
    "mysql": """SELECT table_name,column_name,data_type,is_nullable,
        column_default IS NOT NULL,character_maximum_length,
        (extra LIKE '%%auto_increment%%' OR extra LIKE '%%STORED GENERATED%%'
        OR extra LIKE '%%VIRTUAL GENERATED%%')
        FROM information_schema.columns WHERE table_schema=%s"""
}
_KEYS = {
    "postgresql": """SELECT t.table_name,t.constraint_name,t.constraint_type,k.column_name,
        dest.table_schema,dest.table_name,dest.column_name
        FROM information_schema.table_constraints t
        JOIN information_schema.key_column_usage k
        ON k.constraint_schema=t.constraint_schema AND k.constraint_name=t.constraint_name
        AND k.table_schema=t.table_schema AND k.table_name=t.table_name
        LEFT JOIN information_schema.referential_constraints r
        ON t.constraint_type='FOREIGN KEY' AND r.constraint_schema=t.constraint_schema
        AND r.constraint_name=t.constraint_name
        LEFT JOIN information_schema.key_column_usage dest
        ON dest.constraint_schema=r.unique_constraint_schema AND dest.constraint_name=r.unique_constraint_name
        AND dest.ordinal_position=k.position_in_unique_constraint
        WHERE t.table_schema=%s""",
    "mysql": """SELECT t.table_name,t.constraint_name,t.constraint_type,k.column_name,
        k.referenced_table_schema,k.referenced_table_name,k.referenced_column_name
        FROM information_schema.table_constraints t
        JOIN information_schema.key_column_usage k
        ON k.constraint_schema=t.constraint_schema AND k.constraint_name=t.constraint_name
        AND k.table_schema=t.table_schema AND k.table_name=t.table_name
        WHERE t.table_schema=%s"""
}


def _namespace(cur, engine):
    _require(engine in _COLUMNS, "Expected mysql or postgresql")
    cur.execute("SELECT DATABASE()" if engine == "mysql" else "SELECT current_schema()")
    schema = cur.fetchone()[0]
    _require(_safe(schema), "Choose an ordinary test schema")
    return schema


def _type(native):
    native = native.lower()
    if native in ("tinyint", "smallint", "int", "integer", "bigint", "mediumint"):
        return "integer"
    if native in ("real", "double", "double precision", "float", "numeric", "decimal"):
        return "number"
    if native in ("character varying", "character", "varchar", "text", "char", "mediumtext", "longtext"):
        return "text"
    if native.startswith("timestamp") or native == "datetime":
        return "datetime"
    return native if native in ("date", "boolean") else "unknown"


def _order(parents, gaps):
    order = []
    while parents:
        ready = sorted(t for t in parents if not parents[t])
        if not ready:
            gaps.extend({"table": t, "reason": "cycle-or-dependent"} for t in sorted(parents))
            break
        order.extend(ready)
        for t in ready:
            del parents[t]
        for remaining in parents.values():
            remaining.difference_update(ready)
    return order


def inspect_schema(db, engine, tables, *, seed=1):
    """Use a caller-owned DB-API connection with positional rows and %s parameters."""
    _require(type(seed) is int and 0 < seed <= 100000, "Invalid fixture seed")
    _require(type(tables) in (tuple, list) and 0 < len(tables) <= 128 and
             all(_safe(t) for t in tables) and len(set(tables)) == len(tables), "Check table names")
    cur = db.cursor()
    try:
        schema = _namespace(cur, engine)
        placeholders = "(" + ",".join(["%s"] * len(tables)) + ")"
        parameters = (schema, *tables)
        cur.execute("SELECT table_name FROM information_schema.tables WHERE table_schema=%s "
                    "AND table_type='BASE TABLE' AND table_name IN " + placeholders, parameters)
        _require(set(tables) == {row[0] for row in cur.fetchall()}, "Missing or non-base table")
        cur.execute(_COLUMNS[engine] + " AND table_name IN " + placeholders +
                    " ORDER BY table_name,ordinal_position LIMIT 32769", parameters)
        columns = cur.fetchall()
        cur.execute(_KEYS[engine] + " AND t.table_name IN " + placeholders +
                    " AND t.constraint_type IN ('PRIMARY KEY','FOREIGN KEY') "
                    "ORDER BY t.table_name,t.constraint_name,k.ordinal_position LIMIT 8193", parameters)
        keys = cur.fetchall()
    finally:
        cur.close()
    _require(len(columns) <= 32768 and len(keys) <= 8192, "Split large schemas")
    meta = {t: {"columns": {}, "row": {}, "key": None, "omitted": 0} for t in sorted(tables)}
    gaps, links, groups = [], [], {}
    parents = {t: set() for t in tables}
    for table, name, native, nullable, default, limit, generated in columns:
        item = meta[table]
        required = nullable == "NO"
        if not _safe(name):
            item["omitted"] += 1
            if required and not default and not generated:
                gaps.append({"table": table, "reason": "private-required"})
            continue
        kind, size = _type(native), min(256, int(limit)) if limit is not None else 256
        item["columns"][name] = dict(type=kind, required=required, default=bool(default),
                                     generated=bool(generated), limit=size, reference=False)
        if required and not default and not generated:
            item["row"][name] = False if kind == "boolean" else _candidate(table + "." + name, kind, size, seed)
    for table, key, kind, field, target_schema, target, remote in keys:
        groups.setdefault((table, key, kind), []).append((field, target_schema, target, remote))
    for (table, _, kind), fields in groups.items():
        if kind == "PRIMARY KEY" and len(fields) == 1 and fields[0][0] in meta[table]["columns"]:
            meta[table]["key"] = fields[0][0]
    for table, item in meta.items():
        item["fields"] = list(item["columns"])
        if item["key"] is None:
            gaps.append({"table": table, "reason": "manual-key"})
    for (table, _, kind), fields in groups.items():
        if kind != "FOREIGN KEY":
            continue
        for field, owner, target, remote in fields:
            if field not in meta[table]["columns"]:
                gaps.append({"table": table, "reason": "omitted-reference"})
                continue
            col = meta[table]["columns"][field]
            conflict = col["reference"]
            col["reference"] = True
            row = meta[table]["row"]
            if conflict or len(fields) != 1 or owner != schema or target not in meta or not remote or remote != meta[target]["key"]:
                gaps.append({"table": table, "field": field, "reason": "unresolved-reference"})
                links = [link for link in links if (link["from"], link["field"]) != (table, field)]
                if col["required"]:
                    row[field] = None
                continue
            links.append({"from": table, "field": field, "to": target})
            if col["required"] and not col["generated"]:
                row[field] = {"ref": target, "column": remote}
                parents[table].add(target)
    for table, item in meta.items():
        for field, value in item["row"].items():
            if value is None and not item["columns"][field]["reference"]:
                gaps.append({"table": table, "field": field, "reason": "manual-value"})
    return dict(engine=engine, schema=schema, tables=meta, seed=seed, order=_order(parents, gaps),
                relations=links, gaps=gaps, decision="review")


def build_row(plan, table, inserted, *, overrides=None):
    """Return a proposal. Only the test application's own factory writes it."""
    _require(table in plan["tables"], "Unknown table")
    row = materialize(plan, table, inserted, overrides=overrides)
    for field, value in row.items():
        column = plan["tables"][table]["columns"][field]
        _require(not column["generated"], "Generated columns are read-only")
        if column["type"] == "text" and isinstance(value, str):
            _require(len(value) <= column["limit"], "Value exceeds planned size")
    return row


def read_row(db, plan, table, key, *, fields):
    """Read a selected projection by a single exact primary key. No transaction management."""
    _require(_safe(table) and table in plan["tables"], "Unplanned table")
    meta = plan["tables"][table]
    pk = meta["key"]
    _require(_safe(pk) and type(key) in (str, int) and type(fields) in (list, tuple)
             and 0 < len(fields) <= 128 and all(_safe(f) and f in meta["columns"] for f in fields)
             and len(set(fields)) == len(fields), "Invalid projection")
    kind = meta["columns"][pk]["type"]
    _require((kind == "integer" and type(key) is int) or
             (kind == "text" and type(key) is str and len(key) <= meta["columns"][pk]["limit"]),
             "Use an exact integer or text key of the declared type")
    selected = list(fields) + ([] if pk in fields else [pk])
    cur = db.cursor()
    try:
        schema = _namespace(cur, plan["engine"])
        _require(schema == plan["schema"], "Schema changed")
        mark = chr(96) if plan["engine"] == "mysql" else '"'
        def quote(name):
            return mark + name + mark
        projection = ", ".join(map(quote, selected))
        cur.execute(f"SELECT {projection} FROM {quote(schema)}.{quote(table)} WHERE {quote(pk)}=%s LIMIT 2", (key,))
        rows = cur.fetchall()
        _require(len(rows) <= 1, "Ambiguous key")
        if not rows:
            return None
        _require(len(rows[0]) == len(selected) and rows[0][selected.index(pk)] == key,
                 "Database returned a different key")
        return dict(zip(fields, rows[0]))
    finally:
        cur.close()
