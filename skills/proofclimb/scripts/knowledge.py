"""ProofClimb private knowledge graph. Run with Python 3.9+."""
import argparse
import json
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from knowledge_store import build, load, status, _link
from knowledge_facts import digest, wire
from knowledge_query import retrieve, impact, follow, difference, propose, check


def read_json(file):
    path = Path(file)
    if _link(path) or path.stat().st_size > 4 << 20:
        raise ValueError("expected a small regular JSON file")
    return json.loads(path.read_bytes())


def run(args):
    action = args.action
    if action == "build":
        snap, stats = build(args.root, args.store, read_json(args.policy) if args.policy else {},
                            trusted=args.trusted_documents, rules=args.rules)
        return dict(revision=snap["revision"], previous=snap["previous"], stats=stats,
                    grades=snap["grades"], incomplete=snap["conflict_scan_incomplete"]), 0
    if action == "check":
        result = check(read_json(args.plan), args.pin, read_json(args.contract), read_json(args.run))
        return result, {"sample-matched": 0, "different": 1, "review": 2}[result["decision"]]
    if action == "status":
        report = status(args.root, args.store)
        return report, 0 if report["current"] else 2
    snap = load(args.store, args.revision)
    rev = snap["revision"]
    rc = 0
    if action == "schema":
        data = snap["schema"]
    elif action == "gaps":
        data = dict(skipped=snap["gaps"], held=snap["held"], captions=snap["captions"],
                    incomplete=snap["conflict_scan_incomplete"],
                    warnings={k: d["warnings"] for k, d in snap["documents"].items() if d["warnings"]})
    elif action == "search":
        data = retrieve(snap, args.query, args.bytes, args.at)
    elif action == "impact":
        data = impact(snap, args.subject, args.depth, args.at, args.direction, args.limit)
    elif action == "follow":
        data = follow(snap, args.subject, args.predicates, args.at)
        if data["decision"] == "review":
            rc = 2
    elif action == "fact":
        data = next((f for f in snap["facts"] if f["id"] == args.id), None)
        if data is None:
            raise ValueError("unknown fact")
    elif action == "conflicts":
        data = dict(conflicts=snap["conflicts"], incomplete=snap["conflict_scan_incomplete"])
    elif action == "plan":
        data = propose(snap, args.subject, args.limit)
    elif action == "diff":
        if not (args.before or snap["previous"]):
            raise ValueError("no prior snapshot")
        data = difference(load(args.store, args.before or snap["previous"]), snap)
    elif action == "explore":
        from knowledge_view import render
        dest = Path(args.output)
        if dest.suffix.lower() != ".html" or not dest.parent.is_dir():
            raise ValueError("choose a new private HTML file")
        if any(digest(str(parent)) == snap["root"] for parent in dest.resolve().parents):
            raise ValueError("write the explorer outside the source project")
        page = render(snap, arabic=args.ar)
        with dest.open("x", encoding="utf8") as f:
            f.write(page)
        data = dict(written=True)
    return dict(data, revision=rev), rc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    def command(name, *params):
        p = commands.add_parser(name)
        for k in params:
            p.add_argument(k)
        if name not in ("build", "status", "check"):
            p.add_argument("--revision")
        if name in ("search", "follow", "impact"):
            p.add_argument("--at", default="")
        return p
    b = command("build", "root", "store")
    b.add_argument("--trusted-documents", action="store_true", help="allow trusted PDF and SQLite input")
    b.add_argument("--policy")
    b.add_argument("--rules", action="store_true", help="also run field rule analysis")
    command("status", "root", "store")
    for name in ("schema", "conflicts", "gaps"):
        command(name, "store")
    command("search", "store", "query").add_argument("--bytes", type=int, default=5000)
    command("fact", "store", "id")
    command("follow", "store", "subject").add_argument("predicates", nargs="+")
    command("diff", "store").add_argument("--before")
    a = command("impact", "store", "subject")
    a.add_argument("--depth", type=int, default=3)
    a.add_argument("--limit", type=int, default=160)
    a.add_argument("--direction", choices=["in", "out", "both"], default="both")
    command("explore", "store", "output").add_argument("--ar", action="store_true")
    command("plan", "store", "subject").add_argument("--limit", type=int, default=50)
    command("check", "plan", "pin", "contract", "run")
    args = parser.parse_args()
    try:
        result, rc = run(args)
        print(wire(result))
        return rc
    except (ValueError, KeyError, TypeError, OSError, RecursionError, AttributeError) as err:
        print(wire(dict(decision="review", reason=type(err).__name__,
                        message=str(err)[:220] if type(err) is ValueError else "Check inputs, store and paths.")))
        return 2


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf8")
    sys.exit(main())
