# Historical replay, priority inference and distant effects

Run `node examples/continuity/chronology.mjs` from the distribution. Use trusted offline adapters, redacted examples and separately stored pins. Snapshot agreement establishes consistency with the given log and reducer. Validate the business rule with its owner. Do not modify production data in response to an inferred mismatch.

## Exercise a downstream decision

Start with a current [guided inference](guided.md) using a trusted reference. In the skill scripts directory import `chronologyPlan` from `chronology.mjs` and `checkWorkflows` from `stateful.mjs`.

```js
const plan = chronologyPlan(report, reference, {
  events, required, climb:{seed:42, rounds:6, budget:4096}
})
// Save the plan and its pin before loading any candidate.
const evidence = checkWorkflows(plan, savedPin, {
  legacy, reference, variants:{healthy, candidate}
})
```

Use the [workflow inputs](workflow-checks.md) for optional events and required paths. Omit climb to start with the full workflow plan. With climb, the previous search remains an exact prefix. The additional tests draw on detected readers, operations that grow the same collection, initial writers, repeated selectors, transfers, reversals and closure events. Exercise the example on the unmodified adapters. These templates are hypotheses. No hidden state changes are injected into the applications.

- Invert adjacent writes, save, resume and consume the last item. Compare with replay and rollback. Equal visible totals can conceal lost priority or order.
- Compare equal claims from different origins after a move. Swap creation and arrival order. Run the deciding action twice to check both recipients.
- Interrupt a transfer with independent work and check the next reversal. Carry accrued time across the interruption. Test partly available capacity even when aggregate space is sufficient.
- Record omissions. `chronology.added` counts fitted contrasts and `chronology.omitted` counts rejected proposals within the sampled families. It cannot enumerate all missing interactions. No additions may mean insufficient hints or an exhausted budget. Use representative histories, transfers, motifs and an independent oracle.

The default adds up to 192 paths, bounded at 1,024 paths and 12,288 actions overall. Smaller explicit climb ceilings apply. Use `limit` from 0 to 256. For a quick diagnostic only use `{diagnostic:true}` without climb. It selects up to 64 contrasts inside 480 paths and 4,000 actions, preserving the carried prefix and original, required and selected prior checks. Inspect both `displaced` and `chronology.displaced` before accepting any reduction. An oversized protected set needs a separate study. Keep all previously confirmed examples.

On deterministic models with pure observation functions, the optional fourth argument `{memo:true}` to `checkWorkflows` reuses checkpoint observations at identical lane, setup and action prefixes. Reuse stays inside one run and one subject. Steps still execute, and a witness replays uncached. Do not enable this with guards, properties, volatile input or external effects. Compare to uncached evidence. Repeat on actual application readers with independent [release receipts](continuity.md).

## Check an event stream

Use `auditHistory(events, reducer, checkpoints)` from `history-audit.mjs`.

- Supply one stream in stored order with nonempty string stream and id fields and contiguous integer versions starting at one. Use globally scoped stream names that include the source and tenant. Each checkpoint has stream, version and a plain JSON state, with version zero meaning the empty stream. Pass all events from the beginning, including correction events. A gap, repeated event ID or mismatched scope invalidates the input.
- Supply synchronous `initial()`, `apply(state,event)` returning the new state, and optional `project(state,version)` returning the observed record. Replay compares the checkpoint at its revision, then only the subsequent events, against the corresponding full replay at each revision. Inspect the first differing revision per cut even if final values agree. No checkpoints means review. Two passes must agree.
- Split beyond 8,192 events, 128 checkpoints, 65,536 combined transitions, 8 MiB input log or 32 MiB of projected data. Start each study at a verified origin. An incomplete log cannot prove historical correctness.

## Learn and challenge a proposed ordering

Use `inferPriority(samples, columns)` from `priority.mjs`. Each sample is an ordered array of at least two ranked records. Supply up to six candidate field names, 256 samples and 4,096 adjacent comparisons. Pre-normalize missing values, units and locale-sensitive strings. Only homogeneous non-null numbers, booleans or strings are comparable within a column. String ordering follows JavaScript.

The result lists sufficient lexicographic prefixes. An inferred result means only one explanation among the given columns and observed comparisons. A conflict means no candidate fits. Equal records or competing explanations need more evidence. Generate a tie on the first column while reversing a candidate secondary column. Repeat after moving a record between owners. Do not turn an inferred ordering into a new business policy without approval.

## Check long-range obligations

Use `linkEvents(events, {open,close,cancel,within,consume,watermark})` in `history-audit.mjs`. Supply nonnegative integer time and strictly increasing nonnegative sequence, plus string key and action for each event. Scope a key to one business relationship. Order events under a declared lateness policy first. Out-of-order input requires review.

Each open adds a separate obligation. Use first (default), last or all for consume. Completion and optional cancellation have an inclusive time limit. Watermark is an optional assertion that no earlier or equal time event remains outstanding. Open items before the deadline stay pending. A missing completion after expiry or an unmatched close is a violation. An empty set of starts cannot prove the rule. A stream containing cancellations only requires matching earlier opens.

## Source studies

- [Eventsourcing](https://github.com/pyeventsourcing/eventsourcing/blob/3e42956fe1c67b01e753ba3333de6b58c4a5c95b/eventsourcing/application.py#L384-L429) and [Marten](https://github.com/JasperFx/marten/blob/e08d826a552912a7d244ff3269699103d862eb8c/src/Marten/Events/Fetching/FetchLivePlan.cs#L65-L86) informed the checkpoint boundary and scoped identity. [Temporal](https://github.com/temporalio/sdk-python/blob/ec3dab32cfb13a70eb6d690aeb3c47e9e9d82c48/temporalio/worker/_replayer.py#L132-L151) informed reproducible history replay.
- [PostgreSQL](https://github.com/postgres/postgres/blob/1565d90ff73e85935ae3967b0dd4716f53921095/src/backend/executor/nodeIncrementalSort.c#L210-L252) and [SimPy](https://github.com/simpx/simpy/blob/9ba33ff8e8f23391f27572d03e4fe874bbf5f12c/src/simpy/core.py#L194-L199) informed equal-prefix groups and tie-breaking by time, priority and sequence.
- [Apache Flink CEP](https://github.com/apache/flink/blob/b6d04643d59b53e0a0ad7d9aa4b394aae184b27e/flink-libraries/flink-cep/src/main/java/org/apache/flink/cep/nfa/NFA.java#L275-L319) and [Kafka Streams](https://github.com/apache/kafka/blob/f57f6ee3e3698f3973f4217a5c6f02e4285168d6/streams/src/main/java/org/apache/kafka/streams/kstream/internals/KStreamKStreamJoin.java#L150-L185) informed pending states, timeouts and late-event boundaries.

These are design references. The bounded local implementation has no runtime dependency on those projects.
