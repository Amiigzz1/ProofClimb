"""Private content-checked snapshots. Reuse local extraction, always relink changed collections."""
import hashlib
import itertools
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import time

from knowledge_facts import assertions, combine, digest, PRED, wire
import knowledge_read as readers
import knowledge_code as code

CODE = {".py", ".js", ".ts", ".jsx", ".tsx", ".php", ".sql", ".mjs", ".cjs"}
SKIP = {"node_modules", "vendor", "target", "build", "dist", "coverage", "__pycache__", "venv"}
MAX_FILES, MAX_BYTES, MAX_ITEMS, MAX_INDEX = 6000, 96 << 20, 160000, 160 << 20


def _link(path):
    return path.is_symlink() or bool(getattr(path.lstat(), "st_file_attributes", 0) & 1024)


def _hash(data):
    return hashlib.sha256(data).hexdigest()


def _put(path, data):
    if len(data) > MAX_INDEX:
        raise ValueError("snapshot too large, partition root")
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        name = tmp.name
        try:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        except BaseException:
            tmp.close()
            os.unlink(name)
            raise
    try:
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def _inventory(root, gaps):
    # Bound even empty directory walks. Ignore dot paths including metadata.
    stack, seen = [(root, 0)], 0
    while stack:
        directory, level = stack.pop()
        try:
            with os.scandir(directory) as stream:
                entries = sorted(itertools.islice(stream, 30001 - seen), key=lambda e: e.name)
        except OSError:
            gaps.append(["unreadable-directory", directory.relative_to(root).as_posix()])
            continue
        seen += len(entries)
        if seen > 30000:
            raise ValueError("directory entry budget exceeded, partition root")
        for entry in entries:
            name, file = entry.name, Path(entry.path)
            rel = file.relative_to(root).as_posix()
            if name.startswith(".") or name.lower() in SKIP:
                gaps.append(["excluded", rel])
                continue
            try:
                if entry.is_symlink() or getattr(entry.stat(follow_symlinks=False), "st_file_attributes", 0) & 1024:
                    gaps.append(["link", rel])
                elif entry.is_dir(follow_symlinks=False):
                    if level >= 32:
                        gaps.append(["directory-depth", rel])
                    else:
                        stack.append((file, level+1))
                elif not entry.is_file(follow_symlinks=False):
                    gaps.append(["non-file", rel])
                elif file.suffix.lower() not in readers.SUPPORTED:
                    gaps.append(["unsupported", rel])
                elif re.search(r"(^|[._-])(secrets?|credentials?|passwords?|tokens?|private[-_]key)([._-]|$)", name, re.I):
                    gaps.append(["excluded", rel])
                elif entry.stat(follow_symlinks=False).st_size > readers.MAX_BYTES:
                    gaps.append(["input-limit", rel])
                else:
                    yield file, rel
            except OSError:
                gaps.append(["inaccessible", rel])


def _parse(rel, data, trusted):
    ext = Path(rel).suffix.lower()
    if ext in (".pdf", ".db", ".sqlite", ".sqlite3") and not trusted:
        return [], ["needs-trusted-documents"], 0
    segments, warnings = readers.read(rel, data)
    claims = list(assertions(rel, segments))
    if ext in CODE and segments and not warnings:
        try:
            claims.extend(code.extract(rel, data.decode("utf-8-sig")))
        except (ValueError, SyntaxError, RecursionError, OverflowError):
            warnings.append("code-parse")
    if ext in {".sqlite", ".sqlite3", ".db"}:
        for seg in segments:
            for row in code.extract(rel+".sql", seg["text"]):
                if row["subject"] == "file:"+rel+".sql":
                    row["subject"] = "file:"+rel
                claims.append(dict(row, at=seg["at"]))
    return claims, warnings, len(segments)


def _rules(root, docs, gaps):
    import business_rules
    report = business_rules.extract(root)
    gaps.extend(["rules-"+str(reason), ""] for reason in report["reached"])
    if report["gaps"]:
        gaps.append(["rule-gaps", str(len(report["gaps"]))])
    for row in report["rules"]:
        if any(docs.get(item["file"], {}).get("sha256") != item["sha256"]
               for item in [row, *row.get("evidence", [])]):
            gaps.append(["unbound-rule", row["file"]])
            continue
        symbol = "field:" + row["file"] + "#" + row["owner"] + "." + row["field"]
        rid = "constraint:" + row["action"] + "." + row["rule"] + "." + digest(
            [row["value"], row.get("choice_types"), row.get("unique_scope")])[:16]
        refs = [(row, symbol, "constrained_by", rid, "syntax")]
        for key, pred in (("evidence", "informs"), ("consumers", "uses"), ("test_candidates", "may_test")):
            for item in row.get(key, ()):
                refs.append((item, "file:"+item["file"], pred, symbol,
                             "candidate" if key == "test_candidates" else "syntax"))
        refs.append((row, "file:"+row["file"], "defines", symbol, "syntax"))
        for item, left, pred, right, method in refs:
            if docs.get(item["file"], {}).get("sha256") != item["sha256"]:
                gaps.append(["unbound-rule", item["file"]])
                continue
            yield (dict(subject=left, predicate=pred, object=right, method=method),
                   dict(file=item["file"], at="line:"+str(item["line"]), sha256=item["sha256"]))


def _settings(policy, trusted, rules):
    if not isinstance(policy, dict) or set(policy) - {"functional", "sources"}:
        raise ValueError("expected functional and sources")
    f, groups = policy.get("functional", []), policy.get("sources", {})
    if not isinstance(f, list) or not all(isinstance(k, str) and PRED.fullmatch(k) for k in f):
        raise ValueError("invalid functional predicates")
    if not isinstance(groups, dict) or not all(isinstance(v, str) and 0 < len(v) <= 256 for v in groups.values()):
        raise ValueError("invalid source families")
    here = Path(__file__).parent
    modules = list(here.glob("knowledge*.py"))
    if rules:
        modules = list(here.glob("*.py"))
    return dict(policy=policy, trusted=trusted, rules=rules, parser=digest([
        readers.signature(), list(sys.version_info[:3]),
        {p.name: _hash(p.read_bytes()) for p in sorted(modules)}]))


def _head(directory):
    ptr = directory/"current"
    if _link(ptr) or ptr.stat().st_size > 65:
        raise ValueError("unexpected pointer")
    return ptr.read_text("ascii").strip()


def load(store, revision=None):
    directory = Path(store)
    revision = revision or _head(directory)
    if not re.fullmatch("[0-9a-f]{64}", revision):
        raise ValueError("invalid snapshot id")
    path = directory/(revision+".json")
    if _link(path) or path.stat().st_size > MAX_INDEX:
        raise ValueError("invalid snapshot")
    data = path.read_bytes()
    if _hash(data) != revision:
        raise ValueError("snapshot changed")
    return dict(json.loads(data), revision=revision)


def _bytes(pair):
    file, rel = pair
    with file.open("rb") as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError("input changed")
        return rel, handle.read(readers.MAX_BYTES+1)


def _prefetch(root, gaps):
    # Read ahead only. Parse sequentially so ordering and limits are stable.
    paths = _inventory(root, gaps)
    with ThreadPoolExecutor(max_workers=4) as pool:
        while True:
            chunk = list(itertools.islice(paths, 8))
            if not chunk:
                break
            yield from pool.map(_bytes, chunk)


def _scan(root, previous, settings, check=False):
    docs, gaps, total, count, reused = {}, [], 0, 0, 0
    old = previous.get("documents", {})
    for rel, data in _prefetch(root, gaps):
        total += len(data)
        if len(docs) >= MAX_FILES or total > MAX_BYTES or len(data) > readers.MAX_BYTES:
            raise ValueError("file budget exceeded, partition root")
        sha = _hash(data)
        if not check and sha == old.get(rel, {}).get("sha256") and previous.get("settings") == settings:
            doc = old[rel]
            reused += 1
        else:
            claims, warnings, n = ([], [], 0) if check else _parse(rel, data, settings["trusted"])
            doc = dict(sha256=sha, claims=claims, warnings=warnings, segments=n)
        count += len(doc["claims"])
        if count > MAX_ITEMS:
            raise ValueError("claim budget exceeded, partition root")
        docs[rel] = doc
    return docs, gaps, dict(files=len(docs), bytes=total, reused=reused, parsed=len(docs)-reused, claims=count)


def _fingerprint(docs, settings, gaps):
    return digest([settings, {k: v["sha256"] for k, v in docs.items()}, gaps])


def status(root, store):
    old = load(store)
    root = Path(root).resolve(strict=True)
    if digest(str(root)) != old["root"]:
        raise ValueError("wrong project")
    settings = _settings(**{k: v for k, v in old["settings"].items() if k != "parser"})
    docs, gaps, _ = _scan(root, old, settings, True)
    before = old["documents"]
    return dict(revision=old["revision"], current=_fingerprint(docs, settings, gaps) == old["fingerprint"],
                changed=sorted(k for k in set(docs) | set(before)
                               if docs.get(k, {}).get("sha256") != before.get(k, {}).get("sha256")))


def build(root, store, policy=None, *, trusted=False, rules=False):
    start = time.perf_counter()
    root = Path(root).resolve(strict=True)
    store = Path(store)
    if not root.is_dir() or (store.exists() and _link(store)) or store.resolve().is_relative_to(root):
        raise ValueError("use a dedicated private store outside the source directory")
    store.mkdir(mode=0o700, exist_ok=True)
    settings = _settings({} if policy is None else policy, trusted, rules)
    lock = store/".building"
    with lock.open("xb"):
        pass
    try:
        prior = {}
        if (store/"current").exists():
            prior = load(store)
            if prior["root"] != digest(str(root)):
                raise ValueError("store belongs to another project")
        elif any(p != lock for p in store.iterdir()):
            raise ValueError("store must be empty on first use")
        docs, gaps, stats = _scan(root, prior, settings)
        finger = _fingerprint(docs, settings, gaps)
        if prior.get("fingerprint") == finger:
            snap = prior
        else:
            extra = list(code.links(docs))
            if rules:
                extra.extend(_rules(root, docs, gaps))
            if len(extra) + stats["claims"] > MAX_ITEMS:
                raise ValueError("rule budget exceeded, partition root")
            graph = combine(docs, settings["policy"], extra)
            captions = {}
            for name, doc in docs.items():
                if Path(name).suffix.lower() in readers.MEDIA:
                    captions[name] = [name+s for s in (".vtt", ".srt", ".txt")
                                      if docs.get(name+s, {}).get("segments")]
            snap = dict(root=digest(str(root)), settings=settings, fingerprint=finger,
                        previous=prior.get("revision"), documents=docs, gaps=gaps, captions=captions, **graph)
            data = wire(snap).encode()
            revision = _hash(data)
            _put(store/(revision+".json"), data)
            _put(store/"current", revision.encode("ascii"))
            snap["revision"] = revision
        stats.update(elapsed_ms=round((time.perf_counter()-start)*1000, 3), facts=len(snap["facts"]),
                     conflicts=len(snap["conflicts"]), held=len(snap["held"]), gaps=len(snap["gaps"]),
                     warnings=sum(bool(d["warnings"]) for d in docs.values()),
                     sidecars=sum(bool(v) for v in snap["captions"].values()), model_calls=0)
        return snap, stats
    finally:
        lock.unlink()
