"""Exercise disposable SQL trials without drivers or running servers."""
from contextlib import contextmanager
from copy import deepcopy
from datetime import date, datetime
from decimal import Decimal
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
from autoflow import _project
from row_effects import compare, snapshot_pin
from sql_trials import Observer, provision


ENGINES = ("mysql", "postgresql")
HOST, PORT = "127.0.0.1", 55123
CHILD = {"from": "items", "field": "order_id", "to": "orders"}
GRANDCHILD = {"from": "notes", "field": "item_id", "to": "items"}


class Connection:
    """Positional DB-API double that rejects unexpected SQL and tracks cleanup."""

    def __init__(self, engine, name="library"):
        self.engine, self.database = engine, name
        self.host, self.port, self.server_port = HOST, PORT, PORT
        self.schema = "public" if engine == "postgresql" else name
        self.autocommit = True
        if engine == "mysql":
            self.get_autocommit = lambda: self.autocommit
        self.closed = False
        self.cursors, self.sql, self.ddl = [], [], []
        self.columns = [
            ("orders", "id", "int", "NO", False, None, True),
            ("orders", "title", "varchar", "NO", False, 32, False),
            ("items", "id", "int", "NO", False, None, True),
            ("items", "order_id", "int", "NO", False, None, False),
            ("items", "price", "decimal", "NO", False, None, False),
        ]
        self.keys = [
            ("orders", "pk_orders", "PRIMARY KEY", "id", None, None, None),
            ("items", "pk_items", "PRIMARY KEY", "id", None, None, None),
            ("items", "item_order", "FOREIGN KEY", "order_id", self.schema, "orders", "id"),
        ]
        self.data = {"orders": [(1, "First")], "items": [(7, 1, Decimal("12.50"))]}

    def cursor(self):
        if self.closed:
            raise AssertionError("Connection closed")
        cur = Cursor(self)
        self.cursors.append(cur)
        return cur

    def close(self):
        self.closed = True


class Cursor:
    def __init__(self, db):
        self.db, self.closed = db, False

    def execute(self, statement, params=None):
        if self.closed:
            raise AssertionError("Cursor closed")
        db = self.db
        sql = " ".join(statement.split())
        db.sql.append(sql)
        if sql in ("SELECT inet_server_port()", "SELECT @@port"):
            self.rows = [(db.server_port,)]
        elif sql == "SELECT current_schema()":
            self.rows = [(db.schema,)]
        elif sql in ("SELECT current_database()", "SELECT DATABASE()"):
            self.rows = [(db.database,)]
        elif sql.startswith(("CREATE DATABASE ", "DROP DATABASE ")):
            db.ddl.append(sql)
        elif "FROM information_schema.tables " in sql:
            self.rows = [(name,) for name in params[1:]]
        elif "FROM information_schema.columns " in sql:
            self.rows = db.columns
        elif "FROM information_schema.table_constraints " in sql:
            self.rows = db.keys
        elif sql.startswith("SELECT ") and sql.endswith(" LIMIT 501"):
            q = chr(96) if db.engine == "mysql" else '"'
            table = sql.split(" FROM ")[1].split(" ")[0]
            for name, rows in db.data.items():
                if table == f"{q}{db.schema}{q}.{q}{name}{q}":
                    self.rows = rows
                    return
            raise AssertionError(table)
        else:
            raise AssertionError(sql)

    def fetchone(self):
        return self.rows[0]

    def fetchall(self):
        return self.rows

    def close(self):
        self.closed = True


class ProvisionTests(unittest.TestCase):
    def test_create_verify_run_and_drop_on_error(self):
        for engine in ENGINES:
            with self.subTest(engine=engine):
                admin = Connection(engine)
                opened, events = [], []

                def connect(name):
                    db = Connection(engine, name) if name else admin
                    opened.append(db)
                    return db

                @contextmanager
                def serve(name):
                    events.append(("start", name))
                    try:
                        yield "running"
                    finally:
                        events.append(("stop", name))
                        self.assertEqual(len(admin.ddl), 1)

                with self.assertRaisesRegex(RuntimeError, "trial failed"):
                    with provision(engine=engine, host=HOST, port=PORT, connect=connect,
                                   initialize=lambda n: events.append(("init", n)), serve=serve) as pair:
                        name, app = pair
                        self.assertRegex(name, r"^pc_trial_[a-f0-9]{16}$")
                        self.assertEqual(app, "running")
                        self.assertTrue(opened[1].closed)
                        raise RuntimeError("trial failed")
                self.assertEqual(events, [(event, name) for event in ("init", "start", "stop")])
                self.assertEqual(admin.ddl, ["CREATE DATABASE " + name, "DROP DATABASE " + name])
                self.assertTrue(all(c.closed for db in opened for c in db.cursors))
                self.assertTrue(all(db.closed for db in opened))

    def test_setup_failure_drops_only_the_new_database(self):
        admin = Connection("mysql")
        created = []

        def initialize(name):
            created.append(name)
            raise RuntimeError("setup failed")

        with self.assertRaisesRegex(RuntimeError, "setup failed"):
            with provision(engine="mysql", host=HOST, port=PORT, initialize=initialize,
                           connect=lambda name: Connection("mysql", name) if name else admin):
                self.fail("unexpected trial")
        name, = created
        self.assertEqual(admin.ddl, ["CREATE DATABASE " + name, "DROP DATABASE " + name])

    def test_wrong_database_stops_before_initialization_and_is_cleaned_up(self):
        admin = Connection("postgresql")
        with self.assertRaises(ValueError):
            with provision(engine="postgresql", host=HOST, port=PORT,
                           connect=lambda name: Connection("postgresql", "other") if name else admin,
                           initialize=lambda name: self.fail("unexpected setup")):
                self.fail("unexpected trial")
        self.assertEqual(len(admin.ddl), 2)
        self.assertEqual(admin.ddl[1], admin.ddl[0].replace("CREATE", "DROP"))

    def test_refuses_configuration_or_server_mismatch_before_ddl(self):
        for attr, value in (("host", "::1"), ("port", PORT + 1), ("server_port", PORT + 1),
                            ("autocommit", False)):
            with self.subTest(attr=attr):
                admin = Connection("postgresql")
                setattr(admin, attr, value)
                with self.assertRaises(ValueError):
                    with provision(engine="postgresql", host=HOST, port=PORT,
                                   connect=lambda name: admin, initialize=lambda name: None):
                        self.fail("unexpected trial")
                self.assertEqual(admin.ddl, [])
                self.assertTrue(admin.closed)
        with self.assertRaises(ValueError):
            with provision(engine="mysql", host="example.invalid", port=PORT,
                           connect=lambda name: self.fail("unexpected connection"), initialize=str):
                self.fail("unexpected trial")


class ObserverTests(unittest.TestCase):
    def test_scoped_snapshots_both_dialects(self):
        for engine in ENGINES:
            with self.subTest(engine=engine):
                db = Connection(engine)
                obs = Observer(db, engine, ["orders", "items"], watch={"items": "insert:1"})
                with self.assertRaises(ValueError):
                    obs.rows("orders")
                self.assertEqual(set(obs.catalog(None, 2)), {"orders"})
                initial = obs.capture("orders", obs.rows("orders"))
                self.assertEqual(initial["items"][7]["price"], "12.50")
                pin = obs.pin(initial)
                db.data["items"].append((8, 1, Decimal("2.01")))
                final = obs.capture("orders", obs.rows("orders"))
                self.assertNotEqual(pin, obs.pin(final))
                result, = obs.effects(initial, final, "orders", 1)
                self.assertEqual((result["inserted"], result["related"]), (1, 1))
                self.assertTrue(result["passed"])
                self.assertTrue(all(sql.startswith("SELECT ") for sql in db.sql))
                self.assertTrue(all(c.closed for c in db.cursors))
                self.assertFalse(db.closed)

    def test_scalar_projection(self):
        db = Connection("postgresql")
        db.columns.extend([
            ("orders", "issued", "date", "YES", False, None, False),
            ("orders", "opened", "timestamp", "YES", False, None, False),
        ])
        db.data["orders"] = [(2, "Second", date(2025, 3, 1), datetime(2025, 3, 1, 12, 30))]
        obs = Observer(db, db.engine, list(db.data))
        obs.catalog("orders", 3)
        self.assertEqual(obs.rows("orders")[2], {
            "id": 2, "title": "Second", "issued": "2025-03-01", "opened": "2025-03-01 12:30:00",
        })

    def test_read_bounds_and_identity(self):
        db = Connection("mysql")
        obs = Observer(db, db.engine, list(db.data))
        obs.catalog("orders", 3)
        db.data["orders"] = [(i, "A") for i in range(500)]
        self.assertEqual(len(obs.rows("orders")), 500)
        for rows in (db.data["orders"] + [(500, "B")], [(1, "A"), (1, "B")],
                     [(None, "A")], [(True, "A")], [(1, b"binary")], [(1, float("nan"))]):
            with self.subTest(count=len(rows)), self.assertRaises(ValueError):
                db.data["orders"] = rows
                obs.rows("orders")
        self.assertTrue(all(c.closed for c in db.cursors))

    def test_no_primary_key_only_for_supported_watch_policies(self):
        db = Connection("mysql")
        del db.keys[1]
        observed = Observer(db, db.engine, list(db.data), watch={"items": "insert:1"})
        observed.catalog(None, 3)
        before = observed.capture("orders", observed.rows("orders"))
        db.data["items"].append((8, 1, Decimal("4.50")))
        after = observed.capture("orders", observed.rows("orders"))
        result, = observed.effects(before, after, "orders", 1)
        self.assertTrue(result["passed"])
        db.data["items"].append(db.data["items"][0])
        with self.assertRaises(ValueError):
            observed.rows("items")
        db.data["items"].pop()
        for policy in ("update:1", "delete:1"):
            with self.subTest(policy=policy), self.assertRaises(ValueError):
                obs = Observer(db, db.engine, list(db.data), watch={"items": policy})
                obs.catalog(None, 3)
                obs.rows("items")

    def test_watch_scope_and_manual_links(self):
        db = Connection("postgresql")
        for watch in ({"other": "observe"}, {"items": "insert:0"}, {"items": "edit:1"}):
            with self.subTest(watch=watch), self.assertRaises(ValueError):
                Observer(db, db.engine, list(db.data), watch=watch)
        with self.assertRaises(ValueError):
            Observer(db, db.engine, list(db.data), links=[CHILD]).catalog(None, 1)
        db.keys.pop()
        obs = Observer(db, db.engine, list(db.data), links=[CHILD])
        metadata = obs.catalog(None, 1)
        self.assertTrue(metadata["items"]["columns"]["order_id"]["reference"])
        self.assertEqual(obs.metadata["relations"], [dict(CHILD, origin="manual")])
        with self.assertRaises(ValueError):
            Observer(db, db.engine, list(db.data), links=[CHILD, CHILD]).catalog(None, 1)

    def test_manual_links_cannot_override_unresolved_or_unreadable_fields(self):
        for engine in ENGINES:
            with self.subTest(engine=engine):
                db = Connection(engine)
                db.keys[-1] = (*db.keys[-1][:4], "another_schema", "orders", "id")
                with self.assertRaises(ValueError):
                    Observer(db, engine, list(db.data), links=[CHILD]).catalog(None, 1)
                db.keys.pop()
                db.columns[3] = ("items", "order_id", "json", "NO", False, None, False)
                with self.assertRaises(ValueError):
                    Observer(db, engine, list(db.data), links=[CHILD]).catalog(None, 1)

    def test_partial_projection_is_disclosed_without_selecting_skipped_columns(self):
        for engine in ENGINES:
            with self.subTest(engine=engine):
                db = Connection(engine)
                db.columns.extend([
                    ("items", "extras", "json", "YES", False, None, False),
                    ("items", "email", "varchar", "YES", False, 50, False),
                ])
                obs = Observer(db, engine, list(db.data), watch={"items": "unchanged"})
                obs.catalog("orders", 2)
                gaps = [g for g in obs.metadata["gaps"] if g["reason"] == "partial-projection"]
                self.assertEqual(gaps, [{"table": "items", "reason": "partial-projection", "omitted": 2}])
                self.assertEqual(obs.rows("items")[7], {"id": 7, "order_id": 1, "price": "12.50"})
                self.assertNotIn("extras", db.sql[-1])
                self.assertNotIn("email", db.sql[-1])

    def test_transaction_and_namespace_drift(self):
        db = Connection("postgresql")
        obs = Observer(db, db.engine, list(db.data))
        obs.catalog(None, 1)
        db.autocommit = False
        with self.assertRaises(ValueError):
            obs.rows("orders")
        db.autocommit = True
        db.schema = "other"
        with self.assertRaises(ValueError):
            obs.rows("orders")
        db.schema = "public"
        db.database = "other"
        with self.assertRaises(ValueError):
            obs.rows("items")
        with self.assertRaises(ValueError):
            obs.catalog(None, 1)
        self.assertFalse(any(" LIMIT 501" in sql for sql in db.sql))


class ProjectionTests(unittest.TestCase):
    def test_numeric_projection_compares_exact_decimal_values(self):
        for engine in ENGINES:
            with self.subTest(engine=engine):
                db = Connection(engine)
                obs = Observer(db, engine, list(db.data))
                meta = obs.catalog("items", 3)["items"]
                for raw, expected in (("17.00", "17"), ("17.01", "17.01"),
                                      ("17.000000000000000001", "17.000000000000000001")):
                    db.data["items"] = [(7, 1, Decimal(raw))]
                    row = obs.rows("items")[7]
                    projected, dates = _project(row, {"price": "17"}, meta, {"rules": {}})
                    self.assertEqual(projected, {"price": expected})
                    self.assertEqual(dates, [])
                    self.assertEqual(row["price"], raw)

    def test_no_numeric_coercion_for_text_or_missing_values(self):
        meta = {"columns": {"title": {"type": "text"}, "price": {"type": "number"}}}
        expected = {"title": "17", "price": "17"}
        for price in (None, "n/a"):
            row = {"title": "17.00", "price": price}
            self.assertEqual(_project(row, expected, meta, {"rules": {}}), (row, []))


class RowEffectsTests(unittest.TestCase):
    def setUp(self):
        self.links = [CHILD, GRANDCHILD]
        self.before = {
            "orders": {1: {"group": 9}, 2: {"group": 9}},
            "items": {7: {"order_id": 1}, 8: {"order_id": 2}},
            "notes": {3: {"item_id": 7, "body": "original"}},
        }

    def effects(self, after, **watch):
        result = compare(self.before, after, self.links, "orders", 1, watch)
        return {row["table"]: row for row in result}

    def test_transitive_updates_deletes_and_cycles(self):
        self.links.append({"from": "orders", "field": "first", "to": "notes"})
        self.before["orders"][1]["first"] = 3
        after = deepcopy(self.before)
        after["notes"][3]["body"] = "revised"
        effects = self.effects(after, notes="update:1", items="unchanged")
        self.assertTrue(all(item["passed"] for item in effects.values()))
        self.assertNotIn("revised", json.dumps(effects))
        del after["items"][7]
        del after["notes"][3]
        effects = self.effects(after, notes="delete:1", items="delete:1")
        self.assertTrue(all(item["passed"] for item in effects.values()))

    def test_shared_parent_does_not_link_a_sibling(self):
        self.before["groups"] = {9: {}}
        self.links.append({"from": "orders", "field": "group", "to": "groups"})
        after = deepcopy(self.before)
        after["notes"][4] = {"item_id": 8}
        effects = self.effects(after, notes="insert:1")
        self.assertIsNone(effects["groups"]["passed"])
        self.assertTrue(effects["notes"]["linked"])
        self.assertFalse(effects["notes"]["passed"])
        self.assertEqual(effects["notes"]["unattributed"], 1)

    def test_exact_count_rejects_mixed_or_extra_writes(self):
        after = deepcopy(self.before)
        after["notes"][4] = {"item_id": 7}
        self.assertTrue(self.effects(after, notes="insert:1")["notes"]["passed"])
        for policy in ("unchanged", "insert:2", "update:1", "delete:1"):
            with self.subTest(policy=policy):
                self.assertFalse(self.effects(after, notes=policy)["notes"]["passed"])
        after["notes"][3]["body"] = "changed"
        self.assertFalse(self.effects(after, notes="insert:1")["notes"]["passed"])

    def test_fresh_parent_and_descendants_are_evaluated_after_creation(self):
        before = {"orders": {}, "items": {}, "notes": {}}
        after = {"orders": {5: {}}, "items": {8: {"order_id": 5}}, "notes": {2: {"item_id": 8}}}
        policies = {"items": "insert:1", "notes": "insert:1"}
        outcome = compare(before, after, self.links, "orders", 5, policies)
        self.assertTrue(all(e["passed"] for e in outcome))
        after["notes"][3] = {"item_id": 7}
        outcome = compare(before, after, self.links, "orders", 5, dict(policies, notes="insert:2"))
        notes = next(e for e in outcome if e["table"] == "notes")
        self.assertEqual((notes["inserted"], notes["related"], notes["unattributed"]), (2, 1, 1))
        self.assertFalse(notes["passed"])

    def test_missing_target_and_unlinked_inserts_are_not_attributed(self):
        after = deepcopy(self.before)
        after["notes"][4] = {"item_id": None}
        self.assertFalse(self.effects(after, notes="insert:1")["notes"]["passed"])
        after["notes"][4]["item_id"] = 7
        effects = compare(self.before, after, self.links, "orders", None, {"notes": "insert:1"})
        self.assertFalse(next(e for e in effects if e["table"] == "notes")["passed"])

    def test_scope_errors(self):
        for watch in ({"orders": "observe"}, {"other": "unchanged"}, {"items": "update:0"}):
            with self.subTest(watch=watch), self.assertRaises(ValueError):
                self.effects(self.before, **watch)
        with self.assertRaises(ValueError):
            self.effects({"orders": {}})

    def test_pin_ignores_row_order_and_binds_links_keys_and_policy(self):
        pin = snapshot_pin(self.before, self.links, {"items": "unchanged"})
        changed = deepcopy(self.before)
        changed["items"] = dict(reversed(list(changed["items"].items())))
        self.assertEqual(pin, snapshot_pin(changed, self.links, {"items": "unchanged"}))
        self.assertNotEqual(pin, snapshot_pin(changed, [], {"items": "unchanged"}))
        self.assertNotEqual(pin, snapshot_pin(changed, self.links, {}))
        changed["items"]["7"] = changed["items"].pop(7)
        self.assertNotEqual(pin, snapshot_pin(changed, self.links, {"items": "unchanged"}))


if __name__ == "__main__":
    unittest.main()
