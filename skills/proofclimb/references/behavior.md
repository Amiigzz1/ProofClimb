# Compare data behavior on a disposable SQLite model

Use this when a change can affect historical ownership, dependent records, triggers, a delayed reader or the result of a rejected transaction. The CLI runs **reviewed synthetic SQL** using Python 3.9+ with SQLite and Node.js 20+. It creates fresh in-memory databases for every scenario. Use invented values and neutral identifiers. Keep real data, connection strings and credentials out of the fixtures. The SQL restrictions and execution budgets do not make untrusted inputs safe.

The report is evidence at the **model** layer. It cannot establish that the project uses this schema, SQL dialect, path or business policy. Verify the original application separately. See [evidence layers](trace.md).

## Try a transfer and a later reminder

From the distribution root, use a private output path on the same volume. The parent directory must exist.

```sh
node skills/proofclimb/scripts/hc.mjs behavior schema examples/behavior/fixture.json
node skills/proofclimb/scripts/hc.mjs behavior run examples/behavior/fixture.json examples/behavior/candidate.json
node skills/proofclimb/scripts/hc.mjs behavior run examples/behavior/fixture.json examples/behavior/broken.json
node skills/proofclimb/scripts/hc.mjs behavior generate examples/behavior/fixture.json examples/behavior/candidate.json ../reminder.test.mjs
node --test ../reminder.test.mjs
```

1. Inspect the foreign keys, compound associations, update/delete actions, index keys, declared constraints, views and triggers. `primaryKey` records the ordinal in a composite key. `notNull` follows the SQLite metadata flag. Constraint expressions, default values and trigger bodies stay private. Review those in the trusted source. An implicit parent key can have a null target column.
2. Follow the move, rejected move, subsequent worker and no-transfer control. `attempts` records access SQLite prepared, including trigger/view origins where available. `boundaries` records attempted transaction commands. Inspect `outcome` and `changes` for actual results. A failed deferred commit can be followed by rollback. An update can have no net effect. A changed row appears as one removal and one addition.
3. Compare the broken version. It sends the reminder to the right desk but rewrites the original receipt. Both the historical rule and the independent table comparison fail. Run exits 0 for pass, 1 for a completed comparison with failures and 2 for pending or invalid input. Pending results can contain confirmed failures too. Read both `unknowns` and `failures`.
4. The generated Node test pins the reviewed fixture, engine and observed baseline digest. It replays the baseline and whichever candidate is now stored at the configured path. Save a separate copy of the candidate to experiment. Check `comparison` after generation. Generation can succeed on a known failing candidate so you can reproduce the failure before applying a fix. It refuses pending policies and existing output paths. A changed contract requires review and a fresh suite.

## Define a testable rule

The examples use two JSON files. Edit copies of the files in a private directory. A fixture supplies the following fields.

| Field | Meaning |
| --- | --- |
| `version` | Use `1`. |
| `schema` | Ordered list of SQLite CREATE TABLE, VIEW, INDEX or TRIGGER statements. Split statements across entries. |
| `seed` | Optional list of INSERT statements establishing identical initial state. |
| `baseline` | Map action names to arrays of UPDATE, INSERT, REPLACE, DELETE or SELECT statements. |
| `scenarios` | Each has an `id` and ordered `steps`. Every step has a globally unique `id`, an `action` and optional named `args`. All statements of one step share a transaction. |
| `rules` | Assertions on fresh post-step reads. Every step needs at least one rule. |

The candidate contains only an `operations` map. Its action names and those in the baseline must equal the set of actions exercised. A step checks transaction outcome against baseline by default. Set `expect` on the step to `commit`, `constraint` or an exact SQLite constraint code when supported by Python. Check every intentional difference against a real decision.

Each rule has a unique `id`, a read-only `query` over fixture tables and a `policy`. Optionally limit it to step IDs with `after`. Queries receive the same arguments as the action. Rows compare as multisets including duplicates. Use `ordered: true` with an explicit ORDER BY for a sequence-sensitive check.

- **preserve** compares against the observed baseline for the same step. Confirm the old behavior deserves protection before choosing this.
- **require** needs `expect` as an array of rows and `authority` as a label linking to an approved policy. Verify that source independently. A label cannot grant consent. For intentional state differences, list affected `tables` and select every column and row for each authorized table in a dedicated rule. The observed result must match the entire table on each side. A filtered result that hides other rows cannot authorize the difference.
- **open** records differences and leaves the outcome unresolved. Contradictory required rows for the same literal query and ordering on the same step also yield pending. Different queries expressing incompatible policies still need human review.

`pc_transactions` checks all declared transaction outcomes. `pc_effects` flags every unexplained table difference after every step, including effects outside the named queries. The coverage summary counts modeled transitions and rule observations. It lists views and triggers absent from the candidate's prepared operations. Preparation does not prove a trigger branch ran. The model ignores SQLite internal tables, hidden row IDs, transient effects within one transaction, delivery to external services and concurrency. Include separate steps for queued work and independent scenarios for controls.

Use simple ASCII identifiers and deterministic statements. Keep fixtures small. Limits include 1 MiB per JSON file, 128 schema statements, 24 scenarios, 100 total steps, 32 statements per action, 128 rules, 4,000 step/rule combinations, 10,000 rows per read and a 15-second worker timeout. Only common SQLite functions are enabled. Invalid or unsupported cases remain pending. Split large cases and check that no transition or control was lost.

## Observe the actual code in a trusted local application test

When the application supports an isolated in-memory SQLite connection, call its real function in a test harness. Add the installed scripts directory to the harness import path. Supply a dedicated connection with no other authorizer or trace callbacks, default row/text factories and no open transaction. Prepare schema and synthetic data first. Keep outbound integrations fake.

```python
from behavior_runtime import metadata, observe, runtime_events

schema = metadata(db)
with observe(db, "transfer") as result:
    transfer_member(db, member_id=3, desk_id=2)
assert result["status"] == "settled"
packet = runtime_events(result, graph_revision, "src/transfer.py")
```

The observer records SQL access metadata and compares net table contents before and after the call. It never commits or rolls back the application transaction. A still-open transaction leaves the result pending. A settled call can include a rollback. Assert the intended outcome in an independent read and plan a separate observation for deferred work. The wrapper limits SQL operations and replaces callbacks during capture. If that changes the tested path, keep the finding inconclusive and use native instrumentation instead.

Pass the packet to [runtime](graph.md) with the exact revision of the mapped graph. The bridge attributes the whole block, including trigger effects, to the specified application source. Inspect the original observation for the trigger origin. Keep sanitized reports private. They include schema identifiers, counts, rule labels and digests.
