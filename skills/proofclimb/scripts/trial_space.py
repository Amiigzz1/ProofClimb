"""Disposable SQLite databases and bounded, local application readiness checks."""
from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, ProxyHandler, HTTPRedirectHandler

from fixture_plan import _require


def _ordinary(path):
    return not path.is_symlink() and not getattr(path, "is_junction", lambda: False)()


@contextmanager
def fresh(seed_db, parent, *, max_bytes=256 * 1024 * 1024, timeout_s=30):
    """Copy a trusted synthetic SQLite seed, including committed WAL pages.

    Use the yielded path for the server and the independent reader. Stop the
    server and close every handle before leaving. Never point at a live DB.
    """
    seed, base = Path(seed_db).absolute(), Path(parent).absolute()
    _require(_ordinary(seed) and seed.is_file() and _ordinary(base) and base.is_dir(),
             "Use an ordinary local test seed and existing private parent")
    _require(type(max_bytes) is int and 4096 <= max_bytes <= 2**31 and
             type(timeout_s) is int and 1 <= timeout_s <= 300, "Invalid backup budget")
    _require(0 < seed.stat().st_size <= max_bytes, "Check seed size")
    deadline = time.monotonic() + timeout_s
    with tempfile.TemporaryDirectory(prefix="proof-", dir=str(base)) as tmp:
        dest = Path(tmp) / "trial.sqlite"
        with closing(sqlite3.connect(seed.as_uri() + "?mode=ro", uri=True, timeout=1)) as src:
            page_size = src.execute("PRAGMA page_size").fetchone()[0]

            def progress(status, remaining, total):
                _require(total * page_size <= max_bytes and time.monotonic() < deadline,
                         "Backup limit reached")

            progress(0, 0, src.execute("PRAGMA page_count").fetchone()[0])
            with closing(sqlite3.connect(dest)) as dst:
                src.backup(dst, pages=128, progress=progress, sleep=0.05)
                dst.execute("PRAGMA trusted_schema=OFF")
                _require(dst.execute("PRAGMA quick_check(1)").fetchone() == ("ok",), "Invalid snapshot")
        yield dest


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def ready(url, *, timeout_s=20):
    """Wait for an explicitly supplied read-only loopback health page. Never follow redirects."""
    parsed = urlsplit(url)
    _require(parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1")
             and parsed.port and not parsed.username and not parsed.password and
             not parsed.query and not parsed.fragment and "\\" not in url,
             "Use a local HTTP readiness URL with a port")
    _require(type(timeout_s) is int and 1 <= timeout_s <= 120, "Invalid readiness budget")
    opener = build_opener(ProxyHandler({}), _NoRedirect())
    began = time.monotonic()
    for i in range(120):
        left = timeout_s - (time.monotonic() - began)
        if left <= 0:
            break
        try:
            with opener.open(url, timeout=min(1.0, left)) as response:
                if 200 <= response.status < 300:
                    return {"status": response.status, "attempts": i + 1,
                            "ms": round((time.monotonic() - began) * 1000, 2)}
        except HTTPError as exc:
            exc.close()
            if 300 <= exc.code < 400:
                raise ValueError("Use a readiness page without redirects") from None
        except (URLError, OSError):
            pass
        time.sleep(min(0.05 * 2 ** min(4, i), max(0, timeout_s - time.monotonic() + began)))
    raise TimeoutError("Local readiness deadline reached")
