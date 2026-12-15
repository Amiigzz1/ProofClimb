# Process logs, stateful checks and reconciliation

Use this diagnostic pass on trusted offline adapters. For release evidence run the full [continuity checks](continuity.md), including pinned examples and independent receipts. The in-memory runner can stop after a single difference. It cannot verify who ran a check, validate a deployment, or certify a release.

Run `node examples/continuity/workflow-check.mjs` from the distribution root. For an installed skill, import the named functions below from its scripts directory in your own trusted harness. Use small synthetic records and detached deterministic adapters. No project code is imported by the CLI.

## Learn observed order

- Call `mineLog(events, {window:1})` in `process-log.mjs` on 1–32,768 events. Each event needs nonempty strings `caseId` and `action`, a safe integer `sequence` unique within its case, and optionally an integer `time` in one common unit. Resolve ties first. Never sort by display labels or cross case boundaries. For object histories that span cases see [relationships](relations.md).
- The result lists starts, ends, exact variants and links at a distance of 1–8. Compare a link's frequency with its distinct case count. Use total duration only with the corresponding timed count. Missing endpoints are excluded. Missing activity is an open question. An observed sequence may itself be wrong.
- Use an approved successful reference and [guided inference](guided.md). Preserve the original log separately. The model pin describes a projection. Keep a separate source digest for raw evidence.

## Select and replay paths

```js
const inferred = infer(root, policy, {
  adapter:reference, keep:{maxPaths:480,maxActions:4000},
  guided:{limit:24,budget:512}
})
const plan = workflowPlan(inferred, {events,reference})
const originalPin = plan.pin // record separately before evaluating
const trial = checkWorkflows(plan, originalPin, {
  legacy, reference, variants:{healthy, alternative}
}, {property:({row})=>Number.isSafeInteger(row.total)})
```

Replace the sample property with a reviewed contract over actual fields. Use `workflowPlan` from `process-plan.mjs` and `checkWorkflows` from `stateful.mjs`. Start with a proposed current inference. If events are absent, use the declared histories. Inspect the counts of omitted log variants and edges, omitted probe families and skipped checks.

1. Preserve all previous paths by default. The new cap defaults to 768 paths and 7,200 actions. Increase it up to 1,024 and 12,288 if needed. A smaller explicit `retain` count is for exploration only. Review `displaced` and retain the original run. Use `required` to pin additional cases as `{lane,prefix,steps}`. For fresh paths put all actions in steps and set prefix to an empty array. For resume, rebuild and rollback include a nonempty setup and a nonempty suffix. The entire setup counts against the action budget. Required paths that do not fit raise an error.
2. Include a trusted reference for command discovery. Use `commands:{budget:256,enabled:(state,action)=>true}` to adjust its two deterministic passes. The limit is 2,048 trials per pass. A false guard prevents a proposed extension. Keep declined business operations in scope when their result matters. Inspect `exploration.capped` before drawing conclusions. The planner varies queue population, re-entry, repeated completion, concurrent claimants and save points before and after interrupted work.
3. Optionally call `climbWorkflows(plan, originalPin, reference, {seed:47})` from `climb.mjs` before seeing variant results. Freeze the returned plan and pin. This appends candidates with new reference signatures per step. It samples initial coverage, then tries cuts, swaps, repeats and splices, including altered save points. A search uses fresh execution on the reference to rank sequences. The checker replays each actual lane. Read `search.history` and `search.reason`. Two rounds without additional signatures end the default search. A plateau describes this sample only. Limits also stop the search. Set rounds up to 16, width up to 64 and budget up to 8,192 uncached steps per pass. Extra paths cost time. Use them for unresolved interactions.
4. Replay the clean control alongside up to 63 other candidates. Supply the legacy writer, approved reference and separately constructed variants. Each exposed result includes the first failing prefix, changed fields, row digests and ordered list differences. Reproduce it in the application. Use `stopEarly:false` to visit further checkpoints. The runner still returns just the first witness per variant. A skipped path or missing original change witness leaves an otherwise passing run in review. A surviving alternative still needs investigation.
5. Optional `allow(state,action,lane)` applies to the reference reader's steps after setup. False skips the entire path. Optional `property({state,row,action,effect,lane})` applies at initial read and after every action on both reference and candidate, including the old reader on rollback. Both must be synchronous and Boolean. A reference that violates the contract invalidates the comparison. Always inspect the model itself for stale business assumptions.

## Reconcile two outputs

Use `reconcile(before,after,{keys:['site','id'],unique:true,ordered:true})` from `reconciliation.mjs`. Only enable order or uniqueness when required. Omit keys for a bag comparison. Rows must be plain JSON. Use strings for exact large IDs. No automatic coercion or timestamp normalization is performed.

The comparison cancels equal copies within each typed identity. A single different pair on a unique key counts as changed. Ambiguous residual copies remain missing or extra. Duplicate groups under required uniqueness and two empty inputs require review unless a difference is already established. Reordering is reported for equal bags. The example limit defaults to 20 and does not cap counts. Examples may include row content. Keep them local. Partition inputs above 65,536 total rows or 16 MiB by the complete key and preserve cross-partition order separately. Take snapshots at a common boundary. Never change data based on a comparison alone.

## Source studies

- [PM4Py](https://github.com/process-intelligence-solutions/pm4py/blob/035cf45457d4b6f66d0324111a2350a6fd52ae06/pm4py/algo/discovery/dfg/variants/native.py#L69-L93) and [PM4JS](https://github.com/pm4js/pm4js-core/blob/3eb7378dd5db8db72d7474454d69a455855b9e25/pm4js/algo/discovery/dfg/algorithm.js#L6-L30) for trace boundaries, recurrence and directly following pairs.
- [Hypothesis](https://github.com/HypothesisWorks/hypothesis/blob/bed3b2de19fbeb0cc42d265eb01f889f5d6c3339/hypothesis/src/hypothesis/stateful.py#L1325-L1348) and [fast-check](https://github.com/dubzzz/fast-check/blob/8f571e9c474d3c07c349ea0f70194570ab98a3d2/packages/fast-check/src/check/model/ModelRunner.ts#L47-L66) for state-dependent eligibility, with [command replay](https://github.com/dubzzz/fast-check/blob/8f571e9c474d3c07c349ea0f70194570ab98a3d2/packages/fast-check/src/arbitrary/_internals/CommandsArbitrary.ts#L65-L93) for distinguishing executed steps.
- [Data Validation Tool](https://github.com/GoogleCloudPlatform/professional-services-data-validator/blob/6b5830e94e40b77b2ecbe827ee52e764f905bf49/data_validation/validation_builder.py#L188-L198) for primary keys, [DuckDB](https://github.com/duckdb/duckdb/blob/d9a13d1b8b40f342a6661eded0831c4f7b24d62a/src/execution/physical_plan/plan_set_operation.cpp#L104-L135) for duplicate-sensitive differences and [data-diff](https://github.com/datafold/data-diff/blob/1410c6cd0b915ae24a15e03a7de15ff41beebaf0/data_diff/hashdiff_tables.py#L227-L266) for bounded comparison. This local implementation compares rows exactly within its limits.

These are design references. The skill does not require their packages.
