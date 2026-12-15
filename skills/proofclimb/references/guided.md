# Check finite models and spend a test budget

Run `node examples/continuity/guided.mjs` from the distribution root. These helpers use trusted local models and synthetic data. Import from the skill root. Keep the previously approved suite for release decisions and compare any omissions. A smaller plan can miss a known failure.

## Check a safety rule

Use `checkModel(model, {depth:16,budget:4096})` from `scripts/model.mjs`. Supply these synchronous functions and data.

- `initial()` returns a plain JSON state. Include all relevant history, timers and identity in that state. Treat large IDs as strings. Avoid external state.
- `actions` lists 1–64 distinct tokens. Represent rejected actions explicitly, including any effect that matters.
- `step(state,action)` returns the successor state directly. A continuity adapter also returns an effect. Wrap it explicitly when using this different interface.
- `invariant(state)` checks each distinct reachable state, including the initial state. Optional `edge(before,action,after)` checks every explored transition, even one leading back to a known state. Both predicates must return Booleans.

Breadth-first search returns a shortest violation in the model. Replay that sequence on the actual application in isolation. An empty witness denotes a failing initial state. A completed search covers only the supplied transition system. It cannot establish equivalence with application code or eventual completion of pending work. Check time-dependent promises separately using [temporal rules](temporal.md).

The model is run twice. Inconsistent replays throw. A depth or transition limit with work outstanding yields review. Maximum depth is 64, maximum budget is 32768 per pass, and the combined serialized state limit is 16 MiB. Use only a justified state abstraction. Dropping an actor or parent version can convert a counterexample to a passing check.

## Propose paths with feedback

Use [inference](infer.md) with a trusted adapter, representative workflows and the original controls.

```js
const result = infer(root, policy, {
  adapter: reference,
  keep: {maxPaths:480, maxActions:4000},
  scenarios: {limit:24},
  relations: {limit:32},
  guided: {limit:24, budget:512,
    features: ({before,after}) => before.owner!==after.owner ? ['ownership-changed'] : []}
})
```

Use the feature in this example only on a model with an owner. The optional feature function receives detached before and after states, action and effect, and returns at most 16 short strings. The planner probes short rotations of a coordinate, exercises completed and partial cycles, varies actors, inserts another item, and tests a return from a suspended operation. Observed changes to fields, action and custom features guide extra cuts and delays. A weighted selection favors new features per step. Features measured on a pilot describe modeled transitions. They do not count executed source branches.

Use budgets of 1–4096 distinct prefix transitions per pass and a limit of 1–64 proposals. Defaults are 512 and 20. Two passes must agree. Inspect `guided.transitions`, `executions`, `truncated`, `omitted` and `pending`. Pending counts unrepresented objectives in the candidate selection, including probe families. The trace pin binds the measured matrix and path observations. The selection pin also binds options and selected tests.

Inspect `guidedCoverage` after generating the plan. A fixture means the full sequence and save point were retained. `represented` and `missing` count measured transition features on fitted guidance probes. Other plan paths may cover more. Zero proposed probes or zero observed features supplies no coverage assurance. Add a representative motif or use explicit application tests. Check the actual fresh, resume, rebuild and rollback receipts separately.

This optional profile can be used without deep journey and temporal search for a quick diagnostic pass. Keep [journeys](journeys.md) for long prerequisites and [temporal checks](temporal.md) for time obligations. Before replacing a suite, replay its confirmed failures. Preserve regressions as explicit examples.

## Select tests from real coverage

Use `branchEvidence(format,revision,file,report)` in `scripts/selection.mjs` for a single file at a time. Pin one lowercase source SHA-256 per instrumented build. Use consistent paths, instrumentation, exclusions and branch layouts. Use only a test's own evidence. Never attach aggregate suite coverage to every individual test.

- For `coverage.py`, supply a file entry from branch-enabled JSON including executed and missing branch arcs. Negative exit destinations are distinct.
- For `istanbul`, supply a plain file report with branchMap, complete ordered start and end locations, and counters in b. Each arm has its own ID, including arms on the same line. Incomplete locations require review with the native tool.

Use the returned hit IDs as covers. Include missing IDs in goals to keep untested obligations visible. Use `selectChecks(cases,options)` to plan. Each case contains id, positive integer cost, covers and optional depends. Use one cost unit, such as measured milliseconds. Set required to stable test IDs, changed to affected dependency labels, goals to desired feature IDs and covered only to evidence already verified for this revision. With changed dependencies, cases without mappings are mandatory. Missing mandatory cases or insufficient budget throw. Trace unrecorded dynamic dependencies before relying on a map.

Greedy selection recomputes uncovered targets per cost after every choice. Use `exact:true` with at most 12 cases to maximize distinct goals under the count and cost limits, then minimize cost and test count. Default greedy mode accepts up to 1024 cases and 65536 feature and dependency links. Maximum cost per test is one million and total budget one billion. The default limit is the case count. Inspect missing, omitted and spent. Covered means the selected labels account for the requested goals. Run the tests before reporting a successful outcome.

## Reuse a pinned comparison

Call `challengeBatch(policyFile,beforeFile,expectedFile,pin,files)` from `scripts/continuity.mjs` for 1–128 independent variant receipts. First obtain the reference pin with the usual continuity lock. A single synchronous batch shares the validated reference, checks every receipt and rereads the three inputs before returning. Results follow input order. Duplicate execution IDs, changed inputs or invalid receipts abort the batch. A digest does not establish the independence of the people running the checks. Keep original receipts and adjudicate each result.

## Source studies

- [TLC](https://github.com/tlaplus/tlaplus/blob/5e4bb0c6d36f18541dce9c5b22bc077b8445d5ff/tlatools/org.lamport.tlatools/src/tlc2/tool/ModelChecker.java#L445-L472) and [Java PathFinder](https://github.com/javapathfinder/jpf-core/blob/c517709377c52fc91f04544fa8e3c2eaed9b3341/src/main/gov/nasa/jpf/search/heuristic/HeuristicSearch.java#L132-L152) informed state identity, transition checks and explicit search bounds.
- [coverage.py](https://github.com/coveragepy/coveragepy/blob/e3a17599e2a5ef85a4b8a5a04ff28d8ce336a010/coverage/results.py#L132-L167) and [Istanbul](https://github.com/istanbuljs/istanbuljs/blob/28ffdbc314596bdcb3007e85d30a62372602b262/packages/istanbul-lib-coverage/lib/file-coverage.js#L261-L273) informed the distinction between source arcs and individual branch arms.
- [OR-Tools](https://github.com/google/or-tools/blob/599ae301fa19bbb6e4b5528fa1e61f60c7b6b7e5/ortools/set_cover/set_cover_heuristics.cc#L105-L157) and [pytest-testmon](https://github.com/tarpas/pytest-testmon/blob/5b8a03dbf0e1dbabb9d2b6ea4788e5020d8a30d5/testmon/testmon_core.py#L673-L704) informed marginal coverage per cost and change-based planning. All helpers are independent implementations without added runtime dependencies.
