# Testing without a reference model

Run `node examples/continuity/adaptive.mjs` in the distribution with Node 20+. The example compares chunked Unicode normalization with normalization of the combined text. Ordinary chunks agree. A combining accent at a chunk boundary challenges the proposed rule.

## Find a useful comparison

1. Pick two ways of asking the same question of a real local application. Examples include an export and re-import, grouped and ungrouped totals under the same precision, or the same query before and after a rolled-back edit. Trace both public paths. Record units, ordering, timezone, rounding, invalid inputs and other exceptions.
2. Look for [relations in observed rows](#learn-from-observations). Validate an assumption against documentation, native tests or a responsible owner. Record the source and whether the claim is hypothetical. Two operations can share the same error.
3. Generate varied, distinct inputs with [contrast](contrast.md) or your own domain generator. Start with ordinary controls. Include meaningful boundaries, independent groups and contradictory combinations. Freeze inputs, assumptions, adapter code, configuration and dependency versions before scoring. Use trusted, offline, disposable execution. Collect no personal data.
4. Run adaptive sampling. A repeatable difference is a reason to investigate the observation and the assumption. Reproduce it separately with the original application. Vary one assumption at a time. Check representation before proposing a change. Preserve any confirmed example in the native suite and [release checks](continuity.md).

## Learn from observations

Use `node scripts/hc.mjs observations FILE.json` from the skill or call `learnRelations(data)` from `observations.mjs`. The command reads a local file and prints a review report. A successful command means the analysis ran. Reject malformed data before use.

Pass an object with discovery and validation arrays of 4–512 rows each, up to 4 MiB overall. Each row has the following shape.

```json
{"id":"record-7","group":"run-3","values":{"received":12,"remaining":7,"used":5}}
```

Supply globally unique IDs and separate validation groups. Keep related records from the same entity in one group. Each split needs at least four groups. The caller is responsible for real independence. Provide the same two to ten named fields on every row. Normalize values explicitly. Missing or nested null values cannot establish a rule. Avoid dates represented as approximate integers or strings of mixed units.

Discovery proposes exact equality, safe integer order and two-term sums. It requires three distinct observations per contributing field. Validation can contradict a proposal, remain inconclusive or leave it as a candidate. Inspect the first contrary ID, unknown count and domain coverage. A varying field or a surviving rule has no implied statistical confidence. Empty results leave the question open.

## Spend a bounded budget

Call the synchronous JavaScript API in `adaptive.mjs` with an array of studies. The following code assumes the caller already loaded reviewed adapters and calculated a SHA-256 hex revision.

```js
const options = { seed: 82, maxUnits: 1024, maxMs: 30000 }
const pin = studyPin(studies, revision, options)
// Record this pin and the original pool separately before executing.
const report = exploreEvidence(studies, revision, pin, options)
```

A study supplies an id (lowercase letters, digits, hyphens or underscores, starting with a letter), source, claim, inputs, optional positive integer units per call and a synchronous `observe(input)`. Return `{left, right, features}` from two related operations on fresh state. Compare plain exact JSON. Provide 1–16 short category labels such as month-end, partial fulfilment or a type of transfer. Never use individual IDs as coverage. Duplicated inputs inside a study are rejected. Use up to 64 studies and 4,096 inputs per study, at most 16,384 inputs and 8 MiB total. Bound each output to 128 KiB.

The revision must cover the actual program, adapter and imported code, closed-over values, configuration, captured inputs and environment. The helper also binds the input order, visible callback text and policy. A function's printed source cannot identify its captured values. Save the plan pin independently. Record the returned receipt and keep the frozen inputs to retrieve any index. Recheck the inputs before trusting a receipt. A repeat uses the same adapter and needs separate independent verification.

| Default | Effect |
| --- | --- |
| controls 4 | Run the first four ordinary cases in order. A disagreement there invalidates that study's setup for diagnosis. Provide at least one more input. |
| seed 1, batch 8, warmup 2 | Sample without replacement and give the studies equal early attention, subject to budget. |
| patience 2, minYield 0.01 | Count a new category on a case as one point and the first repeated mismatch as two instead. Divide by units spent for the batch. Favor better yield within one batch of the least-tested study. Zero gain always counts as stale. |
| restarts 1 | After consecutive stale batches try a new order with the highest remaining index first. Stop when restarts run out. |
| completeDisputes true | After initial sampling, reopen a low-yield study with a repeatable difference when the remaining unit budget covers all its omitted cases. Consider the cheapest remaining study first. The time limit still applies. Inspect followup for rejected offers. |
| maxUnits 1024 | Charge every observation including controls, failures and repeats. Reserve two calls before starting each input. Choose units from measured cost, such as rounded milliseconds or microdollars per pair. One unit per call is the default. |
| maxMs 30000 | Check elapsed time around synchronous operations. A running function can overrun this limit. Use an isolated worker with a timeout if a hard cutoff is needed. |
| mode adaptive | Use fixed mode to skip yield-based decisions and traverse the shuffled pool within the same budget. |

Inspect every reason, untested count and history. A low-yield stop reflects only the supplied categories and search order. An adapter error, an unstable observation or a failed control leaves work open. Budget and elapsed limits never certify completeness. Even `sample-agreed` covers only the submitted finite pool. There is no required or inferred total number of faults. Use a separately budgeted fixed run when the consequence of an omission warrants it. Keep operating estimates separate from actual billing.

## Implementation studies

- [Daikon](https://github.com/codespecs/daikon/blob/62931115bdaa423ab8eeac9f316b82f07e196b6d/java/daikon/inv/Invariant.java#L339-L380) and [Deequ](https://github.com/awslabs/deequ/blob/d7f778310cadcfaf7ad641bdfe07368416cc7c64/src/main/scala/com/amazon/deequ/suggestions/ConstraintSuggestionRunner.scala#L312-L333) informed the distinction between proposing a relation, collecting enough observations and challenging it on held-out data.
- [Hypothesis](https://github.com/HypothesisWorks/hypothesis/blob/e6f451990ee86c04a13d4e47b706e3bd1cfd8193/hypothesis-python/src/hypothesis/internal/conjecture/engine.py#L1365-L1386) and [fast-check](https://github.com/dubzzz/fast-check/blob/a4a600eaa08c833707067a877db144289a724b91/packages/fast-check/src/check/runner/Runner.ts#L126-L141) informed replay before accepting differences and recording a reproducible path through the inputs.
- [Optuna](https://github.com/optuna/optuna/blob/9fa7c90e431008144a828c90b4e09c5a347df06e/optuna/pruners/_percentile.py#L183-L216) and [Ray Tune](https://github.com/ray-project/ray/blob/b803b73f73a45e2151783e7e766a3077e0b2949f/python/ray/tune/stopper/trial_plateau.py#L65-L90) informed warmup, repeated evidence and bounded stopping. This implementation uses a local yield heuristic and does not import those packages.
