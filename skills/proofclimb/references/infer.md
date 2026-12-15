# Derive tests from source and state

Use this before changing interacting business rules. Start with one accepted workflow and a reviewed [version 2 policy](continuity.md#explore-within-a-budget). Map each action to a stable synthetic payload. The planner needs the action vocabulary, observation fields and original history. It can infer additional sequences without transfers or motifs. Preserve existing controls.

## Read source without running it

From the distribution root try the following. Use a private output location outside the project when studying a real system.

```sh
node skills/proofclimb/scripts/hc.mjs infer examples/continuity examples/continuity/transfer.json
node skills/proofclimb/scripts/hc.mjs infer examples/continuity examples/continuity/transfer.json --keep 320 3200 --policy
```

The installed equivalent starts with `node scripts/hc.mjs infer ROOT POLICY`. The command only reads the policy and its declared source files. Include relevant JS, TS, PHP, Laravel migrations and SQL. It resolves simple literal equality, member checks against null or booleans, grouped conditions, switch branches and some constant action dictionaries. It links writers to readers and other writers by field identifiers. An explicit foreign key in [schema](schema.md) can suggest a parent update, dependent operation and reversed control. An unqualified `id` alone cannot identify a parent. The link is tentative even when identifiers match. Verify table scope, composite keys, active migrations and the actual join.

1. Review `source.entries` for actions, lines, reads, writes and small numeric hints. Check `source.relations`, warnings, and `unmapped`. A numeric hint could be an offset, version or divisor. Resolve it against the contract.
2. For each candidate in `tests` inspect the affected fields, the save point after `prefix`, and the continuation in `steps`. Match its index to `selection.inferredTests` in the generated plan. A null fixture is an omission. `unselected` counts proposed probes without fixtures. `omitted` counts distinct candidate sequences beyond generation limits. Other exploration gaps can remain.
3. Use `--keep PATHS ACTIONS` with the **new total** ceilings for acceptance. This pins the current plan and retains every old group in order, including a previous workflow extension. Compare `carriedPaths` and the old plan digest with your independent copy. A full plan can leave no space. Keep it intact and use a separate study for missing probes. Without keep, the diagnostic planner reserves roughly a third of the remaining path and action budget for ordinary edits and samples. It can displace old optional tests. Keep separate studies for release decisions when both plans matter.
4. `--policy` prints the policy alone on success. Save UTF-8 JSON only on exit 0, then run `continuity plan POLICY` on it. Exit 2 requests review. Inspect the full report first. Freeze the input, report, policy, plan digest and reference separately. Plan generation replays the supplied tokens offline. Re-run discovery to check the source fingerprint if the project changes.

## Learn conditional examples from a trusted adapter

For a stateful workflow use a reviewed, synchronous in-memory [continuity adapter](continuity.md#observation-format) for the **existing or independent reference**. The API runs supplied code with host permissions. Never load an unknown project module or live backend to infer tests. The CLI cannot load adapters. A small native projection may expose just the synthetic fields needed for discovery. Keep real services disconnected.

```js
import { infer } from './scripts/infer.mjs'
import { checkRules } from './scripts/transitions.mjs'
import { generate } from './scripts/continuity.mjs'

const report = infer(root, originalPolicy, {
  adapter: reference,
  keep: { maxPaths: 480, maxActions: 4000 }
})
if (report.decision !== 'proposed') throw Error('Review missing coverage')
const plan = generate(report.policy)
const rules = checkRules(report.pilot, independentlySavedRulePin, implementation)
```

Adjust imports relative to your driver. The first run produces `pilot.rulePin`. Keep that value independently before the second execution. The distribution example `node examples/continuity/infer.mjs` demonstrates this in one process with simulated builds.

- The pilot calls `initial`, `step`, `observe` and `log`. It samples short prefixes twice, tries a reset and repeat, and follows supplied histories into later effects. Unequal traces stop discovery. `transitions` is per pass. A changed field is observable evidence of a write. An unchanged value can represent rejection, a read, or a successful no-op.
- Each `pilot.rules` entry gives a concrete `after` sequence and an action. It records changed state fields, collection growth or shrinkage, small positive increments, changed observation fields and a fingerprint of the before/after observations. The before row uses a null effect. These are characterization examples. `checkRules` returns `reproduced` or `review` with deviations. It checks sampled effects and observations. It does not compare every internal value or establish business intent.
- Compare `facts`, `cycles`, `clocks`, `toggles`, `readers` and `checkpoints` with the source. A counter might be quantity, a toggle might be a mode, and two same-sized lists could have different owners. A repeated write alone does not prove that a transaction completed. Validate the inferred action labels and both readers on the real contract.
- Test staggered issues, returns after time passes, corrections across a save, two reversals and separate holders contributing to a combined outcome when relevant. Review field provenance and expected results on fresh, direct import, replay and rollback paths. Confirm the original history witnesses each change and joint field. Use [continuity lock, challenge and check](continuity.md#capture-and-verify) with independent expected results before accepting a change.

## Long workflows and previous failures

For repeated actions, overlapping owners and deadlines, [check temporal obligations](temporal.md). Use the actual observed timeline for verdicts.

For changes to eligibility, shared resources or action order, [probe finite input boundaries and interleavings](scenarios.md). Keep prior evidence for release checks.

For order, ownership or linked records, [mine histories and compare related outcomes](relations.md). Inspect source and follow-up coverage separately and run the paired assertion on a clean model.

For limited time, [explore observed features and select tests by cost](guided.md). Use `guided` with declared cycles. Verify fitted probes and missing features before changing the release plan.

For sequences that need several active steps, use [guided search](journeys.md). Add a reviewed reference and optionally a target. Carry verified examples with `--examples`. Use `--keep` to preserve a pinned plan including one previous inference. A new search can take additional reference calls. Compare the cost and the new cases with a larger ordinary plan.

## Scope and limits

Static extraction is lexical. Complex aliases, indirect calls, dynamic selectors, nonliteral dictionaries, mutated bindings, template expressions and framework dispatch can be missed or misattributed. A PHP file with a literal Schema call also enters the migration parser. Use regular unlinked UTF-8 source files up to 1 MiB each and 8 MiB together. The report caps branches at 512 and schema relations at 128. Keep fingerprints, paths, identifiers and all observed evidence private.

The pilot uses plain JSON objects with up to 128 simple state keys. Each transition, log or observation must fit 65,536 JSON characters. Small counters and collection sizes are hints. Use ordered arrays where order matters. It explores up to 64 states to depth four, 2,048 initial transitions and 512 cycle retries per pass, plus declared histories. It keeps at most 256 example rules. Inspect `truncated` and `omittedRules`. The planner retains up to 192 proposals with up to 32 actions on either side. It can miss rare states, larger boundaries, joins across services and simultaneous writes. Keep original checks and test critical cases explicitly.
