"""Local, read-only source evidence. An observed call site does not prove execution.

Definitions and unresolved symbols are qualified by the relative source path.
Explicit schema-qualified table names remain qualified. Assumed conventional
foreign keys are search hints only. Never run application or migration code.
"""
import ast
from collections import Counter
import re


SUPPORTED = {".py", ".php", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".sql"}
_NAME = re.compile(r"[A-Za-z_][A-Za-z_0-9]{0,127}")
_DOTTED = re.compile(r"[A-Za-z_][A-Za-z_0-9]*(?:\.[A-Za-z_][A-Za-z_0-9]*)*")
_MODULE = re.compile(r"(?:#[A-Za-z0-9_]|[@./A-Za-z0-9_])[@./A-Za-z0-9_:-]{0,190}")


def _local(kind, path, name):
    return f"{kind}:{path}#{name}"


def _column(table, field):
    return f"column:{table}.{field}"


def _terms(node):
    parts = []
    while isinstance(node, ast.Attribute) and len(parts) < 16:
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        return ".".join([node.id] + parts[::-1])
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        if len(node.value) <= 160 and _DOTTED.fullmatch(node.value):
            return node.value
    return ""


def _call_chain(node):
    """Record message names through a chain, never inferring intermediate types."""
    path = []
    for _ in range(24):
        if isinstance(node, ast.Call):
            node = node.func
        elif isinstance(node, ast.Attribute):
            path.append(node.attr)
            node = node.value
        elif isinstance(node, ast.Name):
            return ".".join([node.id] + path[::-1])
        else:
            break
    return ""


def _import_symbol(emit, path, parent, module, name, alias, line):
    if not name.isidentifier():
        return
    imported = "symbol:" + module + "#" + name
    emit(parent, "imports", imported, line)
    if alias and alias != name and alias.isidentifier():
        emit(_local("symbol", path, alias), "binds_to", imported, line)


class _Python(ast.NodeVisitor):
    relations = {"ForeignKey": "belongs_to", "OneToOneField": "one_to_one",
                 "ManyToManyField": "many_to_many", "ParentalKey": "belongs_to",
                 "ParentalManyToManyField": "many_to_many"}

    def __init__(self, path, tree, emit):
        self.path, self.emit = path, emit
        self.scope = [("file:" + path, "", "file")]
        self.classes = Counter(n.name for n in tree.body if isinstance(n, ast.ClassDef))
        self.functions = Counter(n.name for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)))
        self.aliases = {}
        for node in tree.body:
            if isinstance(node, ast.ImportFrom):
                mod = "." * node.level + (node.module or "")
                for entry in node.names:
                    self.aliases[entry.asname or entry.name] = mod + ("." if node.module else "") + entry.name
            elif isinstance(node, ast.Import):
                for entry in node.names:
                    if entry.asname:
                        self.aliases[entry.asname] = entry.name

    def entity(self, name):
        if self.classes[name] == 1:
            return _local("class", self.path, name)
        head, sep, tail = name.partition(".")
        if head in self.aliases:
            return "class:" + self.aliases[head] + sep + tail
        if sep:
            return "class:" + name
        return _local("class", self.path, name)

    def visit_Import(self, node):
        for entry in node.names:
            self.emit(self.scope[-1][0], "imports", "module:" + entry.name, node.lineno)

    def visit_ImportFrom(self, node):
        mod = "." * node.level + (node.module or "")
        for entry in node.names:
            suffix = entry.name if not node.module else ""
            self.emit(self.scope[-1][0], "imports", "module:" + mod + suffix, node.lineno)
            _import_symbol(self.emit, self.path, self.scope[-1][0], mod, entry.name, entry.asname,
                           getattr(entry, "lineno", node.lineno))

    def declare(self, node, kind):
        parent, outer, _ = self.scope[-1]
        name = outer + "." + node.name if outer else node.name
        symbol = _local(kind, self.path, name)
        self.emit(parent, "defines", symbol, node.lineno)
        self.scope.append((symbol, name, kind))
        for stmt in node.body:
            self.visit(stmt)
        self.scope.pop()
        return symbol

    def visit_ClassDef(self, node):
        symbol = self.declare(node, "class")
        for base in node.bases:
            name = _terms(base)
            if name:
                self.emit(symbol, "extends", self.entity(name), base.lineno)
        for stmt in node.body:
            if isinstance(stmt, ast.ClassDef) and stmt.name == "Meta":
                for entry in stmt.body:
                    if (isinstance(entry, ast.Assign) and len(entry.targets) == 1
                            and _terms(entry.targets[0]) == "db_table" and isinstance(entry.value, ast.Constant)):
                        table = _terms(entry.value)
                        if table:
                            self.emit(symbol, "maps_to", "table:" + table, entry.lineno)
            if not isinstance(stmt, (ast.Assign, ast.AnnAssign)) or not isinstance(stmt.value, ast.Call):
                continue
            call = stmt.value
            rel = self.relations.get(_terms(call.func).split(".")[-1])
            if not rel:
                continue
            arg = call.args[0] if call.args else next((k.value for k in call.keywords if k.arg == "to"), None)
            target = _terms(arg)
            if target:
                dest = symbol if target == "self" else self.entity(target)
                self.emit(symbol, rel, dest, call.lineno)

    def visit_FunctionDef(self, node):
        self.declare(node, "method" if self.scope[-1][2] == "class" else "function")

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Call(self, node):
        direct = _terms(node.func)
        name = direct or _call_chain(node.func)
        parent = self.scope[-1][0]
        if name:
            if (direct and name.count(".") == 1 and name.startswith(("self.", "cls."))
                    and len(self.scope) > 2 and self.scope[-2][2] == "class"):
                edge = _local("method", self.path, self.scope[-2][1] + "." + name.split(".", 1)[1])
            elif self.functions[name] == 1:
                edge = _local("function", self.path, name)
            elif self.classes[name] == 1:
                edge = self.entity(name)
            else:
                edge = _local("symbol", self.path, name)
            self.emit(parent, "calls", edge, node.func.end_lineno or node.lineno, "candidate")
        self.generic_visit(node)


# Keep string tokens separate. Never scan a comment or quoted example for declarations.
_STRING = re.compile(r"""'(?:\\.|''|[^'\\])*'|"(?:\\.|""|[^"\\])*"|\x60(?:\\.|[^\x60\\])*\x60""", re.S)
_WORD = re.compile(r"[\w$]+|::|->|=>|\?\.|[^\s]")


_DOLLAR = re.compile(r"\$(?:[A-Za-z_][A-Za-z_0-9]{0,62})?\$")
_HERE = re.compile(r"""<<<[ \t]*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?[ \t]*\r?\n""")


def _lex(source, lang):
    out, lines, match, stack = [], [], {}, []
    closing = {"(": ")", "[": "]", "{": "}"}
    pos, line = 0, 1
    while pos < len(source):
        ch = source[pos]
        if ch.isspace():
            line += int(ch == "\n")
            pos += 1
            continue
        pair = source[pos:pos+2]
        if pair == "/*":
            end = source.find("*/", pos+2)
            if end < 0:
                break
            line += source.count("\n", pos, end+2)
            pos = end+2
            continue
        if (pair == ("--" if lang == "sql" else "//")
                or lang == "php" and ch == "#" and pair != "#["):
            pos = source.find("\n", pos)
            if pos < 0:
                break
            continue
        # Skip SQL function bodies and PHP heredocs, whose contents may
        # themselves be complete example programs or migration statements.
        if lang == "sql" and ch == "$" and (marker := _DOLLAR.match(source, pos)):
            end = source.find(marker.group(), marker.end())
            if end < 0:
                break
            stop = end + len(marker.group())
            line += source.count("\n", pos, stop)
            pos = stop
            continue
        if lang == "php" and source.startswith("<<<", pos) and (marker := _HERE.match(source, pos)):
            seed = marker.group(1)
            stop = re.compile(r"^[ \t]*" + seed + r"\b", re.M).search(source, marker.end())
            if not stop:
                break
            line += source.count("\n", pos, stop.end())
            pos = stop.end()
            continue
        if lang == "sql" and ch == "[":
            end = source.find("]", pos)
            if end < 0:
                break
            token = source[pos:end+1]
        elif ch in "'\"\x60":
            found = _STRING.match(source, pos)
            if not found:
                break
            token = found.group()
        else:
            token = _WORD.match(source, pos).group()
        i = len(out)
        if token in closing:
            stack.append((closing[token], i))
        elif stack and stack[-1][0] == token:
            _, j = stack.pop()
            match[j] = i
        out.append(token)
        lines.append(line)
        line += token.count("\n")
        pos += len(token)
        if i >= 100_000:
            raise ValueError("code token limit")
    return out + [""] * 12, lines + [line] * 12, match


def _literal(token):
    return token[1:-1] if token.startswith(("'", '"')) and _MODULE.fullmatch(token[1:-1]) else ""


def _sql_name(token):
    if token.startswith(("[", '"', "\x60")):
        token = token[1:-1]
    return token if _NAME.fullmatch(token) else ""


def _qualified(tokens, pos):
    name = _sql_name(tokens[pos])
    for _ in range(2):
        if tokens[pos+1] != "." or not _sql_name(tokens[pos+2]):
            break
        name += "." + _sql_name(tokens[pos+2])
        pos += 2
    return name, pos + 1


def _parts(t, pairs, start):
    end = pairs.get(start, start)
    idx = begin = start + 1
    while idx < end:
        if t[idx] == ",":
            if idx > begin:
                yield begin, idx
            begin = idx+1
        idx = pairs.get(idx, idx)+1
    if end > begin:
        yield begin, end


def _hint(emit, table, field, line):
    if field.endswith("_id") and len(field) > 3:
        emit(_column(table, field), "possible_reference", "table:" + field[:-3] + "s", line, "candidate")


def _sql(path, source, emit):
    t, ln, pairs = _lex(source, "sql")
    words = [v.upper() for v in t]
    for i, word in enumerate(words):
        if word != "CREATE":
            continue
        j = i+1
        if words[j] in ("TEMP", "TEMPORARY"):
            j += 1
        if words[j] != "TABLE":
            continue
        j += 1
        if words[j:j+3] == ["IF", "NOT", "EXISTS"]:
            j += 3
        table, j = _qualified(t, j)
        if not table or t[j] != "(" or j not in pairs:
            continue
        emit("file:" + path, "defines", "table:" + table, ln[i])
        fields, linked = {}, set()
        for a, b in _parts(t, pairs, j):
            if words[a] == "CONSTRAINT":
                a += 2
            if a >= b or words[a] in {"CHECK", "PRIMARY", "UNIQUE", "INDEX", "KEY", "EXCLUDE"}:
                continue
            if words[a:a+2] == ["FOREIGN", "KEY"]:
                keys = [_sql_name(t[u]) for u, v in _parts(t, pairs, a+2) if v == u+1]
            else:
                key = _sql_name(t[a])
                if not key:
                    continue
                fields[key] = ln[a]
                emit("table:" + table, "has_column", _column(table, key), ln[a])
                keys = [key]
            if "REFERENCES" not in words[a:b] or not all(keys):
                continue
            target, k = _qualified(t, words.index("REFERENCES", a, b)+1)
            if not target:
                continue
            columns = [_sql_name(t[u]) for u, v in _parts(t, pairs, k) if v == u+1]
            if columns and (len(columns) != len(keys) or not all(columns)):
                continue
            for n, key in enumerate(keys):
                obj = _column(target, columns[n]) if columns else "table:" + target
                emit(_column(table, key), "references", obj, ln[a])
                linked.add(key)
        for key in sorted(fields.keys() - linked):
            _hint(emit, table, key, fields[key])

def _migrations(t, ln, pairs, emit, path):
    fields = set(("id string integer tinyInteger bigInteger mediumInteger smallInteger unsignedSmallInteger "
                  "unsignedBigInteger unsignedInteger text tinyText longText mediumText boolean json jsonb "
                  "dateTime timestamp time date uuid ulid foreignId foreignUuid foreignUlid decimal float "
                  "char enum double binary").split())
    for i, token in enumerate(t):
        if (token != "Schema" or t[i+1] != "::" or t[i+2] not in ("create", "table")
                or t[i+3] != "(" or i+3 not in pairs):
            continue
        name = _literal(t[i+4])
        if not name or not _DOTTED.fullmatch(name):
            continue
        end = pairs[i+3]
        if t[i+2] == "create":
            emit("file:" + path, "defines", "table:" + name, ln[i])
        var = next((v for v in t[i+5:min(i+22, end)] if v.startswith("$")), None)
        if not var:
            continue
        for a in range(i+5, end):
            if t[a:a+2] != [var, "->"] or t[a+3] != "(" or a+3 not in pairs:
                continue
            fun = t[a+2]
            if fun not in fields and fun != "foreign":
                continue
            column = _literal(t[a+4]) or ("id" if fun == "id" and t[a+4] == ")" else "")
            if not _NAME.fullmatch(column):
                continue
            col = _column(name, column)
            if fun != "foreign":
                emit("table:" + name, "has_column", col, ln[a])
            idx = pairs[a+3]+1
            target = ref = ""
            constrained = False
            while idx < end and t[idx] == "->" and idx+2 in pairs:
                arg = _literal(t[idx+3])
                if t[idx+1] == "constrained":
                    constrained = True
                    target = arg
                    if t[idx+4] == ",":
                        ref = _literal(t[idx+5])
                    elif t[idx+4] == ")":
                        ref = "id"
                if t[idx+1] == "references":
                    ref = arg
                if t[idx+1] == "on":
                    target = arg
                idx = pairs[idx+2]+1
            if target and _DOTTED.fullmatch(target) and _NAME.fullmatch(ref):
                emit(col, "references", _column(target, ref), ln[a])
            elif constrained or fun not in ("foreign", "id"):
                _hint(emit, name, column, ln[a])


def _js_members(t, ln, pairs, emit, path, start, end, module):
    """ES named, renamed and default exports. A namespace is not a named import."""
    owner = "file:" + path
    pos = start
    if t[pos] == "type" and pos+1 < end and t[pos+1] != ",":
        pos += 1
    if _NAME.fullmatch(t[pos]):
        # Connect the local binding so impact can traverse from this file to
        # the named variable and on to the module's default export.
        emit(owner, "imports", _local("symbol", path, t[pos]), ln[pos])
        _import_symbol(emit, path, owner, module, "default", t[pos], ln[pos])
        pos += 1
        if t[pos] == ",":
            pos += 1
    if t[pos] == "*" and t[pos+1] == "as" and pos+3 == end and _NAME.fullmatch(t[pos+2]):
        emit(_local("symbol", path, t[pos+2]), "binds_to", "module:" + module, ln[pos])
    if t[pos] != "{" or pairs.get(pos) != end-1:
        return
    for a, b in _parts(t, pairs, pos):
        if t[a] == "type" and b-a > 1 and t[a+1] != "as":
            a += 1
        if b-a == 1:
            alias = None
        elif b-a == 3 and t[a+1] == "as":
            alias = t[a+2]
        else:
            continue
        _import_symbol(emit, path, owner, module, t[a], alias, ln[a])


def _imports(t, ln, pairs, path, php, emit):
    scope, aliases = 0, {}
    for i, word in enumerate(t):
        module = ""
        if word == "{":
            scope += 1
        elif word == "}":
            scope -= 1
        elif php and word == "use" and scope == 0:
            j = i+1
            if t[j] in ("const", "function"):
                j += 1
            parts = []
            while _NAME.fullmatch(t[j]) and len(parts) < 20:
                parts.append(t[j])
                if t[j+1] != "\\":
                    break
                j += 2
            if parts and t[j+1] in (";", "as"):
                module = ".".join(parts)
                aliases[t[j+2] if t[j+1] == "as" else parts[-1]] = module
        elif not php and word == "import":
            if t[i+1] == "(":
                if t[i+3] == ")":
                    module = _literal(t[i+2])
            elif _literal(t[i+1]):
                module = _literal(t[i+1])
            else:
                j = i+1
                while j < min(i+24, len(t)-1) and t[j] not in (";", "from", "import"):
                    j = pairs.get(j, j)+1
                if t[j] == "from":
                    module = _literal(t[j+1])
                    if module:
                        _js_members(t, ln, pairs, emit, path, i+1, j, module)
        elif (not php and word == "require" and t[i-1] != "."
              and t[i+1] == "(" and t[i+3] == ")"):
            module = _literal(t[i+2])
        if module:
            emit("file:" + path, "imports", "module:" + module, ln[i])
    return aliases


def _body(t, pairs, pos):
    """Find the body of an implementation without crossing a later declaration."""
    if t[pos] == "<":
        end = next((k for k in range(pos+1, min(pos+48, len(t)-1)) if t[k] == ">"), None)
        if end is None:
            return None
        pos = end+1
    if t[pos] != "(" or pos not in pairs:
        return None
    pos = pairs[pos]+1
    if t[pos] == ":":
        pos += 1
        for _ in range(28):
            if t[pos] in ("", ";", "function", "class", "export"):
                return None
            if t[pos] == "{":
                break
            pos = pairs.get(pos, pos)+1
    return pos if t[pos] == "{" and pos in pairs else None


_CONTROL = set(("if for foreach while switch catch match return throw isset unset echo function "
                "include require require_once import typeof class new super else do with").split())


def _brace(path, source, php, emit):
    t, ln, pairs = _lex(source, "php" if php else "js")
    aliases = _imports(t, ln, pairs, path, php, emit)
    namespace = ""
    if php:
        _migrations(t, ln, pairs, emit, path)
        if t.count("namespace") == 1:
            i = t.index("namespace")+1
            parts = []
            while _NAME.fullmatch(t[i]) and len(parts) < 20:
                parts.append(t[i])
                if t[i+1] != "\\":
                    break
                i += 2
            if parts and t[i+1] == ";":
                namespace = ".".join(parts)
    opens = {end: begin for begin, end in pairs.items() if t[begin] == "("}
    functions, classes, starts = Counter(), Counter(), {}
    stack = [("file:" + path, "", "file", len(t))]
    declarations, sites = set(), []

    def entity(name):
        if name in aliases:
            return "class:" + aliases[name]
        return _local("class", path, name)

    for i, word in enumerate(t[:-12]):
        while i >= stack[-1][3]:
            stack.pop()
        if i in starts:
            stack.append(starts[i])
        caller, prefix, scope, _ = stack[-1]
        if word == "class" and _NAME.fullmatch(t[i+1]) and t[i-1] not in ("::", "."):
            name = t[i+1]
            pos = next((k for k in range(i+2, min(i+40, len(t))) if t[k] in ("{", ";")), None)
            if pos is not None and pos in pairs:
                full = prefix + "." + name if prefix else name
                cls = _local("class", path, full)
                starts[pos] = (cls, full, "class", pairs[pos])
                classes[name] += 1
                emit(caller, "defines", cls, ln[i])
                if namespace and scope == "file":
                    emit(cls, "exports_as", "class:" + namespace + "." + name, ln[i])
                if t[i+2] == "extends" and _NAME.fullmatch(t[i+3]) and t[i+4] not in (".", "\\", "("):
                    emit(cls, "extends", entity(t[i+3]), ln[i])
            continue
        if (php and scope == "class" and word == "$table" and t[i+1] == "="
                and _DOTTED.fullmatch(_literal(t[i+2])) and t[i+3] == ";"):
            emit(caller, "maps_to", "table:" + _literal(t[i+2]), ln[i])
        named = word == "function" and _NAME.fullmatch(t[i+1])
        shorthand = (not php and scope == "class" and _NAME.fullmatch(word) and
                     word not in _CONTROL and t[i-1] not in (".", "=") and t[i+1] == "(")
        arrow = False
        if not php and word in ("const", "let", "var") and _NAME.fullmatch(t[i+1]) and t[i+2] == "=":
            param = i+4 if t[i+3] == "async" else i+3
            delimiter = pairs.get(param, param)+1
            arrow = (t[param] == "(" or _NAME.fullmatch(t[param])) and t[delimiter] == "=>"
        if named or shorthand or arrow:
            n = i+1 if named or arrow else i
            pos = delimiter+1 if arrow else _body(t, pairs, n+1)
            if pos is not None and (arrow or pos in pairs):
                declarations.add(n)
                full = prefix + "." + t[n] if prefix else t[n]
                kind = "method" if scope == "class" else "function"
                symbol = _local(kind, path, full)
                emit(caller, "defines", symbol, ln[i])
                if scope == "file":
                    functions[t[n]] += 1
                if pos in pairs and t[pos] == "{":
                    starts[pos] = (symbol, full, kind, pairs[pos])
                elif arrow:
                    end = pos
                    while end < len(t)-12 and ln[end] == ln[pos] and t[end] not in (";", ",", "}"):
                        end = pairs.get(end, end)+1
                    if pos < end:
                        starts[pos] = (symbol, full, kind, end)
                continue
        if (i in declarations or t[i+1] != "(" or word in _CONTROL or not _NAME.fullmatch(word)
                or t[i-1] == "function"):
            continue
        if (php and scope == "method" and t[i-2:i] == ["$this", "->"]
                and word in ("belongsTo", "hasMany", "hasOne", "belongsToMany")
                and _NAME.fullmatch(t[i+2]) and t[i+3:i+5] == ["::", "class"]):
            predicate = {"belongsTo": "belongs_to", "hasMany": "has_many",
                         "hasOne": "has_one", "belongsToMany": "many_to_many"}[word]
            emit(stack[-2][0], predicate, entity(t[i+2]), ln[i])
        if t[i-1] in ("->", "::", ".", "?."):
            receiver = t[i-2]
            if receiver in ("$this", "this", "self") and scope == "method":
                member = stack[-2][1] + "." + word
                emit(caller, "calls", _local("method", path, member), ln[i], "candidate")
            elif i-2 in opens:
                chain = [word]
                offset = i-2
                for _ in range(12):
                    offset = opens.get(offset, offset+1)-1
                    if offset < 0 or not _NAME.fullmatch(t[offset].lstrip("$")):
                        break
                    chain.append(t[offset])
                    if t[offset-1] not in ("->", "::", ".", "?."):
                        break
                    offset -= 2
                if len(chain) > 1:
                    target = _local("symbol", path, ".".join(reversed(chain)))
                    emit(caller, "calls", target, ln[i], "candidate")
            elif _NAME.fullmatch(receiver.lstrip("$")):
                qualified = aliases.get(receiver, receiver) + "." + word
                target = "method:" + qualified if receiver in aliases else _local("symbol", path, qualified)
                emit(caller, "calls", target, ln[i], "candidate")
        else:
            sites.append((caller, word, ln[i]))
    for caller, name, line in sites:
        if classes[name] == 1 or name in aliases:
            target = entity(name)
        else:
            target = _local("function" if functions[name] == 1 else "symbol", path, name)
        emit(caller, "calls", target, line, "candidate")


def extract(path, source):
    """Extract scoped declarations, candidate calls and declared schema relationships."""
    ext = "." + path.rsplit(".", 1)[-1].lower()
    if ext not in SUPPORTED:
        return []
    if len(source) > 2_000_000:
        raise ValueError("code size limit")
    records = {}

    def emit(subject, predicate, obj, line, method="syntax"):
        if len(records) >= 20_000:
            raise ValueError("code fact limit")
        if max(len(subject), len(obj)) > 512:
            return
        key = subject, predicate, obj, line
        records[key] = dict(subject=subject, predicate=predicate, object=obj,
                            at=f"line:{line}", method=method)

    if ext == ".py":
        tree = ast.parse(source)
        _Python(path, tree, emit).visit(tree)
    elif ext == ".sql":
        _sql(path, source, emit)
    else:
        _brace(path, source, ext == ".php", emit)
    return list(records.values())

def _relative(path, target):
    parts = path.split("/")[:-1]
    for step in target.split("/"):
        if step == "..":
            if not parts:
                return ""
            parts.pop()
        elif step and step != ".":
            parts.append(step)
    return "/".join(parts)


def links(documents):
    """Rebuild candidate file edges after every edit. No package or runtime lookup.

    Resolve a JS relative specifier only within its directory tree, Python
    modules by package-relative path or unique dotted suffix, and PHP classes
    through explicit namespace declarations. Ambiguous destinations stay open.
    """
    from collections import defaultdict

    py, php = defaultdict(set), defaultdict(set)
    for file, doc in documents.items():
        if file.endswith(".py"):
            parts = file[:-3].split("/")
            if parts[-1] == "__init__":
                parts.pop()
            for i in range(max(0, len(parts)-16), len(parts)-1):
                py[".".join(parts[i:])].add(file)
        if file.endswith(".php"):
            for row in doc["claims"]:
                if row.get("predicate") == "exports_as" and row.get("method") == "syntax":
                    php[row["object"]].add(file)
    for file, doc in documents.items():
        suffix = "." + file.rsplit(".", 1)[-1].lower()
        if suffix not in SUPPORTED or suffix == ".sql":
            continue
        for row in doc["claims"]:
            if (row.get("predicate") != "imports" or row.get("method") != "syntax"
                    or not row.get("object", "").startswith("module:")):
                continue
            module = row["object"][7:]
            if not module or len(module) > 191:
                continue
            if suffix == ".php":
                targets = php.get("class:" + module, ())
            elif suffix == ".py":
                if module.startswith("."):
                    tail = module.lstrip(".")
                    prefix = "../" * (len(module)-len(tail)-1)
                    root = _relative(file, prefix + tail.replace(".", "/"))
                    if not root:
                        continue
                    targets = {n for n in (root+".py", root+"/__init__.py") if n in documents}
                else:
                    targets = py.get(module, ())
            elif module.startswith(("./", "../")):
                root = _relative(file, module)
                if not root:
                    continue
                extensions = (".js", ".mjs", ".cjs", ".ts", ".jsx", ".tsx")
                if root.endswith(extensions):
                    targets = {root} if root in documents else set()
                else:
                    targets = {base+ext for ext in extensions for base in (root, root+"/index")
                               if base+ext in documents}
            else:
                continue
            if len(targets) != 1 or file in targets:
                continue
            subject = "file:" + file
            target = "file:" + next(iter(targets))
            yield (dict(subject=subject, predicate="depends_on", object=target, method="candidate"),
                   dict(file=file, at=row["at"], sha256=doc["sha256"]))
