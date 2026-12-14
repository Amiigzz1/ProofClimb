# Coordinate an investigation

Use the following commands from the skill directory. Use real paths in place of `ROOT`, `RUN` and `STORE`. Save stdout as UTF-8 and inspect both the decision and exit code. Exit 2 means pending, including malformed input. Keep drafts separate from the files being read.

## Survey without editing

```sh
node scripts/hc.mjs survey ROOT RUN src/transfer.js "Compare current and historical desks" desk_id issuing_id
node scripts/hc.mjs rules RUN desk_id
node scripts/hc.mjs team RUN --brief data
node scripts/hc.mjs adapt ROOT RUN
node scripts/hc.mjs overview ROOT RUN --ar > review.html
```

Use a new, private `RUN` outside the project. Survey saves the [graph](graph.md), [field links](links.md), `coordination.json`, a [draft plan](plan.md), board, team and adaptation snapshots. Review the focus file, fields, limits and actual data flow. Follow joins, scheduled work and consumers absent from the map. Treat a field copied by `INSERT ... SELECT` as a read from the input and check the destination schema for a separate write. Resolve aliases manually.

For a requested change start a **separate** [scoped run](workflow.md). Carry over the reviewed tasks, relevant graph, coordination settings, findings and their evidence with paths intact. Add the required baseline observations and task traces. Establish the [coverage contract](coverage.md) before collecting final reviews. Changes to that contract invalidate old briefs. Never copy a verdict into a new log.

## Collect independent evidence

In `RUN/coordination.json`, keep the objective and optionally select a subset of at least two roles. Omitting `roles` selects roles from the graph. Example settings follow.

```json
{
  "objective": "Compare current and historical desks",
  "roles": ["data", "lifecycle", "reviewer"],
  "requireReview": true,
  "parallelism": 2,
  "minutesPerTask": 10,
  "contextPerTask": 900
}
```

1. Run `team RUN` to see assignments. Roles include architect, data, logic, lifecycle, dependency, qa and reviewer. The planner, implementer and verifier follow investigation. `requireReview` defaults to false. Enable it when missing reviewers must block work.
2. For each assigned role, use `team RUN --brief ROLE`. Send the brief to a distinct available worker through the host's permitted agent interface. Parallelize up to the available capacity. Use isolated context and separate evidence destinations. Share only the same revision, task, fixture, constraints, claim IDs and access to the necessary source. Withhold other findings and your preferred explanation. A CLI brief alone performs no review.
3. Require a reproducible observation and control for each claim. Include the actual command, inputs, revision, expected and observed results and limits in a sanitized proof file. Save responses in `RUN/findings.json`, one per role. The following fragment illustrates a single response. Substitute the exact brief basis and rule ID.

```json
[
  {
    "role": "data",
    "reviewer": "worker-a",
    "basis": "COPY_FROM_BRIEF",
    "findings": [
      {
        "claim": "rule:src/transfer.js:8",
        "status": "historical",
        "value": "issuing desk",
        "evidence": ["data/receipt.json"]
      }
    ]
  }
]
```

4. Use `team RUN --pin findings > pinned.json` in private scratch after verifying the files. Review the output, then replace `findings.json` with that array. Never redirect over an input. Pinning fills missing SHA-256 hashes and refuses to overwrite mismatches. Repeat the investigation for changed proof. Digests detect changes to cited bytes. The host must still check identity, independence and meaning.
5. Run `team RUN` again. Inspect `missing`, `open`, `conflicts` and `resolved`. A missing required review, stale basis, hypothesis or unknown stays open. Verify differing observations on one common fixture. Use different claim IDs for distinct time periods, actors or actions. For a real conflict, collect decisive proof and record a `rulings.json` array with `claim`, the **conflict** `basis`, an observed `value`, `reason` and `evidence`. Pin the array with `team RUN --pin rulings`. Recheck. A vote cannot settle an unknown.

## Compare current rules to intent

Use `rules RUN [FIELD...]` for possible decision branches ranked by matching field names. Ties and conditional cases need inspection. Use each exact rule ID as a claim. Record a scalar observed value and a classification of `confirmed`, `conditional`, `historical`, `exception`, `hypothesis` or `unknown`. Use null for an unknown result. The graph can miss dynamic or multiline conditions.

When intended policy is known, add `RUN/policy.json` such as `{"rule:src/transfer.js:8":"issuing desk"}`. Inspect differences, unspecified outcomes, missing locations and unverified comparisons. An implementation may contain an intentional exception or an old defect. Establish intent separately, then encode important outcomes as required checks or coverage obligations. A rule scan alone cannot authorize a change.

## Adapt the plan

Run `adapt ROOT RUN` after a discovery or a new observation. It rescans the graph, compares both sets of dependencies, checks review gaps and consumes optional `runtime.json`, `lab.json` (standalone suite), `relationships.json` (coverage output) and `memory.json` (current recall). Regenerate those snapshots after relevant changes. A saved snapshot cannot observe a changed external service. See [runtime](graph.md) and [lab](lab.md). A scoped candidate uses [assess](assess.md) under its numbered packet. With `coordination.json` present, the final `report` checks for unresolved leads, including incomplete mandatory reviews. Refresh the graph and recheck affected findings on the kept revision.

Read the proposed checks, recovery, risk, affected tasks and batches. Cost units are relative weights of 1, 2 and 3. Optional time and context rates multiply those units, so calibrate them locally. Scheduling is advisory. Missing links may require a broader manual block. Unknown scope defaults to all implementation tasks. `adapt ROOT RUN --tasks` prints a proposed task file even when pending. Inspect it separately, incorporate justified dependencies, resolve the underlying cause and recheck existing pins. `ready` checks affected implementation tasks when coordination settings are present. Rebuild the graph and renew affected reviews on a new kept revision.

## Keep project records by explicit request

Use an existing private `STORE` outside the checkout. This feature is independent of assistant memory. Write only approved, sanitized observations in `STORE/notes.json`. Keep the evidence under `STORE/evidence/`.

```json
{
  "notes": [
    {"id":"receipt","kind":"rule","summary":"The receipt uses the issuing desk.",
     "sources":["src/transfer.js"],"evidence":["evidence/receipt.json"]},
    {"id":"move","kind":"scenario","summary":"Recheck the receipt after a move.",
     "sources":["src/transfer.js"],"evidence":["evidence/move.json"],"after":["receipt"]}
  ]
}
```

```sh
node scripts/hc.mjs memory save ROOT STORE fixture-v1
node scripts/hc.mjs memory recall ROOT STORE fixture-v1 > RUN/memory.json
```

Use a non-sensitive environment and configuration identifier as the final argument. Kinds include architecture, relationship, rule, decision, evidence, scenario, experiment, issue and recovery. An optional `expires` uses UTC ending in `Z`. Records are local, versioned and bound to the checkout. Changed evidence, source, context, expiry or stale prerequisites require review. Recheck prerequisites first. Supply refreshed evidence or, after reproducing the result, use `"revalidate":{"basis":"COPY_FROM_RECALL","reason":"Replayed the unchanged receipt case"}` on the affected input note. Remove the one-time revalidation after saving. Keep a new consumer search in the workflow even when all recorded files are current.

## Measure the helpers offline

```sh
node scripts/hc.mjs benchmark > previous.json
node scripts/hc.mjs benchmark --against previous.json
```

Compare only matching suites. Inspect each fixture and any regressions. Discovery and root-cause scores measure recovery of known links and ranking of planted decision locations given field names. Mutation and recovery scores cover the included faulty variants and restoration exercise. Fixtures cannot measure the completeness of an agent's understanding of a new system. Elapsed and CPU times vary with the machine and concurrent load.
