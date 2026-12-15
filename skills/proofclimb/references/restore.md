# Rehearse recovery of historical data

Use this when a fix changes an existing reader, saved records may already contain a wrong result, or an upgrade needs a reversible migration. Keep [continuity](continuity.md) for old-to-new transitions. A working fix for future operations can still open an old, incorrect export without correcting it.

## First collect the right inputs

- Obtain an immutable backup, the authoritative ordered event stream for the same record and cutoff, and independent business totals or a trusted reference. Work on detached synthetic or authorized disposable copies. Preserve the original bytes and revision outside the checkout. Never run production jobs, notifications, billing or writebacks from the rehearsal.
- Compare a known-good old save, a known damaged save and a newly created save. Include a transfer in each applicable direction. Check record identity, original owner, current owner, each person's balance, total, prior decisions and an operation after reopening. Verify an intact control stays intact.
- Missing log tails, duplicate or out-of-order events, unknown schemas, unaudited compaction, disputed business policy or a mismatched cutoff leave recovery open. Do not infer ownership from the current holder or invent records. A digest computed from the suspect log alone cannot prove completeness. Require independent provenance for the count, digest, supported schemas and expected state.
- Recovery here checks a portable JSON representation. Retain independent backups and use native tests for binary formats, transactions, concurrency, external effects, incomplete saves and actual process restarts.

## Run the example

From the distribution root run `node examples/restore/demo.mjs`. A desk switch leaves the total correct but puts a credit on the wrong account. The example demonstrates two simulated roles within one process. Use separate reviewers for real work.

## Prepare and pin a case

Keep a private archive per record and cutoff. The top level has exactly these fields.

| Field | Content |
| --- | --- |
| `version` | 1 |
| `snapshot` | Original export, kept unchanged. A JSON string can represent an exact serialized value. |
| `events` | 1–4096 events. Each has contiguous integer `seq` from 1, a unique string `id` of at most 128 characters, a positive integer `version` and its native payload. Distinguish an event ID from a retried request ID. |
| `expected` | Independently established current-format snapshot for this cutoff. Include stable IDs and all consequential fields. |
| `steps` | 1–64 lowercase action labels for follow-up checks. Include reads, rejections, reversals and later consequences. |
| `control` | Object containing `count`, `versions` (1–32 distinct supported schema numbers), `log_sha256` and `trace_sha256`. |

Use SHA-256 lowercase hex over UTF-8 `JSON.stringify` of the independent ordered event array for the log. Keep key order stable. Derive the trace in the trusted reference setup using `referenceTrace(reference, expected, steps)`. It includes the serialized state, effect, result and opening readback at each checkpoint. It rejects a reference that cannot survive restarts. Do not derive it from a candidate repair.

For a local driver, prepare the control from an independently reviewed journal manifest and trusted adapter. Choose a new private file outside the checkout for each artifact. This example uses a module next to the skill root's `scripts` folder. Adjust the import path for your driver.

```js
import { writeFileSync } from 'node:fs'
import { referenceTrace } from './scripts/restore.mjs'

const control = {
  count: manifest.count,
  versions: manifest.versions,
  log_sha256: manifest.log_sha256,
  trace_sha256: referenceTrace(reference, expected, steps)
}
const archive = {version:1, snapshot, events, expected, steps, control}
writeFileSync(archivePath, JSON.stringify(archive), {flag:'wx',mode:0o600})
```

Each input or receipt must fit in 1 MiB of lossless UTF-8 JSON with no repeated keys and at most 24 nested levels. Use canonical JavaScript number tokens and safe integers. Preserve exact decimals, large identifiers and leading zeroes as strings. The CLI checks raw number spelling. The JavaScript API sees already parsed values. Validate raw exports before parsing. Split large follow-up traces into separate cases with independently established starting points. Each trace has a 32 MiB cumulative observation budget across restart schedules.

From the skill folder use the JSON-only commands below. Keep the returned pin independently. It binds parsed input values and key order, including the expected state and controls. Whitespace changes do not affect it.

```sh
node scripts/hc.mjs restore pin ARCHIVE.json
node scripts/hc.mjs restore check ARCHIVE.json PIN AUTHOR.json REVIEWER.json
```

## Collect evidence

Each reviewer imports the module into a trusted local driver, recreates the same environment and independently runs the same revision on disposable state. The module path here starts at the skill root. Record actor and execution as distinct lowercase labels. Bind the actual adapter and application code, configuration, schema, fixture provenance and runtime with independent revision and environment digests. Verify them before and after collection. Keep each receipt private.

```js
import { readFileSync, writeFileSync } from 'node:fs'
import { rehearse } from './scripts/restore.mjs'

// Use the same independently pinned archive that passed the strict CLI check.
const archive = JSON.parse(readFileSync(archivePath, 'utf8'))

const receipt = rehearse(archive, originalPin,
  { actor, execution, revision, environment }, adapter)
writeFileSync(receiptPath, JSON.stringify(receipt), {flag:'wx',mode:0o600})
```

The synchronous adapter supplies `resume(snapshot)`, `rebuild(events)`, `snapshot(state)`, `observe(state,effect)` and `step(state,action)` returning `{state,effect}`. The trusted reference uses the same reader methods except rebuild. Serialize all important state, expose stable readbacks and accept null effects at opening. The candidate also supplies `migrate(originalSnapshot,events)` returning a new snapshot and `rollback(newSnapshot,backup)` returning the original snapshot. These methods receive detached JSON copies. Host code can still have side effects. Inspect it first and isolate all external resources.

1. Read the original export directly and rebuild from independently checked events. Compare opening and every follow-up against the trusted control. Test uninterrupted execution, restart after every save and one restart at each possible checkpoint, including opening. Other combinations require additional native tests.
2. Stop on replay disagreement or unstable restarts. Otherwise simulate the migration, reload its output, repeat from the same backup, run again on the migrated output and check rollback restores the original export and behavior. An adapter failure leaves the trial unresolved. Never turn a collection error into a passing receipt.
3. Run the CLI check. `clean` means the direct reader matched the expected behavior and the rehearsal passed. A legacy encoding can still change. `repairable` means direct observations differed but the replay, output, repeat, idempotence and rollback checks matched across the supplied runs. Both return exit 0. `review` returns exit 2, including a missing second receipt. Inspect the reason, log completeness and private evidence.

This tool checks consistency of supplied receipts. It cannot authenticate the collectors or establish that the external controls are authoritative. It never grants permission to apply a correction. Report affected and unaffected records, unresolved cases, evidence, rollback limits and any separate deployment decision.
