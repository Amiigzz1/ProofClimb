# Map the decision and compare observed effects

Use this when a shared field, multiple entry points, background work or a proposed simplification can hide a second rule. Keep all maps and traces private. Identifiers, paths and operation counts can themselves be sensitive.

## Build a focused map

From the installed skill folder, replace the paths with the project root, an actual writer or schema, and a new private folder outside the project.

```sh
node scripts/hc.mjs graph ROOT src/transfer.js desk_id > PRIVATE/graph.json
node scripts/hc.mjs runtime PRIVATE/graph.json PRIVATE/events.json
```

Create the event file with the relevant fixture below before running the second command. These two commands read files only. Neither runs the application. Use `graph(root, file, fields = [])` from `scripts/graph.mjs` for in-process analysis.

- Inspect file nodes, their workspaces, symbols, fields, tables, effects and rule candidates. `imports` points from caller to dependency. `read`, `write` and `query` start at the source file. `line` is one-based. The graph combines [links](links.md), [static imports](research.md) and a limited upstream pass. Review `warnings`, `ambiguities` and relevant tests.
- Inspect each material `rules` location. Trace its input conditions, exceptions, fallback and resulting operation. Compare source, current configuration, documented intent and behavior. Record a sentence in project terms, a counterexample and evidence. Classify the finding as observed, configuration-dependent, an exception, historical behavior, conflicting evidence or an open hypothesis. Keep intended changes separate. A detected branch remains a candidate until verified.
- Compare consumers that use different sources for the same concept. Trace newly discovered terms from their writers. Build [transition coverage](coverage.md) before proposing a shared decision. Include deferred jobs and independent reports.
- `revision` identifies the focus, field selection and mapped source hashes. Keep the graph fingerprint with its event packet. Regenerate the graph with its `focus` and `requestedFields` on the same checkout after the run. Investigate changes before comparison. Use the experiment's separate scoped revision for `trace` or `run`.

The scanner samples common conditionals, policy checks, filters, aggregation, configuration, exceptions and effect calls. It cannot parse every language or decide intent. Shared aliases, comments, multiline SQL, generated code, dispatch through a framework and nested callbacks can mislead it. Inspect native references where needed. Maps follow up to eight levels of importing callers and two upstream levels with at most 150 additional dependencies. They cap rules at 600, nodes at 2,400 and edges at 6,000. Narrow the root on truncation.

## Observe without logging payloads

Use a disposable fixture and already authorized commands. Exercise the original operation with local fakes at external boundaries. Do not contact real recipients, queues or databases. Choose code identifiers only. Avoid personal data, environment values, request contents and secrets in labels. The wrappers do not provide isolation.

**Node.js 20+**. In the test harness, import `recorder` from `scripts/runtime.mjs`. The following assumes the graph, fixture and operation already exist. Supply the exact mapped source, category and field or effect label. A snapshot should be a small structured-cloneable value read synchronously. The recorder emits only a Boolean for the change.

```js
const capture = recorder(mapped.revision)
const runMove = capture.wrap('src/transfer.js', 'write', 'record.desk_id', transfer, () => record.desk_id)
const queue = { enqueue: capture.wrap('src/transfer.js', 'queue', 'queue.enqueue', localEnqueue) }
await runMove(record, destination, queue)
await drainLocalQueue()
writeFileSync(packetPath, JSON.stringify(capture.packet()), { flag: 'wx', mode: 0o600 })
```

Use `capture.observe(source, kind, target)` from existing callbacks only after observing the operation. Supported categories are `read`, `write`, `query`, `queue`, `cache`, `notify` and `event`. Wrap the actual observable boundary. A wrapper records call entry and settlement. A successful callback alone cannot prove state changed. Confirm persisted state with a fresh read. Test repeated and failed delivery separately.

**Python SQLite**. Add the installed skill's `scripts` folder to the fixture import path. Use a fresh in-memory connection with no other trace hook. Initialize fixtures before capture. The context manager clears its hook on exit.

```python
from runtime_sqlite import capture_sqlite
with capture_sqlite(db, mapped["revision"], "src/transfer.py") as packet:
    transfer(db, synthetic_record, destination)
    db.commit()
with open(packet_path, "x", encoding="utf-8") as output:
    json.dump(packet, output)
```

This adapter attributes the block to one source. Split blocks for separate owners. It extracts table names from common statements and records attempts, never SQL text. Quoted identifiers, triggers, complex expressions and driver-internal operations may be missed or misclassified. Re-read the resulting state and record any outstanding side effects.

## Decide what to investigate next

The equivalent event packet for another stack has `revision` equal to the graph fingerprint and `events` containing ordered rows like `{"source":"src/transfer.js","kind":"write","target":"record.desk_id","status":"ok","changed":true}`. Limit each packet to 10,000 operations. Match status to the actual observation, using `attempt`, `pending` or `failed` where appropriate. The comparison checks file, operation and target and reports candidate source locations.

An empty packet, in-flight call, failure, unknown operation, invalid input or wrong revision yields `pending` and exit 2. Follow every unexpected effect to the actual owner, add affected checks and repeat. Exit 0 and `covered` mean all recorded operations have candidate edges. This does not establish execution of unobserved paths or successful completion of attempted statements. Assess missing operations, counts, ordering and actual state separately. `runtime(mapped, packet)` provides the same comparison in-process.
