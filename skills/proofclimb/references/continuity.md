# Old data and independent merge checks

Use this for interacting changes to a stateful system. Keep the ordinary focused path for one isolated edit. Start with the native application and a small synthetic history. The CLI only reads JSON and fingerprints selected files. The optional JavaScript helper runs adapters you supply. Review them and their dependencies first. Use disposable stores without real jobs, customer records or live integrations.

## Try a failing alternative

From the distribution root run `node examples/continuity/demo.mjs`. It exercises a meter with a paused interval, a new credit and a reset. A wrong implementation loses the credit at reset. The demo reports a short reproducer and compares a working implementation twice using simulated roles. For a real review use separate people or independent sessions.

## Start with a contract

Before editing, collect named assertions from the issue, client code, native tests and previous investigation. Include exclusions and unselected diagnostic examples. Split mixed observations so each has a single obligation. Freeze a reviewed policy in private storage and keep all evidence outside the target checkout.

```json
{
  "version": 1,
  "files": ["meter.mjs"],
  "checks": {
    "used": "preserve",
    "paused": "exception",
    "balance": "change",
    "after-reset": "joint"
  },
  "rollback": true,
  "histories": [
    {
      "id": "carry",
      "prefix": ["tick", "pause"],
      "steps": ["tick", "resume", "bonus", "reset", "tick"],
      "alternatives": {"bonus": ["zero"]}
    }
  ]
}
```

- Include all affected files, readers, schema and settings in `files`. Use project-relative regular files with forward slashes. Bind the runtime and other inputs in the environment digest. Unlisted files are outside this check.
- Each category needs an observable field. A `preserve` field tracks working behavior. An `exception` tracks an explicit narrow rule. Both must agree between baseline and independent expectations at every checkpoint. A `change` is an intended difference. A `joint` field measures an outcome that depends on both edits. Each change and joint field must differ from the baseline somewhere on an original history outside rollback. Write at least one case where omitting either edit breaks that interaction. Verify this by running both partial versions as alternatives. Labels alone cannot establish causation.
- Use short lowercase action names referring to stable payloads in a separate fixture table. Reusing a token should repeat the original operation, including its identity. Map an alternative to a changed payload with the same identity, or a boundary case. Include invalid operations with expected errors and deliberate absences. Model clock advances, later decisions, reversals and reads as explicit actions.
- Use a nonempty prefix with a valid persisted history, then two or more steps. Capture needs a non-null old snapshot and a nonempty replay log at every save point, including automatically selected ones. A prefix of rejected actions may leave the log empty. Check this before locking. Use a genuine initialization event if the system records one, or revise the fixture and document the coverage gap. Never invent a write to make an empty log pass. The planner keeps the original, omits and repeats each step, retries later, swaps neighbors and adds both replacements and follow-ups for declared alternatives. It removes identical sequences per history. Treat a newly impossible sequence as a test of the defined rejection behavior. If the domain cannot judge it, narrow the plan before freezing or keep that question open.
- The fresh path starts empty and executes prefix plus steps. Resume loads the prior writer's snapshot directly. Rebuild uses the prior writer's log. With rollback enabled the old reader opens a snapshot produced by the new writer after the prefix, then processes the steps. Include prefixes with new data if rollback must cover new records. Declare unsupported rollback explicitly when out of scope. Compare each path to its own independent expectations. Equal final states can hide different histories.

## Explore within a budget

For timing, transfers and ownership changes, run `node examples/continuity/demo.mjs --transfer` from the distribution root. The reference moves a ticket between desks and keeps the earned credit with the original desk. A faulty version silently moves both. The total still agrees. The individual desk read catches it. Inspect `examples/continuity/transfer.json` and `desks.mjs` for the complete example.

Start with the reviewed histories. Change `version` to 2 and add this top-level object, substituting your actions. Existing version 1 policies keep their original plan, receipts and limits. Changing version or settings requires new evidence and a new pin. Keep previous pins and receipts.

```json
{ "explore": {
  "seed": 731,
  "actions": ["open", "pause", "resume", "stamp", "move", "west", "east", "settle"],
  "transfers": [{"setup": ["open", "stamp"], "transfer": "move", "from": "west", "to": "east"}],
  "maxPaths": 160,
  "maxActions": 1200,
  "retain": true
} }
```

1. **Define the action vocabulary.** Give 2–128 distinct tokens including every prefix, tail and alternative. Each action must have an observable result in every reachable state, including valid rejections. Choose a 32-bit unsigned integer seed before execution. The planner mixes targeted edits, other save points on the same history and seeded samples of the tail. It selects optional groups by newly covered edit types, adjacent actions and save boundaries per logical action, using stable order for ties. This estimates variety. It cannot know which failures matter most.
2. **Model a handoff.** Give up to 12 transfers, or `[]` when irrelevant. Supply a setup token or a sequence of 1–24 actions, one handoff token and two distinct read-only tokens for the former and new parties. Use a known accepted setup. Observe the identity, both readbacks, earned amounts, pending activity and original attribution in separate fields. For each transfer the planner requires a no-transfer control plus saves immediately before and after it. Optional probes reverse read order, repeat the transfer or read before moving. Model the reverse transfer separately when meaningful.
3. **Choose a budget.** Use `retain: true` for acceptance. All previous version 1 scenarios for those histories run first. In diagnostic runs only, `false` keeps original sequences and mandatory transfer controls while ranking the rest. Replace no existing release checks with a diagnostic subset. The planner refuses a budget below mandatory work. It keeps complete reader groups, consuming 3 paths each or 4 with rollback. `maxPaths` is 1–512, `maxActions` is 1–32768. A logical action includes writing a prefix once per path even when the helper caches it. The 4096-observation cap and file limits still apply. Inspect `selection` for required groups, selected and offered counts by method, omitted groups and spent actions. Split a plan if an important case is missing. Increase coverage with a separately pinned seed while keeping the failed seed.
4. **Check the evidence.** Compare opening rows as well as follow-ups. For version 2, use the group's `fixture` as the key in `fixtures`. Generate the old snapshot and replay log from the actual path prefix. Identical prefixes must carry the same digest. Fresh `steps` already include the prefix. A `transfer` index refers to the entry in the policy. `lock.readers` compares each of the last two reads with its no-transfer control. `shared` flags changes identical across both readers. `unobserved` means no reader-specific difference was demonstrated for that side. This is normal for some intentionally unchanged fields. Check separately that the read tokens worked and the transfer was accepted. Compare an intentionally wrong alternative. `challenge.transfers` reports mismatches on those paths without exposing raw values. A global change or a passing receipt alone cannot establish correct attribution.

### Discover workflows

Use [infer](infer.md) with the original policy and an independent synthetic reference when available. Inspect changed and unchanged examples, data dependencies and inferred reset sequences. Preserve the full prior plan with `--keep`. Inferred tests share the existing ceilings and may remain unselected. Run a separately pinned supplement when the original plan is already full.

### Exercise a complete business cycle

When an effect can accumulate, move with a record or be reversed later, add `motifs` inside a version 2 `explore` object. Use a normal business contract and its action vocabulary. Keep any known failing example as a separate regression. Each workflow has a distinct lowercase ID and the following required arrays. Use an empty array where a phase does not apply.

```json
{
  "motifs": [{
    "id": "settlement",
    "setup": ["open"],
    "cycle": ["stamp", "stamp"],
    "reset": ["resume"],
    "handoff": ["move"],
    "undo": [],
    "readers": ["west", "east"],
    "delays": ["pause", "resume"],
    "finish": ["settle"]
  }]
}
```

Supply 1–8 workflows. Each sequence contains up to eight known actions. Give a nonempty cycle and, for `delays`, up to three distinct individual alternatives such as one day, the due interval and the next day. The planner tries a second cycle with and without reset, partial completion, split ownership, corrections before and after handoff, a later settlement and repeated waits. Keep each side of a generated save point within 32 actions. Verify a partial payment or reversal was accepted and had the intended meaning. A token alone cannot establish that.

In diagnostic mode, added probes compete with other optional tests. Inspect `selection.workflows[].probes`. Each probe maps to an executed fixture or null for an omission. Multiple requests can share the same sequence and save point. Always keep the previous results and examine losses as well as gains.

For a release, preserve the previous version 2 plan. Start with its exact policy **before** workflows were added, keep all settings including seed, histories and retention flag, add the motifs and copy the original budgets into `explore.extend`. Raise the outer budgets as needed within existing limits. For a prior plan with 160 paths and 1200 actions this fragment goes inside `explore`.

```json
{
  "extend": {"maxPaths": 160, "maxActions": 1200},
  "maxPaths": 512,
  "maxActions": 32768
}
```

This recreates the original groups in order and then requires every distinct workflow probe. Compare the first `selection.carriedPaths` entries against the pinned original plan. A changed seed or history means a different baseline. The command refuses insufficient capacity. When needed, split the workflows across separate policies and run the original frozen plan alongside them. Recollect evidence and pin each plan independently. To check a save written by a faulty release or test the repair of an existing record, use [historical recovery](restore.md).

[Keep verified reductions](journeys.md#reuse-a-verified-failure) as private regression inputs when extending a study.

### Reproduce an exposed alternative

Run this for each isolated faulty build when trusted synchronous adapters are available. The JSON CLI only compares supplied evidence. The optional JavaScript helper executes local code, so review adapters first, use synthetic stores and disable real effects. Use the same implementations as the receipts. The module path below is relative to the skill root. Adjust the import to your driver location.

```js
import { reproduce } from './scripts/continuity.mjs'

const result = reproduce(policyFile, beforeFile, expectedFile, pin, variantFile,
  { legacy: oldWriter, expected: reference, variant: faultyBuild }, 128)
console.log(result.witness, result.reproduction)
```

The helper verifies the lock and replays the shortest recorded failing prefix against the exact observations. It tries ordered subsequences from shortest to longest. It keeps the reader lane, the side of the save point, the last failing action or opening, the first different fields and their expected and observed values. It rechecks the chosen replay, including fixture stability. A setup error or drift interrupts the check. Keep it unresolved and investigate. The result contains tokens and a digest, with raw observations kept private.

The budget allows 1–4096 reduction trials per alternative, default 128, plus the original replay and final check. `exhausted: true` leaves minimality open. `shortestSubsequence: true` applies only within that witness and failure definition. It cannot prove a globally shortest history or the root cause. A survivor has no reproduction. Preserve the original failure alongside the reduced case, add it to regression tests and recheck on the actual combined code.

## Capture and verify

Use these commands after `node scripts/hc.mjs` from the installed skill. Keep the printed lock digest in the approved plan or another independent record. Regenerating it on a changed expectation silently changes the question.

```sh
continuity plan POLICY.json
continuity lock POLICY.json BEFORE.json EXPECTED.json
continuity challenge POLICY.json BEFORE.json EXPECTED.json PIN VARIANT.json
run revision ROOT meter.mjs
continuity check POLICY.json BEFORE.json EXPECTED.json PIN ROOT AUTHOR.json REVIEW.json
```

1. Use the generated paths in a trusted native driver. Capture the unmodified release, then collect expected values from an independent contract, reviewed fixtures or reference. Do not learn expectations from candidate output. Lock the three input files before editing. An unexpected control difference invalidates the lock.
2. Exercise a plausible faulty alternative on a disposable copy. Give it a distinct revision. `exposed` returns a shortest failing prefix among the generated observations, counting setup actions. `survived` requires review. Distinguish an equivalent alternative from a coverage gap. Retain the original evidence if you revise the plan.
3. Rebuild and run the exact merged code with all original checks. Independently repeat on the same bytes from the frozen inputs, withholding author output from the reviewer. Record the revision from `run revision ROOT FILE...` over exactly the policy paths at collection time. Recheck it afterward. Use different execution IDs for every run. Never copy a receipt and relabel it. With no independent reviewer, report that limitation and leave this check open.
4. `matched` requires complete, identical observations on the selected revision. A confirmed mismatch returns `reject` and exit 1. Disagreement, stale evidence, malformed inputs or missing coverage return `review` and exit 2. Confirmed failures take priority over disagreements. The first 32 divergent fields are listed with checkpoint and action, without raw values. Investigate differences in the private receipts. A changed merge needs new observations.
5. The tool checks consistency of reported identities and digests. It cannot authenticate reviewers, prove execution, validate the intent of a business rule or attest to unsupplied files. Keep native logs and reviewer provenance separately. Use [fleet](fleet.md) for actual worker coordination, [witness](witness.md) for isolated faults and [lab](lab.md) for broader scenario generation.

## Observation format

The CLI accepts native receipts in UTF-8 JSON. Each has exactly these fields.

| Key | Meaning |
| --- | --- |
| `actor`, `execution` | Named collector and unique run ID. Use lowercase labels starting with a letter, up to 64 characters, with digits, dot, dash or underscore. |
| `revision`, `suite`, `environment` | Lowercase SHA-256 digests of the tested revision, frozen fixture and test suite, and runtime settings. Use the same suite and environment for every collector. |
| `plan` | The generated `plan_sha256`. |
| `fixtures` | Object keyed by history ID for version 1 or by path group fixture ID for version 2. Bind each exact old snapshot together with its replay log using one consistent SHA-256 encoding. |
| `rows` | Object keyed by every generated path ID. Each array contains an opening observation followed by one after each action in the path's `steps`. Each observation has exactly the declared check keys. Use explicit JSON null for a meaningful absent result, never for a skipped check. |

Observe stable identities, ordered effects, persisted readbacks and client-visible errors. Omit volatile timestamps only by prior agreement. For exact decimals, large integers or byte strings use canonical strings. A fixture or setup error must abort collection. A business rejection is an ordinary observable result. Show unchanged state and side effects.

For a synchronous JavaScript application import `capture(policy, metadata, oldWriter, subject)` from `scripts/continuity.mjs`. Pass the first five receipt fields as metadata. The helper constructs plan, fixtures and rows. See the distribution's `examples/continuity/meter.mjs` for the complete adapter. Supply `initial()`, `step(state, token)` returning `{state, effect}`, `snapshot(state)`, `log(state)`, `resume(snapshot)`, `rebuild(events)` and `observe(state, effect)`. At opening the effect is null. Return detached plain JSON values and use fresh stores. For a real application the driver must exercise its actual serializer, old reader and replay path.

Plans allow 1–24 histories, prefixes of 1–32 actions, 2–24 steps, up to 6 alternatives per token, 48 checks and 256 files. Split large jobs at 512 paths, 4096 observations or 1 MiB per JSON file. Keep nesting within 24 levels including the receipt. Preserve at least one cross-boundary history per relevant interaction. Version 1 refuses oversize plans. Version 2 reports the omitted optional groups. Both reject oversize receipts.
