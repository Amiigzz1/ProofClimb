"""Plan a local create or update from rendered controls and database metadata.

An inferred round trip checks consistency. Only independently linked evidence
can support a claim about intent. No project modules are imported or run.
"""
import hashlib
import json
import re
import sqlite3
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from urllib.parse import urlsplit

import browser_plan
from fixture_plan import _candidate, _require, _safe, schema_plan
from journey import observe
from sql_trials import Observer

_CREATE = {"new", "create", "add", "store", "post", "publish", "submit", "إضافة", "إنشاء", "نشر"}
_UPDATE = {"edit", "update", "تعديل", "تحديث"}
_SAVE = {"save", "حفظ"}
_TYPES = {"text", "textarea", "number", "date"}
_MAX_ROWS = 500


def _hash(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, allow_nan=False,
                                     separators=(",", ":")).encode()).hexdigest()


def _words(value):
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", value)
    return re.findall(r"[^\W_]+", text.casefold())


def _name(value):
    return "".join(_words(value))


def _stop(*gaps):
    return {"decision": "review", "blockers": sorted(set(gaps))}


def _catalog(db, table, seed):
    if isinstance(db, Observer):
        return db.catalog(table, seed)
    _require(isinstance(db, sqlite3.Connection) and not db.in_transaction,
             "Use a fresh SQLite observer with no open transaction")
    cur = db.cursor()
    cur.row_factory = None
    try:
        result = cur.execute("SELECT name, sql FROM main.sqlite_schema WHERE type='table' "
                             "AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 257").fetchall()
        if table:
            _require(_safe(table), "Invalid table")
            result = cur.execute("SELECT name, sql FROM main.sqlite_schema WHERE type='table' "
                                 "AND name=?", (table,)).fetchall()
        _require(len(result) <= 256, "Narrow the table scope")
        tables = [t for t, sql in result if _safe(t) and re.match(r"CREATE\s+TABLE\b", sql or "", re.I)]
    finally:
        cur.close()
    return {t: schema_plan(db, [t], seed=seed)["tables"][t] for t in tables}


def _snapshot(db, table, meta):
    if isinstance(db, Observer):
        return db.rows(table)
    _require(not db.in_transaction, "Close the prior transaction before reading")
    key = meta["key"]
    columns = [c for c, spec in meta["columns"].items() if spec["type"] != "unknown"]
    _require(key in columns and len(columns) <= 128, "Unsupported primary key or table width")
    names = ", ".join('"' + c + '"' for c in columns)
    cur = db.cursor()
    cur.row_factory = None
    size, rows = 0, {}
    try:
        for i, values in enumerate(cur.execute(f'SELECT {names} FROM main."{table}" LIMIT 501')):
            _require(i < _MAX_ROWS, "Use a smaller fixture")
            item = dict(zip(columns, values))
            pk = item[key]
            _require(type(pk) in (int, str) and pk not in rows, "Expected a single stable key")
            size += len(json.dumps(item, allow_nan=False))
            _require(size <= 4 * 1024 * 1024, "Use a smaller projection")
            rows[pk] = item
    finally:
        cur.close()
    return rows


def _signature(rows):
    return _hash(sorted((_hash(k), _hash(row)) for k, row in rows.items()))


def _match(row, meta, aliases):
    names = row["names"]
    explicit = {aliases[n] for n in names if n in aliases}
    if explicit:
        return explicit.intersection(meta["columns"])
    # Prefer exact normalized names. Treat a conflicting ID and label as ambiguous.
    tokens = {_name(x) for x in names}
    return {c for c in meta["columns"] if _name(c) in tokens}


def _match_button(rows, submit):
    hits = []
    for row in rows:
        if not row["button"]:
            continue
        names = row["names"]
        forbidden = {"delete", "destroy", "remove", "cancel", "erase", "discard", "حذف", "إلغاء"}
        if row["override"] or any(forbidden.intersection(_words(n)) for n in names + row.get("original", [])):
            continue
        if submit:
            if submit in names:
                hits.append(submit)
            continue
        for name in reversed(names):
            words = _words(name)
            if words and words[0] in _CREATE | _SAVE | _UPDATE:
                if set(words).isdisjoint({"delete", "destroy", "remove", "cancel", "حذف", "إلغاء"}):
                    hits.append(name)
                    break
    return hits[0] if len(hits) == 1 else None


def _fields(scope, rows, fields, selectors):
    if selectors:
        for name, selector in selectors.items():
            _require(isinstance(name, str) and isinstance(selector, str) and 0 < len(selector) <= 320,
                     "Invalid control override")
            loc, matches = browser_plan._records(scope, selector)
            _require(len(matches) == 1, "Missing visible override")
            idx = loc.evaluate("""e => Array.from(e.ownerDocument.querySelectorAll('*')).indexOf(e)""")
            items = scope.locator(browser_plan._CONTROLS)
            indices = items.evaluate_all("""es => es.map(e=>Array.from(e.ownerDocument.querySelectorAll('*')).indexOf(e))""")
            matched = [r for r in rows if indices[r["i"]] == idx]
            _require(len(matched) == 1, "Override must address a control in scope")
            matched[0]["original"] = matched[0]["names"]
            matched[0]["names"] = [name]
    if fields is not None:
        _require(type(fields) in (list, tuple) and 0 < len(fields) <= 64 and
                 len(set(fields)) == len(fields) and all(isinstance(f, str) for f in fields),
                 "Choose unique fields")
        selected = []
        for field in fields:
            matches = [r for r in rows if field in r["names"] and not r["button"]]
            if len(matches) != 1:
                return None
            selected.append(dict(matches[0], names=[field]))
        return selected
    return [r for r in rows if not r["button"]]


def _candidate_tables(catalog, controls, context, aliases, fields):
    options = []
    for table, meta in catalog.items():
        key = meta["key"]
        if not key:
            continue
        mapping, missing, ambiguous = {}, 0, False
        for row in controls:
            matches = _match(row, meta, aliases)
            required = row["required"] or fields is not None
            if row["type"] not in _TYPES or not matches:
                missing += int(required)
                continue
            if len(matches) != 1:
                ambiguous = True
                continue
            column = next(iter(matches))
            spec = meta["columns"][column]
            if column == key or spec.get("generated") or spec.get("reference") or spec["type"] not in ("text", "number", "integer", "date"):
                missing += int(required)
                continue
            name = row["names"][0]
            if name in mapping or column in mapping.values():
                ambiguous = True
            mapping[name] = column
        if not mapping:
            continue
        nouns = _words(table)
        if not nouns:
            continue
        word = nouns[-1]
        forms = {word, word.removesuffix("s"), word.removesuffix("ies") + "y" if word.endswith("ies") else word}
        related = bool(forms.intersection(context))
        score = (int(related), len(mapping))
        options.append((score, table, mapping, ambiguous, missing))
    return sorted(options, reverse=True)


def _form_target(scope, page):
    inspect = """root => {
      const forms = root.matches?.('form') ? [root] : Array.from(root.querySelectorAll('form'))
      return forms.map(f=>[f.action, f.method, f.querySelector('input[name="_method"]')?.value||''])
    }"""
    return page.locator('body').evaluate(inspect) if scope is page else scope.evaluate(inspect)


def design(scope, db, *, root=None, table=None, submit=None, action=None, key=None,
           fields=None, seed=17, aliases=None, selectors=None):
    """Inspect one already-rendered form. No navigation, submission or database writes."""
    page = getattr(scope, "page", scope)
    origin = browser_plan._local(scope)
    _require(action in (None, "create", "update") and type(seed) is int and 1 <= seed <= 100000,
             "Expected create or update and a small positive seed")
    _require(key is None or type(key) in (str, int), "Use a single test key")
    aliases = {} if aliases is None else dict(aliases)
    selectors = {} if selectors is None else dict(selectors)
    _require(all(isinstance(k, str) and _safe(v) for k, v in aliases.items()), "Check aliases")
    config = dict(table=table, submit=submit, action=action, key=key,
                  fields=list(fields) if fields is not None else None, seed=seed, aliases=aliases.copy(),
                  selectors=selectors.copy())
    forms = _form_target(scope, page)
    if len(forms) > 1:
        return _stop("narrow-form")
    for url, method, override in forms:
        parts = urlsplit(url)
        if origin != f"{parts.scheme}://{parts.netloc}" or method == "dialog":
            return _stop("unexpected-target")
        if override and override.lower() not in ("post", "put", "patch"):
            return _stop("unsupported-method")
    _, rows = browser_plan._records(scope, include_disabled=True)
    controls = _fields(scope, rows, fields, selectors)
    if not controls or len(controls) > 64:
        return _stop("choose-fields")
    button = _match_button(rows, submit)
    if not button:
        return _stop("choose-submit")
    button_row = next(row for row in rows if row["button"] and button in row["names"])
    deferred = button_row["disabled"]
    path = urlsplit(page.url).path
    context = set(_words(path) + _words(button))
    for url, _, override in forms:
        context.update(_words(urlsplit(url).path))
        if override.lower() in ("put", "patch"):
            context.add("update")
    if not action:
        action = "update" if key is not None or context & _UPDATE else "create" if context & _CREATE else None
    if action is None:
        return _stop("choose-action")
    incompatible = (action == "update" and context & (_CREATE - {"post", "submit"}) and not context & _UPDATE)
    if incompatible or (action == "update") != (key is not None) or action == "create" and context & _UPDATE:
        return _stop("check-update-key")
    catalog = _catalog(db, table, seed)
    inferred = []
    if fields is None and len(controls) == 1 and controls[0]["type"] == "textarea" and not aliases and not selectors:
        row = controls[0]
        direct = any(_match(row, item, aliases) for item in catalog.values())
        candidates = [(t, c) for t, item in catalog.items() for c, col in item["columns"].items()
                      if c in {"content", "body", "text"} and col["type"] == "text" and item["key"]]
        if not direct and len(candidates) == 1 and scope.locator("textarea").count() == 1:
            name = candidates[0][1]
            if row["names"]:
                aliases[row["names"][0]] = name
            else:
                selectors[name] = "textarea"
                row["names"] = [name]
            inferred.append(name)
    choices = _candidate_tables(catalog, controls, context, aliases, fields)
    if not choices:
        return _stop("no-column-match")
    score, winner, mapping, ambiguous, missing = choices[0]
    if len(choices) > 1 and choices[1][0] == score:
        return dict(_stop("ambiguous-table"), candidates=[t for s, t, *_ in choices if s == score][:16])
    if ambiguous or missing or not set(aliases).issubset(mapping):
        return _stop("ambiguous-fields" if ambiguous else "unmapped-required")
    meta = catalog[winner]
    by_name = {row["names"][0]: row for row in controls if row["names"]}
    values = {}
    for offset, (name, column) in enumerate(mapping.items()):
        spec = meta["columns"][column]
        kind = spec["type"]
        if by_name[name]["type"] == "date":
            kind = "date"
        probe = seed + offset * 7
        value = _candidate(winner + "." + column, kind, spec["limit"], probe)
        if kind == "date":
            value = (date(2025, 1, 15) + timedelta(days=(probe - 17) % 365)).isoformat()
        if value is None:
            return _stop("supply-value")
        values[name] = str(value)
    if root:
        from expectations import infer
    rules = (infer(root, winner, list(mapping.values()), action=action) if root else
             {"rules": {f: {"decision": "unknown", "transform": None, "evidence": []}
                        for f in mapping.values()}, "gaps": []})
    if any(r["decision"] == "conflict" for r in rules["rules"].values()):
        return dict(_stop("conflicting-expectations"), rules=rules)
    expected = {}
    for name, column in mapping.items():
        rule = rules["rules"][column]
        transform = rule["transform"]
        if transform in ("upper", "lower", "strip"):
            if meta["columns"][column]["type"] != "text":
                return _stop("transform-type")
            raw = (" " + values[name] + " ") if transform == "strip" else values[name].capitalize()
            if len(raw) > meta["columns"][column]["limit"]:
                return _stop("transform-length")
            values[name] = raw
            expected[column] = getattr(raw, transform)()
            if expected[column] == raw:
                return _stop("indistinguishable-transform")
        else:
            expected[column] = values[name]
    if len(set(expected.values())) != len(expected):
        return _stop("indistinguishable-values")
    before = _snapshot(db, winner, meta)
    if action == "update" and key not in before:
        return _stop("missing-target")
    if any(_project(item, {c: v}, meta, rules)[0][c] == v for c, v in expected.items()
           for item in before.values()):
        return _stop("choose-fresh-seed")
    try:
        steps = browser_plan.generate(scope, list(values), submit=None if deferred else button,
                                      overrides={k: v for k, v in selectors.items() if k in values or not deferred})
    except ValueError:
        return _stop("ambiguous-control")
    result = dict(inferred=inferred, submit=button, deferred=deferred, submit_id=_hash(button_row["names"]), decision="ready", blockers=[], table=winner, action=action, mapping=mapping,
                  steps=steps, values=values, expected=expected, rules=rules, config=config,
                  detected=len(controls), omitted=len(controls)-len(mapping), candidates=len(choices),
                  primary=meta["key"], schema=_hash(meta), baseline=_signature(before),
                  target=_hash([page.url, forms]), version=1)
    if isinstance(db, Observer):
        result["database"] = db.engine
        result["scope"] = db.pin(db.capture(winner, before))
        result["links"] = db.metadata["relations"]
        result["catalog_gaps"] = db.metadata["gaps"]
    return dict(result, pin=_hash(result))


def _visible(page, expected, mapping, timeout_ms, standalone=False, *, numeric=(), capture_actual=False):
    """Bind named inputs to columns. Standalone rendered markers must be unique."""
    script = r"""args => {
      const visible = e => e.getClientRects().length && getComputedStyle(e).visibility === 'visible'
      const inputs = Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=password]),textarea'))
        .filter(visible)
      const values = {}
      for(const [name, col] of Object.entries(args.mapping)){
        const matches = inputs.filter(e => [e.name,e.id,e.getAttribute('aria-label'),e.placeholder].includes(name))
        if(matches.length===1 && args.numeric.includes(col) &&
           /^-?\d+(?:\.0+)?$/.test(matches[0].value) &&
           matches[0].value.replace(/\.0+$/, '')===args.expected[col]){
          values[col] = args.expected[col]
        }else if(matches.length===1 && (args.actual || matches[0].value===args.expected[col])){
          values[col] = matches[0].value
        }else if((!matches.length || args.standalone) && Object.keys(args.mapping).length===1 && /^sample-[a-f0-9]{8}$/i.test(args.expected[col])){
          const lines = document.body.innerText.split(/[\n\t]/).map(s=>s.trim()).filter(v=>v===args.expected[col])
          if(lines.length!==1)return false
          values[col] = lines[0]
        }else return false
      }
      return values
    }"""
    from playwright.sync_api import TimeoutError as WaitTimeout
    args = {"expected": expected, "mapping": mapping, "standalone": standalone, "numeric": list(numeric)}
    try:
        result = page.wait_for_function(script, arg=args, timeout=timeout_ms)
        try:
            return result.json_value()
        finally:
            result.dispose()
    except WaitTimeout:
        if capture_actual:
            return page.evaluate(script, dict(args, actual=True)) or None
        return None


def _project(row, expected, meta, rules):
    projected, normalized = {}, []
    for name, wanted in expected.items():
        value = row[name]
        if (meta["columns"][name]["type"] == "date" and
                rules["rules"][name]["decision"] == "unknown" and
                re.fullmatch(r"\d{4}-\d\d-\d\d", wanted) and value == wanted + " 00:00:00"):
            value = wanted
            normalized.append(name)
        if meta["columns"][name]["type"] == "number" and str(value) != wanted:
            try:
                if Decimal(str(value)) == Decimal(wanted):
                    value = wanted
            except InvalidOperation:
                pass
        projected[name] = str(value) if value is not None else None
    return projected, normalized


def run(scope, db, plan, pin, *, root=None, reload=None, visible=None, timeout_ms=5000,
        response_match=None, background_match=None, response_wait=None):
    """Check a pinned plan, make one explicit submission and compare fresh reads.

    Exceptions after the first edit require a fresh trial. Never retry blindly.
    """
    _require(type(plan) is dict and plan.get("decision") == "ready" and
             plan.get("pin") == pin == _hash({k: v for k, v in plan.items() if k != "pin"}),
             "Select a reviewed plan and its separately retained pin")
    config = plan["config"]
    refreshed = design(scope, db, root=root, **config)
    _require(plan == refreshed, "Page, database, policy or plan changed")
    page = getattr(scope, "page", scope)
    table, key, action = plan["table"], config["key"], plan["action"]
    meta = _catalog(db, table, config["seed"])[table]
    before = _snapshot(db, table, meta)
    _require(_signature(before) == plan["baseline"], "Baseline changed")
    expected = plan["expected"]
    controls, representations = {}, {}
    monitored = isinstance(db, Observer)
    if monitored:
        initial = db.capture(table, before)
        _require(db.pin(initial) == plan["scope"], "Observation scope changed")
    latest, effects = {}, []

    def check_effects():
        if monitored:
            outcome = db.effects(initial, db.capture(table, latest["rows"]), table, latest["target"])
            effects.extend(outcome)
            for item in outcome:
                if item["passed"] is not None:
                    controls["effect." + item["table"]] = item["passed"]
        return controls.copy()

    def read():
        rows = _snapshot(db, table, meta)
        added = rows.keys() - before.keys()
        target = (next(iter(added)) if len(added) == 1 else None) if action == "create" else key
        row = rows.get(target)
        latest.update(rows=rows, target=target)
        controls.update(target=row is not None, no_removed=before.keys() <= rows.keys(),
                        insert_count=len(added) == int(action == "create"),
                        neighbors=all(rows.get(k) == v for k, v in before.items() if k != target))
        if row is None:
            return None
        projected, normalized = _project(row, expected, meta, plan["rules"])
        representations.update(date_midnight=normalized, raw_equal=all(str(row[c]) == v for c,v in expected.items()))
        representations["decimal_scale"] = [k for k in numeric if projected[k] == expected[k]
                                             and str(row[k]) != expected[k]]
        return projected

    numeric = [k for k in expected if meta["columns"][k]["type"] == "number"]
    missing = False

    def read_page():
        nonlocal missing
        view = visible() if visible else _visible(page, expected, plan["mapping"], timeout_ms,
                                                  bool(plan["inferred"]), numeric=numeric, capture_actual=True)
        missing = view is None
        return view

    def perform():
        browser_plan.perform(scope, plan["steps"], plan["values"], timeout_ms=timeout_ms)
        if not plan["deferred"]:
            return
        name = plan["submit"]
        selector = config["selectors"].get(name)
        _, records = browser_plan._records(scope, selector, include_disabled=True)
        buttons = [r for r in records if r["button"] and (selector or name in r["names"])]
        _require(len(buttons) == 1 and not buttons[0]["override"] and _hash(buttons[0]["names"]) == plan["submit_id"],
                 "Submit target changed")
        button = scope.locator(selector or browser_plan._CONTROLS).nth(buttons[0]["i"])
        from playwright.sync_api import expect
        expect(button).to_be_enabled(timeout=timeout_ms)
        _, records = browser_plan._records(scope, selector)
        buttons = [r for r in records if r["button"] and (selector or name in r["names"])]
        _require(len(buttons) == 1 and not buttons[0]["override"] and _hash(buttons[0]["names"]) == plan["submit_id"],
                 "Submit target changed")
        late = browser_plan.generate(scope, [], submit=name, overrides={name: selector} if selector else {})
        _require(late["origin"] == plan["steps"]["origin"], "Origin changed")
        browser_plan.perform(scope, late, {}, timeout_ms=timeout_ms)

    def submit():
        if response_wait is None:
            return perform()
        _require(callable(response_wait), "Supply a trusted write response predicate")
        with page.expect_response(response_wait, timeout=timeout_ms):
            perform()

    report = observe(page, case=table + "." + action, action=submit, stored=read, expected=expected,
                     visible=read_page,
                     reload=reload, checks=check_effects, timeout_ms=timeout_ms,
                     response_match=response_match, background_match=background_match)
    if missing:
        report["issues"] = sorted((set(report["issues"]) - {"ui-db-disagree"}) | {"missing-ui-evidence"})
        report["decision"] = "review"
    rules = plan["rules"]
    supported = sorted(c for c in expected if rules["rules"][c]["decision"] == "supported")
    report.update(pin=pin, representation=representations, supported=supported, unresolved=sorted(set(expected) - set(supported)),
                  evidence_gaps=len(rules["gaps"]), bindings=len(expected), omitted=plan["omitted"],
                  basis="linked-evidence" if len(supported) == len(expected) and not rules["gaps"]
                  else "round-trip")
    if monitored:
        report.update(database=db.engine, effects=effects, catalog_gaps=plan["catalog_gaps"],
                      unverified_tables=[x["table"] for x in effects if x["passed"] is None])
    return report
