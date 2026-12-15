"""Execute a reviewed create -> fresh read -> edit -> fresh read on one local table."""
import hashlib
from pathlib import Path
import re
from urllib.parse import urlsplit

import autoflow
from browser_plan import _local
from fixture_plan import _require, _safe


def _review(reason):
    return {"decision": "review", "blockers": [reason]}


def plan_chain(report, resource):
    """Resolve conventional form routes without navigating. Fail on alternatives."""
    _require(_safe(resource) and re.fullmatch(r"[a-z][a-z0-9_]*", resource), "Select an ordinary table")
    if report["reached"] or report["gaps"]:
        return _review("incomplete-scan")
    links, files = {}, {}
    for operation in ("create", "update"):
        flows = [f for f in report["flows"] if f["resource"] == resource and f["action"] == operation]
        if len(flows) != 1:
            return _review("missing-workflow")
        evidence = flows[0]["evidence"]
        if not any(x["role"] == "form" for x in evidence):
            return _review("missing-form")
        for edge in evidence:
            if edge["role"] in ("form", "entry", "write"):
                files[edge["file"]] = edge["hash"]
        for role, method in [("entry", "GET"), ("write", "POST")]:
            paths = [x["path"] for x in evidence if x["role"] == role and x["method"] == method]
            if len(paths) != 1:
                return _review("ambiguous-route")
            path = paths[0]
            found = re.fullmatch(r"/(?:[a-zA-Z0-9_-]+/)*" + re.escape(resource) +
                                 r"/([a-z]+)(/\{[a-zA-Z_][a-zA-Z0-9_]*\})?", path)
            if not found or bool(found[2]) != (operation == "update"):
                return _review("unsupported-path")
            allowed = {("create", "entry"): {"create", "new"}, ("create", "write"): {"store", "create"},
                       ("update", "entry"): {"edit"}, ("update", "write"): {"update"}}
            if found[1] not in allowed[(operation, role)]:
                return _review("unsupported-verb")
            links[operation + "_" + role] = re.sub(r"\{[^}]+\}", "{id}", path)
    if len({path.rsplit("/" + resource + "/", 1)[0] for path in links.values()}) != 1:
        return _review("inconsistent-prefix")
    item = {"decision": "ready", "table": resource, "routes": links, "files": files,
            "revision": report["revision"]}
    return dict(item, pin=autoflow._hash(item))


def _recheck(root, files):
    base = Path(root).resolve(strict=True)
    for name, digest in files.items():
        path = base / name
        _require(path.resolve(strict=True) == path and base in path.parents and
                 path.is_file() and path.stat().st_size <= 768 * 1024 and
                 hashlib.sha256(path.read_bytes()).hexdigest() == digest, "Source changed")


def run_chain(page, db, plan, pin, *, root, seed=17, timeout_ms=10000):
    """Given a synthetic local app, perform two distinct submissions, never retry."""
    _require(plan.get("decision") == "ready" and
             plan.get("pin") == pin == autoflow._hash({k: v for k, v in plan.items() if k != "pin"}),
             "Plan changed")
    _require(type(seed) is int and 1 <= seed < 100000, "Choose two consecutive seeds")
    origin, links, table = _local(page), plan["routes"], plan["table"]
    _recheck(root, plan["files"])
    meta = autoflow._catalog(db, table, seed)[table]
    initial = set(autoflow._snapshot(db, table, meta))
    results = []

    def current_key():
        keys = set(autoflow._snapshot(db, table, meta))
        added = keys - initial
        if len(added) == 1 and keys >= initial:
            key = next(iter(added))
            if type(key) is int and key > 0:
                return key
        return None

    def visit(path):
        _require(re.fullmatch(r"/(?:[a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+", path), "Invalid local path")
        response = page.goto(origin + path, wait_until="domcontentloaded", timeout=timeout_ms)
        _require(response and response.ok and _local(page) == origin and urlsplit(page.url).path == path,
                 "Check local navigation")

    def refresh():
        target = current_key()
        if target is None:
            visit(links["create_entry"])
        else:
            visit(links["update_entry"].format(id=target))

    for i, op in enumerate(("create", "update")):
        key = current_key() if i else None
        if i and key is None:
            return dict(_review("unresolved-created-id"), cases=results)
        entry = links[op + "_entry"].format(id=key)
        write = links[op + "_write"].format(id=key)
        _recheck(root, plan["files"])
        if not i or page.url != origin + entry:
            visit(entry)
        forms = page.locator("form")
        if forms.count() > 64:
            return dict(_review("form-limit"), cases=results)
        actions = forms.evaluate_all("fs => fs.map(f => f.method === 'post' ? f.action : null)")
        targets = [n for n, target in enumerate(actions) if target == origin + write]
        if len(targets) != 1:
            return dict(_review("ambiguous-rendered-target"), cases=results)
        scope = forms.nth(targets[0])
        proposal = autoflow.design(scope, db, root=root, key=key, seed=seed + i)
        if proposal["decision"] != "ready" or proposal["action"] != op or proposal["table"] != table:
            return dict(_review("unresolved-form"), cases=results, gaps=proposal["blockers"])
        def matches(response):
            return response.request.method == "POST" and response.url == origin + write
        report = autoflow.run(scope, db, proposal, proposal["pin"], root=root, reload=refresh,
                              response_wait=matches, timeout_ms=timeout_ms)
        results.append(report)
        if report["decision"] != "matched":
            return dict(_review("unverified-submission"), cases=results)
    return {"decision": "matched", "pin": pin, "cases": results}
