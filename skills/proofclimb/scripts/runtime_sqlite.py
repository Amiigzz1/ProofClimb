"""Observe table names in a dedicated, disposable SQLite fixture. Never retain statement text."""
from contextlib import contextmanager
import re

_IDENTIFIER = re.compile(r'[A-Za-z_]\w{0,79}', re.ASCII)
_PRIVATE = re.compile(r'secret|password|passwd|credential|token|api_?key|private_?key|bearer|\.env', re.I)
_TABLE = re.compile(r'\b(from|join|update|insert\s+into|delete\s+from)\s+([a-z_]\w*)\b', re.I | re.ASCII)
_MASK = re.compile(r"""'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|/\*.*?\*/""", re.S)


@contextmanager
def capture_sqlite(connection, revision, source):
    """Install on a fresh connection with no other trace hook. Yields an in-memory runtime packet."""
    if not re.fullmatch('[a-f0-9]{64}', revision):
        raise ValueError('Use the graph revision')
    if (len(source) > 512 or _PRIVATE.search(source) or re.search(r'[\\:*?"<>\x00-\x1f|]', source)
            or any(not part or part.startswith('.') for part in source.split('/'))):
        raise ValueError('Use a non-sensitive relative source path')

    events = []
    overflow = False

    def trace(statement):
        nonlocal overflow
        if len(statement) > 65536:
            overflow = True
            return
        text = _MASK.sub(' ', statement).strip()
        if not text or re.fullmatch(r'(?:BEGIN(?:\s+\w+)?|COMMIT|ROLLBACK)\s*;?', text, re.I):
            return
        operations = []
        for op, name in _TABLE.findall(text):
            if _IDENTIFIER.fullmatch(name) and not _PRIVATE.search(name):
                kind = 'query' if op.lower() in ('from', 'join') else 'write'
                operations.append((kind, name))
            else:
                operations.append(('event', 'unclassified'))
        for kind, target in operations or [('event', 'unclassified')]:
            if len(events) >= 10000:
                overflow = True
                return
            events.append(dict(source=source, kind=kind, target=target, status='attempt'))

    connection.set_trace_callback(trace)
    try:
        yield dict(revision=revision, events=events)
    finally:
        connection.set_trace_callback(None)
    if overflow:
        raise ValueError('Fixture exceeds recording limits. Split the run.')
