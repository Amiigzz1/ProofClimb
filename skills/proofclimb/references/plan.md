# Plan work with dependencies

For an approved plan that advances and resumes automatically, follow [durable missions](mission.md). The manual evidence and `--pin` instructions below apply only to standalone plans. For a mission use `mission status ROOT RUN` to check live source and evidence.

Use a short checklist for a small change. Use this planner when a discovery can change the implementation, several people may edit the same files, or work will resume later. For a review-only request, plan discovery and report proposed changes separately.

## Start with observable outcomes

Save `RUN/tasks.json` outside the project. In this example a success message appears, yet the draft loses its new title after reopening.

```json
{
  "tasks": [
    {
      "id": "repro", "kind": "discover",
      "accept": "A fresh read returns the old title. Identify where the new title disappears."
    },
    {
      "id": "save", "kind": "implement", "after": ["repro"],
      "writes": ["src/save.ts", "tests/save.test.ts"],
      "accept": "The save handler persists the title and the regression test covers that path."
    },
    {
      "id": "check", "kind": "verify", "after": ["save"],
      "accept": "Reopening shows the edited title and a second draft stays unchanged."
    }
  ]
}
```

Run from the skill directory with Node.js 20 or newer.

```sh
node scripts/plan.mjs RUN --markdown
node scripts/plan.mjs RUN
```

The first report shows only `repro` ready. The JSON report includes dependency order, ready batches and one row per task with its state and reasons. Exit 0 means the report is valid. Look at `complete` and `blocked` before drawing conclusions. Invalid declarations and dependency cycles exit 2. Neither command writes files, runs project code or dispatches work.

## Record progress

1. Give each task a unique `id` using letters A–Z, digits, underscores or hyphens. Choose `discover` for investigation, `implement` for edits and `verify` for checks. Use `after` for prerequisites. Keep independent work available. Put unresolved questions in the affected task's `decisions` array. Record the answer in the plan or evidence before removing a question.
2. Inspect the evidence. For example, save a sanitized readback and the first divergent source location in `RUN/repro.txt`. Add `"evidence": ["repro.txt"]` to `repro`. Every listed file must be a nonempty regular file under `RUN` without links. Only attach evidence once it establishes the stated outcome. The planner cannot judge the content of a note.
3. Before work begins, use `node scripts/plan.mjs RUN --pin` to print an updated copy of the task input. Review it and use it for `tasks.json`. It fills in the dependency fingerprint (`basis`) for ready tasks and preserves blocked tasks. Use a separate file for redirection so the input is never truncated. Alternatively, copy the `basis` from the ready row before starting. Keep that value when attaching completion evidence. Repeat for `check`. Tasks without prerequisites need no basis. The planner never treats a task with neither evidence nor a trace as done.
4. On resume, check the actual project and environment against the recorded revision. A changed prerequisite or evidence file invalidates dependent completions. Recheck affected work before replacing an old basis. For time-sensitive observations, set `"expires": "2030-01-01T12:00:00Z"` to the actual UTC deadline. Renew expired evidence before proceeding.

Run one ready batch at a time, then replan. Only declare literal project-relative paths with forward slashes in `writes`. A directory covers its descendants. Writers with overlapping paths or unknown scope run separately. Batches also separate task kinds. Encode shared data, generated files and read dependencies explicitly. The planner compares declared paths and cannot see undeclared writes or concurrent changes.

## Use traced evidence when needed

For a [claim ledger](trace.md), supply `RUN/plan.json` with `proof` and the corresponding packet and ledger. Attach a `trace` to a task alongside or in place of file evidence. This example confirms a reproduced failure.

```json
{
  "trace": {
    "id": "0",
    "revision": "baseline-version",
    "expect": {"draft-persisted": false}
  }
}
```

For `check`, use the tested candidate's ID and revision and require both `draft-persisted` and `other-draft-intact` to be true. Every named result must match at its required layer. Missing, conflicting or inconclusive evidence keeps that task blocked. Other claims can be checked separately. A completed task plan does not authorize keeping a candidate. Apply the agreed [decision rules](runner.md) on the actual revision.
