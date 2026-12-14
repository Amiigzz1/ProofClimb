"""Behavior evidence from synthetic cases. Only disposable in-memory SQLite is supported."""
from collections import Counter
from contextlib import closing, contextmanager
from hashlib import sha256
import json
import math
import re
import sqlite3
import sys


def need(ok):
    if not ok:
        raise ValueError("Invalid or unsupported synthetic case")


def name(value):
    need(isinstance(value, str) and re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]{0,79}', value)
         and not re.search(r'secret|password|passwd|credential|token|api_?key|private_?key|bearer', value, re.I))
    return value


def unique(values):
    result = {}
    for key, value in values:
        need(key not in result)
        result[key] = value
    return result


def require_keys(obj, required, optional=()):
    need(isinstance(obj, dict) and set(required) <= obj.keys() <= set(required) | set(optional))


def sequence(values, limit=1000, minimum=1):
    need(isinstance(values, list) and minimum <= len(values) <= limit)
    return values


def bounded(cursor):
    values = cursor.fetchmany(10001)
    need(len(values) <= 10000)
    return values


def scalar(value):
    if type(value) is float:
        need(math.isfinite(value))
    else:
        need(value is None or type(value) in (int, str))
    return value


def packed(rows, ordered=False):
    # Compare actual multisets, including duplicates. Never emit a row or cell value.
    def key(row):
        values = [v if not isinstance(v, bytes) else {"blob": v.hex()} for v in row]
        return sha256(json.dumps(values, allow_nan=False).encode()).digest()

    keys = [key(row) for row in rows]
    return keys if ordered else sorted(keys)


def in_memory(db):
    need(not db.in_transaction)
    need(db.row_factory in (None, sqlite3.Row) and db.text_factory is str)
    for _, alias, path in db.execute("PRAGMA database_list"):
        need(alias in ("main", "temp") and path == "")
    need(not db.execute("SELECT 1 FROM sqlite_temp_master LIMIT 1").fetchone())


def table_names(db):
    sql = "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
    return [name(r[0]) for r in bounded(db.execute(sql)) if not r[0].startswith("sqlite_")]


def snapshot(db):
    return {table: Counter(packed(bounded(db.execute('SELECT * FROM "' + table + '"'))))
            for table in table_names(db)}


def delta(before, after):
    need(before.keys() == after.keys())
    return [{"table": table, "removed": sum((before[table] - after[table]).values()),
             "added": sum((after[table] - before[table]).values())}
            for table in before if before[table] != after[table]]


# Only allow ordinary DDL in setup, data statements inside a step, and pure reads in probes.
_SETUP = {sqlite3.SQLITE_CREATE_TABLE, sqlite3.SQLITE_CREATE_INDEX,
          sqlite3.SQLITE_CREATE_VIEW, sqlite3.SQLITE_CREATE_TRIGGER}
_WRITES = {sqlite3.SQLITE_INSERT: "insert", sqlite3.SQLITE_UPDATE: "update",
           sqlite3.SQLITE_DELETE: "delete"}
_FUNCTIONS = set(("abs avg cast coalesce count ifnull iif instr length lower ltrim max min "
                  "nullif replace round rtrim substr substring sum total trim typeof upper "
                  "like glob changes last_insert_rowid raise rank row_number dense_rank").split())


@contextmanager
def operations(db, mode):
    events = []
    seen = set()

    def authorize(code, first, second, schema, origin):
        if schema not in ("main", None):
            return sqlite3.SQLITE_DENY
        if code == sqlite3.SQLITE_FUNCTION:
            return sqlite3.SQLITE_OK if second.lower() in _FUNCTIONS else sqlite3.SQLITE_DENY
        if (code in (sqlite3.SQLITE_SELECT, getattr(sqlite3, "SQLITE_RECURSIVE", 33))
                or mode == "setup" and code in _SETUP | {sqlite3.SQLITE_REINDEX}
                or mode == "step" and code in (sqlite3.SQLITE_TRANSACTION, sqlite3.SQLITE_SAVEPOINT)):
            return sqlite3.SQLITE_OK
        if code == sqlite3.SQLITE_READ or code in _WRITES and mode != "read":
            if mode != "setup" and first and not first.startswith("sqlite_"):
                try:
                    table = name(first)
                    column = name(second) if second else None
                    via = name(origin) if origin else None
                    item = (_WRITES.get(code, "read"), table, column, via)
                    if item not in seen:
                        need(len(events) < 2048)
                        seen.add(item)
                        events.append(dict(op=item[0], table=table, column=column, via=via))
                except ValueError:
                    return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY

    db.set_authorizer(authorize)
    try:
        yield events
    finally:
        db.set_authorizer(None)


@contextmanager
def observe(db, label):
    """Observe an existing trusted fixture without committing, rolling back, or logging its SQL."""
    in_memory(db)
    before = snapshot(db)
    packet = dict(label=name(label), status="pending", boundaries=[])
    failed = True

    def boundary(statement):
        word = (statement.lstrip().split(None, 1) or [""])[0].strip(";").upper()
        if word in ("BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT", "RELEASE", "END"):
            packet["boundaries"].append(word)

    db.set_trace_callback(boundary)
    try:
        with operations(db, "step") as attempted:
            packet["attempts"] = attempted
            yield packet
            failed = False
    finally:
        db.set_trace_callback(None)
        if not db.in_transaction:
            in_memory(db)
            packet["changes"] = delta(before, snapshot(db))
            packet["status"] = "failed" if failed else "settled"


def runtime_events(packet, revision, source):
    """Bridge a finished observer block to the existing graph. Always check transaction status separately."""
    need(packet["status"] == "settled" and re.fullmatch(r"[a-f0-9]{64}", revision))
    need(len(source) <= 512 and all(part and not part.startswith(".") for part in source.split("/"))
         and not re.search(r'[\\:*?"<>\x00-\x1f|]|secret|password|passwd|credential|token|api_?key|private_?key|bearer', source, re.I))
    events = []
    for e in packet["attempts"]:
        kind = "query" if e["op"] == "read" else "write"
        events.append(dict(source=source, kind=kind, target=name(e["table"]), status="attempt"))
    for change in packet["changes"]:
        events.append(dict(source=source, kind="write", target=name(change["table"]), status="ok", changed=True))
    return dict(revision=revision, events=events)


def affinity(declared):
    text = declared.upper()
    if "INT" in text:
        return "INTEGER"
    if any(k in text for k in ["CHAR", "CLOB", "TEXT"]):
        return "TEXT"
    if not text or "BLOB" in text:
        return "BLOB"
    return "REAL" if any(k in text for k in ["REAL", "FLOA", "DOUB"]) else "NUMERIC"


def metadata(db):
    """Keep schema names and relationships, excluding DDL, expressions and default values."""
    in_memory(db)
    tables, relations = [], []
    names = table_names(db)
    need(names)
    for table in names:
        columns = [dict(name=name(c[1]), affinity=affinity(c[2]), notNull=bool(c[3]),
                        hasDefault=c[4] is not None, primaryKey=c[5], generated=c[6] in (2, 3))
                   for c in db.execute('PRAGMA table_xinfo("' + table + '")')]
        need(columns)
        indexes = []
        for _, index, is_unique, origin, partial in db.execute('PRAGMA index_list("' + table + '")'):
            parts = [dict(column=name(key[2]) if key[2] else None, expression=key[1] == -2,
                          descending=bool(key[3]))
                     for key in db.execute('PRAGMA index_xinfo("' + name(index) + '")') if key[5]]
            indexes.append(dict(name=index, unique=bool(is_unique), origin=origin,
                                partial=bool(partial), keys=parts))
        grouped = {}
        for fk in db.execute('PRAGMA foreign_key_list("' + table + '")'):
            relation = grouped.setdefault(fk[0], dict(source=table, target=name(fk[2]), columns=[],
                                                       onUpdate=fk[5], onDelete=fk[6]))
            relation["columns"].append(dict(source=name(fk[3]), target=name(fk[4]) if fk[4] else None))
        relations.extend(grouped.values())
        tables.append(dict(name=table, columns=columns, indexes=indexes))
    rows = db.execute("SELECT type,name,tbl_name FROM sqlite_master WHERE type IN ('trigger','view') ORDER BY name")
    objects = [dict(kind=k, name=name(obj), table=name(table)) for k, obj, table in rows]
    return dict(tables=tables, relations=relations, objects=objects,
                missingTargets=sorted({r["target"] for r in relations if r["target"].lower()
                                       not in {n.lower() for n in names}}))


def sql(text, verbs):
    need(isinstance(text, str) and len(text) <= 65536 and re.match(r"\s*(?:" + verbs + r")\b", text, re.I))
    return text


def database(fixture):
    db = sqlite3.connect(":memory:", isolation_level=None, cached_statements=0)
    try:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA temp_store=MEMORY")
        db.execute("PRAGMA max_page_count=2048")
        if hasattr(db, "setlimit"):
            db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1024 * 1024)
            db.setlimit(sqlite3.SQLITE_LIMIT_TRIGGER_DEPTH, 20)
        budget = 20000

        def exhausted():
            nonlocal budget
            budget -= 1
            return budget < 0

        db.set_progress_handler(exhausted, 1000)
        with operations(db, "setup"):
            for ddl in sequence(fixture["schema"], 128):
                db.execute(sql(ddl, r"CREATE\s+(?:TABLE|VIEW|TRIGGER|(?:UNIQUE\s+)?INDEX)"))
        with operations(db, "step"):
            for insert in sequence(fixture.get("seed", []), 256, 0):
                db.execute(sql(insert, "INSERT"))
        need(not db.execute("PRAGMA foreign_key_check").fetchone())
        return db
    except Exception:
        db.close()
        raise


def operation(db, statements, step):
    with observe(db, step["id"]) as packet:
        db.execute("BEGIN")
        try:
            for statement in sequence(statements, 32):
                db.execute(sql(statement, "UPDATE|DELETE|INSERT|REPLACE|SELECT"), step.get("args", {})).fetchone()
            db.commit()
            outcome = "commit"
        except sqlite3.IntegrityError as error:
            db.rollback()
            outcome = getattr(error, "sqlite_errorname", "constraint")
    need(packet["status"] == "settled" and (outcome == "commit" or not packet["changes"]))
    return dict(outcome=outcome, **packet)


def contract(fixture, candidate):
    require_keys(fixture, ["version", "schema", "baseline", "scenarios", "rules"], ["seed"])
    require_keys(candidate, ["operations"])
    ids, actions, scenarios = set(), set(), set()
    for scenario in sequence(fixture["scenarios"], 24):
        require_keys(scenario, ["id", "steps"])
        need(name(scenario["id"]) not in scenarios)
        scenarios.add(scenario["id"])
        for step in sequence(scenario["steps"], 40):
            require_keys(step, ["id", "action"], ["args", "expect"])
            need(name(step["id"]) not in ids)
            ids.add(step["id"])
            actions.add(name(step["action"]))
            need(isinstance(step.get("args", {}), dict))
            for k, v in step.get("args", {}).items():
                name(k)
                scalar(v)
            if "expect" in step:
                need(re.fullmatch(r'commit|constraint|SQLITE_CONSTRAINT_[A-Z_]+', name(step["expect"])))
    need(len(ids) <= 100 and actions == fixture["baseline"].keys() == candidate["operations"].keys())
    rules = {}
    for rule in sequence(fixture["rules"], 128):
        require_keys(rule, ["id", "query", "policy"], ["after", "ordered", "tables", "authority", "expect"])
        identifier = name(rule["id"])
        need(identifier not in rules and not identifier.startswith("pc_"))
        need(rule["policy"] in ("preserve", "require", "open") and type(rule.get("ordered", False)) is bool)
        if "after" in rule:
            after = sequence(rule["after"], 100)
            need(set(after) <= ids and len(set(after)) == len(after))
        if rule["policy"] == "require":
            name(rule["authority"])
            for row in sequence(rule["expect"], 1000, 0):
                for cell in sequence(row, 128):
                    scalar(cell)
            for table in sequence(rule.get("tables", []), 100, 0):
                name(table)
        else:
            need(not {"tables", "authority", "expect"}.intersection(rule))
        rules[identifier] = rule
    need(all(any(i in r.get("after", ids) for r in rules.values()) for i in ids))
    need(len(ids) * len(rules) <= 4000)
    return rules


def read_rules(db, step, rules):
    observed = {}
    conflicts, declarations = set(), {}
    for identifier, rule in rules.items():
        if step["id"] not in rule.get("after", [step["id"]]):
            continue
        with operations(db, "read") as reads:
            rows = bounded(db.execute(sql(rule["query"], "SELECT|WITH"), step.get("args", {})))
        sources = sorted({item["table"] for item in reads})
        need(sources and set(rule.get("tables", [])) <= set(sources))
        values = packed(rows, rule.get("ordered"))
        observed[identifier] = (values, sources)
        if rule["policy"] == "require":
            key = (rule["query"].strip(), bool(rule.get("ordered")))
            wanted = packed(rule["expect"], rule.get("ordered"))
            for previous, expected in declarations.setdefault(key, []):
                if wanted != expected:
                    conflicts.update((identifier, previous))
            declarations[key].append((identifier, wanted))
    return observed, conflicts


def simulate(fixture, candidate):
    rules = contract(fixture, candidate)
    steps, checks = [], dict(pc_effects=True, pc_transactions=True)
    oracle = sha256()
    for scenario in fixture["scenarios"]:
        with closing(database(fixture)) as left, closing(database(fixture)) as right:
            info = metadata(left)
            need(not info["missingTargets"] and snapshot(left) == snapshot(right))
            for step in scenario["steps"]:
                action = step["action"]
                old = operation(left, fixture["baseline"][action], step)
                new = operation(right, candidate["operations"][action], step)
                expected = step.get("expect", old["outcome"])
                txn = (new["outcome"] == expected or
                       expected == "constraint" and new["outcome"].startswith("SQLITE_CONSTRAINT_"))
                checks["pc_transactions"] &= txn
                before, _ = read_rules(left, step, rules)
                after, conflicts = read_rules(right, step, rules)
                initial_state, final_state = snapshot(left), snapshot(right)
                oracle.update(json.dumps([step["id"], old["outcome"]]).encode())
                allowed, matches = set(), []
                for identifier, (actual, sources) in after.items():
                    rule = rules[identifier]
                    original = before[identifier][0]
                    policy = rule["policy"]
                    result = None
                    oracle.update(json.dumps([identifier, len(original)]).encode())
                    oracle.update(b"".join(original))
                    if policy == "preserve":
                        result = actual == original
                    if policy == "require" and identifier not in conflicts:
                        result = actual == packed(rule["expect"], rule.get("ordered"))
                        if result:
                            # A successful filtered query must never authorize changes to hidden rows.
                            for table in rule.get("tables", []):
                                if (table in final_state and Counter(actual) == final_state[table]
                                        and Counter(original) == initial_state[table]):
                                    allowed.add(table)
                    previous = checks.get(identifier, True)
                    checks[identifier] = None if result is None or previous is None else previous and result
                    matches.append(dict(id=identifier, policy=policy, authority=rule.get("authority"),
                                        reads=sources, differs=original != actual,
                                        conflict=identifier in conflicts, result=result))
                differences = delta(initial_state, final_state)
                unexpected = [d["table"] for d in differences if d["table"] not in allowed]
                checks["pc_effects"] &= not unexpected
                steps.append(dict(scenario=scenario["id"], step=step["id"], action=action, baseline=old,
                                  candidate=new, expectedOutcome=expected, transactionOk=txn, rules=matches,
                                  differences=differences, unexpected=unexpected))
    unknowns = [key for key, result in checks.items() if result is None]
    # A competing policy on one step cannot erase a confirmed mismatch on another.
    failed_rules = {r["id"] for step in steps for r in step["rules"] if r["result"] is False}
    failures = [key for key, result in checks.items() if result is False or key in failed_rules]
    decision = "pending" if unknowns else "fail" if failures else "pass"
    prepared = {e["via"] for step in steps for e in step["candidate"]["attempts"] if e["via"]}
    covered = [match for step in steps for match in step["rules"] if match["result"] is not None]
    coverage = dict(scenarios=len(fixture["scenarios"]), transitions=len(steps), decided=len(covered),
                    observations=sum(len(step["rules"]) for step in steps),
                    objectsNotSeen=[o["name"] for o in info["objects"] if o["name"] not in prepared])
    return dict(decision=decision, complete=not unknowns, checks=checks, steps=steps, schema=info,
                unknowns=unknowns, failures=failures, oracle=oracle.hexdigest(), coverage=coverage)


def main():
    payload = json.load(sys.stdin, object_pairs_hook=unique)
    fixture = payload["fixture"]
    need(type(fixture["version"]) is int and fixture["version"] == 1)
    if "candidate" in payload:
        result = simulate(fixture, payload["candidate"])
    else:
        with closing(database(fixture)) as db:
            schema = metadata(db)
            result = dict(schema=schema, decision="pending" if schema["missingTargets"] else "mapped")
    return dict(sqlite=sqlite3.sqlite_version, **result)


if __name__ == "__main__":
    try:
        output = main()
    except (ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError, sqlite3.Error):
        # SQLite errors can include statement fragments or user-controlled trigger messages.
        output = dict(decision="pending", complete=False,
                      reason="Check fixture shape, operation names, SQL support, constraints and declared observations.")
    print(json.dumps(output, ensure_ascii=True))
