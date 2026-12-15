# Test bounded decisions and actor order

Use when a small input difference changes eligibility, multiple writers share a resource, or an operation straddles a deadline or a restart. Try `node examples/continuity/scenarios.mjs` from the distribution root. The examples below import from the skill root.

## Choose the right model

- For recurring work and obligations over time, use [temporal checks](temporal.md). For an integer boundary, write the smallest independent arithmetic rule and choose finite input domains from the actual contract.
- For overlapping operations, identify the atomic actions the model can observe. Split a read and a later write only when they really can interleave. Model what each actor read separately. Keep actor identity and initial state fixed when comparing orders.
- For observed histories, use the integrated proposal mode below. Inspect every inferred role, count and time unit. Keep the old frozen [continuity plans](continuity.md). A new diagnostic plan can displace an earlier example.
- Use disposable synthetic state and trusted, synchronous models. No command imports a target project or starts workers for these checks. Use native concurrency tests when behavior depends on actual locks, isolation, scheduling, visibility or memory ordering.

## Find inputs for a decision

```js
import { solveFinite, branchCases } from './scripts/finite.mjs'

const domains = {used:[0,1,2,3], incoming:[1,2]}
const terms = {used:1,incoming:1}
const exact = solveFinite(domains,[{terms,op:'=',value:3}])
const paths = branchCases(domains,fork=>{
  if (fork({terms,op:'>',value:3})) return 'over'
  return fork({terms,op:'=',value:3}) ? 'full' : 'room'
})
```

Use 1–12 named domains with 1–64 distinct integers apiece. Variables and coefficients have absolute value at most one million. Coefficients are nonzero. Compare the sum to an integer of magnitude at most one trillion using `<`, `<=`, `=`, `!=`, `>=` or `>`. All intermediate sums fit safe integers. Scale fractional quantities explicitly. Up to 64 conditions are combined by conjunction. Each solver accepts an optional final object with `budget` of 1–65536 visited nodes and `limit` of 1–256 results. Defaults are 4096 and 32.

- `solveFinite` searches smaller domains first. Bounds on the remaining terms discard impossible prefixes. A witness gives `sat` even if enumeration stopped. Only a completed empty search gives `unsat` over these domains. An incomplete empty search gives `unknown`.
- `branchCases` runs a synchronous model on a concrete assignment, records guards, flips one at a time with earlier decisions fixed, solves the resulting constraints and replays the alternative. Express every input-dependent decision with `fork`. Return an outcome label. Use at most 32 decisions per path. Do not close over mutable inputs. Check `pending`, `infeasible` and `complete`. A completed search covers declared decision paths, not every input. Different paths can have the same outcome.
- These helpers operate on the provided model. They do not translate arbitrary application code to symbolic instructions. Exercise the real local implementation with the generated values and assert independent expectations. Preserve the original failure, its neighbors and the data contract.

## Explore schedules

```js
import { schedules, replaySchedule } from './scripts/schedules.mjs'

const actors = {left:['read','write'],right:['read','write']}
const options = {seed:123,before:[[['left',0],['right',1]]]}
const study = schedules(actors,options)
const saved = replaySchedule(actors,study.cases[0],options)
```

The order inside each actor is fixed. Each `before` pair connects two zero-based events. Use 1–8 actors, 1–32 events total and at most 128 precedence edges. Limit context switches with `maxSwitches` (0–31). Every change of actor counts, including when one finishes. Optional `seed` is an unsigned 32-bit integer. The defaults explore up to 4096 prefixes and return at most 32 schedules. As above, raise `budget` or `limit` within bounds. Cycles are errors. Inspect `complete` and `stopped`. A complete empty set can mean the switch bound excluded all orders.

Save the actor lists, constraints, seed, schedule and original evidence together. Replay validates the entire actor and token order, switch count and precedence, even for identical token labels. It checks feasibility under current inputs. It does not execute operations, confirm historical provenance or prove the real system accepts the order.

## Combine with inference

```js
import { infer } from './scripts/infer.mjs'
import { generate } from './scripts/continuity.mjs'

const report = infer(root,policy,{
  adapter:reference,
  keep:{maxPaths:480,maxActions:4000},
  search:{depth:14,budget:3072},
  temporal:{depth:28,budget:3072},
  scenarios:{limit:24}
})
if (report.decision!=='proposed') throw Error(report.reason)
const plan = generate(report.policy)
```

The opt-in planner uses existing source hints and pilot effects. It proposes alternate release orders, partial reads, deep undo and redo, consecutive commits, interrupted work, shared expiries and cuts around modeled time limits. It tries different token orders across a suspected handoff. Numeric literals near a writer are candidates for testing. When none fit, it can try twice the largest observed clock stride, capped at 24. These choices do not identify an actual business deadline. Confirm assumptions in code and tests. Timing proposals use positive clock strides, up to four tokens on one clock, and bounded combinations of at most 16 actions per span.

Supply `scenarios:{actors,before,limit:24}` for additional explicit schedules. Use distinct declared event tokens across the whole schedule and at least two steps. A policy path represents tokens alone. Use the standalone scheduler for repeated labels. Precedence applies only to the explicit orders. Mandatory controls, other probes and rejected-action tests may exercise other orders. The adapter must be safe for every declared token sequence. A scenario limit of 1–64 bounds new proposals, including at most that many explicit schedules. Default 24.

Check `report.scenarios` for solver nodes, schedule prefixes, truncation and omitted proposals. Check `plan.selection.inferredTests` for actual selected groups. With explicit actors inspect each `report.orders` entry. A non-null `selected` identifies a matching fresh path prefix. No matching schedule yields review. Partial selection can still produce a plan. Do not claim all schedules ran. Lock and replay against independent data, including the actual saved prefix and the right reader on resume, rebuild and rollback.

## Source studies

- [CrossHair](https://github.com/pschanely/CrossHair/blob/f303aef9689225531b58feb6ee2a200f96bb0e91/crosshair/statespace.py#L969-L1011) checks decisions on replay. [Symbolic PathFinder](https://github.com/SymbolicPathFinder/jpf-symbc/blob/c98bfae2969e51923006e4c922c0f4e4a1cfbdfb/src/main/gov/nasa/jpf/symbc/bytecode/IF_ICMPGE.java#L79-L117) explores complementary path conditions.
- [Z3](https://github.com/Z3Prover/z3/blob/dc7a43103b2d41acadb7c2e9c396cbf366f1a9e8/src/api/python/z3/z3.py#L7894-L7942) distinguishes checking from obtaining a model. [OR-Tools](https://github.com/google/or-tools/blob/599ae301fa19bbb6e4b5528fa1e61f60c7b6b7e5/ortools/sat/linear_propagation.cc#L740-L759) uses bounds on linear constraints.
- [Coyote](https://github.com/microsoft/coyote/blob/4d2f9dd4e0fdeb528557e7058f3e4379c184c6da/Source/Core/Testing/Interleaving/InterleavingStrategy.cs#L45-L78) checks scheduling choices during replay. [Loom](https://github.com/tokio-rs/loom/blob/a7033ee06a97c52eb2f8131c095fbea6c6eecba3/src/rt/execution.rs#L136-L162) uses execution history in exploration. None of these projects is a runtime dependency.
