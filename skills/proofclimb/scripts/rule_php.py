"""Conservative extraction from literal request rules and PHP validator objects."""
import re
from fixture_plan import _safe

_TOKEN = re.compile(r"""(?s)\s+|//[^\n]*|/\*.*?\*/|\#[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\$?\w+|=>|->|::|\.\.\.|.""")
_OPEN = {"(": ")", "[": "]", "{": "}"}


def _tree(source):
    stack, target, line = [], [], 1
    for match in _TOKEN.finditer(source):
        raw = match[0]
        start, line = line, line + raw.count("\n")
        if raw.isspace() or raw.startswith(("//", "/*", "#")):
            continue
        if raw in _OPEN:
            group = []
            target.append((raw, start, group))
            stack.append((target, _OPEN[raw]))
            if len(stack) > 100:
                raise ValueError()
            target = group
        elif raw in (")", "]", "}"):
            target, end = stack.pop()
            if end != raw:
                raise ValueError()
        else:
            target.append((raw, start, None))
    if stack:
        raise ValueError()
    return target


def _split(nodes, separator=","):
    start = 0
    for idx, node in enumerate(nodes):
        if node[0] == separator:
            if start < idx:
                yield nodes[start:idx]
            start = idx + 1
    if start < len(nodes):
        yield nodes[start:]


def _literal(raw):
    if raw[0] in ("'", '"') and len(raw) <= 1026 and "$" not in raw and "\\" not in raw:
        return raw[1:-1]
    return ""


class _Methods(dict):
    def resolve(self, name):
        return self.imports.get(name, (self.namespace + "\\" + name).lstrip("\\"))


class _SimpleValidatorMethods(_Methods):
    """Only mark classes with both verified, unaliased framework imports."""


def _simple_imports(nodes):
    names = [n[0] for n in nodes]
    if names.count("namespace") > 1:
        return False
    found = set()
    for i, name in enumerate(names):
        if name == "use" and names[i+1:i+3] == ["SimpleValidator", "\\"] and names[i+4:i+5] == [";"]:
            found.add(names[i+3])
    return {"Validator", "Validators"} <= found


def parse(source):
    nodes = _tree(source)
    simple = "SimpleValidator" in source and _simple_imports(nodes)
    result, namespace, imports = {}, "", {}
    for statement in _split(nodes, ";"):
        names = [v[0] for v in statement]
        if "namespace" in names and "{" not in names:
            namespace = "".join(names[names.index("namespace")+1:]).lstrip("\\")
        elif names[0] == "use" and "{" not in names:
            path = names[1:names.index("as")] if "as" in names else names[1:]
            if path:
                imports[names[-1]] = "".join(path).lstrip("\\")
    for i, t in enumerate(nodes):
        if t[0] not in ("class", "trait", "enum") or not i+1 < len(nodes) or i and nodes[i-1][0] == "::":
            continue
        name = nodes[i+1][0]
        tail = nodes[i+2:i+24]
        body = next((x[2] for x in tail if x[0] == "{"), None)
        if body is None:
            continue
        parent = tail[1][0] if len(tail)>1 and tail[0][0] == "extends" else ""
        methods = _SimpleValidatorMethods() if simple else _Methods()
        methods.kind, methods.namespace, methods.imports = t[0], namespace, imports
        methods.identity = (namespace + "\\" + name).lstrip("\\")
        methods.cases, methods.traits, methods.constants = {}, [], {}
        for j, n in enumerate(body):
            if n[0] == "use" and j+2 < len(body) and body[j+2][0] == ";":
                methods.traits.append(body[j+1][0])
            if n[0] == "const" and j+4 < len(body) and body[j+2][0] == "=" and body[j+4][0] == ";":
                methods.constants[body[j+1][0]] = body[j+3]
            if n[0] == "case" and j+2 < len(body) and body[j+2][0] in (";", "="):
                methods.cases[body[j+1][0]] = n[1]
            if n[0] != "function" or j+2 >= len(body) or body[j+2][0] != "(":
                continue
            block = next((k for k in body[j+3:j+20] if k[0] in ("{", ";")), None)
            if block and block[2]:
                methods[body[j+1][0]] = (body[j+2][2], block[2])
        result[name] = parent, methods
    return result


def _flatten(items, resolve, enum=None, limit=None):
    for arg in _split(items):
        if not arg:
            continue
        if arg[0][0] == "...":
            arg = arg[1:]
        if not arg:
            continue
        if limit and len(arg) == 5 and arg[1][0] == "." and arg[3][0] == "::" and _literal(arg[0][0]) in ("min:", "max:"):
            value = limit(arg[2][0], arg[4][0])
            if value is not None:
                yield _literal(arg[0][0]) + value, arg[0][1], None
        elif [x[0] for x in arg] == ["Rule", "::", "unique", "(", "->", "ignore", "("]:
            params = list(_split(arg[3][2]))
            if (len(params) == 2 and all(len(p) == 1 and _safe(_literal(p[0][0])) for p in params)
                    and [x[0] for x in arg[6][2]] == ["$this", "->", "id"]):
                yield "unique:" + ",".join(_literal(p[0][0]) for p in params), arg[0][1], None
        elif len(arg) == 1 and _literal(arg[0][0]):
            text = _literal(arg[0][0])
            if "regex:" not in text:
                for rule in text.split("|"):
                    yield rule, arg[0][1], None
        elif len(arg) == 1 and arg[0][0] == "[":
            yield from _flatten(arg[0][2], resolve, enum, limit)
        elif len(arg) == 2 and arg[0][0] in ("array_merge", "array") and arg[1][0] == "(":
            yield from _flatten(arg[1][2], resolve, enum, limit)
        elif len(arg) == 4 and arg[0][0] in ("$this", "self", "parent") and arg[3][0] == "(" and resolve:
            yield from resolve(arg[2][0], arg[3][2])
        elif len(arg) == 4 and [n[0] for n in arg[:3]] == ["Rule", "::", "in"] and arg[3][0] == "(":
            values = arg[3][2]
            if len(values) == 1 and values[0][0] == "[":
                pieces = list(_split(values[0][2]))
                if pieces and all(len(p) == 1 and _literal(p[0][0]) for p in pieces):
                    yield "in:" + ",".join(_literal(p[0][0]) for p in pieces), arg[0][1], None
                elif pieces and enum:
                    options = [enum(piece) for piece in pieces]
                    if all(options):
                        yield "in:" + ",".join(options), arg[0][1], None


def _helper(parameters, block, supplied):
    # Only a literal return or a single boolean branch appending one rule per arm.
    text = [n[0] for n in block]
    if text == ["return", "[", ";"]:
        return list(_flatten(block[1][2], None))
    if (len(text) != 12 or text[1:9] != ["=", "[", ";", "if", "(", "{", "else", "{"] or
            text[9:] != ["return", text[0], ";"]):
        return []
    guard = block[5][2]
    if len(guard) != 1 or len(parameters) < 3 or parameters[-3][0] != guard[0][0] or parameters[-2][0] != "=":
        return []
    value = supplied[0][0] if len(supplied) == 1 else parameters[-1][0] if not supplied else ""
    if value not in ("true", "false"):
        return []
    arm = block[6 if value == "true" else 8][2]
    if len(arm) != 5 or [x[0] for x in arm[:3]] != [text[0], "[", "="] or arm[1][2] or arm[4][0] != ";":
        return []
    return list(_flatten(block[2][2], None)) + list(_flatten([arm[3]], None))


def _object_constraints(name, args):
    # Optional validators generally skip missing input. Only Required demands presence.
    flags = {"Required": "required", "NotEmpty": "not_empty_if_present", "Integer": "integer",
             "Numeric": "numeric", "Alpha": "alpha", "AlphaNumeric": "alphanumeric"}
    if name in flags and len(args) == 2:
        return [(flags[name], True)]
    if name == "Unique" and len(args) in (4, 5):
        return [("unique", True)]
    bounds = {"MaxLength": ("max_length",), "MinLength": ("min_length",),
              "Range": ("min", "max"), "Length": ("min_length", "max_length"),
              "GreaterThan": ("greater_than",), "GreaterThanOrEqual": ("min",)}
    kinds = bounds.get(name)
    if not kinds or len(args) != len(kinds) + 2:
        return []
    result = []
    for kind, tokens in zip(kinds, args[2:]):
        # Accept only decimal literals. Expressions, octal values and constants need review.
        if len(tokens) != 1 and not (len(tokens) == 2 and tokens[0][0] == "-"):
            return []
        if not re.fullmatch(r"0|[1-9][0-9]{0,17}", tokens[-1][0]):
            return []
        result.append((kind, int(tokens[-1][0]) * (-1 if len(tokens) == 2 else 1)))
    return result


def _validator_arrays(methods, body, pos, expr):
    # Only follow an adjacent literal assignment, or a local no-argument helper
    # with a single literal return. No calls are executed during analysis.
    if [n[0] for n in expr] == ["array_merge", "("]:
        parts = list(_split(expr[1][2]))
    else:
        parts = [expr]
    for part in parts:
        names = [n[0] for n in part]
        if names == ["["]:
            yield part[0][2]
        elif (len(part) == 1 and names[0].startswith("$") and pos >= 4 and
              [t[0] for t in body[pos-4:pos]] == [names[0], "=", "[", ";"] and
              (pos == 4 or body[pos-5][0] in (";", "{"))):
            yield body[pos-2][2]
        elif (len(part) == 4 and names[:2] == ["$this", "->"] and names[3] == "("
              and not part[3][2] and names[2] in methods):
            params, helper = methods[names[2]]
            if params or [t[0] for t in helper] != ["return", "[", ";"]:
                raise ValueError()
            yield helper[1][2]
        else:
            raise ValueError()


def _object_rules(file, owner, methods, gap):
    operations = {"validateCreate": "create", "validateCreation": "create",
                  "validateUpdate": "update", "validateModification": "update"}
    for method, operation in operations.items():
        if method not in methods:
            continue
        params, body = methods[method]
        names = [n[0] for n in body]
        calls = [i for i, word in enumerate(names) if word.startswith("$") and
                 names[i+1:i+6] == ["=", "new", "Validator", "(", ";"]]
        if len(calls) != 1:
            continue
        pos = calls[0]
        args = list(_split(body[pos+4][2]))
        variable = names[pos]
        tail = body[pos+6:]
        labels = names[pos+6:]
        if labels[:2] == ["return", "["]:
            expr = next(_split(tail[1][2]), [])
        elif labels[:1] == ["return"]:
            expr = tail[1:-1]
        elif (labels[1:2] == ["="] and labels[0].startswith("$") and
              (labels[-3:] == ["return", labels[0], ";"] or
               (labels[-3:] == ["return", "[", ";"] and
                [n[0] for n in next(_split(tail[-2][2]), [])] == [labels[0]]))):
            expr = next(_split(tail[2:], ";"), [])
        else:
            expr = []
        if (len(args) != 2 or len(args[0]) != 1 or not args[0][0][0].startswith("$")
                or args[0][0][0] not in [n[0] for n in params] or "return" in names[:pos]
                or pos and names[pos-1] not in (";", "{")
                or [n[0] for n in expr] != [variable, "->", "execute", "("] or expr[3][2]):
            gap(file, body[pos][1], "dynamic-validator")
            continue
        try:
            arrays = list(_validator_arrays(methods, body, pos, args[1]))
        except ValueError:
            gap(file, body[pos][1], "dynamic-validator-array")
            continue
        for items in arrays:
            for item in _split(items):
                line = item[0][1]
                if len(item) != 5 or [n[0] for n in item[:3]] != ["new", "Validators", "\\"] or item[4][0] != "(":
                    gap(file, line, "custom-validator")
                    continue
                args = list(_split(item[4][2]))
                field = _literal(args[0][0][0]) if args and len(args[0]) == 1 else ""
                if not _safe(field):
                    continue
                rules = _object_constraints(item[3][0], args)
                if not rules:
                    gap(file, line, "dynamic-or-unsupported-validator")
                for kind, value in rules:
                    yield dict(owner=owner, field=field, line=line, action=operation, layer="validator",
                               rule=kind, value=value, references=[(file, body[pos][1])])


def _definition(index, file, methods, local, kind):
    identity = methods.resolve(local)
    matches = [(f, item) for f, data in index.items() for _, item in data.values()
               if item.kind == kind and item.identity == identity]
    if len(matches) > 1:
        matches = [(f, item) for f, item in matches if f.split("/")[0] == file.split("/")[0]]
    if len(matches) != 1:
        raise ValueError()
    return matches[0]


def _request_map(index, file, methods):
    """Resolve a bounded subset of PHP maps with last-key-wins and explicit removals."""
    budget = [96]

    def resolve(expr, src, scope, path, chain):
        budget[0] -= 1
        if budget[0] < 0 or len(path) > 8 or not expr:
            raise ValueError()
        names = [x[0] for x in expr]
        if names == ["["]:
            result = {}
            for pair in _split(expr[0][2]):
                if len(pair) < 3 or pair[1][0] != "=>" or not _literal(pair[0][0]):
                    raise ValueError()
                result[_literal(pair[0][0])] = src, pair, chain
            return result
        if names == ["array_merge", "("]:
            result = {}
            for part in _split(expr[1][2]):
                result.update(resolve(part, src, scope, path, chain))
            return result
        if (len(names) != 4 or names[3] != "(" or expr[3][2]
                or names[:2] not in (["$this", "->"], ["parent", "::"], ["self", "::"])):
            raise ValueError()
        name = names[2]
        if names[0] == "parent":
            found = [parent for parent, obj in index[src].values() if obj is scope]
            if not found or not found[0]:
                raise ValueError()
            target, cls = _definition(index, src, scope, found[0], "class")
        elif name in methods:
            target, cls = file, methods
        elif name in scope:
            target, cls = src, scope
        else:
            candidates = [_definition(index, file, methods, trait, "trait") for trait in methods.traits]
            options = [(f, obj) for f, obj in candidates if name in obj]
            if len(options) != 1:
                raise ValueError()
            target, cls = options[0]
        if name not in cls or cls[name][0] or (target, name) in path:
            raise ValueError()
        return method(target, cls, name, path + [(target, name)], chain + [(src, expr[0][1])])

    def method(src, scope, name, path, chain):
        body = scope[name][1]
        # A preparatory branch may resolve the current entity. Never flatten
        # alternate returns, rule mutations or conditional return statements.
        offset = next((i for i, n in enumerate(body) if n[0] == "return"), None)
        if (offset and body[offset-1][0] == "{" and offset+1 < len(body) and body[offset+1][0] == "["
                and not any(_contains(n[2], "return") for n in body[:offset] if n[2])):
            body = body[offset:]
        statements = list(_split(body, ";"))
        if not statements or statements[-1][0][0] != "return":
            raise ValueError()
        value = statements[-1][1:]
        prefix = statements[:-1]
        if len(value) == 1 and value[0][0].startswith("$") and prefix:
            var = value[0][0]
            if [x[0] for x in prefix[0][:2]] != [var, "="]:
                raise ValueError()
            result = resolve(prefix[0][2:], src, scope, path, chain)
            for change in prefix[1:]:
                if [n[0] for n in change] != ["unset", "("]:
                    raise ValueError()
                for part in _split(change[1][2]):
                    if [n[0] for n in part] != [var, "["] or len(part[1][2]) != 1:
                        raise ValueError()
                    field = _literal(part[1][2][0][0])
                    if not field:
                        raise ValueError()
                    result.pop(field, None)
            return result
        if any(len(p) < 3 or not p[0][0].startswith("$") or p[1][0] != "=" for p in prefix):
            raise ValueError()
        return resolve(value, src, scope, path, chain)

    return method(file, methods, "rules", [(file, "rules")], [])


def _contains(tokens, token):
    return any(t == token or group and _contains(group, token) for t, _, group in tokens)


def _string_inputs(methods):
    """Corroborate the unit of untyped bounds, without assuming input reachability."""
    if "getAll" not in methods:
        return {}
    result = {}

    def visit(tokens):
        for token, line, group in tokens:
            if not group:
                continue
            if token in ("[", "{"):
                visit(group)
            if token != "[":
                continue
            for pair in _split(group):
                if len(pair) < 3 or pair[1][0] != "=>":
                    continue
                key = _literal(pair[0][0])
                names = [x[0] for x in pair[2:]]
                args = pair[-1][2]
                if not key or not args or _literal(args[0][0]) != key:
                    continue
                if ((names == ["$this", "->", "convertString", "("] and len(args) == 1)
                        or (names == ["["] and len(args) == 3 and args[1][0] == ","
                            and _literal(args[2][0]) == "convertString")):
                    result[key] = pair[0][1]
    visit(methods["getAll"][1])
    return result


def _format_update(expr):
    """Read only a literal format with a single current-record id exception."""
    if [t[0] for t in expr] != ["sprintf", "("]:
        return []
    args = list(_split(expr[1][2]))
    if len(args) != 2 or len(args[0]) != 1 or len(args[1]) != 3:
        return []
    if not args[1][0][0].startswith("$") or [v[0] for v in args[1][1:]] != ["->", "id"]:
        return []
    pattern = _literal(args[0][0][0])
    if pattern.count("%") != 1 or not pattern.endswith(",%d"):
        return []
    parts = pattern[:-3].split("|")
    if not re.fullmatch(r"unique:\w+,\w+", parts[-1]):
        return []
    return [(rule, expr[0][1], None) for rule in parts]


def _conditional(tokens):
    for token, _, group in tokens:
        if token in ("?", "when", "requiredIf") or _literal(token).startswith(("required_if:", "required_unless:")):
            return True
        if group and _conditional(group):
            return True
    return False


def _callers(index, file, methods):
    """Locate typed request parameters. A reference alone does not prove routing."""
    result = []
    for source, classes in index.items():
        if source == file:
            continue
        for _, scope in classes.values():
            for args, _ in scope.values():
                for arg in _split(args):
                    if (len(arg) == 2 and arg[1][0].startswith("$")
                            and scope.resolve(arg[0][0]) == methods.identity):
                        try:
                            _, resolved = _definition(index, source, scope, arg[0][0], "class")
                        except ValueError:
                            continue
                        if resolved is methods:
                            result.append((source, arg[0][1]))
                            if len(result) == 12:
                                return result
    return result


def _branches(body):
    """Enumerate small rule-array programs and keep each possible return separately."""
    start = next((i for i in range(len(body)-3)
                  if body[i][0].startswith("$") and [t[0] for t in body[i+1:i+4]] == ["=", "[", ";"]), None)
    if start is None or start and body[start-1][0] != ";":
        raise ValueError()
    if any(v[0] in ("if", "return", "switch", "for", "while", "{") for v in body[:start]):
        raise ValueError()
    var = body[start][0]
    budget = [128]

    def pairs(expr):
        result = {}
        for node in _split(expr):
            if len(node) < 3 or node[1][0] != "=>" or not _literal(node[0][0]):
                raise ValueError()
            result[_literal(node[0][0])] = node
        return result

    def visit(program, mapping, scope):
        while program:
            budget[0] -= 1
            if budget[0] < 0:
                raise ValueError()
            names = [n[0] for n in program[:5]]
            if names[:3] == ["return", var, ";"]:
                yield scope, mapping
                return
            if names[:3] == ["if", "(", "{"]:
                guard = [t[0] for t in program[1][2]]
                id_check = guard in (["$this", "->", "id"], ["$id", "=", "$this", "->", "id"])
                yes, no = program[2][2], []
                rest = program[3:]
                if names[3:5] == ["else", "{"]:
                    no = program[4][2]
                    rest = program[5:]
                for test, arm in (("update", yes), ("create", no)):
                    if id_check and scope and scope != test:
                        continue
                    yield from visit(arm + rest, mapping.copy(), test if id_check else scope)
                return
            end = next((i for i, n in enumerate(program) if n[0] == ";"), None)
            if end is None:
                raise ValueError()
            op, program = program[:end], program[end+1:]
            labels = [x[0] for x in op]
            if labels == [var, "=", "array_merge", "("]:
                args = list(_split(op[3][2]))
                if (len(args) != 2 or [x[0] for x in args[0]] != [var]
                        or [x[0] for x in args[1]] != ["["]):
                    raise ValueError()
                mapping.update(pairs(args[1][0][2]))
            elif labels[:3] == [var, "[", "="] and len(labels) > 3:
                key = op[1][2]
                if len(key) == 1 and _literal(key[0][0]):
                    mapping[_literal(key[0][0])] = [key[0], op[2]] + op[3:]
                elif not (len(key) == 3 and key[0][0].startswith("$") and key[1][0] == "."
                          and _literal(key[2][0]).startswith(".")):
                    raise ValueError()
                # Locale-prefixed keys cannot stand in for the direct field.
            else:
                raise ValueError()
        raise ValueError()

    return list(visit(body[start+4:], pairs(body[start+2][2]), None))


def _shared_rules(body, operation, gap):
    paths = _branches(body)
    result = {}
    for i, (scope, mapping) in enumerate(paths):
        for field, pair in mapping.items():
            values = list(_flatten(pair[2:], None))
            for text, _, _ in values:
                result.setdefault((field, text), set()).add(i)
    scopes = {name: {i for i, (s, _) in enumerate(paths) if s == name} for name in ("create", "update")}
    for field in sorted(set().union(*(set(m) for _, m in paths))):
        pairs = [m[field] for _, m in paths if field in m]
        present = {i for i, (_, m) in enumerate(paths) if field in m}
        if len(present) == len(paths):
            scope = operation
        elif operation == "both" and present in scopes.values() and all(s for s, _ in paths):
            scope = next(k for k in scopes if scopes[k] == present)
        else:
            continue
        if all(p == pairs[0] for p in pairs):
            yield field, pairs[0], scope, []
            continue
        common = [text for (name, text), hits in result.items() if name == field and hits == present]
        if not common:
            continue
        if any(any(t == "sometimes" for t, _, _ in _flatten(p[2:], None)) for p in pairs) and "required" in common:
            common.remove("required")
        gap(pairs[0][0][1])
        yield field, pairs[0][:2] + [("'" + "|".join(common) + "'", pairs[0][0][1], None)], scope, [
            p[0][1] for p in pairs[1:]]


def php_rules(index, file, action, gap):
    for owner, (parent, methods) in index[file].items():
        if methods.kind != "class":
            continue
        if isinstance(methods, _SimpleValidatorMethods):
            yield from _object_rules(file, owner, methods, gap)
        if "rules" not in methods:
            continue
        _, body = methods["rules"]
        try:
            mapping = _request_map(index, file, methods)
            items = [(key, src, pair, chain, action(owner), []) for key, (src, pair, chain) in mapping.items()]
        except ValueError:
            gap(file, body[0][1], "dynamic-request")
            try:
                items = [(field, file, pair, [], scope, refs)
                         for field, pair, scope, refs in _shared_rules(
                             body, action(owner), lambda line: gap(file, line, "check-branch-scope"))]
            except ValueError:
                continue

        usage = _callers(index, file, methods)
        string_fields = _string_inputs(methods)

        def resolve(name, supplied):
            candidates = [(file, methods[name])] if name in methods else [
                (f, data[parent][1][name]) for f, data in index.items()
                if parent in data and name in data[parent][1] and f.split("/")[0] == file.split("/")[0]]
            if len(candidates) == 1:
                src, method = candidates[0]
                values = _helper(*method, supplied)
                if values:
                    for value, line, _ in values:
                        yield value, line, src
                    return
            gap(file, body[0][1], "dynamic-helper")

        for field, definition, pair, chain, operation, refs in items:
            contact = field in ("phone", "address", "email", "mobile")
            flag = re.fullmatch(r"(?:default|use|has|is)_(?:email|phone|address|mobile)", field)
            if not (contact or flag or
                    all(k == "*" or _safe(k) for k in field.split(".")) and len(field) <= 128):
                continue
            evidence = set(chain[1:]) | {(file, n) for n in refs}
            if chain:
                evidence.add((definition, pair[0][1]))

            def enum(tokens):
                if len(tokens) != 5 or [x[0] for x in tokens[1::2]] != ["::", "->"] or tokens[4][0] != "name":
                    return None
                try:
                    origin, member = _definition(index, file, methods, tokens[0][0], "enum")
                    case = tokens[2][0]
                    if case in member.cases:
                        evidence.add((origin, member.cases[case]))
                        return case
                except ValueError:
                    pass
                return None

            def limit(owner_name, constant):
                try:
                    src, cls = _definition(index, file, methods, owner_name, "class")
                    raw, n, _ = cls.constants[constant]
                    if re.fullmatch(r"[0-9]{1,12}", raw):
                        evidence.add((src, n))
                        return raw
                except (ValueError, KeyError):
                    pass
                return None

            pieces = list(_flatten(pair[2:], resolve, enum, limit))
            if not pieces and action(owner) == "update":
                pieces = _format_update(pair[2:])
                if pieces:
                    gap(definition, pair[0][1], "check-unique-exception")
            if not pieces or _conditional(pair[2:]):
                gap(definition, pair[0][1], "dynamic-rule")
            kinds = {x[0] for x in pieces}
            for text, line, src in pieces:
                kind, _, arg = text.partition(":")
                if kind in ("required", "nullable") and not arg:
                    if kind == "required" and "sometimes" in kinds:
                        gap(src or definition, line, "conditional-presence")
                        continue
                    value = True
                elif kind == "unique" and re.fullmatch(r"\w+(?:,\w+)?", arg):
                    value = True
                elif kind in ("min", "max") and re.fullmatch(r"-?\d{1,20}", arg):
                    if "string" in kinds:
                        kind += "_length"
                    elif field in string_fields and kinds.isdisjoint({"numeric", "integer", "file", "array"}):
                        evidence.add((file, string_fields[field]))
                        gap(file, string_fields[field], "check-conversion-scope")
                        kind += "_length"
                    elif not kinds.intersection({"integer", "numeric", "decimal"}):
                        gap(definition, pair[0][1], "ambiguous-measure")
                        continue
                    value = int(arg)
                elif kind == "in" and not contact and arg and len(arg) <= 512 and (not flag or set(arg.split(",")) <= {"0", "1"}):
                    kind, value = "choices", arg.split(",")
                else:
                    continue
                refs = set(evidence)
                if src or line != pair[0][1]:
                    refs.add((src or definition, line))
                yield dict(owner=owner, field=field, line=chain[0][1] if chain else pair[0][1],
                           action=operation, layer="request", rule=kind, value=value,
                           references=sorted(refs), consumers=usage)
