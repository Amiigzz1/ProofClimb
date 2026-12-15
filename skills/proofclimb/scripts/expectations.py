"""Find explicit, independent field expectations without running project code.

This deliberately narrow recognizer does not prove that a test runs or that a
requirement applies to every operation. Keep operation and evidence scope visible.
"""
import ast
from collections import Counter, OrderedDict, deque
import hashlib
import os
from pathlib import Path
import re
import stat
from threading import Lock

from fixture_plan import _safe


_SKIP = re.compile(r"node_modules|vendor|third[_-]?party|deps|dist|out|build|cache|artifacts|coverage|"
                   r"venv|__pycache__|fixtures?|snapshots?|generated|tmp|temp|logs|target", re.I)
_EXCLUDE = re.compile(r"(?:^|[. _-])(?:credentials?|secrets?|tokens?|private|passwords?|env|keys?|"
                      r"archive[ds]?|history|old|legacy|obsolete|drafts?|examples?|deprecated|"
                      r"releases?|changelog|changes?|migrations?|backups?|snap|generated)(?:[. _-]|$)", re.I)
_TEST = re.compile(r"(?:^|[/._-])(?:__tests__|tests?|specs?|e2e)(?:[/._-]|$)|(?:Test|Spec)s?\.")
_HEADING = re.compile(r"\b(?:history|historical|old|legacy|deprecated|obsolete|former|examples?|drafts?|"
                      r"proposed|changelog|archive|migration|removed|previous|release|"
                      r"قديم|أمثلة|مسودة|سابق|تاريخ)\b", re.I)
_MAX_FILES, _MAX_BYTES, _MAX_ENTRIES = 2048, 16 << 20, 40000
_MAX_FILE, _MAX_DEPTH, _MAX_PROOFS = 256 << 10, 20, 32
_DOC_EXT = (".md", ".mdx", ".txt", ".rst")
_TEST_EXT = (".py", ".php", ".js", ".ts", ".jsx", ".tsx", ".go")
_CACHE = OrderedDict()
_LOCK = Lock()


def _ordinary(info):
    return not stat.S_ISLNK(info.st_mode) and not (
        getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))


def _sources(root, scanned, gaps, *, rules=False):
    root = Path(root).absolute()
    if not _ordinary(root.lstat()) or not root.is_dir():
        raise ValueError("Choose a regular local project directory")
    root = root.resolve(strict=True)
    queue = deque([(root, 0, "")])
    while queue:
        folder, depth, prefix = queue.popleft()
        try:
            if not _ordinary(folder.lstat()) or folder.resolve(strict=True) != folder:
                raise ValueError()
            with os.scandir(folder) as entries:
                names = []
                for item in entries:
                    if scanned["entries"] >= _MAX_ENTRIES:
                        gaps.add("entry-limit")
                        return
                    scanned["entries"] += 1
                    name = item.name
                    if name.startswith(".") or _SKIP.fullmatch(name):
                        continue
                    # Filter irrelevant regular files before constructing paths.
                    # All selected entries still undergo fresh link and identity checks.
                    ext = os.path.splitext(name)[1].lower()
                    if (item.is_file(follow_symlinks=False) and rules and ext not in (".py", ".php")):
                        continue
                    if (item.is_file(follow_symlinks=False) and not rules and ext not in _DOC_EXT and
                            not (ext in _TEST_EXT and _TEST.search(prefix + name))):
                        continue
                    if not _archived(name):
                        names.append(name)
        except (OSError, ValueError, RuntimeError):
            gaps.add("directory-skipped")
            continue
        for name in sorted(names):
            path = folder / name
            file = prefix + name
            ext = path.suffix.lower()
            try:
                info = path.lstat()
                if not _ordinary(info):
                    scanned["links"] += 1
                    continue
                if stat.S_ISDIR(info.st_mode):
                    if depth >= _MAX_DEPTH:
                        gaps.add("depth-limit")
                    else:
                        queue.append((path, depth + 1, file + "/"))
                    continue
                docs = ext in _DOC_EXT
                if rules and ext not in (".py", ".php"):
                    continue
                if not rules and not docs and not (ext in _TEST_EXT and _TEST.search(file)):
                    continue
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    scanned["links"] += 1
                    continue
                if info.st_size > _MAX_FILE:
                    gaps.add("oversized")
                    continue
                if scanned["files"] >= _MAX_FILES or scanned["bytes"] + info.st_size > _MAX_BYTES:
                    gaps.add("scan-limit")
                    return
                if path.resolve(strict=True) != path:
                    raise ValueError()
                fd = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0))
                with os.fdopen(fd, "rb") as handle:
                    if not os.path.samestat(os.fstat(fd), info):
                        raise ValueError()
                    raw = handle.read(info.st_size + 1)
                    after = os.fstat(fd)
                    if (len(raw) != info.st_size or after.st_nlink != 1 or
                            after.st_mtime_ns != info.st_mtime_ns or after.st_size != info.st_size):
                        raise ValueError()
                scanned["files"] += 1
                scanned["bytes"] += len(raw)
                text = raw.decode("utf-8-sig")
                if "\0" in text:
                    raise ValueError()
            except (OSError, ValueError, RuntimeError):
                gaps.add("unreadable")
                continue
            yield file, hashlib.sha256(raw).hexdigest(), text, "docs" if docs else ext


_DOC = re.compile(
    r"(?:[*`]*)(\w+)\.(\w+)[*`]* (?:must|shall) (not )?be "
    r"(?:(?:saved|stored|persisted) (unchanged|verbatim|exactly as submitted|as submitted|trimmed|"
    r"(?:in )?lowercase|(?:in )?uppercase)|(trimmed|lowercased|uppercased) before (?:saving|storage))", re.I)
_ARABIC = re.compile(
    r"يجب (عدم )?(?:حفظ|تخزين) [`*]*(\w+)\.(\w+)[`*]* "
    r"(كما هو|كما أدخل|دون تغيير|بعد إزالة المسافات من الطرفين|بأحرف صغيرة|بأحرف كبيرة)")


def _documentation(text):
    fence, comment, excluded = None, False, None
    for line, raw in enumerate(text.splitlines(), 1):
        value = raw.strip()
        if comment or "<!--" in value:
            comment = "-->" not in value
            continue
        if fence:
            if value.startswith(fence):
                fence = None
            continue
        if value.startswith(("~~~", "```")):
            fence = value[:3]
            continue
        heading = re.match(r"^(#{1,6})\s+(.+)", value)
        if heading:
            level = len(heading[1])
            if excluded is None or level <= excluded:
                excluded = level if _HEADING.search(heading[2]) else None
            continue
        if excluded or len(value) > 512 or raw.startswith(("    ", "\t")):
            continue
        sentence = re.sub(r"^[-*+] ", "", value.rstrip("."))
        action = None
        for prefix, operation in (("On create, ", "create"), ("On update, ", "update"),
                                  ("عند الإنشاء، ", "create"), ("عند التعديل، ", "update")):
            if sentence.startswith(prefix):
                action, sentence = operation, sentence[len(prefix):]
                break
        match = _DOC.fullmatch(sentence)
        if match:
            table, field, negative, mode, verb = match.groups()
            change = (mode or verb).lower()
            transform = next((v for k, v in [("trim", "strip"), ("lower", "lower"), ("upper", "upper")]
                              if k in change), "identity")
        else:
            match = _ARABIC.fullmatch(sentence)
            if not match:
                continue
            negative, table, field, mode = match.groups()
            transform = {"بعد إزالة المسافات من الطرفين": "strip", "بأحرف صغيرة": "lower",
                         "بأحرف كبيرة": "upper"}.get(mode, "identity")
        yield table, field, transform, bool(negative), "documentation", line, None, action


# Mask strings and comments before looking for test boundaries. Retain only
# ordinary route and key literals. Literal equality alone never proves a rule.
_TOKEN = re.compile(
    r"//[^\n]*|/\*[\s\S]*?\*/|'(?:\\.|[^'\\])*'|" + r'"(?:\\.|[^"\\])*"|'
    r"\x60(?:\\.|[^\x60\\])*\x60|['\x22\x60]|/\*")
_HEADER = re.compile(
    r"^[ \t]*(?:(?:public\s+)?function\s+test\w*\(\s*\)(?:\s*:\s*void)?|"
    r"(?:it|test)\(\s*'[^']*'\s*,\s*(?:async\s+)?(?:function\s*\(\s*\)|\(\s*\)\s*=>)|"
    r"func\s+Test\w+\(\w+\s+\*testing\.T\))\s*\{", re.M)
_ID = r"\$?[A-Za-z_]\w{0,127}"


def _masked(text):
    def replace(match):
        token = match[0]
        if len(token) == 1 or token == "/*":
            raise ValueError()
        if token.startswith("/"):
            return " " + "\n" * token.count("\n")
        if re.fullmatch(r"[A-Za-z0-9_./-]{1,256}", token[1:-1]):
            return "'" + token[1:-1] + "'"
        if _HEADING.search(token[1:-1]):
            return "'legacy'" + "\n" * token.count("\n")
        return "'?'" + "\n" * token.count("\n")
    return _TOKEN.sub(replace, text)


def _statements(body, first):
    # Only statements at the top level of a single named test are eligible.
    start, stack, line, at = 0, [], first, first
    pairs = {"(": ")", "{": "}", "[": "]"}
    for pos, ch in enumerate(body + "\n"):
        if ch in pairs:
            stack.append(pairs[ch])
        elif ch in ")]}":
            if not stack or ch != stack.pop():
                raise ValueError()
        if ch in ";\n" and not stack:
            raw = body[start:pos].strip()
            if raw:
                if len(raw) > 8192:
                    raise ValueError()
                yield at, raw
            start, at = pos + 1, line + (ch == "\n")
        if ch == "\n":
            line += 1
    if stack:
        raise ValueError()


def _archived(text):
    return _EXCLUDE.search(re.sub(r"([a-z])([A-Z])", r"\1_\2", text))


def _tests(text, ext):
    if ext == ".py":
        functions = (ast.FunctionDef, ast.AsyncFunctionDef)
        tree = ast.parse(text)
        scopes = [tree] + [x for x in tree.body if isinstance(x, ast.ClassDef) and not _archived(x.name)
                           and not x.decorator_list and (x.name.startswith("Test") or x.name.endswith(("Test", "Tests")))]
        for scope in scopes:
            for case in scope.body:
                if (isinstance(case, functions) and case.name.startswith("test_") and
                        not case.decorator_list and not _archived(case.name)):
                    if all(isinstance(s, (ast.Assign, ast.Assert, ast.Expr)) for s in case.body):
                        yield [(s.lineno, _masked(ast.unparse(s))) for s in case.body]
        return
    source = _masked(text)
    if (re.search(r"\b(?:describe\.skip|xdescribe|markTestSkipped|markTestIncomplete|t\.Skip\w*)\s*\(", source)
            or any(_archived(x) for x in re.findall(r"\bclass\s+(\w+)", source))):
        return
    stack, ends = [], {}
    for pos, ch in enumerate(source):
        if ch == "{":
            stack.append(pos)
        elif ch == "}":
            if not stack:
                raise ValueError()
            ends[stack.pop()] = pos
    if stack:
        raise ValueError()
    last, previous, line = 0, 0, 1
    for header in _HEADER.finditer(source):
        begin = header.end()
        if begin < last:
            continue
        last = ends[begin - 1]
        if (_archived(header[0].replace("(", " ").replace("'", " "))
                or ext not in (".php", ".go") and "function test" in header[0]):
            continue
        line += source.count("\n", previous, begin)
        previous = begin
        yield list(_statements(source[begin:last], line))


def _mapping(value):
    if not value or (value[0], value[-1]) not in (("[", "]"), ("{", "}")):
        return {}
    result = {}
    for pair in value[1:-1].rstrip(",").split(","):
        if any(c in pair for c in "{}") or pair.count("(") != pair.count(")") or pair.count("[") != pair.count("]"):
            return {}
        field = re.fullmatch(r"(?:'(\w+)'|(\w+))(?::|=>)(.+)", pair)
        if field:
            key, expr = field[1] or field[2], field[3]
        elif re.fullmatch(_ID, pair):
            key = expr = pair
        else:
            return {}
        if key in result:
            return {}
        result[key] = expr
    return result


def _transform(expr, references):
    if expr in references:
        return "identity"
    method = re.fullmatch(r"(.+)\.(trim|strip|toUpperCase|toLowerCase|upper|lower)\(\)", expr)
    function = re.fullmatch(r"(trim|strtoupper|strtolower)\((.+)\)", expr)
    if method and method[1] in references:
        name = method[2]
    elif function and function[2] in references:
        name = function[1]
    else:
        return None
    return {"trim": "strip", "strip": "strip", "strtolower": "lower", "toLowerCase": "lower",
            "lower": "lower", "strtoupper": "upper", "toUpperCase": "upper", "upper": "upper"}[name]


def _request(value, table):
    call = re.fullmatch(
        r"(?:(?:\$this->|(?:self\.)?(?:client|api_client|api|axios|request)\.)"
        r"(post|put|patch)(?:Json)?\(([^,]+),(?:json=|data=)?(.+?)\)|"
        r"request\(app\)\.(post|put|patch)\(([^,]+)\)\.send\((.+)\))", value)
    if call:
        verb, path, data = call.groups()[:3] if call[1] else call.groups()[3:]
        route = r"'/(?:api/)?(?:v\d+/)?" + table
        if verb == "post" and (re.fullmatch(route + r"/?'", path) or path == "route('" + table + ".store')"):
            return "create", data
        if verb in ("put", "patch") and re.fullmatch(route + r"/\d+/?'", path):
            return "update", data
    return None, None


def _assertion(statement, table):
    expected = re.fullmatch(r"(?:\$this->|self\.)?assertDatabase(Has|Missing)\('" + table + r"',(.+?)\)", statement)
    if expected:
        return _mapping(expected[2]), expected[1] == "Missing"
    stored = r"(?:db\." + table + r"|db\['" + table + r"'\]|db\('" + table + r"'\))"
    read = stored + r"\.(?:findUnique|findOne|find_one|first|get)\([^()]*\)"
    jest = re.fullmatch(r"expect\((?:await)?" + read + r"\)\.(not\.)?toMatchObject\((.+)\)", statement)
    if jest:
        return _mapping(jest[2]), bool(jest[1])
    py = re.fullmatch(r"assert" + read + r"(?:\.(\w+)|\['(\w+)'\])(==|!=)(.+)", statement)
    return ({py[1] or py[2]: py[4]}, py[3] == "!=") if py else ({}, False)


def _write_test(lines, table):
    # Do not bridge arbitrary helper calls, reassignments, control flow, or tests.
    bindings, refs, captured = {}, {}, set()
    submitted = None
    for line, raw in lines:
        stmt = re.sub(r"^(?:const|let|var)\s+", "", raw)
        stmt = re.sub(r"\s+", "", stmt)
        assign = re.fullmatch(f"({_ID})=(?!=)(.+)", stmt)
        value = assign[2] if assign else stmt
        verb, data = _request(value.removeprefix("await"), table)
        if data:
            if submitted or (assign and assign[1] in bindings):
                return
            payload = bindings.get(data, _mapping(data))
            counts = Counter(payload.values())
            for field, expr in payload.items():
                candidates = set()
                if data in bindings:
                    candidates.update((f"{data}['{field}']", f"{data}.{field}"))
                if (counts[expr] == 1 and re.fullmatch(_ID, expr)
                        and expr not in ("null", "true", "false", "True", "False", "None")):
                    candidates.add(expr)
                refs[field] = candidates
            submitted = line
            operation = verb
        elif not submitted and assign and assign[1] not in bindings:
            # A scalar binding can be compared by name. A map can be sent by name.
            if assign[1] in captured:
                return
            if not (value.startswith(("{", "[", "'")) or re.fullmatch(_ID + r"|\d+", value)):
                return
            bindings[assign[1]] = _mapping(value)
            captured.update(bindings[assign[1]].values())
        elif submitted:
            actual, negative = _assertion(stmt, table)
            if not actual:
                if re.fullmatch(r"\$\w+->assert(?:Status\([23]\d\d|Ok\(|Created\(|Successful\()\)", stmt):
                    continue
                return
            if negative and len(actual) > 1:
                continue
            for field, expr in actual.items():
                transform = _transform(expr, refs.get(field, set()))
                if transform:
                    yield table, field, transform, negative, "test", line, submitted, operation
        else:
            return


def _go_model(table):
    return "".join(word[:1].upper() + word[1:] for word in table.split("_"))


def _store_test(lines, table):
    # A Go store's create return contract is distinct from a durable re-read.
    model = _go_model(table)
    bindings = {}
    last = None
    for line, raw in lines:
        stmt = re.sub(r"\s+", "", raw)
        init = re.fullmatch(r"(\w+):=&(?:\w+\.)?" + model + r"(\{.*\})", stmt)
        if init:
            bindings[init[1]] = _mapping(init[2])
            last = None
            continue
        call = re.fullmatch(r"(\w+),\w+:?=\w+\.Create" + model + r"\(\w+,(\w+)\)", stmt)
        if call and call[2] in bindings and call[2] != call[1]:
            last = call[1], call[2], line
            continue
        if last:
            out, data, submitted = last
            compare = re.fullmatch(r"(?:require|assert)\.Equal\(\w+," + data + r"\.(\w+)," + out + r"\.\1\)", stmt)
            if compare and compare[1] in bindings[data]:
                column = re.sub(r"(?<!^)(?=[A-Z])", "_", compare[1]).lower()
                yield table, column, "identity", False, "store-test", line, submitted, "create"
                continue
        if not re.fullmatch(r"(?:require|assert)\.(?:NoError|NotNil)\(\w+,\w+\)", stmt):
            bindings.clear()
            last = None


def _facts(sha, source, ext, table, fields, scope):
    # Reuse only immutable derived facts. Never retain file paths, test data,
    # snippets or complete reports. Each call re-reads and hashes current bytes.
    key = (sha, ext, scope)
    with _LOCK:
        if key in _CACHE:
            _CACHE.move_to_end(key)
            return _CACHE[key]
    if ext == "docs":
        items = _documentation(source)
    else:
        parser = _store_test if ext == ".go" else _write_test
        items = (fact for block in _tests(source, ext) for fact in parser(block, table))
    rows = tuple(row for row in items if row[0] == table and row[1] in fields)
    if len(rows) <= 32:
        with _LOCK:
            _CACHE[key] = rows
            if len(_CACHE) > 512:
                _CACHE.popitem(last=False)
    return rows


def infer(root, table, fields, *, action=None):
    """Return candidate field transforms, their independent evidence and scan gaps.

    Select action="create" or "update" before generating an operation-specific
    check. None combines both scopes for exploratory review.
    A negative statement alone never selects its opposite. Distinct positive
    transforms or a direct contradiction stay unresolved. No literal values
    or test excerpts are returned.
    """
    if (action not in (None, "create", "update") or
            not _safe(table) or type(fields) not in (list, tuple) or not 1 <= len(fields) <= 128 or
            not all(_safe(f) for f in fields) or len(set(fields)) != len(fields)):
        raise ValueError("Choose one table and distinct, non-private test fields")
    rules = {key: {"decision": "unknown", "transform": None, "evidence": []} for key in fields}
    scanned = {"files": 0, "entries": 0, "bytes": 0, "links": 0}
    gaps = set()
    scope = hashlib.sha256("/".join([table] + sorted(fields)).encode()).digest()
    constructor = "Create" + _go_model(table)
    for file, sha, source, ext in _sources(root, scanned, gaps):
        if ext == ".go":
            if action == "update" or constructor not in source or "Equal" not in source:
                continue
        elif table not in source:
            continue
        try:
            facts = _facts(sha, source, ext, table, rules, scope)
        except (ValueError, RecursionError, SyntaxError, OverflowError):
            gaps.add("unparsed-test")
            continue
        for target, field, transform, negative, kind, line, submitted, operation in facts:
            if action and operation and operation != action:
                continue
            evidence = rules[field]["evidence"]
            if len(evidence) >= _MAX_PROOFS:
                gaps.add("evidence-limit")
                continue
            item = {"source": kind, "file": file, "line": line, "sha256": sha,
                    "transform": transform, "negative": negative, "action": operation}
            if submitted is not None:
                item["input_line"] = submitted
            evidence.append(item)
    for rule in rules.values():
        required = {e["transform"] for e in rule["evidence"] if not e["negative"]}
        denied = {e["transform"] for e in rule["evidence"] if e["negative"]}
        if len(required) > 1 or required & denied:
            rule["decision"] = "conflict"
        elif required and not gaps:
            rule["decision"] = "supported"
            rule["transform"] = required.pop()
    return {"rules": rules, "gaps": sorted(gaps), "scanned": scanned}
