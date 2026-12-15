"""Local evidence readers. Only the provided bytes are opened.

Locations are one-based except RFC 6901 JSON pointers. All text is untrusted
evidence. No archive entries are written, links followed or formulas evaluated.
PDF text extraction requires an optional pypdf installation and trusted inputs.
"""
import csv
from functools import lru_cache
import io
import json
import math
from pathlib import PurePath
import re
import sqlite3
import xml.etree.ElementTree as ET
import zipfile
import zlib


_TEXT = frozenset("""
.txt .md .markdown .rst .adoc .yaml .yml .toml .ini .sql .py .php .js .ts .jsx
.tsx .mjs .cjs .cs .java .rb .rs .go .c .cpp .h .kt .swift .vue .svelte .html
.htm .xml .graphql .gql .prisma .proto .css .scss
""".split())
_OFFICE = {".docx", ".xlsx", ".pptx"}
_DB = {".sqlite", ".sqlite3", ".db"}
MEDIA = frozenset("""
.png .jpg .jpeg .webp .gif .tif .tiff .bmp .avif .heic .mp3 .wav .ogg .m4a
.opus .flac .aac .mp4 .mov .webm .mkv .ogv .avi .m4v
""".split())
SUPPORTED = _TEXT | _OFFICE | MEDIA | _DB | {
    ".json", ".jsonl", ".ndjson", ".csv", ".tsv", ".pdf", ".srt", ".vtt"}
MAX_BYTES = 8 << 20
_MAX_SEGMENTS = 4096
_MAX_CHARS = 1 << 20
_MAX_LINE = 16384
_MAX_COLS = 64


@lru_cache(maxsize=1)
def _pdf_version():
    # Reusing an index should not import the PDF engine just to find its version.
    from importlib.metadata import PackageNotFoundError, version
    try:
        return version("pypdf")
    except PackageNotFoundError:
        return "none"


@lru_cache(maxsize=1)
def _pdf_engine():
    try:
        import pypdf
        return pypdf
    except (ImportError, OSError):
        return None


def signature():
    """Invalidate cached misses when an optional reader becomes available."""
    sqlite = sqlite3.sqlite_version if hasattr(sqlite3.Connection, "deserialize") else "none"
    return f"read-2/sqlite-{sqlite}/pypdf-{_pdf_version()}"


class _Limit(Exception):
    pass


class _Output:
    def __init__(self):
        self.segments = []
        self.warnings = set()
        self.size = 0

    def add(self, at, text, row=None):
        if not text.strip():
            return
        if len(at) > 512 or len(text) > _MAX_LINE:
            self.warnings.add("oversize-segment")
            return
        if len(self.segments) >= _MAX_SEGMENTS or self.size + len(text) > _MAX_CHARS:
            raise _Limit("segment-limit")
        # JSON escapes may encode invalid isolated UTF-16 surrogates.
        at.encode("utf8")
        text.encode("utf8")
        self.size += len(text)
        item = {"at": at, "text": text}
        if row is not None:
            item["row"] = row
        self.segments.append(item)

    def record(self, at, row):
        if not row:
            return
        if len(row) > _MAX_COLS:
            self.warnings.add("too-many-columns")
            return
        text = " | ".join(f"{key}={value}" for key, value in row.items())
        self.add(at, text, row)


def _decode(data):
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    text = data.decode(encoding)
    if "\0" in text:
        raise ValueError("not plain text")
    return text


def _header(names):
    names = [v.strip() for v in names]
    if (not names or len(names) > _MAX_COLS or len(set(k.casefold() for k in names)) != len(names)
            or any(not name or len(name) > 128 for name in names)):
        return None
    return names


def _delimited(out, text, suffix):
    rows = csv.reader(io.StringIO(text, newline=""), delimiter="\t" if suffix == ".tsv" else ",",
                      strict=True)
    keys = _header(next(rows, []))
    if not keys:
        raise _Limit("invalid-header")
    for n, cells in enumerate(rows, 2):
        if not cells:
            continue
        if len(keys) != len(cells):
            out.warnings.add("row-width")
        else:
            out.record(f"row:{n}", dict(zip(keys, cells)))


def _lines(out, text, markdown=False, prefix=""):
    def pipe(line):
        return [c.strip() for c in line.strip().strip("|").split("|")]

    # Preserve original physical line numbers, including blank lines.
    prior, header, fenced = "", None, None
    for n, raw in enumerate(io.StringIO(text, newline=None), 1):
        line = raw.rstrip("\n")
        at = f"{prefix}line:{n}"
        if markdown:
            if line.lstrip().startswith(("\x60\x60\x60", "~~~")):
                marker = line.lstrip()[:3]
                fenced = marker if not fenced else None if marker == fenced else fenced
            if not fenced and "|" in line and "\\|" not in line and len(line) <= _MAX_LINE:
                cells = pipe(line)
                if (prior and "|" in prior and cells
                        and all(re.fullmatch(r":?-{3,}:?", c) for c in cells)):
                    header = _header(pipe(prior))
                    if not header or len(header) != len(cells):
                        out.warnings.add("invalid-header")
                        header = None
                    prior = ""
                    continue
                if header and len(header) == len(cells):
                    out.record(at, dict(zip(header, cells)))
                    prior = ""
                    continue
            header = None
            prior = line if not fenced and len(line) <= _MAX_LINE and "\\|" not in line else ""
        out.add(at, line)


def _object(pairs):
    value = dict(pairs)
    if len({key.strip().casefold() for key in value}) != len(pairs):
        raise ValueError("duplicate JSON key")
    return value


def _number(raw):
    value = float(raw)
    if not math.isfinite(value):
        raise ValueError("non-finite number")
    return value


def _integer(raw):
    if len(raw) > 256:
        raise ValueError("overlong integer")
    return int(raw)


def _json(out, text, lines):
    def parse(value):
        # Reject unusually dense structures before materializing millions of nodes.
        if sum(value.count(c) for c in "[{,") > 100000:
            raise _Limit("json-size")
        return json.loads(value, object_pairs_hook=_object, parse_int=_integer,
                          parse_float=_number, parse_constant=_number)

    def walk(value, at, depth=0):
        if depth > 24 or len(at) > 512:
            raise _Limit("json-depth")
        if isinstance(value, dict):
            fields = {k: v for k, v in value.items() if not isinstance(v, (dict, list))}
            out.record(at, fields)
            for key, child in value.items():
                if isinstance(child, (dict, list)):
                    walk(child, at + "/" + key.replace("~", "~0").replace("/", "~1"), depth + 1)
        elif isinstance(value, list):
            for idx, child in enumerate(value):
                walk(child, f"{at}/{idx}", depth + 1)
        else:
            out.add(at, str(value))

    if not lines:
        walk(parse(text), "pointer:")
        return
    for n, line in enumerate(io.StringIO(text), 1):
        if line.strip():
            try:
                walk(parse(line), f"line:{n}")
            except ValueError:
                out.warnings.add("invalid-json-row")


_TIME = r"(?:\d{2,4}:)?[0-5]\d:[0-5]\d[.,]\d{3}"
_CUE = re.compile(rf"^({_TIME})\s+-->\s+({_TIME})(?:\s.*)?$")


def _captions(out, text):
    start, end, block = "", "", []

    def timestamp(s):
        return (s if s.count(":") == 2 else "00:" + s).replace(",", ".")

    for line in io.StringIO(text + "\n\n", newline=None):
        line = line.strip()
        m = _CUE.fullmatch(line)
        if start and (not line or m):
            out.add(f"time:{start}-{end}", " ".join(block))
            start, block = "", []
        if m:
            left, right = map(timestamp, m.groups())
            if int(re.sub(r"\D", "", left)) < int(re.sub(r"\D", "", right)):
                start, end = left, right
            else:
                out.warnings.add("invalid-time")
        elif "-->" in line:
            start, block = "", []
            out.warnings.add("invalid-time")
        elif start and len(block) < 128:
            block.append(line)
        elif start:
            raise _Limit("caption-limit")


def _xml(archive, path):
    raw = archive.read(path)
    text = _decode(raw)
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", text, re.I) or text.count("<") > 100000:
        raise _Limit("xml-limit")
    tree = ET.fromstring(text)
    pending = [(tree, 1)]
    while pending:
        element, depth = pending.pop()
        if depth > 64:
            raise _Limit("xml-depth")
        pending.extend((child, depth + 1) for child in element)
    return tree


def _local(element):
    return element.tag.rsplit("}", 1)[-1]


def _words(parent):
    return "".join(el.text or "" for el in parent.iter() if _local(el) == "t")


def _sheets(archive, names):
    links = "xl/_rels/workbook.xml.rels"
    if "xl/workbook.xml" not in names or links not in names:
        for part in sorted(names):
            if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", part):
                yield PurePath(part).stem, part
        return
    targets = {r.get("Id"): r.get("Target", "") for r in _xml(archive, links)
               if not r.get("TargetMode") == "External"}
    seen = set()
    for el in _xml(archive, "xl/workbook.xml").iter():
        if _local(el) != "sheet":
            continue
        label = el.get("name", "")
        rid = next((v for k, v in el.attrib.items() if k.endswith("}id")), "")
        target = targets.get(rid, "")
        path = target[1:] if target.startswith("/") else "xl/" + target
        if (not label or len(label) > 128 or label in seen or path not in names
                or not re.fullmatch(r"xl/worksheets/[^/]+\.xml", path)):
            raise _Limit("invalid-sheet")
        seen.add(label)
        yield label, path


def _cell(el, shared):
    kind = el.get("t")
    if kind == "inlineStr":
        return _words(el)
    value = next((v.text or "" for v in el if _local(v) == "v"), "")
    if kind == "s":
        if not value.isascii() or not value.isdigit() or len(value) > 8 or int(value) >= len(shared):
            raise ValueError("missing shared string")
        return shared[int(value)]
    return value


def _xlsx(out, archive, names):
    shared = []
    if "xl/sharedStrings.xml" in names:
        shared = [_words(item) for item in _xml(archive, "xl/sharedStrings.xml") if _local(item) == "si"]
    used = set()
    for name, path in _sheets(archive, names):
        if path in used:
            raise ValueError("repeated sheet")
        used.add(path)
        header = None
        last = 0
        for row in _xml(archive, path).iter():
            if _local(row) != "row":
                continue
            cells = {}
            n = row.get("r")
            formula = False
            for cell in row:
                if _local(cell) != "c":
                    continue
                ref = re.fullmatch(r"([A-Z]{1,3})([1-9]\d{0,6})", cell.get("r", ""))
                if not ref or ref[1] in cells or (n and n != ref[2]):
                    raise ValueError("invalid cell")
                n = ref[2]
                if len(cells) >= _MAX_COLS:
                    raise _Limit("too-many-columns")
                if any(_local(v) == "f" for v in cell) or cell.get("t") == "e":
                    formula = True
                cells[ref[1]] = _cell(cell, shared)
            if not cells:
                continue
            if int(n) <= last:
                raise ValueError("duplicate or out-of-order row")
            last = int(n)
            if formula:
                out.warnings.add("formula-or-error-row")
                if header is None:
                    break
                continue
            if not any(cells.values()):
                continue
            if header is None:
                names_ = _header(cells.values())
                if not names_:
                    out.warnings.add("invalid-header")
                    break
                header = dict(zip(cells, names_))
                continue
            if not cells.keys() <= header.keys():
                out.warnings.add("row-width")
                continue
            cols = sorted(header, key=lambda col: (len(col), col))
            at = f"sheet:{name}!{cols[0]}{n}:{cols[-1]}{n}"
            out.record(at, {header[col]: cells.get(col, "") for col in cols})


def _paragraphs(out, tree, prefix=""):
    n = 0
    for el in tree.iter():
        if _local(el) == "p":
            n += 1
            out.add(f"{prefix}paragraph:{n}", _words(el))


def _office(out, data, ext):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 1024 or sum(i.file_size for i in entries) > 12 << 20:
            raise _Limit("archive-limit")
        names = set()
        for entry in entries:
            name = entry.filename
            if (name in names or ".." in name.split("/") or name.startswith("/") or "\\" in name
                    or entry.flag_bits & 1 or entry.compress_type not in (0, 8)
                    or entry.file_size > 4 << 20 or entry.file_size > 300 * max(entry.compress_size, 1)):
                raise _Limit("unsupported-archive-part")
            names.add(name)
        if ext == ".docx":
            _paragraphs(out, _xml(archive, "word/document.xml"))
        elif ext == ".pptx":
            slides = [s for s in names if re.fullmatch(r"ppt/slides/slide[1-9]\d{0,5}\.xml", s)]
            for slide in sorted(slides, key=lambda s: int(s[16:-4])):
                _paragraphs(out, _xml(archive, slide), f"slide:{slide[16:-4]}:")
        else:
            _xlsx(out, archive, names)


def _sqlite(out, data):
    if not hasattr(sqlite3.Connection, "deserialize"):
        raise _Limit("sqlite-deserialize-unavailable")
    if not data.startswith(b"SQLite format 3\x00"):
        raise ValueError("invalid database")
    if data[18:20] != b"\x01\x01":
        raise _Limit("sqlite-needs-snapshot")
    conn = sqlite3.connect(":memory:")
    try:
        conn.deserialize(data)
        conn.execute("PRAGMA trusted_schema=OFF")
        conn.execute("PRAGMA query_only=ON")
        query = ("SELECT name, sql FROM sqlite_schema WHERE type='table' "
                 "AND sql LIKE 'CREATE TABLE %' AND name NOT GLOB 'sqlite_*' ORDER BY rowid LIMIT 513")
        for i, (table, ddl) in enumerate(conn.execute(query)):
            if i >= 512:
                raise _Limit("table-limit")
            out.add(f"table:{table}", ddl)
    finally:
        conn.close()


def _pdf(out, data):
    engine = _pdf_engine()
    if not engine:
        raise _Limit("pdf-needs-pypdf")
    try:
        doc = engine.PdfReader(io.BytesIO(data), strict=True)
        if doc.is_encrypted:
            raise _Limit("encrypted-pdf")
        for n, page in enumerate(doc.pages, 1):
            if n > 64:
                raise _Limit("page-limit")
            text = page.extract_text()
            if not text or not text.strip():
                out.warnings.add("pdf-needs-ocr")
            else:
                _lines(out, text, prefix=f"page:{n}:")
    except _Limit:
        raise
    except Exception:
        # Third-party parser diagnostics may contain document content.
        raise _Limit("unreadable-pdf") from None


def read(path, data):
    """Return (segments, warnings) for a single snapshot. Warnings mark gaps."""
    ext = PurePath(path).suffix.lower()
    if ext in MEDIA:
        return [], ["media-needs-transcript"]
    if ext not in SUPPORTED:
        return [], ["unsupported-format"]
    if len(data) > MAX_BYTES:
        return [], ["input-limit"]
    out = _Output()
    try:
        if ext in _OFFICE:
            _office(out, data, ext)
        elif ext in _DB:
            _sqlite(out, data)
        elif ext == ".pdf":
            _pdf(out, data)
        elif ext in (".csv", ".tsv"):
            _delimited(out, _decode(data), ext)
        elif ext in (".json", ".jsonl", ".ndjson"):
            _json(out, _decode(data), ext != ".json")
        elif ext in (".vtt", ".srt"):
            _captions(out, _decode(data))
        else:
            _lines(out, _decode(data), ext in (".md", ".markdown"))
    except _Limit as exc:
        out.warnings.add(str(exc))
    except (ValueError, KeyError, OverflowError, LookupError, RecursionError, OSError,
            sqlite3.Error, csv.Error, ET.ParseError, zipfile.BadZipFile, zlib.error, EOFError):
        return [], ["unreadable-input"]
    if not out.segments and not out.warnings:
        out.warnings.add("no-text")
    return out.segments, sorted(out.warnings)
