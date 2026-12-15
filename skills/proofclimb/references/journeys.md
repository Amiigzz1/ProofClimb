# Find long workflows and keep confirmed failures

Use [inference](infer.md) first. Add guided search when a key event requires several prior state changes, an ordinary sample rarely makes progress, or the same operation behaves differently later. Keep earlier plans. The search is optional and uses extra reference calls. It is most useful alongside a reviewed history and explicit rejection checks.

## Search a disposable reference

Try `node examples/continuity/sequence.mjs` from the distribution root. It requests a settlement after both desks have earned credit. Adapt the following call from a trusted local driver. Imports are relative to the skill directory.

```js
import { infer } from './scripts/infer.mjs'
import { generate } from './scripts/continuity.mjs'

const report = infer(root, originalPolicy, {
  adapter: reference,
  keep: { maxPaths: 480, maxActions: 4000 },
  search: { depth: 14, budget: 3072 }
})
if (report.decision !== 'proposed') throw Error(report.reason)
const plan = generate(report.policy)
```

Supply the original version 2 policy, a synchronous synthetic reference and new total ceilings. The workflow retains each previous group in order. You may extend a previously inferred plan once. For subsequent rounds, run the pinned plans separately. When a ceiling is already full, retain the old plan and create a second study. A new budget does not change the global limits of 512 paths, 4096 observations and 1 MiB per receipt.

- **Choose a depth and a budget.** Depth 2–24 counts actions before optional readbacks. Budget 1–8192 counts attempted actions including blocked choices per pass. The search repeats on fresh state to check consistency. Its cost is in addition to the ordinary pilot, plan execution and evidence collection. Inspect both `pilot.transitions` and `search.transitions`, each multiplied by its own `executions`. Use a small vocabulary for expensive models.
- **Direct the walk if necessary.** Optional `enabled({state, path, action})` and `target({before, after, path, action, effect})` functions in `search` must return booleans. They receive detached values. The path precedes the action. A true target records a concrete reference prefix. Check `report.target.id` and `step` against the selected fresh path. A missing target requires review. A reached target proves reachability only in that reference. Assert intended values independently in each relevant lane.
- **Keep negative tests.** The enabled predicate restricts guided trials only. The pilot, ordinary probes, mandatory controls and saved regressions still try declared actions, including rejected operations. Model rejection explicitly and verify no unwanted writes. Never use a predicate as an authorization boundary. The entire adapter must be safe to run on every declared sequence.
- **Review the exploration.** The planner varies steps around supplied histories, then tries alternatives from detached copies of each reached state. The next step favors changed state, less visited combinations of available effects and adjacent actions, and effects visible on important checks. It can also sample a rejected action after a successful one. Amounts, actors and effects can be ambiguous. Equivalent-looking states can hide different futures. For a single-array journal state the search compares opening observations after a step. An append alone cannot establish progress. A useful action visible only to another service or reader can still be missed. Test such paths explicitly.
- **Read the result.** `spent` includes blocked choices. `deepest` includes probed alternatives. `observedEffects` counts action and effect signatures on the reference. These numbers never establish line or business coverage. Compare `search.candidates`, `search.proposed` and actual fixture IDs in `plan.selection.inferredTests`. Some proposals share a case or are excluded by budgets. Count the surviving alternatives in the final challenge. Keep original failures even when a smaller example succeeds.

## Reuse a verified failure

After [reproducing](continuity.md#reproduce-an-exposed-alternative) one isolated alternative, keep the full returned result and its independently saved digest. Only carry it forward after reviewing the contract, fixture identity and decision. Keep records outside the checkout. Use the digest from the approved record, never silently replace it from an edited file.

```js
import { digest } from './scripts/progress.mjs'

const pin = digest(result)  // record once when approving a confirmed reproduction
const examples = [{ result, pin }]
```

Pass `examples` to `infer` beside `adapter` and `keep`, or save the array as private UTF-8 JSON for the read-only CLI.

```sh
node scripts/hc.mjs infer ROOT POLICY.json --keep 480 4000 --examples EXAMPLES.json
```

The CLI reads files and never runs the adapter or callbacks. Add `--policy` to print only the new policy on success. The result digest uses the original JSON property order. Use up to 24 examples. Reuse the same tokens, checks and lane contract. The policy must still support rollback when importing a rollback failure.

An existing path can already observe the failing prefix. Otherwise the planner gives the reproduction priority. Resume, rebuild and rollback retain the exact writer prefix. A fresh case can use a new cut. Opening failures can use a continuation, because the first observation occurs before it. Equivalent cases share a fixture. A missing required case yields review. Pins and subsequence checks identify records and inconsistencies. They cannot authenticate an author or establish that old expected values remain correct. Inspect the new plan, capture independent expectations, lock, challenge and check the merged revision again.

## Design references

[Hypothesis](https://github.com/HypothesisWorks/hypothesis/blob/bed3b2de19fbeb0cc42d265eb01f889f5d6c3339/hypothesis/src/hypothesis/stateful.py#L1293-L1339) checks available resources and rule preconditions. [fast-check](https://github.com/dubzzz/fast-check/blob/8f571e9c474d3c07c349ea0f70194570ab98a3d2/packages/fast-check/src/arbitrary/_internals/CommandsArbitrary.ts#L67-L143) tracks which commands actually ran during replay and reduction. [GraphWalker](https://github.com/GraphWalker/graphwalker-project/blob/87d9bca7889134c817c0d45a7d78c409a2ebb4ff/graphwalker-core/src/main/java/org/graphwalker/core/generator/QuickRandomPath.java#L68-L96) prioritizes unvisited elements in a declared model. ProofClimb uses its own bounded search on synthetic transitions. These projects are not runtime dependencies.
