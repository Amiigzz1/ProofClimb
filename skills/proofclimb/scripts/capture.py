"""Project synthetic SQLite rows for effects.mjs using only the standard library.

Supply a private in-memory sqlite3.Connection. For Django, pass the open SQLite
handle from connection.connection. Only outgoing foreign keys of selected tables
are inspected. Review gaps separately. Identifier checks cannot redact data.
Actions must be trusted, synchronous and local, and leave transaction control
to this adapter. No rollback can undo external side effects or manual commits.
"""
from collections import Counter, defaultdict
import json
import math
import re
import sqlite3


_IDENT = re.compile(r"[A-Za-z_][A-Za-z_0-9]{0,159}")
_NAME = re.compile(r"[A-Za-z_][A-Za-z_0-9.-]{0,159}")
_PRIVATE = re.compile(
    r"password|passwd|passphrase|secret|token|api_?key|private_?key|credential|"
    r"session|cookie|e_?mail|phone|mobile|address|social_?security|credit_?card|"
    r"(?:^|_)(?:pwd|ssn|cvv|dob|iban|pin|jwt)(?:_|$)", re.I
)
_SAFE = 2**53 - 1


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _identifier(name):
    _require(type(name) is str and _IDENT.fullmatch(name)
             and not name.lower().startswith(("sqlite_", "__"))
             and not _PRIVATE.search(name), "Invalid or sensitive identifier")
    return name


def _label(value):
    return (type(value) is str and bool(value.strip())
            and len(value.encode("utf-16-le")) <= 320)


def _key(value):
    return _label(value) or (type(value) is int and abs(value) <= _SAFE)


def _scalar(value):
    if value is None or type(value) in (str, bool):
        return True
    if type(value) is float:
        return (math.isfinite(value) and (value != 0 or math.copysign(1, value) > 0)
                and (not value.is_integer() or abs(value) <= _SAFE))
    return type(value) is int and abs(value) <= _SAFE


def _validate(checks, events):
    _require(type(checks) is list and len(checks) <= 5000
             and type(events) is list and len(events) <= 5000, "Expected bounded lists")
    names = set()
    for check in checks:
        _require(type(check) is dict and check.keys() == {"name", "pass"}
                 and _label(check["name"]) and check["name"] not in names
                 and type(check["pass"]) is bool, "Invalid or repeated control")
        names.add(check["name"])
    for event in events:
        _require(type(event) is dict and event.keys() == {"service", "action", "correlation"}
                 and _label(event["correlation"]) and all(
                     type(event[k]) is str and _NAME.fullmatch(event[k])
                     for k in ("service", "action")), "Invalid event")


class Capture:
    """Use explicit table and column lists. Every table needs a sole PK named id."""

    def __init__(self, db, projection, *, max_rows=20000):
        _require(isinstance(db, sqlite3.Connection), "Expected an open SQLite connection")
        _require(type(max_rows) is int and 1 <= max_rows <= 20000, "Invalid row bound")
        _require(type(projection) is dict and 1 <= len(projection) <= 128, "Invalid projection")
        self._db = db
        self._limit = max_rows
        self._memory_only()
        self._fields = {}
        for table, columns in sorted(projection.items(), key=lambda pair: _identifier(pair[0])):
            _require(type(columns) in (list, tuple) and len(columns) <= 256,
                     "Use explicit column lists")
            fields = tuple(_identifier(col) for col in columns)
            _require(len(set(fields)) == len(fields), "Repeated column")
            self._fields[table] = ("id",) + tuple(f for f in fields if f != "id")
            schema = self._query(
                "SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?", (table,)
            ).fetchone()
            _require(schema and re.match(r"CREATE\s+TABLE\b", schema[0], re.I), "Expected a table")
            info = list(self._query(f'PRAGMA main.table_info("{table}")'))
            _require([row[1] for row in info if row[5]] == ["id"], "Expected a sole id primary key")
            _require(set(fields) <= {row[1] for row in info}, "Unknown column")
        self.relations, self.gaps = self._discover()
        self._keys = defaultdict(set)
        for edge in self.relations:
            self._keys[edge["from"]].add(edge["field"])

    def _query(self, sql, args=()):
        cur = self._db.cursor()
        cur.row_factory = None
        return cur.execute(sql, args)

    def _memory_only(self):
        databases = dict((r[1], r[2]) for r in self._query("PRAGMA database_list"))
        _require(databases.get("main") == "" and set(databases) <= {"main", "temp"}
                 and not databases.get("temp")
                 and self._query("PRAGMA main.journal_mode").fetchone() == ("memory",),
                 "Use an isolated in-memory database")

    def _discover(self):
        links, gaps = [], Counter()
        names = {t.lower(): t for t in self._fields}
        for table, fields in self._fields.items():
            groups = defaultdict(list)
            for row in self._query(f'PRAGMA main.foreign_key_list("{table}")'):
                groups[row[0]].append(row)
            occurrences = Counter(row[3].lower() for rows in groups.values() for row in rows)
            selected = {f.lower(): f for f in fields}
            for rows in groups.values():
                _, _, target, source, dest = rows[0][:5]
                field = selected.get(source.lower())
                parent = names.get(target.lower())
                if len(rows) != 1:
                    reason = "composite-key"
                elif not field:
                    reason = "omitted-column"
                elif occurrences[source.lower()] != 1:
                    reason = "ambiguous-column"
                elif not parent:
                    reason = "omitted-table"
                elif dest is not None and dest.lower() != "id":
                    reason = "alternate-key"
                else:
                    links.append({"from": table, "field": field, "to": parent})
                    continue
                gaps[table, reason] += 1
        _require(len(links) <= 1024, "Split large relation sets")
        return sorted(links, key=lambda e: (e["from"], e["field"])), [
            {"table": table, "reason": reason, "count": count}
            for (table, reason), count in sorted(gaps.items())
        ]

    def snapshot(self):
        """Return exact JSON scalar rows. Oversized inputs fail without truncation."""
        self._memory_only()
        result, remaining, edges = {}, self._limit, 0
        for table, columns in self._fields.items():
            names = ",".join(f'"{col}"' for col in columns)
            rows = result[table] = []
            sql = f'SELECT {names} FROM main."{table}" ORDER BY "id" LIMIT ?'
            for values in self._query(sql, (remaining + 1,)):
                _require(remaining > 0, "Projection exceeds row limit")
                remaining -= 1
                row = dict(zip(columns, values))
                _require(_key(row["id"]) and all(map(_scalar, values)), "Inexact key or scalar")
                _require(all(row[k] is None or _key(row[k]) for k in self._keys[table]),
                         "Inexact foreign key")
                rows.append(row)
            edges += len(rows) * len(self._keys[table])
            _require(edges <= 200000, "Split large graphs")
        return result

    def observe(self, case_id, kind, root, action):
        """Run action() -> (checks, events) under a verified rollback savepoint."""
        _require(_label(case_id) and kind in ("update", "delete", "transfer", "restore")
                 and type(root) is dict and root.keys() == {"table", "id"}
                 and type(root["table"]) is str and root["table"] in self._fields
                 and _key(root["id"]) and callable(action), "Invalid observation")
        root = root.copy()
        before = self.snapshot()
        self._query("SAVEPOINT projection_capture")
        try:
            checks, events = action()
            _validate(checks, events)
            after = self.snapshot()
            _require(any(r["id"] == root["id"] for state in (before, after)
                         for r in state[root["table"]]), "Root outside projection")
        finally:
            self._query("ROLLBACK TO projection_capture")
            self._query("RELEASE projection_capture")
            if json.dumps(self.snapshot()) != json.dumps(before):
                raise RuntimeError("Projected rows differ after rollback")
        return {"id": case_id, "kind": kind, "root": root, "before": before, "after": after,
                "checks": [dict(c) for c in checks], "events": [dict(e) for e in events],
                "rollback": True}
