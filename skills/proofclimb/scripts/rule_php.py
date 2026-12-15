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
        if name.startswith("\\"):
            return name[1:]
        root, separator, tail = name.partition("\\")
        return self.imports.get(root, (self.namespace + "\\" + root).lstrip("\\")) + separator + tail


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
    unsupported = sum(t[0] == "namespace" for t in nodes) > 1
    for statement in _split(nodes, ";"):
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
        parent = tail[1][0] if len(tail)>1 and tail[0][0] == "extends" else ""
        methods = _SimpleValidatorMethods() if simple else _Methods()
        methods.kind, methods.namespace, methods.imports = t[0], namespace, imports
        methods.identity = (namespace + "\\" + name).lstrip("\\")
        methods.cases, methods.traits, methods.constants = {}, [], {}
        methods.parent, methods.ambiguous = parent, unsupported or name in result
        methods.private, methods.static, methods.protected = set(), set(), set()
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
                    if item[0][0] in ("int", "string"):
                        item = item[1:]
                    if len(item) < 3 or item[1][0] != "=":
                        continue
                    constant, line, _ = item[0]
                    if constant in methods.constants:
                        methods.ambiguous = True
                    methods.constants[constant] = item[2:], line, public
            if n[0] == "case" and j+2 < len(body) and body[j+2][0] in (";", "="):
                methods.cases[body[j+1][0]] = n[1]
            if n[0] != "function" or j+2 >= len(body) or body[j+2][0] != "(":
                continue
            block = next((k for k in body[j+3:j+20] if k[0] in ("{", ";")), None)
            if block and block[2]:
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
    if len(parts) < 2 or not re.fullmatch(r"exists:\w+(?:,\w+)*,", parts[-1]):
        return []
    # Only property access, zero-argument getters, literal indices and extra
    # lookup columns are permitted after the incomplete exists directive.
    cursor = 1
    while cursor < len(expr):
        if expr[cursor][0] != "." or cursor+1 == len(expr):
            return []
        term = expr[cursor+1][0]
        cursor += 2
        if re.fullmatch(r",\w+,", _literal(term)):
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
                        yield "in:" + ",".join(name for name, _ in options), arg[0][1], None, [
                            ref for _, ref in options]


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
    matches = index.lookup.get((kind, identity), ())
    if len(matches) > 1:
        matches = [(f, item) for f, item in matches if f.split("/")[0] == file.split("/")[0]]
    if len(matches) != 1:
        raise ValueError()
    return matches[0]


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
    if "required" in common and "sometimes" in a.keys() | b.keys():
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


def _map_intersection(left, right):
    """Unknown winners must still shadow earlier entries in a later array_merge."""
    result = {}
    for key in sorted(left.keys() | right.keys()):
        a, b = left.get(key), right.get(key)
        if not a or not b:
            result[key] = None
            continue
        src, pair, chain, refs, scope = a
        directives, _ = _common_literals(pair[2:], b[1][2:])
        if not directives:
            result[key] = None
            continue
        supported = [(src, pair[0][1]), (b[0], b[1][0][1])] + b[2] + b[3]
        result[key] = src, pair[:2] + directives, chain, refs + supported, scope
    return result


def _request_map(index, file, methods, symbols, gap=None):
    """Resolve a bounded subset of PHP maps with last-key-wins and explicit removals."""
    if gap is None:
        gap = lambda *args: None
    budget = [96]

    def resolve(expr, src, scope, path, chain, variables, prefix):
        budget[0] -= 1
        if budget[0] < 0 or len(path) > 8 or not expr:
            raise ValueError()
        def child(part):
            return resolve(part, src, scope, path, chain, variables, prefix)

        names = _names(expr)
        arms = _ternary(expr)
        if arms:
            gap(src, expr[0][1], "conditional-map")
            return _map_intersection(child(arms[0]), child(arms[1]))
        if names == ["["]:
            result = {}
            for pair in _split(expr[0][2]):
                if prefix and pair[0][0].startswith('"' + prefix[0]):
                    raw, line, _ = pair[0]
                    key = prefix[1] + raw[len(prefix[0])+1:-1]
                    if re.fullmatch(r"[a-zA-Z0-9_.]+", key):
                        pair = [("'" + key + "'", line, None)] + pair[1:]
                field, pair, refs = symbols.entry(src, scope, pair)
                exprs = variables.get(pair[2][0], []) if len(pair) == 3 else pair[2:]
                options = _ternary(exprs)
                if options:
                    gap(src, pair[0][1], "conditional-directives")
                    common, lines = _common_literals(*options)
                    refs.extend((src, n) for n in lines)
                    pair = pair[:2] + common
                result[field] = src, pair, chain, refs, scope
            return result
        if names == ["array_merge", "("]:
            result = {}
            for part in _split(expr[1][2]):
                result.update(child(part))
            return result
        if "+" in names and names.count("+") == 1:
            pivot = names.index("+")
            # PHP array union preserves the left value on a collision.
            return {**child(expr[pivot+1:]), **child(expr[:pivot])}
        if (len(names) != 4 or names[3] != "(" or expr[3][2]
                or names[1] != "::" and names[:2] != ["$this", "->"]):
            raise ValueError()
        receiver, name = names[0], names[2]
        if receiver == "parent" and scope.parent:
            target, cls = _definition(index, src, scope, scope.parent, "class")
        elif receiver == "static":
            # A declaration candidate on the concrete owner only. Never pick an
            # inherited or overridden method by guessing a runtime receiver.
            if (scope is not methods or scope.kind != "class" or scope.abstract
                    or name not in scope.static or scope.ambiguous
                    or len(index.lookup.get(("class", scope.identity), ())) != 1):
                raise ValueError()
            gap(src, expr[0][1], "check-late-static-binding")
            target, cls = src, scope
        elif receiver not in ("$this", "self"):
            candidates = index.lookup.get(("class", scope.resolve(receiver)), ())
            if len(candidates) != 1 or scope.ambiguous:
                raise ValueError()
            target, cls = candidates[0]
            if (cls.ambiguous or name not in cls.static
                    or cls is not scope and (name in cls.private or name in cls.protected)):
                raise ValueError()
        elif name in scope:
            target, cls = src, scope
        elif receiver == "$this" and scope.kind == "trait" and name in methods:
            target, cls = file, methods
        else:
            candidates = [_definition(index, src, scope, trait, "trait") for trait in scope.traits]
            options = [(f, obj) for f, obj in candidates if name in obj]
            if len(options) != 1:
                raise ValueError()
            target, cls = options[0]
        if name not in cls or (target, name) in path:
            raise ValueError()
        return method(target, cls, name, path + [(target, name)], chain + [(src, expr[0][1])])

    def method(src, scope, name, path, chain):
        params, body = scope[name]
        default = _optional_prefix(params) if chain else None
        if default and _contains(body, params[-3][0]):
            raise ValueError()
        if chain and "if" in _names(body) and "return" in _names(body) and "[" in _names(body):
            paths = _branches(body)
            gap(src, body[0][1], "conditional-helper-map")
            result = {}
            for field in sorted(set().union(*(set(m) for _, m in paths))):
                entries = [m.get(field) for _, m in paths]
                result[field] = ((src, entries[0], chain, [], scope)
                                 if all(entries) and all(p == entries[0] for p in entries) else None)
            return result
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
            result = resolve(prefix[0][2:], src, scope, path, chain, {}, default)
            for change in prefix[1:]:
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
        variables = {statement[0][0]: statement[2:] for statement in prefix}
        return resolve(value, src, scope, path, chain, variables, default)

    result = method(file, methods, "rules", [(file, "rules")], [])
    return {key: value for key, value in result.items() if value}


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


class PHPIndex(dict):
    """Index typed consumers and class identities once per linked snapshot."""
    def link(self):
        self.symbols = _Constants(self)
        self.references = {}
        lookup = {}
        for file, data in self.items():
            for _, scope in data.values():
                lookup.setdefault((scope.kind, scope.identity), []).append((file, scope))
        self.lookup = lookup
        declared = {ident for (kind, ident), items in lookup.items()
                    if kind == "class" and any("rules" in m for _, m in items)}
        if not declared:
            return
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
        if any(any(t == "sometimes" for t, _, _ in _flatten(p[2:], None)) for p in pairs) and "required" in common:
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
        if "rules" not in methods:
            continue
        _, body = methods["rules"]
        try:
            mapping = _request_map(index, file, methods, symbols, gap)
            items = [(key, src, pair, chain, action(owner), refs, owner_scope)
                     for key, (src, pair, chain, refs, owner_scope) in mapping.items()]
        except ValueError:
            gap(file, body[0][1], "dynamic-request")
            try:
                delegated, linked = [], []
                if len(body) >= 6 and _names(body[-6:-3]) == ["return", "$this", "->"]:
                    paths, delegated, linked = _delegated_map(index, file, methods, body)
                    gap(file, body[-6][1], "input-dependent-dispatch")
                else:
                    paths = _branches(body)
                items = [(field, file, pair, [], scope, [(file, n) for n in refs] + linked, methods)
                         for field, pair, scope, refs in _shared_rules(
                             paths, action(owner), lambda line: gap(file, line, "check-branch-scope"))]
                items += [(key, src, pair, chain, action(owner), refs, owner_scope)
                          for key, src, pair, chain, refs, owner_scope in delegated]
            except (ValueError, KeyError):
                continue

        usage = index.references.get(id(methods), [])
        string_fields = _string_inputs(methods)
        routes = _route_inputs(file, methods, symbols)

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

        for field, definition, pair, chain, operation, refs, owner_scope in items:
            contact = field in ("phone", "address", "email", "mobile")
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

            pieces = list(_flatten(pair[2:], resolve, enum, limit))
            if not pieces and action(owner) == "update":
                pieces = _format_update(pair[2:])
                if pieces:
                    gap(definition, pair[0][1], "check-unique-exception")
            if not pieces or _conditional(pair[2:]) or _static_prefix(pair[2:]):
                gap(definition, pair[0][1], "dynamic-rule")
            kinds = {x[0] for x in pieces}
            for text, line, src, *extra in pieces:
                refs = evidence.union(*extra)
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
                        refs.add((file, string_fields[field]))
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
                if src or line != pair[0][1]:
                    refs.add((src or definition, line))
                yield dict(owner=owner, field=field, line=chain[0][1] if chain else pair[0][1],
                           action=operation, layer="request", rule=kind, value=value,
                           references=sorted(refs), consumers=usage)
