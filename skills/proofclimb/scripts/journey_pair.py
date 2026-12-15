"""Compare two local journey reports. Time and individual worker identifiers may vary."""
import hashlib
import json
import math
from pathlib import Path
import re
import sys

from queue_trace import QueueTrace


def _need(condition):
    if not condition:
        raise ValueError("Check the journey evidence and limits")


def _queue(q, case):
    if q is None:
        return None
    _need(isinstance(q, dict) and len(q["events"]) <= 16384 and len(q["jobs"]) <= 4096)
    replay = QueueTrace(case, expected=q["expected"], delivery=q["delivery_required"], max_attempts=100)
    chains, ids, last = {}, set(), -1
    for event in q["events"]:
        job, parent = event["job"], event["parent"]
        _need(re.fullmatch("[a-f0-9]{64}", job) and (parent is None or parent in ids))
        _need(type(event["ns"]) is int and event["ns"] >= last)
        last = event["ns"]
        ids.add(job)
        replay.note(job, event["stage"], attempt=event["attempt"], correlation=case, parent=parent)
        chains.setdefault(job, []).append((event["stage"], event["attempt"]))
    state = replay.report()
    _need(state["decision"] == q["decision"] == "complete" and not q["issues"] and
          state["retries"] == q["retries"] and len(ids) == len(q["jobs"]) == len(state["jobs"]))
    by_job = {row["job"]: row for row in q["jobs"]}
    _need(set(by_job) == ids)
    hashed = {hashlib.sha256(job.encode()).hexdigest(): job for job in ids}
    groups = {}
    for item in reversed(state["jobs"]):
        key = hashed[item["job"]]
        row = by_job[key]
        parent = hashed.get(item["parent"])
        _need(row["stage"] == item["stage"] and row["parent"] == parent and row["attempt"] == item["attempt"])
        group = [chains[key], sorted(groups.get(key, []))]
        groups.setdefault(parent, []).append(hashlib.sha256(json.dumps(group).encode()).hexdigest())
    return q["expected"], q["delivery_required"], sorted(groups[None])


def _check(row):
    _need(row["decision"] == "matched" and row["issues"] == [] and
          row["visible"] == row["stored"] == row["expected"] and
          re.fullmatch("[a-f0-9]{64}", row["expected"]) and
          type(row["fresh_reads"]) is int and row["fresh_reads"] > 0 and
          isinstance(row["controls"], dict) and row["controls"] and
          all(v is True for v in row["controls"].values()))
    _need(len(row["writes"]) == 1 and len(row["background"]) <= 128)
    for request in row["writes"] + row["background"]:
        _need(request["verb"] in ("POST", "PUT", "PATCH", "DELETE") and
              type(request["status"]) is int and 200 <= request["status"] < 400)
    elapsed = row["ms"]["total"]
    _need(type(elapsed) in (int, float) and math.isfinite(elapsed) and elapsed >= 0)
    return (row["before"], row["expected"], row["controls"], row["writes"],
            _queue(row["queue"], row["case"]))


def compare_runs(first, repeat):
    _need(type(first) is list and type(repeat) is list and 1 <= len(first) == len(repeat) <= 512)
    names = [r["case"] for r in first]
    _need(names == [r["case"] for r in repeat] and all(re.fullmatch(r"[\w.-]{1,128}", x) for x in names)
          and len(names) == len(set(names)))
    cases = []
    for x, y in zip(first, repeat):
        result = {"case": x["case"], "decision": "review"}
        try:
            a, b = _check(x), _check(y)
            if a == b:
                result.update(decision="matched", checks=len(x["controls"]),
                              jobs=len(x["queue"]["jobs"]) if x["queue"] else None,
                              total_ms=[x["ms"]["total"], y["ms"]["total"]])
        except (KeyError, ValueError, TypeError, OverflowError):
            pass
        cases.append(result)
    return {"decision": "matched" if all(x["decision"] == "matched" for x in cases) else "review",
            "cases": cases}


def main(args):
    _need(len(args) == 2)
    files = list(map(Path, args))
    _need(all(f.is_file() and not f.is_symlink() and f.stat().st_size <= 8388608 for f in files)
          and not files[0].samefile(files[1]))
    return compare_runs(*(json.loads(f.read_bytes()) for f in files))


if __name__ == "__main__":
    try:
        summary = main(sys.argv[1:])
    except (TypeError, ValueError, KeyError, OSError, RecursionError):
        summary = {"decision": "review", "error": "Supply two distinct valid journey reports"}
    print(json.dumps(summary))
    sys.exit(0 if summary["decision"] == "matched" else 2)
