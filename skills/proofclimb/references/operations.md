# Business operations

Use this before changing a lifecycle, assignment, stock movement, merge or restoration. Keep observations, application fixtures and scan outputs in a private directory outside the repository. Use synthetic records in an isolated local test configuration. Disable external delivery and jobs or replace those boundaries with local recorders. Never point the adapter at a live service.

## 1. Map the code before editing

~~~sh
node scripts/hc.mjs operations ROOT
node scripts/hc.mjs policies ROOT
~~~

Start from an individual changed record. Read its caller, registration, service, write and secondary consumers. Compare the two scan revisions. A mismatch requires a new scan.

- The source pass reuses the bounded delimiter lexer from [bridge](bridge.md). It reads ordinary PHP and JS/TS including JSX/TSX without loading project code. Look at file, line, receiver, scope, fields, method and reason. Stack labels use filename and source conventions. A React handler, a client request, a route and a persistence call can describe the same action. Count them separately.
- Follow normalized method and path suggestions, then verify prefixes, conditions, route order and deployed handlers. Check dynamic calls, method overrides, aliases, macros and computed payloads by hand. Use bridge for the Laravel trace. Inline SQL is interpreted only at recognized database calls. A dynamic prefix stays unknown.
- Use plan to select checks by operation. A field assignment suggests a transfer but cannot establish the prior value. Verify both readers, attribution, totals and historical rows. For delete and restore, distinguish visibility from physical removal, and check repeat attempts. Look for writes in callbacks, background workers, caches and reporting tables.
- Inspect gaps, skipped files, clipping and reached limits. Per pass the ceilings are 120,000 entries, 30,000 files, depth 48, 1 MiB per file and 64 MiB total. The report retains up to 4,000 sites, 32 fields per site and 4,000 rule hints. A file can exhaust the lexer or reused-payload work budget. Split the scan by module and recheck cross-module edges. Empty output cannot establish absence.

## 2. Recover intent

The policy pass reads text documentation, recognizable tests, changelogs and release notes. To include local commit subjects, supply an already reviewed git-history.json in the scanned input, for example in a separate evidence directory. The tool never invokes Git or reads repository internals.

~~~json
[{"commit":"123abcd","subject":"Closed orders cannot be transferred"}]
~~~

For each candidate open the original file and line, or the exact commit and record. A separate anchor marks a nearby heading or test context. Short excerpts can contain business details. Keep them local. Match the installed revision, subject, product area, preconditions and exceptions. Topic overlap suggests source sites. Opposing language on similar topics flags potential conflicts. These English and Arabic phrase heuristics can miss negation, exception clauses and multi-line assertions.

Every candidate starts with learned authority. Check the version and owner of the rule separately. Use [judge](create-flow.md) only with a verified scope, independent origin and concrete expected observations. A commit, an example, a passing test and a repeated failure all need interpretation. Carry unresolved business choices to the user.

## 3. Capture two real executions

Prepare fresh deterministic fixtures twice. Project just the necessary columns, stable primary keys, dependent tables and unrelated controls. In an existing trusted in-memory SQLite harness, add the skill scripts directory to the Python import path and use Python 3.10 or newer.

~~~python
from capture import Capture

def collect(db, submit, check_result, signals):
    lab = Capture(db, {"stores": [], "bins": ["store_id"], "items": ["bin_id"]})
    def action():
        result = submit()
        checks = [{"name": "destination and unchanged sibling", "pass": check_result(result)}]
        return checks, list(signals)
    case = lab.observe("move", "transfer", {"table": "bins", "id": 3}, action)
    return [case], lab.relations, lab.gaps
~~~

Supply your own trusted local operation, controls and recorder. For Django ensure the SQLite connection is open and pass its underlying sqlite3 connection. Capture discovers declared single-column foreign keys to id within the projection. Review omitted columns and tables, composite keys and ambiguous references in gaps. Add verified application-level links separately. Compare direct reads with ORM state. Never silently omit a relevant gap.

The helper bounds rows, uses a savepoint and checks that the projected rows return to their initial values. The action must leave transaction control to the helper. Savepoints cannot reverse external calls, manual commits, other connections or third-party effects. Use disposable infrastructure for those. A rolled-back run can miss post-commit hooks. Check their delivery separately.

## 4. Compare without writing to the application

Save the two case arrays and one identical array of relations as separate UTF-8 JSON files. Run each business action in a fresh process. Reusing a file or copying an observation cannot prove independence.

~~~sh
node scripts/hc.mjs effects FIRST.json REPEAT.json RELATIONS.json
~~~

Other backends can produce the same schema. See the repository example in examples/continuity/effects.mjs.

- Each case supplies id, kind (update, delete, transfer or restore), root with table and id, before and after maps of table names to rows, checks, events and boolean rollback. Use stable scalar columns and exact id values. Use strings for large IDs or exact decimal values. Compare all relevant columns including previously empty tables.
- Each check has a distinct name and boolean pass. Each ordered event has service, action and correlation matching the case id. Keep duplicate events. Empty arrays leave service coverage unknown. Distinguish observed method returns from delivery to a downstream consumer. For a controlled rejected operation provide a stable rejection code and verify that reason independently. A changed projection on rejection needs review.
- Relations are objects with from, field and to. Collect complete keys in both states. The report shows changed field names, hashed row keys, one shortest path per state and ordered signals. Shared ancestors do not establish a direct link. If a deleted root had surviving dependents in at least two different tables pointing to a single pre-existing record, the successor hint follows that record and its children. Confirm the destination and the business meaning independently.
- Input limits include 8 MiB per file, 16 MiB combined normalized evidence, 256 pairs, 20,000 rows per state, 2,000 changed rows per case and 24 edges per path. Split large runs with intact controls. Exit 2 indicates incomplete evidence, invalid input or a result needing review. Exit 0 means the selected observations reproduced. It cannot certify policy, unobserved columns, delayed effects or correctness of the entire application.

Before adopting a change, re-run the same checks on the candidate, include inverse operations and a negative control, and compare with the original and the accepted policy. Keep a separate list of what remains untested.
