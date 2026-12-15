"""Locate scoped upstream test assertions. A candidate still needs execution and review."""
import ast
import re

from fixture_plan import _safe
from rule_assertions import api_readbacks, pest_signals
from rule_php import _literal, _split, _tree


def _identifier(expr):
    if isinstance(expr, ast.Attribute):
        return _identifier(expr.value) + "." + expr.attr
    return expr.id if isinstance(expr, ast.Name) else ""


def _token(text):
    return re.sub("[^a-z0-9]", "", text.lower())


def _test_steps(body):
    for node in body:
        if isinstance(node, ast.With):
            yield from _test_steps(node.body)
        else:
            yield node


def _payload(call):
    data = next((k.value for k in call.keywords if k.arg == "data"), None)
    if not data and len(call.args) > 1:
        data = call.args[1]
    if isinstance(data, ast.Dict):
        for key, value in zip(data.keys, data.values):
            if isinstance(key, ast.Constant) and _safe(key.value) and isinstance(value, ast.Constant):
                yield key.value, value.value


def _api_examples(test):
    owners, posted = {}, {}
    for node in _test_steps(test.body):
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
            call = node.value
            helper = _identifier(call.func)
            failed = next((k for k in call.keywords if k.arg == "expected_failure"
                           and isinstance(k.value, ast.Constant) and k.value.value is True), None)
            if failed and helper.startswith("create_") and "short" in test.name:
                for key, value in _payload(call):
                    if isinstance(value, str) and key in test.name:
                        yield (key, failed.lineno, "min_length", None, "create", helper[7:],
                               "short-input", len(value))
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            variable = node.targets[0].id
            owners.pop(variable, None)
            posted.pop(variable, None)
            if not isinstance(node.value, ast.Call):
                continue
            call = node.value
            target = _identifier(call.func)
            path = target.split(".")
            if path[-1] == "post" and call.args:
                url = call.args[0]
                if isinstance(url, ast.Call) and isinstance(url.func, ast.Attribute) and url.func.attr == "format":
                    url = url.func.value
                if isinstance(url, ast.Constant) and type(url.value) is str:
                    entity = url.value.rstrip("/").split("/")[-1]
                    if _safe(entity):
                        posted[variable] = entity, list(_payload(call))
            elif target.startswith("create_"):
                owners[variable] = target[7:]
            elif len(path) == 3 and path[1] == "objects" and path[2] in ("get", "create"):
                owners[variable] = path[0]
            elif len(path) == 3 and path[1].endswith("s") and path[2] == "get":
                owners[variable] = path[0] + path[1][:-1]
        if not isinstance(node, ast.Assert) or not isinstance(node.test, ast.Compare):
            continue
        cmp = node.test
        if len(cmp.ops) != 1 or not isinstance(cmp.left, ast.Attribute):
            continue
        variable, field = _identifier(cmp.left.value), cmp.left.attr
        op, rhs = cmp.ops[0], cmp.comparators[0]
        if (variable in posted and field == "status_code" and isinstance(op, ast.Eq)
                and isinstance(rhs, ast.Constant) and rhs.value == 201):
            entity, fields = posted[variable]
            for key, value in fields:
                if type(value) in (int, str):
                    yield key, node.lineno, "choices", None, "create", entity, "request-example", value
        owner = owners.get(variable)
        if not owner or not _safe(field):
            continue
        if isinstance(op, (ast.Is, ast.Eq)) and isinstance(rhs, ast.Constant) and rhs.value is None:
            yield field, node.lineno, "nullable", True, "both", owner, "null-readback"
        elif isinstance(op, ast.Eq):
            if isinstance(rhs, ast.Constant) and type(rhs.value) in (str, int):
                yield field, node.lineno, "choices", None, "both", owner, "member-example", rhs.value
            elif isinstance(rhs, ast.Name) and rhs.id == field and any(arg.arg == field for arg in test.args.args):
                yield field, node.lineno, "choices", None, "both", owner, "parameter-example"


def _literal_fields(value, bindings):
    if isinstance(value, ast.Name):
        value = bindings.get(value.id)
    if isinstance(value, ast.Call) and _identifier(value.func) == "json.dumps" and len(value.args) == 1:
        value = value.args[0]
    fields = {}
    if isinstance(value, ast.Dict):
        for k, v in zip(value.keys, value.values):
            if not isinstance(k, ast.Constant) or type(k.value) is not str or k.value in fields:
                return {}
            if _safe(k.value):
                fields[k.value] = v
    return fields


def _choice_example(value):
    if isinstance(value, ast.Constant) and type(value.value) in (int, str):
        return value.value
    name = _identifier(value)
    if name.count(".") in (1, 2) and name.split(".")[-1].isupper():
        return tuple(name.split("."))
    return None


def _unit_examples(body, endpoints, fixtures, params=None):
    """Follow a response within one straight-line section of a unittest method."""
    bound, instances, requests, replies, seeds = {}, {}, {}, {}, {}
    instances.update(fixtures)
    creation = False
    dirty = set()
    params = dict(params or {})
    endpoints = endpoints.copy()
    for node in body:
        if isinstance(node, ast.For) and isinstance(node.iter, (ast.Tuple, ast.List)) and not params:
            names = node.target.elts if isinstance(node.target, ast.Tuple) else [node.target]
            rows = [x.elts if isinstance(x, ast.Tuple) else [x] for x in node.iter.elts]
            if (0 < len(rows) <= 64 and all(isinstance(n, ast.Name) for n in names)
                    and all(len(row) == len(names) for row in rows)):
                values = {name.id: [_choice_example(row[i]) for row in rows] for i, name in enumerate(names)}
                yield from _unit_examples(node.body, endpoints, fixtures, values)
        variable = None
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            variable = node.targets[0].id
            dirty.discard(variable)
            params.pop(variable, None)
            bound.pop(variable, None)
            instances.pop(variable, None)
            requests.pop(variable, None)
            replies.pop(variable, None)
            if isinstance(node.value, ast.Dict):
                bound[variable] = node.value
        elif isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Attribute):
            target = node.targets[0]
            dirty.add(_identifier(target.value))
            endpoints.pop(_identifier(target), None)
            continue
        elif not isinstance(node, ast.Expr):
            bound.clear()
            instances.clear()
            requests.clear()
            replies.clear()
            seeds.clear()
            continue
        call = node.value
        if not isinstance(call, ast.Call):
            continue
        name = _identifier(call.func)
        path = name.split(".")
        if path[-1] in ("post", "patch", "put", "delete"):
            creation = path[-1] == "post"
        if path[-1] in ("delete", "update", "save"):
            seeds.clear()
        if name == "setattr" and call.args:
            dirty.add(_identifier(call.args[0]))
        if len(path) == 2 and path[1] == "refresh_from_db" and not call.args and not call.keywords:
            dirty.discard(path[0])
        if len(path) == 3 and path[1] == "objects" and path[2] in ("get", "create"):
            if variable:
                instances[variable] = path[0]
            if path[2] == "create":
                for kw in call.keywords:
                    if _safe(kw.arg) and isinstance(kw.value, ast.Constant) and type(kw.value.value) in (str, int):
                        seeds[path[0], kw.arg] = kw.value.value
        elif variable and path[-1] == "post" and call.args:
            url = call.args[0]
            route = url.value if isinstance(url, ast.Constant) else endpoints.get(_identifier(url))
            if type(route) is str:
                subject = route.rstrip("/").split("/")[-1]
                if not _safe(subject):
                    continue
                data = next((kw.value for kw in call.keywords if kw.arg == "data"),
                            call.args[1] if len(call.args) > 1 else None)
                requests[variable] = subject, _literal_fields(data, bound), seeds.copy()
        elif variable and len(path) == 2 and path[1] == "json" and path[0] in requests:
            replies[variable] = requests[path[0]]
        elif name in ("self.assertEqual", "self.assertIsNone") and call.args:
            left = call.args[0]
            right = call.args[1] if len(call.args) > 1 and name == "self.assertEqual" else None
            if isinstance(left, ast.Subscript) and isinstance(left.slice, ast.Constant) and params:
                key = left.slice.value
                reply = replies.get(_identifier(left.value))
                if not reply or not _safe(key) or not isinstance(right, ast.Name):
                    continue
                entity, sent, _ = reply
                if _identifier(sent.get(key)) == right.id and right.id in params and None not in params[right.id]:
                    yield key, node.lineno, "choices", None, "create", entity, "roundtrip-example", params[right.id]
            if not isinstance(left, ast.Attribute):
                continue
            field, who = left.attr, _identifier(left.value)
            if who in instances and who not in dirty and _safe(field):
                if name == "self.assertIsNone" or isinstance(right, ast.Constant) and right.value is None:
                    yield field, node.lineno, "nullable", True, "both", instances[who], "null-readback"
                elif _choice_example(right) is not None:
                    action = "create" if creation else "both"
                    yield field, node.lineno, "choices", None, action, instances[who], "member-example", _choice_example(right)
            if who not in requests or field != "status_code" or right is None:
                continue
            code = right.value if isinstance(right, ast.Constant) else _identifier(right).split(".")[-1]
            entity, sent, prior = requests[who]
            if code not in (201, "HTTP_201_CREATED", 200, "HTTP_200_OK"):
                requests.pop(who, None)
                replies = {k: v for k, v in replies.items() if v[1] is not sent}
            for key, val in sent.items():
                if code in (201, "HTTP_201_CREATED") and _choice_example(val) is not None:
                    yield key, node.lineno, "choices", None, "create", entity, "request-example", _choice_example(val)
                if code in (400, "HTTP_400_BAD_REQUEST") and isinstance(val, ast.Constant):
                    for (owner, attr), literal in prior.items():
                        if (attr == key and type(literal) is type(val.value) and literal == val.value
                                and same_subject(owner, entity)):
                            yield key, node.lineno, "unique", True, "create", entity, "duplicate-request"
        elif path[0] in bound:
            bound.pop(path[0], None)


def _clean_examples(body):
    for node in body:
        if isinstance(node, ast.For):
            yield from _clean_examples(node.body)
        if isinstance(node, ast.With) and all(isinstance(i.context_expr, ast.Call) and
                                             _identifier(i.context_expr.func) == "self.subTest" for i in node.items):
            yield from _clean_examples(node.body)
        if not (isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
                and isinstance(node.value.func, ast.Attribute) and node.value.func.attr == "full_clean"
                and isinstance(node.value.func.value, ast.Call)):
            continue
        owner = node.value.func.value
        if any(kw.arg in ("exclude", None) for kw in node.value.keywords):
            continue
        for kw in owner.keywords:
            if _safe(kw.arg) and _choice_example(kw.value) is not None:
                yield kw.arg, node.lineno, "choices", None, "both", _identifier(owner.func), "member-example", _choice_example(kw.value)


def python_signals(source):
    unittest = "self.assertEqual" in source or "self.assertIsNone" in source or ".full_clean(" in source
    if not unittest and ".data[" not in source and not re.search(r"\bpytest\.raises\b|\bassert\s+[\w.]+\s+(?:==|is)\s|expected_failure\s*=", source):
        return
    tree = ast.parse(source)
    if unittest:
        for cls in tree.body:
            if not isinstance(cls, ast.ClassDef):
                continue
            endpoints = {"self." + stmt.targets[0].id: stmt.value.value for stmt in cls.body
                         if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1
                         and isinstance(stmt.targets[0], ast.Name) and isinstance(stmt.value, ast.Constant)}
            fixtures = {}
            for method in cls.body:
                if isinstance(method, ast.FunctionDef) and method.name in ("setUp", "setUpTestData"):
                    for step in method.body:
                        if not (isinstance(step, ast.Assign) and len(step.targets) == 1
                                and isinstance(step.targets[0], ast.Attribute) and isinstance(step.value, ast.Call)):
                            continue
                        target = step.targets[0]
                        factory = _identifier(step.value.func).split(".")
                        if _identifier(target.value) in ("self", "cls") and factory[1:] == ["objects", "create"]:
                            fixtures["self." + target.attr] = factory[0]
            for method in cls.body:
                if isinstance(method, (ast.FunctionDef, ast.AsyncFunctionDef)) and method.name.startswith("test"):
                    yield from _unit_examples(method.body, endpoints, fixtures)
                    if ".full_clean(" in source:
                        yield from _clean_examples(method.body)
        if not any(marker in source for marker in ("pytest.raises", "assert ", "expected_failure")):
            return
    functions = (test for node in tree.body
                 for test in (node.body if isinstance(node, ast.ClassDef) else [node]))
    for test in functions:
        if not isinstance(test, (ast.FunctionDef, ast.AsyncFunctionDef)) or not test.name.startswith("test"):
            continue
        if ".data[" in source:
            yield from api_readbacks(test)
        yield from _api_examples(test)
        assignments, seeds = {}, set()
        for node in test.body:
            if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
                call = node.value
                owner = _identifier(call.func).split(".")[0].removesuffix("Factory")
                seeds.update((owner, k.arg) for k in call.keywords if k.arg)
            if (isinstance(node, ast.Assign) and len(node.targets) == 1 and
                    isinstance(node.targets[0], ast.Name) and isinstance(node.value, ast.Call)):
                call = node.value
                assignments[node.targets[0].id] = (_identifier(call.func), {
                    kw.arg for kw in call.keywords if isinstance(kw.value, ast.Constant)
                    and kw.value.value == "" and kw.arg})
            if not (isinstance(node, ast.With) and len(node.items) == 1 and len(node.body) == 1):
                continue
            block = node.items[0]
            expression = block.context_expr
            if not (isinstance(expression, ast.Call) and _identifier(expression.func) == "pytest.raises"
                    and len(expression.args) == 1 and isinstance(node.body[0], ast.Expr)
                    and isinstance(node.body[0].value, ast.Call)):
                continue
            error = _identifier(expression.args[0]).split(".")[-1]
            body = node.body[0].value
            name = _identifier(body.func)
            if (error == "IntegrityError" and name.endswith(".objects.create") and
                    re.search("unique|duplicate", test.name, re.I)):
                owner = name.split(".")[0]
                for kw in body.keywords:
                    if (_safe(kw.arg) and (owner, kw.arg) in seeds
                            and kw.arg in test.name and _token(owner) in _token(test.name)):
                        yield kw.arg, expression.lineno, "unique", True, "both", owner, "duplicate-insert"
            if error != "ValidationError" or not name.endswith(".full_clean") or not block.optional_vars:
                continue
            owner, fields = assignments.get(name.split(".")[0], ("", set()))
            message = _identifier(block.optional_vars) + ".value.message_dict"
            for check in test.body:
                if not isinstance(check, ast.Assert) or check.lineno <= node.end_lineno:
                    continue
                cmp = check.test
                if not (isinstance(cmp, ast.Compare) and len(cmp.ops) == 1 and isinstance(cmp.ops[0], ast.Eq)
                        and _identifier(cmp.left) == message and isinstance(cmp.comparators[0], ast.Dict)):
                    continue
                for key in cmp.comparators[0].keys:
                    if isinstance(key, ast.Constant) and _safe(key.value) and key.value in fields:
                        yield key.value, check.lineno, "required", True, "both", owner, "blank-field-error"


def _request(tokens):
    if len(tokens) < 5 or tokens[1][0] != "=" or not tokens[0][0].startswith("$"):
        return None
    verbs = {"postJson": "create", "patchJson": "update", "putJson": "update"}
    if tokens[-2][0] not in verbs or tokens[-1][0] != "(":
        return None
    args = list(_split(tokens[-1][2]))
    if len(args) != 2 or len(args[0]) != 1 or len(args[1]) != 1 or args[1][0][0] != "[":
        return None
    endpoint = _literal(args[0][0][0]).rstrip("/").split("/")[-1]
    if not _safe(endpoint):
        return None
    fields = set()
    for pair in _split(args[1][0][2]):
        if len(pair) < 3 or pair[1][0] != "=>" or not _safe(_literal(pair[0][0])):
            return None
        fields.add(_literal(pair[0][0]))
    # Match exact caller, response variable, verb and literal route inside the test.
    def shape(items):
        return tuple((word, shape(group) if group else ()) for word, _, group in items)
    identity = shape(tokens[:-1]), args[0][0][0]
    return identity, verbs[tokens[-2][0]], endpoint, fields, tokens[0][0]


def _assertion(tokens, variable):
    if len(tokens) != 4 or tokens[1][0] not in ("->", "::") or tokens[3][0] != "(":
        return None
    if tokens[0][0] == variable and tokens[2][0] == "assertStatus" and [v[0] for v in tokens[3][2]] == ["422"]:
        return "assertUnprocessable", tokens[2][1]
    if [v[0] for v in tokens[3][2]] != [variable]:
        return None
    return tokens[2][0], tokens[2][1]


def _readback(statement, title):
    for pos, (name, line, _) in enumerate(statement[:-1]):
        args = statement[pos+1]
        if args[0] != "(":
            continue
        if name in ("assertSame", "assertEquals"):
            values = list(_split(args[2]))
            if len(values) != 2 or len(values[0]) != 1 or len(values[1]) != 3:
                continue
            sample, reference = _literal(values[0][0][0]), values[1]
            if (sample and reference[0][0].startswith("$") and reference[1][0] == "->"
                    and _safe(reference[2][0])):
                yield reference[2][0], line, "choices", None, title, "", "member-example", sample
        if name == "assertSessionHasErrors":
            calls = [i for i in range(pos) if statement[i][0] in ("post", "patch", "put")
                     and statement[i+1][0] == "("]
            if len(calls) != 1 or len(args[2]) != 1 or args[2][0][0] != "[":
                continue
            request = list(_split(statement[calls[0]+1][2]))
            if len(request) != 2 or len(request[1]) != 1 or request[1][0][0] != "[":
                continue
            pairs = list(_split(request[1][0][2]))
            if not all(len(p) > 2 and p[1][0] == "=>" and _literal(p[0][0]) for p in pairs):
                continue
            supplied = {_literal(p[0][0]): p[2:] for p in pairs}
            if len(supplied) != len(pairs):
                continue
            action = "create" if statement[calls[0]][0] == "post" else "update"
            for entry in _split(args[2][0][2]):
                field = _literal(entry[0][0]) if len(entry) == 1 else ""
                if _safe(field) and field not in supplied:
                    yield field, entry[0][1], "required", True, action, "", "omitted-input"
                elif _safe(field) and len(supplied[field]) == 1:
                    literal = supplied[field][0][0]
                    if re.fullmatch(r"0|[1-9][0-9]{0,14}", literal):
                        for bound in ("min", "max"):
                            yield field, entry[0][1], bound, None, action, "", "rejected-number", int(literal)


def php_signals(source):
    yield from pest_signals(source, same_subject)
    if not re.search(r"assertUnprocessable|assertStatus\s*\(\s*422|assertSessionHasErrors|"
                     r"""assert(?:Same|Equals)\s*\(\s*['"][^'"\n]{1,96}['"]\s*,\s*\$\w+->\w+\s*\)""", source):
        return
    for group in _tree(source):
        if group[0] != "{":
            continue
        items = group[2]
        for i, item in enumerate(items):
            if item[0] != "function" or i+3 >= len(items) or not items[i+1][0].startswith(("test", "it_")):
                continue
            title = items[i+1][0]
            body = next((k for k in items[i+3:i+12] if k[0] in ("{", ";")), None)
            if not body or body[0] != "{":
                continue
            statements = list(_split(body[2], ";"))
            for statement in statements:
                yield from _readback(statement, title.lower())
            pairs = []
            for request, assertion in zip(statements, statements[1:]):
                parsed = _request(request)
                if parsed:
                    result = _assertion(assertion, parsed[-1])
                    if result:
                        pairs.append((*parsed[:-1], *result))
            for who, verb, endpoint, fields, outcome, line in pairs:
                if outcome != "assertUnprocessable":
                    continue
                implied = re.search(r"(?:Missing|Without)([A-Z]\w*)$", title)
                snake = re.search(r"_(?:missing|without)_(\w+?)_returns_422$", title)
                if implied or snake:
                    field = snake[1] if snake else re.sub(r"(?<!^)(?=[A-Z])", "_", implied[1]).lower()
                    if _safe(field) and field not in fields:
                        yield field, line, "required", True, verb, endpoint, "omitted-input"
                for other, action, route, keys, status, _ in pairs:
                    if (other == who and action == verb and route == endpoint and fields < keys
                            and len(keys - fields) == 1 and status in ("assertCreated", "assertOk", "assertNoContent")):
                        yield next(iter(keys - fields)), line, "required", True, verb, endpoint, "paired-input"


def same_subject(owner, target):
    name = _token(re.sub("Create|Store|Edit|Update|Patch|Add(?=[A-Z])|Request|Model|Form", "", owner))
    plural = name[:-1] + "ies" if name.endswith("y") else name + "s"
    if name.endswith(("s", "x", "z", "ch", "sh")):
        plural = name + "es"
    return bool(name) and _token(target) in (name, plural, name + "s")
