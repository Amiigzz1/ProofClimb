"""Link a small set of literal API tests without executing the application.

Only retain the shape and line numbers, never payloads, route strings or IDs.
"""
import ast
import re

from fixture_plan import _safe
from rule_php import _literal, _split, _tree


def _scenario(start, request, status, assertion, stimulus, outcome, **extra):
    return dict(test=start, request=request, status=status, assertion=assertion,
                input=stimulus, expected=outcome, **extra)


def _dotted(node):
    parts = []
    while isinstance(node, ast.Attribute) and len(parts) < 8:
        parts.append(node.attr)
        node = node.value
    return ".".join([node.id, *reversed(parts)]) if isinstance(node, ast.Name) else ""


def _constant(node):
    return node.value if isinstance(node, ast.Constant) else None


def _endpoint(node):
    if isinstance(node, ast.Call) and _dotted(node.func).split(".")[-1] == "reverse" and node.args:
        path = _constant(node.args[0])
        if type(path) is str and path.endswith("-list"):
            return path.split(":")[-1][:-5]
    path = _constant(node)
    return path.rstrip("/").split("/")[-1] if type(path) is str else ""


def api_readbacks(test):
    """Require a literal payload, a successful create and the same response."""
    bindings, posts, successful = {}, {}, {}
    for step in test.body:
        if isinstance(step, ast.Assign) and len(step.targets) == 1 and isinstance(step.targets[0], ast.Name):
            var, value = step.targets[0].id, step.value
            bindings.pop(var, None)
            posts.pop(var, None)
            successful.pop(var, None)
            if isinstance(value, ast.Call):
                for arg in ast.walk(value):
                    if isinstance(arg, ast.Name):
                        successful.pop(arg.id, None)
                        posts.pop(arg.id, None)
            if isinstance(value, ast.Call) and _dotted(value.func).endswith(".post") and value.args:
                def lookup(node):
                    return bindings.get(node.id) if isinstance(node, ast.Name) else node

                owner = _endpoint(lookup(value.args[0]))
                data = next((k.value for k in value.keywords if k.arg in ("data", "json")),
                            value.args[1] if len(value.args) == 2 else None)
                data = lookup(data)
                if isinstance(data, ast.Call) and _dotted(data.func) == "json.dumps" and len(data.args) == 1:
                    data = lookup(data.args[0])
                if (_safe(owner) and isinstance(data, ast.Dict)
                        and all(type(_constant(k)) is str for k in data.keys)):
                    posts[var] = (owner, step.lineno, {_constant(k): v for k, v in zip(data.keys, data.values)})
            elif _endpoint(value) or isinstance(value, ast.Dict):
                bindings[var] = value
            continue
        if isinstance(step, ast.Expr) and isinstance(step.value, ast.Call):
            call = step.value
            for arg in ast.walk(call):
                if isinstance(arg, ast.Name):
                    bindings.pop(arg.id, None)
                    successful.pop(arg.id, None)
                    posts.pop(arg.id, None)
            continue
        if not isinstance(step, ast.Assert):
            bindings.clear()
            posts.clear()
            successful.clear()
            continue
        cmp = step.test
        if not isinstance(cmp, ast.Compare) or len(cmp.ops) != 1:
            continue
        left, right = cmp.left, cmp.comparators[0]
        if isinstance(left, ast.Attribute) and left.attr == "status_code":
            var = _dotted(left.value)
            successful.pop(var, None)
            if (var in posts and isinstance(cmp.ops[0], ast.Eq) and
                    (_constant(right) == 201 or _dotted(right).endswith(".HTTP_201_CREATED"))):
                successful[var] = step.lineno
        if not (isinstance(left, ast.Subscript) and isinstance(left.value, ast.Attribute)
                and left.value.attr == "data" and isinstance(cmp.ops[0], (ast.Is, ast.Eq))
                and isinstance(right, ast.Constant) and right.value is None):
            continue
        var, field = _dotted(left.value.value), _constant(left.slice)
        if var not in successful or not _safe(field):
            continue
        owner, request, sent = posts[var]
        if field in sent and not (isinstance(sent[field], ast.Constant) and sent[field].value is None):
            continue
        scenario = _scenario(test.lineno, request, successful[var], step.lineno,
                             "null" if field in sent else "omitted", "read-null")
        yield field, step.lineno, "nullable", True, "create", owner, "api-readback", scenario


def _names(nodes):
    return [n[0] for n in nodes]


def _strings(group):
    return [_literal(v) or v for v, _, _ in group]


def _payload(tokens):
    if len(tokens) != 1 or tokens[0][0] != "[":
        return None
    fields = {}
    for pair in _split(tokens[0][2]):
        key = _literal(pair[0][0])
        if len(pair) < 3 or pair[1][0] != "=>" or not key or key in fields:
            return None
        fields[key] = _literal(pair[2][0]) if len(pair) == 3 else ""
    return fields


def _request(statement, same_subject):
    names = _names(statement)
    if len(names) < 6 or names[1:3] != ["=", "$this"] or not names[0].startswith("$"):
        return
    verbs = {"postJson": "create", "putJson": "update", "patchJson": "update"}
    if names[-3] != "->" or names[-2] not in verbs or names[-1] != "(":
        return
    args = list(_split(statement[-1][2]))
    if len(args) != 2:
        return
    fields = _payload(args[1])
    if fields is None:
        return
    endpoint = args[0]
    route_vars = set()
    if _names(endpoint) == ["route", "("] and endpoint[1][2]:
        path = _literal(endpoint[1][2][0][0]).split(".")
        if len(path) < 2:
            return
        suffix = path.pop()
        if suffix not in (("store", "create") if verbs[names[-2]] == "create" else ("update", "edit")):
            return
        route = list(_split(endpoint[1][2]))
        if len(route) == 2 and _names(route[1]) == ["["]:
            entries = list(_split(route[1][0][2]))
            if len(entries) == 1:
                pair = entries[0]
                if (len(pair) == 5 and pair[1][0] == "=>" and _names(pair[3:]) == ["->", "id"]
                        and same_subject(_literal(pair[0][0]), path[-1])):
                    route_vars.add(pair[2][0])
    elif len(endpoint) == 1 and endpoint[0][0][0] in ("'", '"'):
        path = endpoint[0][0][1:-1].strip("/").split("/")
    else:
        return
    if not path or not _safe(path[-1].replace("-", "_")):
        return
    scope = path[1] if len(path) > 2 and path[0] == "api" and _safe(path[1]) else ""
    return names[0], verbs[names[-2]], path[-1], fields, scope, route_vars


def _loop(nodes):
    if not nodes or len(nodes) != 5 or _names(nodes)[:2] != ["[", "as"] or nodes[3][0] != "=>":
        return
    fields = [_literal(p[0][0]) if len(p) == 1 else "" for p in _split(nodes[0][2])]
    if 0 < len(fields) <= 64 and all(_safe(k) for k in fields):
        return fields, nodes[2][0], nodes[4][0]


def _paths(nodes, response, loop=None):
    pairs = {}
    for stmt in _split(nodes, ";"):
        if _names(stmt) != [response, "->", "assertJsonPath", "("]:
            continue
        args = stmt[-1][2]
        if len(args) != 3 or args[1][0] != ",":
            continue
        path, value = args[0][0], args[-1][0]
        prefix = "errors.{" + loop[1] + "}.meta." if loop else None
        if loop and path.startswith('"' + prefix):
            part, index = path[len(prefix)+1:-1], "*"
        elif not loop and (hit := re.fullmatch(r"errors\.(\d+)\.meta\.(rule|source_field)", _literal(path))):
            index, part = hit.groups()
        else:
            continue
        pairs.setdefault(index, {}).setdefault(part, []).append((value, stmt[2][1]))
    for pair in pairs.values():
        if len(pair.get("source_field", [])) != 1 or len(pair.get("rule", [])) != 1:
            continue
        value, line = pair["rule"][0]
        field, other = pair["source_field"][0]
        if loop and field == loop[2]:
            for key in loop[0]:
                yield key, _literal(value), line, other
        elif not loop:
            yield _literal(field), _literal(value), line, other


def _first_where(statements, response):
    collections, results = set(), {}
    for stmt in statements:
        names = _names(stmt)
        if names[1:2] == ["="]:
            collections.discard(names[0])
            results.pop(names[0], None)
            if names[2:] == ["collect", "("]:
                expr = stmt[3][2]
                if _names(expr) == [response, "->", "json", "("] and _strings(expr[3][2]) == ["errors"]:
                    collections.add(names[0])
            if len(stmt) == 6 and names[2] in collections and names[3:] == ["->", "firstWhere", "("]:
                args = stmt[5][2]
                if len(args) == 3 and _strings(args)[:2] == ["meta.source_field", ","]:
                    results[names[0]] = _literal(args[-1][0]), stmt[-1][1]
        if names == ["expect", "(", "->", "toBe", "("] and len(stmt[4][2]) == 1:
            path = stmt[1][2]
            if (len(path) == 3 and path[0][0] in results and _names(path[1:]) == ["[", "["]
                    and _strings(path[1][2]) == ["meta"] and _strings(path[2][2]) == ["rule"]):
                field, other = results[path[0][0]]
                yield field, _literal(stmt[4][2][0][0]), stmt[0][1], other


def _case(body, start, same_subject):
    statements = list(_split(body, ";"))
    for i, stmt in enumerate(statements[:-1]):
        request = _request(stmt, same_subject)
        if not request:
            continue
        response, action, subject, fields, group, route_vars = request
        status = statements[i+1]
        if _names(status) != [response, "->", "assertStatus", "("]:
            continue
        code = _names(status[-1][2])
        info = (start, stmt[-2][1], status[2][1])
        if code in (["200"], ["Response", "::", "HTTP_OK"]) and i and action == "update":
            seed = statements[i-1]
            if (len(seed) != 9 or seed[0][0] not in route_vars or _names(seed[1:2]) != ["="]
                    or _names(seed[3:]) != ["::", "factory", "(", "->", "create", "("]
                    or not same_subject(seed[2][0], subject)):
                continue
            for key, value in (_payload(seed[-1][2]) or {}).items():
                if _safe(key) and value and fields.get(key) == value:
                    detail = _scenario(*info, status[2][1], "reuse-current", "accepted", group=group)
                    yield key, stmt[-2][1], "unique", True, action, subject, "self-update", detail
            continue
        if code not in (["422"], ["Response", "::", "HTTP_UNPROCESSABLE_ENTITY"]):
            continue
        remaining = []
        assertions = []
        for item in statements[i+2:i+26]:
            if _names(item[:2]) == [response, "="] or _request(item, same_subject):
                break
            if _names(item[:3]) == ["foreach", "(", "{"]:
                loop = _loop(item[1][2])
                if loop:
                    assertions.extend(_paths(item[2][2], response, loop))
                break
            if any(node[0] == "{" for node in item):
                break
            remaining.append(item)
        assertions.extend(_first_where(remaining, response))
        assertions.extend(_paths([n for st in remaining for n in st + [(";", 0, None)]], response))
        for key, rule, line, field_line in assertions:
            if rule not in ("unique", "required") or not _safe(key):
                continue
            if (rule == "required" and key in fields) or (rule == "unique" and not fields.get(key)):
                continue
            stimulus = "omitted" if rule == "required" else "provided"
            detail = _scenario(*info, line, stimulus, "rejected", group=group, field_assertion=field_line)
            yield key, line, rule, True, action, subject, "field-rejection", detail


def _overrides(tree):
    """Local helpers whose last return spreads an unmodified optional parameter."""
    found, seen = set(), set()
    for pos, (name, _, _) in enumerate(tree[:-2]):
        if name != "function" or tree[pos+2][0] != "(":
            continue
        helper = tree[pos+1][0]
        if helper in seen:
            found.discard(helper)
            continue
        seen.add(helper)
        params = list(_split(tree[pos+2][2]))
        if len(params) != 2 or len(params[1]) != 4:
            continue
        var = params[1][1][0]
        if _names(params[1]) != ["array", var, "=", "["] or not var.startswith("$") or params[1][-1][2]:
            continue
        body = next((n for n in tree[pos+3:pos+7] if n[0] in ("{", ";")), None)
        if not body or body[0] != "{":
            continue
        items = body[2]
        if _names(items[-3:]) != ["return", "[", ";"]:
            continue
        entries = list(_split(items[-2][2]))
        if entries and _names(entries[-1]) == ["...", var] and sum(_mentions(items, var)) == 1:
            found.add(helper)
    return found


def _mentions(nodes, var):
    for key, _, nested in nodes:
        if key == var:
            yield 1
        if nested:
            yield from _mentions(nested, var)


def _examples(nodes, helpers):
    if len(nodes) == 2 and nodes[0][0] in helpers and nodes[1][0] == "(":
        args = list(_split(nodes[1][2]))
        if len(args) == 2:
            return _payload(args[1]) or {}
    if len(nodes) == 1 and nodes[0][0] == "[":
        fields = {}
        for pair in _split(nodes[0][2]):
            # A later spread or computed key could replace an earlier literal.
            key = _literal(pair[0][0])
            if not key or len(pair) < 3 or pair[1][0] != "=>":
                fields.clear()
            else:
                fields[key] = _literal(pair[2][0]) if len(pair) == 3 else ""
        return fields
    return {}


def _successes(body, start, helpers):
    """A successful request or response member is an example, never the whole enum."""
    state = {}
    for stmt in _split(body, ";"):
        names = _names(stmt)
        target = names[0] if len(names) >= 3 and names[1] == "=" and names[0].startswith("$") else None
        if target:
            state.pop(target, None)
            stmt, names = stmt[2:], names[2:]
        if names[:2] != ["$this", "->"] or names[2:3] not in (["postJson"], ["putJson"], ["patchJson"]):
            for var in list(state):
                if any(_mentions(stmt, var)):
                    # A single nested write to a different key preserves scalar siblings.
                    if (len(stmt) >= 4 and names[:2] == [var, "["] and "=" in names
                            and set(names[1:names.index("=")]) == {"["} and len(stmt[1][2]) == 1
                            and _literal(stmt[1][2][0][0]) and sum(_mentions(stmt, var)) == 1):
                        state[var].pop(_literal(stmt[1][2][0][0]), None)
                    else:
                        del state[var]
            if target and len(state) < 32:
                state[target] = _examples(stmt, helpers)
            continue
        if names[3:7] != ["(", "->", "assertSuccessful", "("]:
            continue
        args = list(_split(stmt[3][2]))
        if len(args) != 2:
            continue
        url, data = args
        path = _literal(url[0][0]).strip("/").split("/")
        if not path or not _safe(path[-1].replace("-", "_")):
            continue
        nested = (len(url) == 6 and _names(url[1:2]) == ["."] and url[2][0].startswith("$")
                  and url[3][0] == "[" and url[4][0] == "." and _literal(url[5][0]) == "/actions")
        if not nested and len(url) != 1 and not (len(url) == 5 and url[1][0] == "."
                and url[2][0].startswith("$") and _names(url[3:]) == ["->", "id"]):
            continue
        subject = path[-1]
        action = "create" if names[2] == "postJson" else "update"
        fields = state.get(data[0][0], {}) if len(data) == 1 and data[0][0].startswith("$") else _examples(data, helpers)
        request, status = stmt[2][1], stmt[5][1]
        for key, value in fields.items():
            if value and _safe(key) and (not nested or key == "action"):
                detail = _scenario(start, request, status, status, "member", "accepted")
                reason = "action-member" if nested else "input-member"
                yield key, status, "choices", None, action, subject, reason, (value, detail)
        if nested:
            continue
        for i in range(7, len(names)-2, 3):
            if names[i:i+3] != ["->", "assertJsonPath", "("]:
                break
            tokens = _names(stmt[i+2][2])
            if len(tokens) != 3 or tokens[1] != "," or not _literal(tokens[0]).startswith("data."):
                continue
            key, value = _literal(tokens[0])[5:], _literal(tokens[2])
            if _safe(key) and value:
                line = stmt[i+1][1]
                detail = _scenario(start, request, status, line, "response", "readback")
                yield key, line, "choices", None, action, subject, "output-member", (value, detail)


def pest_signals(source, same_subject):
    if "postJson" not in source and "putJson" not in source and "patchJson" not in source:
        return
    if not ("assertStatus" in source or "assertSuccessful" in source) or not re.search(r"\b(?:test|it)\s*\(", source):
        return
    tree = _tree(source)
    helpers = _overrides(tree) if "assertSuccessful" in source else set()
    for i, (word, start, args) in enumerate(tree):
        if not i or word != "(" or tree[i-1][0] not in ("test", "it"):
            continue
        calls = list(_split(args))
        if len(calls) != 2 or calls[1][0][0] != "function":
            continue
        if calls[1][-1][0] == "{":
            if "assertSuccessful" in source:
                yield from _successes(calls[1][-1][2], start, helpers)
            yield from _case(calls[1][-1][2], start, same_subject)
