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
- Use a nonempty prefix with a valid persisted history, then two or more steps. The planner keeps the original, omits and repeats each step, retries later, swaps neighbors and adds both replacements and follow-ups for declared alternatives. It removes identical sequences per history. Treat a newly impossible sequence as a test of the defined rejection behavior. If the domain cannot judge it, narrow the plan before freezing or keep that question open.
- The fresh path starts empty and executes prefix plus steps. Resume loads the prior writer's snapshot directly. Rebuild uses the prior writer's log. With rollback enabled the old reader opens a snapshot produced by the new writer after the prefix, then processes the steps. Include prefixes with new data if rollback must cover new records. Declare unsupported rollback explicitly when out of scope. Compare each path to its own independent expectations. Equal final states can hide different histories.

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
| `fixtures` | Object keyed by history ID. Bind each exact old snapshot together with its replay log using one consistent SHA-256 encoding. |
| `rows` | Object keyed by every generated path ID. Each array contains an opening observation followed by one after each action in the path's `steps`. Each observation has exactly the declared check keys. Use explicit JSON null for a meaningful absent result, never for a skipped check. |

Observe stable identities, ordered effects, persisted readbacks and client-visible errors. Omit volatile timestamps only by prior agreement. For exact decimals, large integers or byte strings use canonical strings. A fixture or setup error must abort collection. A business rejection is an ordinary observable result. Show unchanged state and side effects.

For a synchronous JavaScript application import `capture(policy, metadata, oldWriter, subject)` from `scripts/continuity.mjs`. Pass the first five receipt fields as metadata. The helper constructs plan, fixtures and rows. See the distribution's `examples/continuity/meter.mjs` for the complete adapter. Supply `initial()`, `step(state, token)` returning `{state, effect}`, `snapshot(state)`, `log(state)`, `resume(snapshot)`, `rebuild(events)` and `observe(state, effect)`. At opening the effect is null. Return detached plain JSON values and use fresh stores. For a real application the driver must exercise its actual serializer, old reader and replay path.

Plans allow 1–24 histories, prefixes of 1–32 actions, 2–24 steps, up to 6 alternatives per token, 48 checks and 256 files. Split large jobs at 512 paths, 4096 observations or 1 MiB per JSON file. Keep nesting within 24 levels including the receipt. Preserve at least one cross-boundary history per relevant interaction. The command refuses oversize studies instead of silently truncating coverage.
