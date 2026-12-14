# Local decision runner

Use Node.js 20+ and a new private directory outside the project for each run. Substitute the actual paths for `RUN` and `run.mjs`. The helper evaluates files you supply. It never edits source, runs checks, restores code, or establishes that a claim in a file is true. Inspect the underlying evidence.

## Define the experiment

Create `RUN/plan.json` with a positive candidate budget, an objective and two arrays of unique check names. Use an empty array where appropriate. A goal names a required outcome. A guard names existing behavior that must remain true. All named checks must pass to keep a candidate. At least one goal, metric or panel is required.

Create one directory per round, starting with `RUN/0`. Choose the evidence format before recording the baseline.

- For [scoped runs](workflow.md) created by `hc start`, use [the proof example](trace.md). Declare a required layer for every named check. The runner derives results from the ledger and observation files. Omit `checks.json` or provide an exact match. The baseline must use the initial scope revision. Standalone runs can use this format too.
- For existing unscoped runs, simple checks or pure metrics and panels, start with [the example plan](../assets/plan.json) in a private directory without `scope.json`. Replace its checks. The following example shows baseline values for this format.

```json
{
  "publish-control": false,
  "publish-decision": false,
  "editor-publish": true,
  "site-scope": true,
  "draft-edit": true,
  "viewer-readonly": true
}
```

Save that object as `checks.json` inside the round directory, using actual results and exactly the planned names. Omit this file if both arrays are empty. Use booleans for confirmed results. Leave a blocked required check null or missing. A red baseline goal establishes the need for change. A red baseline guard blocks comparison.

Include relevant sanitized test output, captures or fixtures alongside the checks. Keep notes, revision labels and raw logs outside the evidence. No links or empty packets. Use equivalent inputs on each revision. The engine hashes file paths and contents and replays recorded decisions. It can detect changes to previous records. It cannot authenticate the observations.

## Optional evidence

- For a numerical objective add `"metric": {"name":"elapsed_ms","direction":"min","target":120,"tolerance":4}` to the plan. Use `max` for higher-is-better. Include `samples.json` in each packet, e.g. `[150,152,151]`. Supply the same odd count of at least three finite samples. Compare medians. An improvement must exceed the greater of the baseline range and declared tolerance. A wider subsequent spread is pending. A metric is a required improvement on **each** accepted round. To constrain a value that merely needs to stay in bounds, use a Boolean guard instead.
- For independent scoring add `"panel": true`. Use [the panel CLI](panel.md) with storage `RUN/panel`, the same round IDs and the exact evidence directories used here. Never include the panel directory in a packet. Preview functional checks before spending calls. If a panel is required, a missing panel result will show as pending until the reviews arrive. Do not request a review of a confirmed functional loser. A one-time review uses only the panel CLI.
- A clear task with passing goals, unchanged guards, no metric and no panel is complete at baseline. Confirm that the checks really exercise the user's concern. Do not manufacture a new target.

## Run and recover

For a working tree with local edits or no Git, run `node run.mjs revision PROJECT src/rule.py tests/test_rule.py` with the relevant paths relative to the project root. It returns a SHA-256 revision for the named files only. Choose the same scope before and after testing, including any planned additions. Missing paths count as absent and at least one file must exist. Folders and links are refused. Check actual changes outside this set separately.

```sh
node run.mjs record RUN 0 - revision0
node run.mjs check RUN 1 0 revision1
node run.mjs record RUN 1 0 revision1
node run.mjs status RUN
```

Replace each revision label with the fingerprint of the tested state. The arguments are the action, run directory, next sequential round ID, last kept ID (dash at baseline), and tested revision. The baseline is free. If round 1 loses, compare round 2 with 0. If 1 wins, compare 2 with 1.

`check` only previews the decision and projected state. `record` creates a new entry under `RUN/log` for a decided round, including a rejection. Pending records create nothing. `status` rechecks the history without changing it. A rejected candidate exits 1, pending or invalid input exits 2, other decisions exit 0. Read the JSON decision and phase. A successful exit alone does not mean the objective was achieved.

Follow [recovery](recovery.md) after each verdict. Verify the actual working revision separately. The runner stops at the target, two consecutive losses or budget exhaustion. Preserve old runs. Do not edit a recorded packet, verdict or plan to get a different result.
