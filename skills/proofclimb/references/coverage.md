# Review relationships before a redesign

Use this when a term such as “my items”, “current”, “eligible”, “team” or “completed” can mean different things across time or consumers. This applies during an investigation or proposal, before producing a confident architecture. For small changes with one owner and no material transitions, a focused test can be enough.

## Establish scope independently of what already passes

1. **Identify records and decisions.** Start with a real use case and a contrasting one. Map actor, object, action, scope, state and time. Find identifiers, ownership, snapshots, events, defaults, flags and overrides. For each relationship record its source, cardinality, writer, capture time, updates, null cases and what survives a transition. Trace from the storage definition back to creators and forward to readers. Treat same-named columns on different records separately.
2. **Find disconnected consumers.** Combine [links](links.md), [find and impact](research.md), schema and query inspection, configuration, client contracts, events and tests. Look for calculations, independent jobs, caches, integrations and downstream outputs. Start another pass from newly found writers and aliases. Stop expanding when another pass adds no material dependency within the requested scope, or record exactly what could not be inspected. A static graph cannot establish completeness.
3. **Construct cases before observing.** Give distinct actors to roles that normally coincide. Use an object created before a transfer and another after it. Observe before, immediately after and after a consequential later event such as a retry, refresh or period close. Change one setting at a time. Include a control that stays unchanged. Compare different paths to the same end state as distinct transitions. Record direct writes, preserved fields, secondary changes, scheduled effects and recovery. Split large investigations by independent decision and keep a shared list of cross-cutting effects.
4. **Try to disprove the simplified rule.** For each consumer, identify how records are selected, acted on, grouped, counted and labeled. Compare stable identifiers and actual outcomes. Check whether the same rows contribute to several totals. Explain differences with the exact deciding rule. If a counterexample breaks the proposed abstraction, revise the abstraction before proposing a migration. A difference can be intentional. Confirm product intent separately.
5. **Separate evidence levels.** A condition in local code is a source finding. Executing a copy of that condition separately is a model. Running the original operation in a disposable environment is evidence for that environment. State the revision, fixture, settings and time boundary. Record deployment parity as unknown when unverified. Never use real account mutations to fill gaps in a review.

Return observed rules, counterexamples, gaps, assumptions and decisions that affect the design. When an unresolved point affects only one part, continue with the rest. For a requested concept, show conditional alternatives and label them provisional. Avoid a final recommendation for the unresolved part.

## Check a private matrix

Use Node.js 20+ or perform the same review in a table. The CLI compares **declared cases** against supplied evidence. It cannot identify every missing concept or validate whether a file actually supports a claim. A review needs no changes to the project or runner log.

Save `RUN/coverage.json` in a private run directory. This example tracks a library member moving desks. Each surface can be an operation, report, stored field or side effect. Each phase is crossed with every actor and surface. Name an observer for system effects. Use separate contracts for unrelated sets of actors or phases.

```json
{
  "context": "Local library, one existing loan, both desks active",
  "relations": {
    "live": {"source":"member.desk_id","writer":"move","timing":"current"},
    "stored": {"source":"loan.desk_id","writer":"lend","timing":"at checkout"}
  },
  "surfaces": {
    "receipt": {"owner":"receipts.sql:2","uses":["stored"],"layer":"execution"},
    "reminder": {"owner":"notify.js:8","uses":["live"],"layer":"execution"}
  },
  "transitions": [{
    "id":"move","changes":["live"],"preserves":["stored"],
    "phases":["before","after","next-loan"],"actors":["west","east"]
  }],
  "questions": []
}
```

- Classify every relation per transition. Include the expected state changes as separate surfaces when they matter. The declarations describe a hypothesis. They do not measure writes.
- For code with shared fields, save the relevant `hc.mjs links ROOT FILE` result as `RUN/links.json`. The checker flags unmapped names, qualifiers, consumers and incomplete scans. Include a file or `file:line` in the owner or writer. In a scoped run include the focus file and relevant consumers in the starting snapshot. For a confirmed alias, unrelated file or resolved scan warning, add a `reviewed` object to the contract mapping the exact qualified name, file path or `scan` to an explanation. Investigate first. Preserve unresolved questions in `questions`. For multiple scans, reconcile additional leads manually in the same inventory.
- Match each surface to the [required evidence layer](trace.md). Label predictions `model`. They remain visible but never establish a required result. Use sanitized evidence and safe labels in the intended language.

Run from the installed skill directory. Replace `REV` with the tested revision. The template prints to stdout. In a standalone review save it to `RUN/coverage/0.json`, then add observation files under `RUN/0/`. A scoped `packet` creates the template for you.

```sh
node scripts/hc.mjs coverage RUN 0 REV --template
node scripts/hc.mjs coverage RUN 0 REV
node scripts/hc.mjs coverage RUN 0 REV --html-ar
```

Each row in the template has this shape. Fill the result and file. Keep the revision and context fixed. Values can be booleans, counts or stable labels such as sorted synthetic identifiers. For a missing record use an explicit observed label. Null means inconclusive. Provide separate rows for different layers or independent repetitions.

```json
{"transition":"move","phase":"after","actor":"east","layer":"execution","values":{"receipt":false,"reminder":true},"file":"after-east.json"}
```

The command returns `covered` with exit 0 when all declared cells have observations at their required layers and no material questions or leads are open. Missing cells, conflicts at the same layer, other evidence layers alone or unresolved choices yield `pending` with exit 2. A partial matrix is a valid review deliverable. `differences` flags different values of the same type on different surfaces for interpretation. It does not declare a bug. Use `--html` or `--html-ar` for a private offline report, even when pending. Check errors before saving output.

## Carry the findings into implementation

For a [scoped run](workflow.md), set `"coverage":true` in `plan.json` so a missing contract is caught. A present `coverage.json` activates these checks automatically. Resolve material questions before recording the baseline. For a design-only review stop here.

Every candidate must preserve each baseline cell unless an intended exception was declared in `coverage.json` **before recording the baseline**. For example, `"targets":[{"transition":"move","phase":"after","actor":"east","surface":"reminder","value":true}]` changes one expectation. Map the requested change to an ordinary goal as well. Keep behavior elsewhere unchanged. The runner replays the frozen contract, attached discovery, per-round ledger and evidence. Incomplete coverage stays pending. A confirmed unintended change or missed target rejects the candidate even if the other checks pass. Rebaseline when the contract or fixture changes.
