"""Disposable native database trials. Only use caller-owned local development instances."""
from contextlib import closing, contextmanager
from datetime import date, datetime, time
from decimal import Decimal
import json
import re
import uuid

from fixture_plan import _require, _safe
from sql_plan import inspect_schema, _namespace
from row_effects import compare, snapshot_pin


def _autocommit(db):
    state = db.get_autocommit() if callable(getattr(db, "get_autocommit", None)) else db.autocommit
    _require(state is True, "Use a dedicated autocommit DB-API connection")


def _server(db, engine, host, port):
    _autocommit(db)
    info = getattr(db, "info", None)
    real_host = getattr(info, "host", None) or getattr(db, "host", None) or getattr(db, "server_host", None)
    real_port = getattr(info, "port", None) or getattr(db, "port", None) or getattr(db, "server_port", None)
    _require(real_host == host and real_port == port, "Connection must match the selected loopback server")
    with closing(db.cursor()) as cur:
        cur.execute("SELECT inet_server_port()" if engine == "postgresql" else "SELECT @@port")
        _require(cur.fetchone()[0] == port, "Verify the local test server port")


@contextmanager
def provision(*, engine, connect, initialize, host, port, serve=None):
    """Create a unique database. Run trusted setup, optionally start a local server, then clean up.

    connect(None) supplies a control connection. connect(name) opens the new
    database. initialize(name) migrates and seeds it. serve(name), when supplied,
    is a context manager. Close clients before leaving. No existing name is accepted.
    """
    _require(engine in ("mysql", "postgresql") and host in ("127.0.0.1", "::1") and
             type(port) is int and 0 < port < 65536 and callable(connect) and callable(initialize)
             and (serve is None or callable(serve)), "Check local database configuration")
    name = "pc_trial_" + uuid.uuid4().hex[:16]
    _require(re.fullmatch(r"pc_trial_[0-9a-f]{16}", name), "Invalid database identifier")
    with closing(connect(None)) as admin:
        _server(admin, engine, host, port)
        with closing(admin.cursor()) as cur:
            cur.execute("CREATE DATABASE " + name)
        try:
            with closing(connect(name)) as check:
                _server(check, engine, host, port)
                with closing(check.cursor()) as cur:
                    cur.execute("SELECT current_database()" if engine == "postgresql" else "SELECT DATABASE()")
                    _require(cur.fetchone()[0] == name, "Incorrect test database")
            initialize(name)
            if serve is None:
                yield name
            else:
                with serve(name) as application:
                    yield name, application
        finally:
            _server(admin, engine, host, port)
            with closing(admin.cursor()) as cur:
                cur.execute("DROP DATABASE " + name)


def _plain(value):
    if value is None or type(value) in (str, int, float, bool):
        return value
    if isinstance(value, (date, datetime, time)):
        return value.isoformat(sep=" ") if isinstance(value, datetime) else value.isoformat()
    if isinstance(value, (Decimal, uuid.UUID)):
        return str(value)
    raise ValueError("Use a smaller projection of scalar test values")


class Observer:
    """Read only named tables. The application remains the only writer."""
    def __init__(self, db, engine, tables, *, watch=None, links=()):
        _require(engine in ("mysql", "postgresql") and type(tables) in (tuple, list) and
                 0 < len(tables) <= 32 and len(set(tables)) == len(tables) and all(_safe(t) for t in tables),
                 "Select up to 32 test tables")
        self.db, self.engine, self.tables = db, engine, tuple(tables)
        self.watch = dict(watch or {})
        _require(set(self.watch) <= set(tables) and all(re.fullmatch(
            r"observe|unchanged|(?:insert|delete|update):[1-9]\d{0,2}", v)
            for v in self.watch.values()), "Check side-effect expectations")
        self.extra = list(links)
        self.schema = None
        self.database = None
        self.metadata = None
        _autocommit(db)

    def catalog(self, table, seed):
        _autocommit(self.db)
        _require(not table or table in self.tables, "Table not selected for this trial")
        plan = inspect_schema(self.db, self.engine, self.tables, seed=seed)
        _require(self.schema in (None, plan["schema"]), "Test schema changed")
        with closing(self.db.cursor()) as cur:
            cur.execute("SELECT current_database()" if self.engine == "postgresql" else "SELECT DATABASE()")
            database = cur.fetchone()[0]
        _require(self.database in (None, database), "Test database changed")
        self.database = database
        self.schema = plan["schema"]
        for name, item in plan["tables"].items():
            omitted = item.get("omitted", 0) + sum(c["type"] == "unknown" for c in item["columns"].values())
            if omitted:
                plan["gaps"].append({"table": name, "reason": "partial-projection", "omitted": omitted})
        for edge in self.extra:
            child, column, parent = edge["from"], edge["field"], edge["to"]
            _require(child in self.tables and parent in self.tables and plan["tables"][parent]["key"] and
                     column in plan["tables"][child]["columns"] and
                     plan["tables"][child]["columns"][column]["type"] != "unknown" and
                     not plan["tables"][child]["columns"][column]["reference"] and
                     not any(x["from"] == child and x["field"] == column for x in plan["relations"]),
                     "Check manual key reference")
            plan["tables"][child]["columns"][column]["reference"] = True
            plan["relations"].append({"from": child, "field": column, "to": parent, "origin": "manual"})
        self.metadata = plan
        return {t: item for t, item in plan["tables"].items() if (not table or t == table) and t not in self.watch}

    def rows(self, table):
        _autocommit(self.db)
        _require(table in self.tables and self.metadata, "Inspect schema before reading")
        meta = self.metadata["tables"][table]
        fields = [k for k, col in meta["columns"].items() if col["type"] != "unknown"]
        _require(0 < len(fields) <= 128, "Use a bounded scalar projection")
        quote = chr(96) if self.engine == "mysql" else '"'
        names = ", ".join(quote + f + quote for f in fields)
        projection = f"{quote}{self.schema}{quote}.{quote}{table}{quote}"
        with closing(self.db.cursor()) as cur:
            _require(_namespace(cur, self.engine) == self.schema, "Schema changed")
            if self.engine == "postgresql":
                cur.execute("SELECT current_database()")
                _require(cur.fetchone()[0] == self.database, "Test database changed")
            cur.execute(f"SELECT {names} FROM {projection} LIMIT 501")
            data = cur.fetchall()
        _require(len(data) <= 500, "Use a smaller fixture")
        pk = meta["key"]
        if not pk:
            _require(table in self.watch and self.watch[table] in ("observe", "unchanged")
                     or table in self.watch and self.watch[table].startswith("insert:"),
                     "A target or edited table needs a single primary key")
        result, size = {}, 0
        for record in data:
            row = {k: _plain(v) for k, v in zip(fields, record)}
            size += len(json.dumps(row, allow_nan=False))
            _require(size <= 4 * 1024 * 1024, "Narrow the observation scope")
            identity = row.get(pk) if pk else json.dumps(row, sort_keys=True)
            _require(type(identity) in (str, int) and identity not in result, "Unsupported or ambiguous row key")
            result[identity] = row
        return result

    def capture(self, table, rows):
        return {name: rows if name == table else self.rows(name) for name in self.tables}

    def pin(self, state):
        return snapshot_pin(state, self.metadata["relations"],
                            [self.engine, self.database, self.schema, self.watch, self.metadata["tables"]])

    def effects(self, before, after, table, key):
        return compare(before, after, self.metadata["relations"], table, key, self.watch)
