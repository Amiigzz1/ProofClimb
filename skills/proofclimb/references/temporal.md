# Check repeated actions, handoffs and time

Use this when the same operation can behave differently after a pause, an ownership change, a deadline or a later correction. Run `node examples/continuity/temporal.mjs` from the distribution root for an offline example. Code fragments below import from the skill root.

## Keep your baseline

Run the pinned [continuity study](continuity.md) first. Keep it as a separate release check even if a new plan finds more defects. With the same budget a new proposal can displace another. Use `keep` with higher total ceilings to retain an existing plan in order, including one previous inference. If a plan is already full, keep running it unchanged alongside the new study. Recheck each plan with its own independent expectations, lock and receipts.

## Mine cases, then challenge a reference

Use complete, reviewed synthetic cases. Each trace is a separate ordered list of declared tokens. Separate unrelated cases before mining. Do not split one interaction just because its current owner changed. Include independent readers and capture rejected events too. Avoid customer logs, production state and external effects.

```js
import { infer } from './scripts/infer.mjs'
import { generate } from './scripts/continuity.mjs'
import { minePatterns } from './scripts/patterns.mjs'

const traces = [['open','earn','post','earn','post'],['open','earn','move','post']]
const patterns = minePatterns(traces)
const result = infer(root,policy,{
  adapter:reference,
  keep:{maxPaths:480,maxActions:4000},
  temporal:{depth:28,budget:3072,traces,
    goals:[{id:'credit',test:({before,after})=>after.total>before.total}]}
})
if (result.decision!=='proposed') throw Error(result.reason)
const plan = generate(result.policy)
```

- Adapt the tokens, model and checks to the actual contract. Use the trusted synchronous adapter in [inference](infer.md). The CLI never runs callbacks. With `temporal` alone the planner mines the policy histories as well as optional traces. Combine with [guided search](journeys.md) to retain proposals from both strategies. A search predicate only limits its own guided trials. Every declared action must be safe to exercise on the synthetic model.
- `minePatterns` accepts up to 256 traces, 64 labels per trace, 128 UTF-16 units per label. A block contains 1–12 consecutive steps. `support` counts distinct input traces, `count` includes overlapping occurrences, and `repeats` counts adjacent complete copies. The default result limit is 32, configurable from 0 to 256. The ranking samples different lengths. A frequent order establishes neither causation nor concurrent execution.
- The planner accepts up to 128 extra nonempty traces and 16 optional named transition predicates. Use a depth of 2–32 and a budget of 1–8192 attempts per pass. It repeats the search on fresh state. Compare `temporal.transitions * temporal.executions` plus pilot and guided calls separately from plan execution. Look for the actual retained cases in `plan.selection.inferredTests`. Many candidates can be omitted.
- A bounded breadth-first pass fingerprints full states, checks transition predicates before suppressing duplicates and admits at most 256 states. Journals can distinguish otherwise identical states. The remaining budget tries observed segments, shifted timing, paired writers, repeated cycles, interruptions and corrections after changes in counters or flags. This is heuristic. A missing case can reflect sampling, incomplete observations or an insufficient model. No exhaustive verification or globally shortest path is implied.
- Predicates receive detached `{before,after,action,effect}` values and return a boolean. Check each `result.milestones` entry against the selected fresh path and step. If a hit was only proposed or never found, the decision is `review`. A goal can be reached on a retained path even if the new probe did not fit. Reaching a goal on a reference is separate from verifying candidate behavior.

## Check what happened over time

Use rows from one actual path, starting at opening index zero. Evaluate the same rule on the good control, a known counterexample and the candidate. Never concatenate unrelated paths. For restarts include the required historical context in the opening state or keep the obligation open.

```js
import { checkTimeline } from './scripts/timeline.mjs'

const rules = [{id:'ack',kind:'response',when:r=>r.sent,test:r=>r.ack,
  key:r=>r.orderId,within:3}]
const verdict = checkTimeline(rows,rules,{closed:false})
```

| Kind | Required behavior |
| --- | --- |
| always | Every observed row satisfies test. |
| eventually | A row satisfies test at opening or later, optionally by within. |
| until | Hold is true at every row strictly before the first test match. That match is required, optionally by within. |
| next | Each when trigger requires test at the next row. |
| response | Each when trigger requires test at a strictly later row, optionally by within. |

Use `hold` for until. Use `key` on next or response to match a nonempty string of up to 128 units. A match can settle multiple prior triggers with the same key. For one-to-one receipts choose distinct operation IDs. Deadlines count global observation steps, including other entities, and include the last allowed step. For elapsed time compare explicit timestamps in the contract. Missing triggers are unexercised. Pending and unexercised cases require review. Use `closed:true` only for genuinely complete traces. Closing fails unresolved obligations. An observed violation takes priority. Inspect zero-based trigger and violation indices. Satisfaction applies to observed rows only.

Supply 1–4096 JSON rows up to 1 MiB total and 1–64 rules. Deadlines are 1–4096 steps. Use pure synchronous predicates with no reliance on callback order. The monitor covers five finite-trace rules. It does not parse arbitrary temporal formulas.

## Design references

- [TLC](https://github.com/tlaplus/tlaplus/blob/5e4bb0c6d36f18541dce9c5b22bc077b8445d5ff/tlatools/org.lamport.tlatools/src/tlc2/tool/Worker.java#L433-L477) separates action checks from discovery of unseen states.
- [PM4Py](https://github.com/process-intelligence-solutions/pm4py/blob/035cf45457d4b6f66d0324111a2350a6fd52ae06/pm4py/algo/discovery/dfg/variants/native.py#L69-L93) distinguishes case support from occurrences. [Cortado](https://github.com/cortado-tool/cortado-core/blob/739d94792ee1831885e03c066691164e4a9b8f6a/cortado_core/variant_pattern_replications/repetition_mining.py#L53-L68) examines repetitions without overlap.
- [flloat](https://github.com/whitemech/flloat/blob/75e8ec9219763eba5feb362438604693b6cc7346/flloat/ltlf.py#L396-L405) and [LTLf2DFA](https://github.com/whitemech/LTLf2DFA/blob/c66db2538d44a961bdf2b81d9624c7a93ec025aa/ltlf2dfa/ltlf.py#L369-L382) illustrate finite-trace until. ProofClimb adds an explicit review outcome for incomplete evidence. These tools are not runtime dependencies.
