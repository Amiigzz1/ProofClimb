# Investigate, plan and verify a scoped change

Use this workflow when multiple explanations, workspaces or rounds make a mistaken edit costly. For a review, stop after the requested findings or plan. Keep simple work light. Node.js 20+ is sufficient. With no Node runtime, keep the same evidence in a small table and use project-native tools.

All commands below run from the installed skill folder. Replace `ROOT` with the actual project root, `RUN` with a new private directory **outside** it whose parent exists, and example files and IDs with yours. Quote paths containing spaces. Discovery reads source without running it. Only invoke `lab` and `assess` on reviewed, trusted adapters. Their child processes can execute project code with your permissions. The helpers leave project edits and external sharing to the host.

For initial review use [survey and team coordination](coordination.md). For scenario checks, add [lab requirements](assess.md) before recording the baseline. For a local interactive view see [dashboard](dashboard.md).

## Locate the owner

```sh
node scripts/hc.mjs tools ROOT
node scripts/hc.mjs find ROOT saveDraft
node scripts/hc.mjs impact ROOT src/save.ts --depth 3
node scripts/hc.mjs outline ROOT src/save.ts
```

- `map` finds likely areas, guidance, lockfiles and CI. `tools` adds likely tools on the current PATH, relevant script names and nearest supported lockfiles per manifest. Look at the actual wrapper, script body, required versions, test environment and side effects. Resolve manager conflicts from the owning workspace and CI. Tool presence does not establish compatibility.
- [Search and impact](research.md) return leads with file and line numbers. Follow the input forward and the output backward to locate the first divergence. Check registration, configuration, generated clients, asynchronous effects and other relevant paths manually. Compare two explanations with a test that changes one variable. For instance, inspect the persisted value after saving to distinguish an outdated display from a lost write.
- `outline` proposes tasks for a candidate owner, callers and affected test workspaces. Inspect `warnings`, `limitations` and missing paths. Verify which consumers matter and add missing tests or controls. An unsupported language can still use `find`, native references and project tests.
- For a framework question, determine the installed version and local overrides. Consult matching upstream documentation or release notes when needed. Record the source, version, relevant claim and applicability. Use generic terms externally. Keep private paths, code and customer data local. Confirm the behavior in the actual project before attributing it to a dependency.

Summarize each material finding with the symptom, input, first divergence, evidence location, alternative explanation tested and open question. A diagnosis may remain a hypothesis even with a confirmed symptom. A reversible experiment can help distinguish causes when the user has requested implementation.

## Capture scope and prove the starting state

```sh
node scripts/hc.mjs start ROOT RUN src/save.ts src/editor.ts tests/save.test.ts
node scripts/hc.mjs diff ROOT RUN
```

Choose relevant inputs as well as planned writes, including tests, configuration and expected new files. At least one selected path must exist. `start` creates `project.json`, `scope.json` and the `traces` directory. It records file hashes and a checkout identifier. Keep a separate [recovery copy](recovery.md). `diff` only compares selected paths with the start. Inspect unselected changes, staged files and generated outputs separately.

1. Create `RUN/plan.json` as in [the ledger example](trace.md). Give every goal and guard a decisive layer. For relationship-sensitive work, add `"coverage":true` and [define the transition cases](coverage.md) before collecting the baseline. Add an unchanged control where meaningful. For a performance or panel experiment without named checks, use the [standalone runner](runner.md) instead of `start`.
2. Adapt `outline`'s **draft object only** as `RUN/tasks.json` or use [the task example](plan.md). Define observable acceptance, exact project-relative `writes` and explicit dependencies. Replace the draft reminder once the actual behavior and scope are clear. Put unresolved product questions only on the affected tasks. Keep independent tasks moving.
3. Use `node scripts/hc.mjs packet ROOT RUN` to prepare the next evidence directory and its private ledger. It supplies the revision, check names and required layers. It leaves all outcomes unknown. Run the unchanged behavior on a disposable fixture. Save sanitized evidence under `RUN/0/` and fill the observations in `RUN/traces/0.json`. Capture the command, environment and fixture in private notes. Run `diff` again and confirm the revision stayed fixed. Substitute that hash for `REV0`.

```sh
node scripts/hc.mjs trace RUN 0 REV0
node scripts/hc.mjs run record RUN 0 - REV0
```

A confirmed failed goal returns 1 from `trace` and can be a valid baseline. Inspect the reason. Missing evidence, conflicting results or a failed baseline guard block recording. Correct the observation on the unchanged revision or report the specific gap. Do not change the standard after seeing a result.

## Check readiness and carry out the authorized change

Attach the observed baseline to a discovery task using `"trace":{"id":"0","revision":"REV0","expect":{"draft-persisted":false}}`. Use the actual check names, revision and result. Cover each failed goal in the run across the implementation's discovery prerequisites. Use separate runs for independent changes. Attach evidence for the decision owner and other prerequisites. The implementation must depend on the discovery, directly or through other tasks.

```sh
node scripts/hc.mjs plan RUN --markdown
node scripts/hc.mjs plan RUN
node scripts/hc.mjs ready ROOT RUN change
```

Replace `change` with a real implementation ID. `plan` reports dependency readiness. `ready` additionally checks the recorded proof, a matching discovery, prerequisites, named write paths, budget and current scoped revision. Save the returned `basis` before starting or use `plan RUN --pin` to generate a copy of the task input with these values. This is a preflight check. It cannot judge the truth of an attachment, infer the user's intent or enforce writes.

Group coupled edits into one implementation task. If several independent tasks belong in one candidate, check them all on the same starting revision **before** editing. Keep writers with overlapping paths or shared mutable state separate. A prior implementation used as a prerequisite must have a trace on the current accepted candidate. After a rejection, reopen affected tasks and verify restoration before retrying. Use separate runs for independent outcomes that can ship separately.

## Test and decide

Inspect the candidate's diff and compare actual writes with the authorized change. Use `packet ROOT RUN` again on the candidate. Run the same checks plus affected integration and regression tests. Read the result at each promised boundary. Fill `RUN/1/` and `RUN/traces/1.json` using the candidate revision `REV1`. Check that testing did not alter it.

```sh
node scripts/hc.mjs diff ROOT RUN
node scripts/hc.mjs trace RUN 1 REV1
node scripts/hc.mjs run check RUN 1 0 REV1
node scripts/hc.mjs run record RUN 1 0 REV1
node scripts/hc.mjs run status RUN
```

`check` previews a decision. Only record the actual measured candidate. The runner accepts explicit revision labels, so verify `keptRevision` against `diff` yourself. Each later round compares with the last kept ID. Preserve old packets. Attach evidence to completed tasks with their saved `basis` and rerun `plan`. A finished checklist and a kept implementation answer different questions.

Run `node scripts/hc.mjs report ROOT RUN` after updating the task evidence. It compares baseline and kept results per check with the local evidence paths. It checks the current scoped revision, unfinished tasks, declared writes and any implementation or verification traces against the kept revision. Exit 2 means pending. Exit 0 means these records agree. Check actual coverage, unrelated changes and side effects separately.

For a self-contained report, use `node scripts/hc.mjs report ROOT RUN --html` or `--html-ar` and save stdout to a new UTF-8 HTML file outside the project and packets. Expand checks to see the evidence paths and tasks to inspect prerequisites and blockers. The report uses the supplied text for objectives and task descriptions. Write those in the reader's language. Review names and paths before sharing. Invalid input can produce a JSON error instead of HTML.

Report the cause and confidence, what changed, what remained true, proof per material outcome, checks still missing and recovery steps. Follow [recovery](recovery.md) on drift, rejection, pauses or incomplete evidence. If the scope itself needs to change, preserve the original history and re-establish a comparable baseline.
