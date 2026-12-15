"""Conservative extraction from literal request rules and PHP validator objects."""
import re
from fixture_plan import _safe

_TOKEN = re.compile(r"""(?s)\s+|//[^\n]*|/\*.*?\*/|\#\[|\#[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\$?\w+|=>|->|::|\.\.\.|.""")
_OPEN = {"(": ")", "[": "]", "{": "}"}


def _tree(source):
    stack, target, line = [], [], 1
    # _TOKEN groups comments, whitespace, and strings into individual tokens.
    # Track newlines in these without building a match object for every token.
    for raw in _TOKEN.findall(source):
        start = line
        if "\n" in raw:
            line += raw.count("\n")
        if raw == "#[":
            # PHP 8 attributes, including nested multiline arrays, are
            # metadata. Consume the balanced group without exposing its keys.
            if len(stack) >= 100:
                raise ValueError()
            stack.append((target, "]"))
            target = []
            continue
        if raw.isspace() or raw[0] in "/#" and raw != "/":
            continue
        if raw in _OPEN:
            group = []
            target.append((raw, start, group))
            stack.append((target, _OPEN[raw]))
            if len(stack) > 100:
                raise ValueError()
            target = group
        elif raw in (")", "]", "}"):
            if not stack:
                raise ValueError()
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
        if name.startswith("\\"):
            return name[1:]
        root, separator, tail = name.partition("\\")
        return self.imports.get(root, (self.namespace + "\\" + root).lstrip("\\")) + separator + tail


class _SimpleValidatorMethods(_Methods):
    """Only mark classes with both verified, unaliased framework imports."""


class _Config(dict):
    """Defer parsing configuration until a request reads its declared keys."""
    def __init__(self, source):
        super().__init__()
        self.source = source
        self.parsed = None

    def declarations(self):
        if self.parsed is not None:
            return self.parsed
        tokens = _tree(self.source)
        if _names(tokens[:3]) == ["<", "?", "php"]:
            tokens = tokens[3:]
        if not tokens or tokens[-1][0] != ";":
            raise ValueError()
        statements = list(_split(tokens, ";"))
        if not statements or _names(statements[-1]) != ["return", "["]:
            raise ValueError()
        scope = _Methods()
        scope.namespace, scope.kind, scope.ambiguous, scope.imports = "", "config", False, {}
        for use in statements[:-1]:
            names = _names(use)
            if len(names) < 2 or names[0] != "use":
                raise ValueError()
            path = "".join(names[1:-2] if names[-2] == "as" else names[1:]).lstrip("\\")
            if (not re.fullmatch(r"[A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*", path)
                    or not re.fullmatch(r"[A-Za-z_]\w*", names[-1]) or names[-1] in scope.imports):
                raise ValueError()
            scope.imports[names[-1]] = path
        self.parsed = scope, statements[-1][1][2]
        return self.parsed


def _simple_imports(nodes):
    names = [n[0] for n in nodes]
    if names.count("namespace") > 1:
        return False
    found = set()
    for i, name in enumerate(names):
        if name == "use" and names[i+1:i+3] == ["SimpleValidator", "\\"] and names[i+4:i+5] == [";"]:
            found.add(names[i+3])
    return {"Validator", "Validators"} <= found


def parse(source, file=""):
    if file.rpartition("/")[0].split("/")[-1] == "config" and not re.search(r"\bclass\s+\w+", source):
        return _Config(source)
    nodes = _tree(source)
    simple = "SimpleValidator" in source and _simple_imports(nodes)
    result, namespace, imports = {}, "", {}
    unsupported = sum(t[0] == "namespace" for t in nodes) > 1
    header = nodes[3:] if _names(nodes[:3]) == ["<", "?", "php"] else nodes
    for statement in _split(header, ";"):
        names = [v[0] for v in statement]
        if "namespace" in names and "{" not in names:
            namespace = "".join(names[names.index("namespace")+1:]).lstrip("\\")
        elif names[0] == "use" and ("," in names or "{" in names or names[-1] in imports):
            unsupported = True
        elif names[0] == "use":
            path = names[1:names.index("as")] if "as" in names else names[1:]
            if path:
                imports[names[-1]] = "".join(path).lstrip("\\")
    for i, t in enumerate(nodes):
        if t[0] not in ("class", "interface", "trait", "enum") or not i+1 < len(nodes) or i and nodes[i-1][0] == "::":
            continue
        name = nodes[i+1][0]
        tail = nodes[i+2:i+24]
        body = next((x[2] for x in tail if x[0] == "{"), None)
        if body is None:
            continue
        parent = ""
        if tail and tail[0][0] == "extends":
            end = next(j for j, node in enumerate(tail) if node[0] in ("implements", "{"))
            parent = "".join(n[0] for n in tail[1:end])
        methods = _SimpleValidatorMethods() if simple else _Methods()
        methods.kind, methods.namespace, methods.imports = t[0], namespace, imports
        methods.line, methods.uses_traits = t[1], any(n[0] == "use" for n in body)
        methods.identity = (namespace + "\\" + name).lstrip("\\")
        methods.cases, methods.traits, methods.constants = {}, [], {}
        methods.return_strings, methods.backing = set(), {}
        methods.parent, methods.ambiguous = parent, unsupported or name in result
        methods.private, methods.static, methods.protected = set(), set(), set()
        methods.declared = set()
        methods.services = {}
        methods.final = any(k[0] == "final" for k in nodes[max(i-2, 0):i])
        methods.abstract = i > 0 and nodes[i-1][0] == "abstract"
        for j, n in enumerate(body):
            if n[0] == "use" and j+2 < len(body) and body[j+2][0] == ";":
                methods.traits.append(body[j+1][0])
            if n[0] == "const":
                end = next((k for k in range(j+1, min(j+50, len(body))) if body[k][0] == ";"), None)
                if end is None:
                    continue
                public = not any(t[0] in ("protected", "private") for t in body[max(0, j-2):j])
                for item in _split(body[j+1:end]):
                    if item[0][0] in ("int", "string", "array"):
                        item = item[1:]
                    if len(item) < 3 or item[1][0] != "=":
                        continue
                    constant, line, _ = item[0]
                    if constant in methods.constants:
                        methods.ambiguous = True
                    methods.constants[constant] = item[2:], line, public
            if n[0] == "case" and j+2 < len(body) and body[j+2][0] in (";", "="):
                if body[j+1][0] in methods.cases:
                    methods.ambiguous = True
                methods.cases[body[j+1][0]] = n[1]
                if (_names(tail[:2]) == [":", "string"] and j+4 < len(body)
                        and body[j+2][0] == "=" and body[j+4][0] == ";"):
                    methods.backing[body[j+1][0]] = _literal(body[j+3][0])
            if n[0] != "function" or j+2 >= len(body) or body[j+2][0] != "(":
                continue
            if body[j+1][0] == "__construct":
                for param in _split(body[j+2][2]):
                    if (len(param) == 4 and param[0][0] in ("private", "protected", "public")
                            and param[1][0] == "readonly" and param[3][0].startswith("$")):
                        methods.services[param[3][0][1:]] = param[2][0], param[2][1]
            methods.declared.add(body[j+1][0].lower())
            block = next((k for k in body[j+3:j+20] if k[0] in ("{", ";")), None)
            if block and block[2]:
                if (_names(body[j+3:j+6]) == [":", "string", "{"]
                        or _names(body[j+3:j+7]) == [":", "?", "string", "{"]):
                    methods.return_strings.add(body[j+1][0])
                methods[body[j+1][0]] = (body[j+2][2], block[2])
                for mod in body[max(0, j-3):j][::-1]:
                    if mod[0] not in ("public", "protected", "private", "static", "final"):
                        break
                    if mod[0] in ("protected", "private", "static"):
                        getattr(methods, mod[0]).add(body[j+1][0])
        result[name] = parent, methods
    return result


def _static_prefix(expr):
    """Read complete leading directives before a computed lookup scope."""
    if len(expr) < 3 or expr[1][0] != ".":
        return []
    text = _literal(expr[0][0])
    parts = text.split("|")
    if (len(parts) < 2 or "regex:" in text or
            not re.fullmatch(r"(?:exists|unique):\w+(?:,\w+)*,", parts[-1])):
        return []
    # Never promote the scoped lookup itself to a global rule. Require each
    # term to be a single operand, excluding conditionals and new directives.
    cursor = 1
    while cursor < len(expr):
        if expr[cursor][0] != "." or cursor+1 == len(expr):
            return []
        term, _, group = expr[cursor+1]
        cursor += 2
        if re.fullmatch(r"(?:,\w+)+,?", _literal(term)):
            continue
        if (term == "(" and len(group) == 4 and group[0][0].startswith("$")
                and _names(group[1:3]) == ["?", "?"] and _literal(group[3][0]).lower() == "null"):
            continue
        if (re.fullmatch(r"[a-zA-Z_]\w*", term) and cursor < len(expr)
                and expr[cursor][0] == "(" and not expr[cursor][2]):
            cursor += 1
            continue
        if not term.startswith("$"):
            return []
        while cursor < len(expr) and expr[cursor][0] != ".":
            if expr[cursor][0] == "[":
                key = expr[cursor][2]
                if len(key) != 1 or not _literal(key[0][0]):
                    return []
                cursor += 1
            elif (expr[cursor][0] == "->" and cursor+1 < len(expr)
                  and re.fullmatch(r"\w+", expr[cursor+1][0])):
                cursor += 2
                if cursor < len(expr) and expr[cursor][0] == "(" and not expr[cursor][2]:
                    cursor += 1
            else:
                return []
    return parts[:-1]


def _guards_presence(directives):
    return any(text.partition(":")[0].lower().replace("_", "") in
               {"sometimes", "exclude", "excludeif", "excludeunless", "excludewith", "excludewithout"}
               for text in directives)


def _builder(index, file, scope, arg):
    """Only attribute builder calls to an imported framework Rule class."""
    if (scope.ambiguous or len(arg) < 4 or arg[1][0] != "::" or arg[3][0] != "("
            or scope.resolve(arg[0][0]) != "Illuminate\\Validation\\Rule"):
        return
    method, line, _ = arg[2]
    params = arg[3][2]
    if method in ("exclude", "excludeIf"):
        yield method, line, None
    elif method in ("required", "nullable", "sometimes", "array") and len(arg) == 4 and not params:
        yield method, line, None
    elif (method == "enum" and len(arg) == 4 and len(params) == 3
          and _names(params[1:]) == ["::", "class"]):
        try:
            origin, enum = _definition(index, file, scope, params[0][0], "enum")
        except ValueError:
            return
        values = list(enum.backing.values())
        if (enum.ambiguous or not values or len(values) > 64 or len(set(values)) != len(enum.cases)
                or not all(_safe(v) for v in values)):
            return
        yield "in:" + ",".join(values), line, None, [(origin, n) for n in enum.cases.values()]
    elif method == "in" and len(arg) == 4 and len(params) == 4 and params[1][0] == "::":
        # Only the exact backing-value projection covers every enum case.
        helper = params[2][0]
        try:
            origin, enum = _definition(index, file, scope, params[0][0], "enum")
        except ValueError:
            return
        if (enum.ambiguous or helper not in enum.static or helper in enum.private or helper in enum.protected
                or params[3][0] != "(" or params[3][2] or enum[helper][0]):
            return
        body = enum[helper][1]
        if _names(body) != ["return", "array_column", "(", ";"]:
            return
        args = body[2][2]
        values = list(enum.backing.values())
        if (len(args) == 6 and _names(args[:5]) == ["self", "::", "cases", "(", ","] and not args[3][2]
                and _literal(args[5][0]) == "value" and 0 < len(values) <= 64
                and len(set(values)) == len(enum.cases) and all(_safe(v) for v in values)):
            refs = [(origin, n) for n in enum.cases.values()] + [(origin, body[1][1])]
            yield "in:" + ",".join(values), line, None, refs
    elif method == "in" and len(arg) == 4 and _names(params) == ["["]:
        options, refs = [], []
        try:
            for item in _split(params[0][2]):
                value, links = index.symbols.key(file, scope, item)
                if not _safe(value) or len(options) >= 64:
                    return
                options.append(value)
                refs.extend(links)
        except ValueError:
            return
        if options:
            yield "in:" + ",".join(options), line, None, refs
    elif method == "in" and len(arg) == 4 and len(params) == 3:
        try:
            origin, _, array, refs = index.symbols.array(file, scope, params)
        except ValueError:
            return
        entries = list(_split(array[0][2]))
        if 0 < len(entries) <= 64 and all(len(x) == 1 and _safe(_literal(x[0][0])) for x in entries):
            refs.extend((origin, x[0][1]) for x in entries)
            yield "in:" + ",".join(_literal(x[0][0]) for x in entries), line, None, refs
    elif method in ("string", "numeric") and not params:
        terms = [(method, line, None)]
        for i in range(4, len(arg), 3):
            if i+2 >= len(arg) or arg[i][0] != "->" or arg[i+2][0] != "(":
                return
            name, n, _ = arg[i+1]
            value = arg[i+2][2]
            if method == "numeric" and name == "integer" and not value:
                continue
            if (name not in ("min", "max") or len(value) != 1
                    or not re.fullmatch(r"0|[1-9](?:_?[0-9]){0,17}", value[0][0])):
                return
            terms.append((name + ":" + value[0][0].replace("_", ""), n, None))
        yield from terms
    elif (method == "unique" and len(params) == 1 and _safe(_literal(params[0][0]))
          and _names(arg[4:]) in (["->", "where", "("], ["->", "where", "(", "->", "when", "("])):
        # A filtered uniqueness check is a separate constraint. A conditional
        # exception is allowed only when its callback ignores that same id.
        if len(arg) == 10:
            when = arg[-1][2]
            if (len(when) != 10 or not when[0][0].startswith("$")
                    or _names(when[1:6]) != [",", "static", "fn", "(", "=>"]
                    or not when[4][2] or when[4][2][-1][0] != when[6][0]
                    or _names(when[7:]) != ["->", "ignore", "("]
                    or _names(when[9][2]) != [when[0][0]]):
                return
        where = arg[6][2]
        if (len(where) == 8 and _names(where[:4]) == ["static", "fn", "(", "=>"]
                and where[2][2] and where[2][2][-1][0] == where[4][0]
                and _names(where[5:]) == ["->", "where", "("]):
            where = where[7][2]
        if (len(where) == 3 and _safe(_literal(where[0][0])) and where[1][0] == ","
                and where[2][0].startswith("$")):
            yield "scoped_unique", line, None, [(file, t[1]) for t in arg[4::3]]


def _flatten(items, resolve, enum=None, limit=None, builder=None):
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
                raw, refs = value
                yield _literal(arg[0][0]) + raw, arg[0][1], None, refs
        elif [x[0] for x in arg] == ["Rule", "::", "unique", "(", "->", "ignore", "("]:
            params = list(_split(arg[3][2]))
            if (len(params) == 2 and all(len(p) == 1 and _safe(_literal(p[0][0])) for p in params)
                    and [x[0] for x in arg[6][2]] == ["$this", "->", "id"]):
                yield "unique:" + ",".join(_literal(p[0][0]) for p in params), arg[0][1], None
        elif len(arg) >= 3 and arg[1][0] == ".":
            for rule in _static_prefix(arg):
                yield rule, arg[0][1], None
        elif len(arg) == 1 and _literal(arg[0][0]):
            text = _literal(arg[0][0])
            if "regex:" not in text:
                for rule in text.split("|"):
                    yield rule, arg[0][1], None
        elif len(arg) == 1 and arg[0][0] == "[":
            yield from _flatten(arg[0][2], resolve, enum, limit, builder)
        elif len(arg) == 2 and arg[0][0] in ("array_merge", "array") and arg[1][0] == "(":
            yield from _flatten(arg[1][2], resolve, enum, limit, builder)
        elif (len(arg) == 4 and _names(arg[:2]) in (["$this", "->"], ["self", "::"], ["parent", "::"])
              and arg[3][0] == "(" and resolve):
            yield from resolve(arg[0][0], arg[2][0], arg[3][2])
        elif len(arg) == 4 and [n[0] for n in arg[:3]] == ["Rule", "::", "in"] and arg[3][0] == "(":
            values = arg[3][2]
            if len(values) == 1 and values[0][0] == "[":
                pieces = list(_split(values[0][2]))
                if pieces and all(len(p) == 1 and _literal(p[0][0]) for p in pieces):
                    yield "in:" + ",".join(_literal(p[0][0]) for p in pieces), arg[0][1], None
                elif pieces and enum:
                    options = [enum(piece) for piece in pieces]
                    if all(options):
                        yield "in:" + ",".join(name for name, _ in options), arg[0][1], None, [
                            ref for _, ref in options]
                    elif builder:
                        yield from builder(arg)
            elif builder:
                yield from builder(arg)
        elif builder:
            yield from builder(arg)


def _helper(parameters, block, supplied, builder):
    # Only a literal return or a single boolean branch appending one rule per arm.
    text = [n[0] for n in block]
    if not parameters and not supplied and len(text) == 3 and text[0] == "return" and _literal(text[1]):
        return list(_flatten(block[1:2], None))
    if text[-3:] == ["return", "[", ";"]:
        args = list(_split(parameters))
        if not sum(not _contains(arg, "=") for arg in args) <= len(list(_split(supplied))) <= len(args):
            return []
        if (len(block) > 3 and (text[-4] != ";" or
                not all(_detached(item, "") for item in _split(block[:-3], ";")))):
            return []
        return list(_flatten(block[-2][2], None, builder=builder))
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
    matches = index.lookup.get((kind, identity), ())
    if len(matches) > 1:
        matches = [(f, item) for f, item in matches if f.split("/")[0] == file.split("/")[0]]
    if len(matches) != 1:
        raise ValueError()
    return matches[0]


def _ancestor(index, file, scope, method):
    """Follow an unambiguous class chain to the nearest visible method."""
    refs = []
    visited = {id(scope)}
    for _ in range(8):
        if not scope.parent or scope.ambiguous or scope.kind != "class":
            break
        file, scope = _definition(index, file, scope, scope.parent, "class")
        if scope.ambiguous or method in scope.private or id(scope) in visited:
            break
        visited.add(id(scope))
        refs.append((file, scope.line))
        if method in scope:
            return file, scope, refs
        if scope.uses_traits or method.lower() in scope.declared:
            break
    raise ValueError()


def _local_method(index, file, scope, name):
    """Resolve a call from the receiver, preserving the nearest override."""
    if name in scope:
        return file, scope, []
    if name.lower() in scope.declared:
        raise ValueError()
    if not scope.uses_traits:
        return _ancestor(index, file, scope, name)
    traits = [_definition(index, file, scope, ref, "trait") for ref in scope.traits]
    options = [(f, trait) for f, trait in traits if name in trait and not trait.ambiguous]
    if len(options) != 1:
        raise ValueError()
    return *options[0], []


class _Constants:
    """Resolve scalar symbols without loading PHP code or guessing a class by its basename."""
    def __init__(self, index):
        self.index, self.by_name = index, None

    def lookup(self, file, scope, expr, seen=()):
        if len(expr) < 3 or len(expr) > 32 or expr[-2][0] != "::" or len(seen) >= 8 or scope.ambiguous:
            raise ValueError()
        names = [n[0] for n in expr[:-2]]
        symbol = expr[-1][0]
        if not re.fullmatch(r"[A-Za-z_]\w*", symbol):
            raise ValueError()
        if names == ["self"] and scope.kind != "trait":
            src, cls = file, scope
        else:
            if names == ["parent"] and scope.kind == "class" and scope.parent:
                names = [scope.parent]
            if names[0] in ("parent", "static", "self", "namespace"):
                raise ValueError()
            target = "".join(names)
            if not re.fullmatch(r"\\?[A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*", target):
                raise ValueError()
            if target.startswith("\\"):
                identity = target[1:]
            else:
                root, sep, tail = target.partition("\\")
                identity = scope.resolve(root) + sep + tail
            if self.by_name is None:
                self.by_name = {}
                for path, owners in self.index.items():
                    for _, obj in owners.values():
                        self.by_name.setdefault(obj.identity, []).append((path, obj))
            candidates = self.by_name.get(identity, ())
            if len(candidates) != 1:
                raise ValueError()
            src, cls = candidates[0]
        if (cls.ambiguous or cls.kind not in ("class", "interface") or symbol not in cls.constants
                or (cls.identity, symbol) in seen):
            raise ValueError()
        value, line, public = cls.constants[symbol]
        if cls is not scope and not public:
            raise ValueError()
        refs = [(src, line)]
        if len(value) == 1:
            return value[0][0], refs
        raw, other = self.lookup(src, cls, value, seen + ((cls.identity, symbol),))
        return raw, refs + other

    def array(self, file, scope, expr):
        """Resolve a literal class map or its aliases, preserving lexical scope."""
        refs = []
        for _ in range(8):
            if (scope.ambiguous or len(expr) != 3 or expr[1][0] != "::"
                    or not re.fullmatch(r"[a-zA-Z_]\w*", expr[2][0])):
                raise ValueError()
            receiver, _, name = _names(expr)
            origin = scope
            if receiver != "self":
                if receiver in ("parent", "static", "namespace"):
                    raise ValueError()
                file, scope = _definition(self.index, file, scope, receiver, "class")
            if scope.ambiguous or scope.kind != "class" or name not in scope.constants:
                raise ValueError()
            expr, line, public = scope.constants[name]
            if not public and scope is not origin:
                raise ValueError()
            refs.append((file, line))
            if _names(expr) == ["["]:
                return file, scope, expr, refs
        raise ValueError()

    def key(self, file, scope, tokens):
        if not tokens:
            raise ValueError()
        if len(tokens) == 1:
            raw, refs = tokens[0][0], []
        else:
            raw, refs = self.lookup(file, scope, tokens)
        field = _literal(raw)
        if not field:
            raise ValueError()
        return field, refs

    def entry(self, file, scope, pair):
        sep = next((i for i, node in enumerate(pair) if node[0] == "=>"), None)
        if not sep or sep == len(pair)-1:
            raise ValueError()
        field, refs = self.key(file, scope, pair[:sep])
        return field, [pair[0], *pair[sep:]], refs


def _route_inputs(file, methods, symbols):
    """Attach a literal route merge only when its target field is unambiguous."""
    if "prepareForValidation" not in methods:
        return {}
    _, body = methods["prepareForValidation"]
    if [n[0] for n in body] != ["$this", "->", "merge", "(", ";"]:
        return {}
    args = body[3][2]
    if len(args) != 1 or args[0][0] != "[":
        return {}
    result = {}
    for pair in _split(args[0][2]):
        try:
            field, entry, refs = symbols.entry(file, methods, pair)
        except ValueError:
            return {}
        result.pop(field, None)
        if [x[0] for x in entry[2:]] != ["$this", "->", "route", "("]:
            continue
        key = entry[-1][2]
        if len(key) == 1 and _literal(key[0][0]):
            result[field] = [(file, entry[0][1]), *refs]
    return result


def _ternary(expr):
    """One ordinary ternary, ignoring the question mark of null-safe access."""
    marks = [i for i, t in enumerate(expr)
             if t[0] == "?" and (i+1 == len(expr) or expr[i+1][0] != "->")]
    colons = [i for i, t in enumerate(expr) if t[0] == ":"]
    if len(marks) != 1 or len(colons) != 1 or not 0 < marks[0] < colons[0]-1 < len(expr)-2:
        return None
    return expr[marks[0]+1:colons[0]], expr[colons[0]+1:]


def _common_literals(left, right):
    """Keep only complete, identical directives, plus both arms' locations."""
    def literals(arm):
        if len(arm) != 1:
            return {}
        raw = [arm[0]] if arm[0][0] != "[" else [t for t in arm[0][2] if t[0] != ","]
        if any(not _literal(t[0]) or "regex:" in _literal(t[0]) for t in raw):
            return {}
        return {name: line for text, line, _ in raw for name in _literal(text).split("|") if name}

    a, b = literals(left), literals(right)
    common = [key for key in a if key in b]
    if "required" in common and _guards_presence(a.keys() | b.keys()):
        common.remove("required")
    if not common:
        return [], []
    return [("'" + "|".join(common) + "'", left[0][1], None)], sorted(
        {n for key in common for n in (a[key], b[key])})


def _optional_prefix(params):
    """Only a single default literal text argument with no supplied arguments."""
    if not params:
        return None
    names = _names(params)
    if names[0] == "string":
        names = names[1:]
    if (len(names) != 3 or not names[0].startswith("$") or names[1] != "="
            or not re.fullmatch(r"""(?:'[a-zA-Z0-9_.]*'|"[a-zA-Z0-9_.]*")""", names[-1])):
        raise ValueError()
    return "{" + names[0] + "}", names[-1][1:-1]


def _scalar_args(params, supplied, incoming):
    """Track typed context separately from a record. Never read the header value."""
    formal, actual = list(_split(params)), list(_split(supplied))
    if not 0 < len(actual) <= len(formal) <= 8:
        raise ValueError()
    result = {}
    for i, spec in enumerate(formal):
        if (len(spec) not in (2, 4) or not re.fullmatch(r"\$\w+", spec[1][0])
                or len(spec) == 4 and spec[2][0] != "="):
            raise ValueError()
        kind, var = _names(spec[:2])
        expr = actual[i] if i < len(actual) else spec[3:]
        words = _names(expr)
        value = None
        if (len(words) == 1 and isinstance(incoming, dict) and words[0] in incoming
                and incoming[words[0]][0] == kind):
            value = incoming[words[0]][1]
        elif (kind == "int" and len(words) == 5 and words[:3] == ["(", "$this", "->"]
              and words[3] in {"header", "input", "route", "query"} and words[4] == "("
              and _names(expr[0][2]) == ["int"] and len(expr[4][2]) == 1 and _literal(expr[4][2][0][0])):
            pass
        elif len(words) == 1 and kind == "string" and _safe(_literal(words[0])):
            value = _literal(words[0])
        elif len(words) != 1 or not (kind == "bool" and words[0] in ("true", "false")
                                    or kind == "int" and re.fullmatch(r"\d{1,12}", words[0])):
            raise ValueError()
        result[var] = kind, value
    return result


def _removed_prefix(loop, var):
    """Only a complete foreach over array_keys with one exact prefix deletion."""
    guard, body = loop[1][2], loop[2][2]
    if (len(guard) != 4 or _names(guard[:3]) != ["array_keys", "(", "as"]
            or _names(guard[1][2]) != [var] or _names(body) != ["if", "(", "{"]):
        raise ValueError()
    key, test, change = guard[3][0], body[1][2], body[2][2]
    if (not key.startswith("$") or key == var or _names(test) != ["str_starts_with", "("]
            or _names(change) != ["unset", "(", ";"] or _names(change[1][2]) != [var, "["]
            or _names(change[1][2][1][2]) != [key]):
        raise ValueError()
    args = test[1][2]
    if len(args) != 3 or _names(args[:2]) != [key, ","] or not _literal(args[2][0]):
        raise ValueError()
    return _literal(args[2][0])


def _record_arg(index, file, scope, params, value, caller, incoming):
    """Bind one model parameter, never infer a record from a scalar id or a variable name."""
    spec = _names(params)
    optional = spec[-2:] == ["=", "null"]
    nullable = spec[:1] == ["?"] or optional
    if optional:
        spec = spec[:-2]
    if spec[:1] == ["?"]:
        spec = spec[1:]
    if (len(spec) != 2 or not re.fullmatch(r"\$\w+", spec[1])
            or not re.fullmatch(r"[A-Za-z_]\w*", spec[0])
            or spec[0] in ("self", "static", "parent", "string", "int", "bool", "array", "object")):
        raise ValueError()
    model_path, model = _definition(index, file, scope, spec[0], "class")
    if model.ambiguous:
        raise ValueError()
    expected = model.identity
    if not value or _names(value) == ["null"]:
        if not (optional if not value else nullable):
            raise ValueError()
        mode = "none"
    elif isinstance(incoming, tuple) and _names(value) == [incoming[0]]:
        _, identity, mode = incoming
        if identity != expected or (mode == "none" and not nullable):
            raise ValueError()
    elif _names(value) == ["$this", "->", "parameter", "("]:
        args = value[3][2]
        if (len(args) != 5 or not _safe(_literal(args[0][0])) or args[1][0] != ","
                or _names(args[3:]) != ["::", "class"] or caller.ambiguous
                or caller.resolve(args[2][0]) != expected):
            raise ValueError()
        mode = "ignore-bound-model"
    else:
        raise ValueError()
    return (spec[1], expected, mode), [(file, params[0][1]), (model_path, model.line)]


def _record_unique(scope, arg, record, field):
    """Only an exact imported unique builder using the same declared parameter."""
    if (not record or scope.ambiguous or len(arg) != 7
            or _names(arg[1:]) != ["::", "unique", "(", "->", "ignore", "("]
            or scope.resolve(arg[0][0]) != "Illuminate\\Validation\\Rule"
            or _names(arg[6][2]) != [record[0]]):
        return None
    params = arg[3][2]
    if (len(params) == 3 and params[1][0] == "," and _literal(params[2][0]) == field
            and _safe(_literal(params[0][0]))):
        return "unique:" + _literal(params[0][0]) + "," + field
    return None


def _map_intersection(left, right):
    """Unknown winners must still shadow earlier entries in a later array_merge."""
    result = {}
    for key in sorted(left.keys() | right.keys()):
        a, b = left.get(key), right.get(key)
        if not a or not b:
            result[key] = None
            continue
        src, pair, chain, refs, scope, _ = a
        directives, _ = _common_literals(pair[2:], b[1][2:])
        if not directives:
            result[key] = None
            continue
        supported = [(src, pair[0][1]), (b[0], b[1][0][1])] + b[2] + b[3]
        result[key] = src, pair[:2] + directives, chain, refs + supported, scope, None
    return result


def _config_keys(index, src, tokens):
    """Resolve local configuration keys without exposing values or executing helpers."""
    names = _names(tokens)
    if (names == ["collect", "(", "->", "keys", "("] and not tokens[-1][2]
            or names == ["array_keys", "("]):
        inner = tokens[1][2]
    else:
        raise ValueError()
    if _names(inner) != ["config", "("] or len(inner[1][2]) != 1:
        raise ValueError()
    parts = _literal(inner[1][2][0][0]).split(".")
    if not 1 <= len(parts) <= 6 or not all(_safe(name) for name in parts):
        raise ValueError()
    # The nearest project root wins. Do not search by filename across sibling apps.
    path = src.split("/")[:-1]
    for i in range(len(path), -1, -1):
        file = "/".join(path[:i]+["config", parts[0]+".php"])
        if file in index:
            break
    else:
        raise ValueError()
    if not isinstance(index[file], _Config):
        raise ValueError()
    scope, entries = index[file].declarations()
    refs = [(src, tokens[0][1])]
    for requested in [*parts[1:], None]:
        fields = {}
        for pair in _split(entries):
            key, row, links = index.symbols.entry(file, scope, pair)
            if key in fields or len(fields) >= 128:
                raise ValueError()
            fields[key] = row[2:], [(file, pair[0][1]), *links]
        if requested is None:
            if not fields or len(fields) > 32 or not all(_safe(k) for k in fields):
                raise ValueError()
            for _, links in fields.values():
                refs.extend(links)
            return list(fields), refs
        if requested not in fields:
            raise ValueError()
        value, links = fields[requested]
        if _names(value) != ["["]:
            raise ValueError()
        refs.extend(links)
        entries = value[0][2]


def _config_directives(index, src, expr, variables):
    """Recognize a comma join of a config key set in the last in: directive."""
    if len(expr) < 4 or expr[1][0] != ".":
        return None
    text = _literal(expr[0][0])
    if not text or text.split("|")[-1] != "in:" or "regex:" in text or "'" in text:
        return None
    tail = expr[2:]
    if _names(tail[-3:]) == ["->", "implode", "("] and len(tail[-1][2]) == 1:
        separator, keys, method = tail[-1][2][0], tail[:-3], "collect"
    elif _names(tail) == ["implode", "("] and _names(tail[1][2][1:2]) == [","]:
        separator, keys, method = tail[1][2][0], tail[1][2][2:], "array_keys"
    else:
        return None
    if not keys or _literal(separator[0]) != ",":
        return None
    lines = ()
    if len(keys) == 1 and keys[0][0] in variables:
        keys, lines = variables[keys[0][0]]
    if not keys or keys[0][0] != method:
        return None
    try:
        values, refs = _config_keys(index, src, keys)
    except (ValueError, IndexError, KeyError):
        return None
    refs.extend((src, line) for line in lines)
    return [("'" + text + ",".join(values) + "'", expr[0][1], None)], refs


def _preparation(program, src, gap):
    """Track local directives up to a literal return, joining both arms of each if."""
    budget = [160]

    def visit(block, env):
        i = 0
        while i < len(block):
            budget[0] -= 1
            if budget[0] < 0:
                raise ValueError()
            name, line, _ = block[i]
            if _names(block[i:i+3]) == ["if", "(", "{"]:
                guard = block[i+1][2]
                for key in list(env):
                    if _contains(guard, key):
                        env.pop(key)
                left = visit(block[i+2][2], env.copy())
                i += 3
                right = env
                if _names(block[i:i+2]) == ["else", "{"]:
                    right = visit(block[i+1][2], env.copy())
                    i += 2
                env = {}
                for var in sorted(left.keys() & right.keys()):
                    a, refs = left[var]
                    b, other = right[var]
                    if a == b:
                        env[var] = a, refs | other
                    else:
                        common, lines = _common_literals(a, b)
                        if common:
                            env[var] = common, refs | other | set(lines) | {line}
                gap(src, line, "conditional-locals")
                continue
            end = next((j for j in range(i, len(block)) if block[j][0] == ";"), None)
            if end is None or not name.startswith("$"):
                raise ValueError()
            statement, i = block[i:end], end + 1
            append = _names(statement[1:3]) == [".", "="]
            if not append and _names(statement[1:2]) != ["="]:
                raise ValueError()
            expr = statement[3 if append else 2:]
            if not expr or expr[0][0] == "&" or _contains(expr, "{") or _contains(expr, "return"):
                raise ValueError()
            if len(expr) == 1 and expr[0][0] in env and not append:
                value, refs = env[expr[0][0]]
                env[name] = value, refs | {line}
                continue
            # An opaque use may pass a variable by reference.
            for key in list(env):
                if _contains(expr, key):
                    env.pop(key)
            prior = env.pop(name, None)
            if append:
                if not prior or len(prior[0]) != 1:
                    continue
                base, refs = prior
                text, suffix = _literal(base[0][0]), _literal(expr[0][0])
                if not text or not suffix.startswith("|"):
                    continue
                # A branch join may have discarded a conditional "sometimes".
                # Only form a new directive string from an exact literal.
                if len(expr) == 1 and "'" not in suffix and len(refs) == 1:
                    env[name] = [("'" + text + suffix + "'", line, None)], refs | {line}
                elif _static_prefix(expr) == [""]:
                    gap(src, line, "scoped-append")
                    env[name] = base, refs | {line}
                continue
            arms = _ternary(expr)
            if arms:
                gap(src, line, "conditional-directives")
                common, lines = _common_literals(*arms)
                if common:
                    env[name] = common, set(lines)
            elif (len(expr) == 1 and (_literal(expr[0][0]) or expr[0][0] == "[")
                  or _static_prefix(expr) or expr[0][0] in ("collect", "array_keys")):
                env[name] = expr, {line}
        return env

    return visit(program, {})


def _merge_roots(cls, name, args, budget):
    """Upper bound on keys a dynamic helper may replace, never rules from a loop."""
    budget[0] -= 1
    if budget[0] < 0 or name not in cls.static or name not in cls:
        raise ValueError()
    params, body = cls[name]
    given, expected = list(_split(args)), list(_split(params))
    if (len(given) != len(expected) or len(body) < 7 or body[-3][0] != "return"
            or not body[-2][0].startswith("$") or body[-1][0] != ";"
            or any(_contains(body, t) for t in ("$", "extract", "eval", "include", "require"))):
        raise ValueError()
    var, line, _ = body[-2]
    roots, bindings, links = set(), {}, {line}
    for param, value in zip(expected, given):
        if len(value) == 1 and len(param) == 2 and param[0][0] == "string":
            bindings[param[1][0]] = value[0][0]
    if any(_contains(body, key) for key in bindings):
        raise ValueError()

    def add(key):
        if len(key) != 1:
            raise ValueError()
        raw, n, _ = key[0]
        for param, value in bindings.items():
            if raw.startswith('"{' + param + '}.'):
                raw = value
                break
        match = re.match(r"""^['"]([A-Za-z_]\w*)(?:\.|['"]$)""", raw)
        if not match:
            raise ValueError()
        roots.add(match[1])
        links.add(n)

    initialized = False

    def walk(tokens, nested=False):
        nonlocal initialized
        i, names = 0, _names(tokens)
        while i < len(tokens):
            budget[0] -= 1
            if budget[0] < 0:
                raise ValueError()
            if names[i] in {"if", "foreach"} and names[i+1:i+3] == ["(", "{"]:
                if _contains(tokens[i+1][2], var):
                    raise ValueError()
                walk(tokens[i+2][2], True)
                i += 3
                continue
            end = names.index(";", i)
            stmt, words, i = tokens[i:end], names[i:end], end+1
            if words == [var, "=", "["] and not initialized and not nested:
                if _contains(stmt[2][2], var):
                    raise ValueError()
                initialized = True
                for pair in _split(stmt[2][2]):
                    if len(pair) < 3 or pair[1][0] != "=>":
                        raise ValueError()
                    add(pair[:1])
            elif initialized and words[:3] == [var, "[", "="] and not _contains(stmt[1:], var):
                add(stmt[1][2])
            elif initialized and words == [var, "=", "array_merge", "("]:
                left, call = _split(stmt[3][2])
                if (_names(left) != [var] or len(call) != 4 or _names(call[:2]) != ["self", "::"]
                        or call[3][0] != "(" or _contains(call, var)):
                    raise ValueError()
                keys, proof = _merge_roots(cls, call[2][0], call[3][2], budget)
                roots.update(keys)
                links.update(proof)
            elif words != ["continue"] and not (len(words) > 2 and words[0].startswith("$")
                    and words[1] == "=" and not _contains(stmt, var) and "return" not in words):
                raise ValueError()
    walk(body[:-3])
    if not initialized:
        raise ValueError()
    return roots, links


def _request_map(index, file, methods, symbols, gap=None, inherited=None):
    """Resolve a bounded subset of PHP maps with last-key-wins and explicit removals."""
    if gap is None:
        gap = lambda *args: None
    budget = [96]

    def dispatch(receiver, name, src, scope, line):
        via = []
        if receiver == "parent" and scope.parent:
            target, cls, via = _ancestor(index, src, scope, name)
        elif receiver == "static":
            # A declaration candidate on the concrete owner only. Never pick an
            # inherited or overridden method by guessing a runtime receiver.
            if (scope is not methods or scope.kind != "class" or scope.abstract
                    or name not in scope.static or scope.ambiguous
                    or len(index.lookup.get(("class", scope.identity), ())) != 1):
                raise ValueError()
            gap(src, line, "check-late-static-binding")
            target, cls = src, scope
        elif receiver not in ("$this", "self"):
            candidates = index.lookup.get(("class", scope.resolve(receiver)), ())
            if len(candidates) != 1 or scope.ambiguous:
                raise ValueError()
            target, cls = candidates[0]
            if (cls.ambiguous or name not in cls.static
                    or cls is not scope and (name in cls.private or name in cls.protected)):
                raise ValueError()
        elif receiver == "$this" and name not in scope.private:
            target, cls, via = _local_method(index, file, methods, name)
        else:
            target, cls, via = _local_method(index, src, scope, name)
        return target, cls, via

    def resolve(expr, src, scope, path, chain, variables, prefix, record):
        budget[0] -= 1
        if budget[0] < 0 or len(path) > 8 or not expr:
            raise ValueError()
        def child(part):
            return resolve(part, src, scope, path, chain, variables, prefix, record)

        names = _names(expr)
        arms = _ternary(expr)
        if arms:
            gap(src, expr[0][1], "conditional-map")
            return _map_intersection(child(arms[0]), child(arms[1]))
        if names == ["["]:
            result = {}
            for pair in _split(expr[0][2]):
                if pair[0][0] == "...":
                    result.update(child(pair[1:]))
                    continue
                if prefix and pair[0][0].startswith('"' + prefix[0]):
                    raw, line, _ = pair[0]
                    key = prefix[1] + raw[len(prefix[0])+1:-1]
                    if re.fullmatch(r"[a-zA-Z0-9_.]+", key):
                        pair = [("'" + key + "'", line, None)] + pair[1:]
                field, pair, refs = symbols.entry(src, scope, pair)
                if len(pair) == 3 and pair[2][0] in variables:
                    directives, lines = variables[pair[2][0]]
                    refs.extend((src, n) for n in lines)
                    pair = pair[:2] + directives
                configured = _config_directives(index, src, pair[2:], variables)
                if configured:
                    gap(src, pair[0][1], "check-config-overrides")
                    directives, links = configured
                    refs.extend(links)
                    pair = pair[:2] + directives
                elif (len(pair) >= 7 and pair[3][0] == "." and pair[-2][0] == "::"
                      and _literal(pair[2][0]).split("|")[-1] == "in:"):
                    try:
                        key, links = symbols.key(src, scope, pair[4:])
                    except ValueError:
                        pass
                    else:
                        if _safe(key):
                            refs.extend(links)
                            text = _literal(pair[2][0]) + key
                            pair = pair[:2] + [("'" + text + "'", pair[2][1], None)]
                options = _ternary(pair[2:])
                if options:
                    gap(src, pair[0][1], "conditional-directives")
                    common, lines = _common_literals(*options)
                    refs.extend((src, n) for n in lines)
                    pair = pair[:2] + common
                result[field] = src, pair, chain, refs, scope, record
            return result
        if len(names) == 3 and names[1] == "::":
            origin, cls, literal, via = symbols.array(src, scope, expr)
            return resolve(literal, origin, cls, path + [(id(cls), names[2])],
                           chain + [(src, expr[0][1])] + via, {}, None, None)
        if names == ["array_merge", "("]:
            result = {}
            parts = list(_split(expr[1][2]))
            for part in parts:
                try:
                    result.update(child(part))
                except ValueError:
                    # Restrict partial maps to a direct top-level merge. An
                    # outer spread must never revive an overwritten key.
                    if (len(parts) != 2 or part is not parts[-1] or len(path) != 1
                            or expr != scope["rules"][1][1:-1] or not result or len(part) != 4
                            or part[1][0] != "::" or part[3][0] != "(" or part[0][0] in ("parent", "static")):
                        raise
                    target, cls, via = dispatch(part[0][0], part[2][0], src, scope, part[0][1])
                    roots, links = _merge_roots(cls, part[2][0], part[3][2], budget)
                    proof = [(src, part[0][1]), *via, *((target, n) for n in sorted(links))]
                    gap(src, part[0][1], "partial-dynamic-map")
                    result = {k: (*v[:3], v[3] + proof, *v[4:]) for k, v in result.items()
                              if v and k.split(".")[0] not in roots and not k.startswith("*")}
            return result
        if "+" in names and names.count("+") == 1:
            pivot = names.index("+")
            # PHP array union preserves the left value on a collision.
            return {**child(expr[pivot+1:]), **child(expr[:pivot])}
        if (len(names) == 6 and names[:2] == ["$this", "->"] and names[3] == "->"
                and names[-1] == "(" and names[2] in scope.services):
            # A readonly promoted property on a final concrete service has
            # one declared method table. Do not guess interface bindings.
            receiver, line = scope.services[names[2]]
            target, cls = _definition(index, src, scope, receiver, "class")
            name = names[4]
            if (scope.ambiguous or cls.ambiguous or not cls.final or name not in cls
                    or name in cls.static or name in cls.private or name in cls.protected):
                raise ValueError()
            via = [(src, line), (target, cls.line)]
            gap(src, expr[0][1], "verify-injected-service")
            expr = expr[2:]
        elif len(names) == 4 and names[3] == "(" and (
                names[1] == "::" or names[:2] == ["$this", "->"]):
            receiver, name = names[0], names[2]
            target, cls, via = dispatch(receiver, name, src, scope, expr[0][1])
        else:
            raise ValueError()
        if name not in cls or (id(cls), name) in path:
            raise ValueError()
        params, inner = cls[name]
        if (name in cls.static or len(names) == 6) and _contains(inner, "$this"):
            raise ValueError()
        binding = None
        if expr[3][2] or params and params[-1][0] == "null":
            if params and params[0][0] in {"int", "string", "bool"}:
                if name not in cls.static or cls.ambiguous or scope.ambiguous:
                    raise ValueError()
                values = _scalar_args(params, expr[3][2], record)
                via.append((target, params[0][1]))
                return method(target, cls, name, path + [(id(cls), name)],
                              chain + [(src, expr[0][1])] + via, values)
            binding, refs = _record_arg(index, target, cls, params, expr[3][2], scope, record)
            via.extend(refs)
            if binding[-1] != "none":
                gap(src, expr[0][1], "verify-model-binding")
            if _contains(inner, binding[0]) and (
                    inner[0][0] != "return" or _contains(inner, "&") or _contains(inner, "=")):
                raise ValueError()
        return method(target, cls, name, path + [(id(cls), name)], chain + [(src, expr[0][1])] + via, binding)

    def method(src, scope, name, path, chain, record=None):
        params, body = scope[name]
        default = _optional_prefix(params) if chain and not record else None
        if default and _contains(body, params[-3][0]):
            raise ValueError()
        if isinstance(record, dict):
            if _names(body) == ["return", "[", ";"]:
                # Substitute declared string arguments only in exact key positions.
                pairs = []
                for part in _split(body[1][2]):
                    raw, line, _ = part[0]
                    if len(part) >= 3 and part[1][0] == "=>":
                        for var, (kind, val) in record.items():
                            if kind != "string" or not val:
                                continue
                            token = '"{' + var + '}'
                            if raw == var or raw.startswith(token):
                                key = val if raw == var else val + raw[len(token):-1]
                                if re.fullmatch(r"[a-zA-Z0-9_.*]+", key):
                                    part = [("'" + key + "'", line, None), *part[1:]]
                                break
                    pairs.extend([*part, (",", line, None)])
                return resolve([("[", body[1][1], pairs)], src, scope, path, chain, {}, None, record)
            if _contains(body, "&") or any(body[i][0] in record and body[i+1][0] == "="
                                           for i in range(len(body)-1)):
                raise ValueError()
        if chain and "if" in _names(body) and "return" in _names(body) and "[" in _names(body):
            paths = _branches(body)
            gap(src, body[0][1], "conditional-helper-map")
            result = {}
            for field in sorted(set().union(*(set(m) for _, m in paths))):
                entries = [m.get(field) for _, m in paths]
                result[field] = ((src, entries[0], chain, [], scope, None)
                                 if all(entries) and all(p == entries[0] for p in entries) else None)
            return result
        offset = next((i for i, n in enumerate(body) if n[0] == "return"), None)
        if offset and _names(body[offset:]) == ["return", "[", ";"]:
            if _contains(body[:offset], "return"):
                raise ValueError()
            variables = _preparation(body[:offset], src, gap)
            return resolve(body[offset+1:offset+2], src, scope, path, chain, variables, default, record)
        statements = list(_split(body, ";"))
        if not statements or statements[-1][0][0] != "return":
            raise ValueError()
        value = statements[-1][1:]
        prefix = statements[:-1]
        if len(value) == 1 and value[0][0].startswith("$") and prefix:
            var = value[0][0]
            if [x[0] for x in prefix[0][:2]] != [var, "="]:
                raise ValueError()
            result = resolve(prefix[0][2:], src, scope, path, chain, {}, default, record)
            for change in prefix[1:]:
                if _names(change[:3]) == ["foreach", "(", "{"]:
                    strip = _removed_prefix(change, var)
                    result = {k: v for k, v in result.items() if not k.startswith(strip)}
                    change = change[3:]
                if len(change) > 3 and _names(change[:3]) == [var, "[", "="]:
                    key = change[1][2]
                    if len(key) != 1 or not _literal(key[0][0]) or _contains(change[3:], var):
                        raise ValueError()
                    pair = [*key, ("=>", change[2][1], None), *change[3:]]
                    result.update(resolve([("[", change[1][1], pair)], src, scope, path,
                                          chain, {}, default, record))
                    continue
                if [n[0] for n in change] != ["unset", "("]:
                    raise ValueError()
                for part in _split(change[1][2]):
                    if [n[0] for n in part] != [var, "["]:
                        raise ValueError()
                    field, _ = symbols.key(src, scope, part[1][2])
                    result.pop(field, None)
            return result
        if any(len(p) < 3 or not p[0][0].startswith("$") or p[1][0] != "=" for p in prefix):
            raise ValueError()
        variables = _preparation(body[:offset], src, gap) if prefix else {}
        return resolve(value, src, scope, path, chain, variables, default, record)

    origin, scope, via = inherited or (file, methods, [])
    chain = [(file, methods.line), *via] if inherited else []
    result = method(origin, scope, "rules", [(id(scope), "rules")], chain)
    return {key: value for key, value in result.items() if value}


def _contains(tokens, token):
    return any(t == token or group and _contains(group, token) for t, _, group in tokens)


def _string_inputs(methods):
    """Corroborate the unit of untyped bounds, without assuming input reachability."""
    result = {}
    for name in methods.return_strings:
        params, block = methods[name]
        if params or _names(block[:1]) != ["return"]:
            continue
        expr = block[1:]
        if expr and expr[0][0] == "(" and _names(expr[0][2]) == ["string"]:
            expr = expr[1:]
        if _names(expr) != ["$this", "->", "get", "(", ";"]:
            continue
        args = list(_split(expr[3][2]))
        if args and len(args[0]) == 1 and _literal(args[0][0][0]) == name:
            result[name] = expr[0][1]
    if "getAll" not in methods:
        return result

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


class PHPIndex(dict):
    """Index typed consumers and class identities once per linked snapshot."""
    def link(self):
        self.symbols = _Constants(self)
        self.references = {}
        self.inherited = {}
        lookup = {}
        for file, data in self.items():
            for _, scope in data.values():
                lookup.setdefault((scope.kind, scope.identity), []).append((file, scope))
        self.lookup = lookup
        declared = {ident for (kind, ident), items in lookup.items()
                    if kind == "class" and any("rules" in m for _, m in items)}
        if not declared:
            return
        for file, classes in self.items():
            for parent, child in classes.values():
                if (not parent or child.abstract or child.uses_traits or child.kind != "class"
                        or "rules" in child.declared or len(lookup["class", child.identity]) != 1):
                    continue
                try:
                    ancestor = _ancestor(self, file, child, "rules")
                except ValueError:
                    continue
                _, base, _ = ancestor
                args, body = base["rules"]
                if args or "rules" in base.protected or _contains(body, "static"):
                    continue
                self.inherited[id(child)] = ancestor
                declared.add(child.identity)
        for source, classes in self.items():
            for _, scope in classes.values():
                for args, _ in scope.values():
                    for arg in _split(args):
                        if len(arg) < 2 or len(arg) > 32 or not arg[-1][0].startswith("$"):
                            continue
                        tokens = [t[0] for t in arg[:-1]]
                        local, line = "".join(tokens), arg[0][1]
                        if scope.ambiguous or scope.resolve(local) not in declared:
                            continue
                        if not all((k == "\\") == (i % 2 == 1) for i, k in enumerate(reversed(tokens))):
                            continue
                        try:
                            target, methods = _definition(self, source, scope, local, "class")
                        except ValueError:
                            continue
                        refs = self.references.setdefault(id(methods), [])
                        if source != target and len(refs) < 12:
                            refs.append((source, line))


def _detached(statement, var):
    """Accept preparation of a separate value without reads or writes of the rule map."""
    return (len(statement) >= 3 and statement[0][0].startswith("$") and statement[1][0] == "="
            and not _contains(statement, var)
            and all(t[0] not in ("=", "&", "return", "yield", "{", "$") for t in statement[2:]))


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
            if names[0] == ";":
                program = program[1:]
                continue
            if names[:3] == ["return", var, ";"]:
                yield scope, mapping
                return
            if names[:3] == ["return", "[", ";"]:
                returned = {}
                for pair in _split(program[1][2]):
                    if _names(pair) == ["...", var]:
                        returned.update(mapping)
                    elif len(pair) >= 3 and pair[1][0] == "=>" and _literal(pair[0][0]):
                        returned[_literal(pair[0][0])] = pair
                    else:
                        raise ValueError()
                yield scope, returned
                return
            if names[:3] == ["if", "(", "{"]:
                guard = [t[0] for t in program[1][2]]
                if _contains(program[1][2], var):
                    raise ValueError()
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
            if _detached(op, var):
                continue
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


def _names(tokens):
    return [node[0] for node in tokens]


def _guarded_keys(methods, loop, target):
    """Recognize a literal dispatch table adding missing rules for supplied inputs."""
    source = loop[1][2]
    if (len(source) != 8 or _names(source[:5]) != ["$this", "->", "all", "(", "as"]
            or source[3][2] or source[6][0] != "=>" or not source[5][0].startswith("$")):
        raise ValueError()
    field = source[5][0]
    statements = loop[2][2]
    ignored = set()
    while len(statements) > 3 and _names(statements[:3]) == ["if", "(", "{"]:
        guard = _names(statements[1][2])
        if (_names(statements[2][2]) != ["continue", ";"] or guard[:-1] not in
                ([field, "=", "="], [field, "=", "=", "="]) or not _literal(guard[-1])):
            raise ValueError()
        ignored.add(_literal(guard[-1]))
        statements = statements[3:]
    if _names(statements) != ["if", "(", "{"]:
        raise ValueError()
    guard, update = statements[1][2], statements[2][2]
    if (len(guard) != 9 or _names(guard[:7]) != ["isset", "(", "&", "&", "!", "$this", "->"]
            or guard[8][0] != "(" or _names(guard[8][2]) != [field, ",", target]
            or _names(update) != [target, "=", "$this", "->", "{", "(", ";"]
            or _names(update[4][2]) != [field] or _names(update[5][2]) != [target]):
        raise ValueError()
    lookup = guard[1][2]
    if (len(lookup) != 4 or _names(lookup[:2]) != ["self", "::"]
            or lookup[3][0] != "[" or _names(lookup[3][2]) != [field]):
        raise ValueError()
    # Check the merge guard itself. A name suggesting deduplication is insufficient.
    parameters, check = methods[guard[7][0]]
    args = list(_split(parameters))
    if len(args) != 2:
        raise ValueError()
    key, values = (part[-1][0] for part in args)
    while _names(check[:3]) == ["if", "(", "{"]:
        cond = _names(check[1][2])
        if cond[:-1] != [key, "=", "=", "="] or not _literal(cond[-1]):
            raise ValueError()
        ignored.add(_literal(cond[-1]))
        check = check[3:]
    if (_names(check) != ["return", "array_key_exists", "(", ";"]
            or _names(check[2][2]) != [key, ",", values]):
        raise ValueError()
    entries, _, _ = methods.constants[lookup[2][0]]
    if _names(entries) != ["["]:
        raise ValueError()
    fields = {}
    for pair in _split(entries[0][2]):
        label = _literal(pair[0][0])
        if not label or _names(pair[1:]) != ["=>", "true"] or label in fields or len(fields) >= 64:
            raise ValueError()
        if label not in ignored:
            fields[label] = [pair[0][1], guard[0][1], update[0][1], check[0][1]]
    return fields


def _delegated_map(index, file, methods, body):
    """Trace a simple pass-through accumulator and a bounded private method dispatch."""
    call = body[-6:]
    if (len(call) != 6 or _names(call[:3]) != ["return", "$this", "->"]
            or _names(call[4:]) != ["(", ";"] or len(call[4][2]) != 1
            or not call[4][2][0][0].startswith("$") or _contains(body[:-6], "return")):
        raise ValueError()
    src, scope = file, methods
    name = call[3][0]
    if name not in scope:
        src, scope = _definition(index, file, methods, methods.parent, "class")
    if scope.ambiguous or name not in scope:
        raise ValueError()
    params, wrapper = scope[name]
    if (not params or len(wrapper) != 10 or not wrapper[0][0].startswith("$")
            or _names(wrapper[1:7]) != ["=", params[-1][0], ";", "foreach", "(", "{"]
            or _names(wrapper[7:]) != ["return", wrapper[0][0], ";"]):
        raise ValueError()
    fields = _guarded_keys(scope, wrapper[4:7], wrapper[0][0])
    # Observe every possible local map before considering conditional additions.
    local = body[:-6] + [call[0], call[4][2][0], call[-1]]
    paths = _branches(local)
    existing = {key for _, mapping in paths for key in mapping}
    extra = []
    for field, anchors in fields.items():
        if field in existing or field not in scope or field not in scope.private or not _safe(field):
            continue
        args, block = scope[field]
        statements = list(_split(block, ";"))
        if (not args or len(statements) < 2 or len(list(_split(args))) != 1
                or _names(statements[-1]) != ["return", args[-1][0]]
                or not all(_detached(s, args[-1][0]) for s in statements[:-2])):
            continue
        write = statements[-2]
        if (len(write) < 4 or _names(write[:3]) != [args[-1][0], "[", "="]
                or len(write[1][2]) != 1 or _literal(write[1][2][0][0]) != field):
            continue
        # The handler is called only for present keys, never infer a requirement
        # to supply this field. Keep only an explicit nullable directive.
        for text, line, _ in _flatten(write[3:], None):
            if text == "nullable":
                pair = [write[1][2][0], write[2], ("'nullable'", line, None)]
                extra.append((field, src, pair, [(file, call[0][1])],
                              [(src, n) for n in anchors], scope))
                break
    return paths, extra, [(src, wrapper[0][1]), (src, wrapper[-3][1])]


def _shared_rules(paths, operation, gap):
    result = {}
    for i, (scope, mapping) in enumerate(paths):
        for field, pair in mapping.items():
            values = list(_flatten(pair[2:], None))
            for text, _, _ in values:
                result.setdefault((field, text), set()).add(i)
    scopes = {name: {i for i, (s, _) in enumerate(paths) if s == name} for name in ("create", "update")}
    for field in sorted(set().union(*(set(m) for _, m in paths))):
        pairs = []
        for _, mapping in paths:
            if field in mapping and all(mapping[field] is not old for old in pairs):
                pairs.append(mapping[field])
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
        if "required" in common and _guards_presence(t for p in pairs for t, _, _ in _flatten(p[2:], None)):
            common.remove("required")
        gap(pairs[0][0][1])
        for text in common:
            if text.partition(":")[0] not in ("required", "nullable", "unique", "in", "min", "max"):
                continue
            # Keep unit/presence modifiers while anchoring only this directive.
            modifiers = [k for k in common if k in ("numeric", "string", "integer", "decimal", "sometimes")]
            combined = "|".join(modifiers + [text])
            refs = sorted({n for p in pairs for term, n, _ in _flatten(p[2:], None) if term == text})
            yield field, pairs[0][:2] + [("'" + combined + "'", pairs[0][0][1], None)], scope, refs


def php_rules(index, file, action, gap):
    symbols = index.symbols
    for owner, (parent, methods) in index[file].items():
        if methods.kind != "class":
            continue
        if isinstance(methods, _SimpleValidatorMethods):
            yield from _object_rules(file, owner, methods, gap)
        inherited = index.inherited.get(id(methods))
        if "rules" not in methods and not inherited:
            continue
        _, body = (inherited[1] if inherited else methods)["rules"]
        try:
            mapping = _request_map(index, file, methods, symbols, gap, inherited)
            items = [(key, src, pair, chain, action(owner), refs, owner_scope, record)
                     for key, (src, pair, chain, refs, owner_scope, record) in mapping.items()]
        except ValueError:
            if inherited:
                gap(file, methods.line, "dynamic-inherited-request")
                continue
            gap(file, body[0][1], "dynamic-request")
            try:
                delegated, linked = [], []
                if len(body) >= 6 and _names(body[-6:-3]) == ["return", "$this", "->"]:
                    paths, delegated, linked = _delegated_map(index, file, methods, body)
                    gap(file, body[-6][1], "input-dependent-dispatch")
                else:
                    paths = _branches(body)
                items = [(field, file, pair, [], scope, [(file, n) for n in refs] + linked, methods, None)
                         for field, pair, scope, refs in _shared_rules(
                             paths, action(owner), lambda line: gap(file, line, "check-branch-scope"))]
                items += [(key, src, pair, chain, action(owner), refs, owner_scope, None)
                          for key, src, pair, chain, refs, owner_scope in delegated]
            except (ValueError, KeyError):
                continue

        usage = index.references.get(id(methods), [])
        string_fields = _string_inputs(methods)
        routes = _route_inputs(file, methods, symbols)

        def resolve(receiver, name, supplied):
            src, cls, via = definition, owner_scope, []
            if receiver == "$this" and name not in cls.private:
                src, cls = file, methods
            try:
                if receiver == "parent":
                    src, cls, via = _ancestor(index, src, cls, name)
                else:
                    src, cls, via = _local_method(index, src, cls, name)
                values = _helper(*cls[name], supplied, lambda arg: _builder(index, src, cls, arg))
                if values:
                    for value, line, _, *additional in values:
                        yield value, line, src, via, *additional
                    return
            except ValueError:
                pass
            gap(file, body[0][1], "dynamic-helper")

        for field, definition, pair, chain, operation, refs, owner_scope, record in items:
            contact = field in ("phone", "address", "email", "mobile", "username")
            flag = re.fullmatch(r"(?:default|use|has|is)_(?:email|phone|address|mobile)", field)
            if not (contact or flag or
                    all(k == "*" or _safe(k) for k in field.split(".")) and len(field) <= 128):
                continue
            evidence = set(chain[1:]) | set(refs) | set(routes.get(field, []))
            if chain and definition == file:
                evidence.add(chain[0])
                chain = []
            elif chain:
                evidence.add((definition, pair[0][1]))

            def enum(tokens):
                if len(tokens) != 5 or [x[0] for x in tokens[1::2]] != ["::", "->"] or tokens[4][0] != "name":
                    return None
                try:
                    origin, member = _definition(index, definition, owner_scope, tokens[0][0], "enum")
                    case = tokens[2][0]
                    if case in member.cases:
                        return case, (origin, member.cases[case])
                except ValueError:
                    pass
                return None

            def limit(owner_name, constant):
                try:
                    expr = [(owner_name,), ("::",), (constant,)]
                    raw, links = symbols.lookup(definition, owner_scope, expr)
                    if re.fullmatch(r"0|[1-9][0-9]{0,11}", raw):
                        return raw, links
                except (ValueError, KeyError):
                    pass
                return None

            pieces = list(_flatten(pair[2:], resolve, enum, limit,
                                   lambda arg: _builder(index, definition, owner_scope, arg)))
            bound_rules = []
            if isinstance(record, tuple) and len(pair) == 3 and pair[2][0] == "[":
                for arg in _split(pair[2][2]):
                    rule = _record_unique(owner_scope, arg, record, field)
                    if rule:
                        bound_rules.append((rule, arg[2][1], None, [(definition, arg[5][1])]))
                pieces.extend(bound_rules)
            current = False
            if (operation == "update" and not pieces and len(pair) == 8 and pair[3][0] == "."
                    and _names(pair[5:]) == ["::", "id", "("] and not pair[7][2]
                    and not owner_scope.ambiguous
                    and owner_scope.resolve(pair[4][0]) == "Illuminate\\Support\\Facades\\Auth"):
                raw = _literal(pair[2][0])
                tokens = raw[:-1].split("|")
                if (raw.endswith(",") and "regex:" not in raw and
                        re.fullmatch(r"unique:\w+," + re.escape(field), tokens[-1])):
                    pieces = [(term, pair[2][1], None) for term in tokens]
                    current = True
                    gap(definition, pair[0][1], "check-unique-exception")
            if not pieces and action(owner) == "update":
                pieces = _format_update(pair[2:])
                if pieces:
                    gap(definition, pair[0][1], "check-unique-exception")
            if not pieces or _conditional(pair[2:]) or _static_prefix(pair[2:]):
                gap(definition, pair[0][1], "dynamic-rule")
            expanded = []
            for piece in pieces:
                if piece[0].startswith("between:"):
                    text, *rest = piece
                    bounds = re.fullmatch(r"between:(-?\d{1,20}),(-?\d{1,20})", text)
                    if bounds and int(bounds[1]) <= int(bounds[2]):
                        expanded.extend([("min:" + bounds[1], *rest), ("max:" + bounds[2], *rest)])
                    else:
                        gap(definition, pair[0][1], "dynamic-range")
                else:
                    expanded.append(piece)
            pieces = expanded
            kinds = {x[0] for x in pieces}
            for piece in pieces:
                text, line, src, *extra = piece
                refs = evidence.union(*extra)
                kind, _, arg = text.partition(":")
                if kind in ("required", "nullable") and not arg:
                    if kind == "required" and _guards_presence(kinds):
                        gap(src or definition, line, "conditional-presence")
                        continue
                    value = True
                elif kind == "unique" and re.fullmatch(r"\w+(?:,\w+)?", arg):
                    value = True
                elif kind == "scoped_unique" and extra and extra[-1] and not arg:
                    value = True
                    gap(src or definition, line, "check-unique-filter")
                elif kind in ("min", "max") and re.fullmatch(r"-?\d{1,20}", arg):
                    numeric = any(x in {"numeric", "integer", "decimal"} or
                                  re.fullmatch(r"decimal:\d{1,5}(?:,\d{1,5})?", x) for x in kinds)
                    if numeric and "string" in kinds or kinds.intersection({"file", "image", "array"}):
                        gap(definition, pair[0][1], "ambiguous-measure")
                        continue
                    if "string" in kinds:
                        kind += "_length"
                    elif field in string_fields and not numeric:
                        refs.add((file, string_fields[field]))
                        gap(file, string_fields[field], "check-conversion-scope")
                        kind += "_length"
                    elif not numeric:
                        gap(definition, pair[0][1], "ambiguous-measure")
                        continue
                    value = int(arg)
                elif kind == "in" and not contact and arg and len(arg) <= 512 and (not flag or set(arg.split(",")) <= {"0", "1"}):
                    kind, value = "choices", arg.split(",")
                else:
                    continue
                if src or line != pair[0][1]:
                    refs.add((src or definition, line))
                item = dict(owner=owner, field=field, line=chain[0][1] if chain else pair[0][1],
                           action=operation, layer="request", rule=kind, value=value,
                           references=sorted(refs), consumers=usage)
                if bound_rules and kind == "unique" and record[-1] != "none" and piece in bound_rules:
                    item["unique_scope"] = record[-1]
                if current and kind == "unique":
                    item["unique_scope"] = "ignore-current"
                yield item
