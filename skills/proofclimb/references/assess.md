# Require a lab result for each candidate

Use this optional check with a [scoped run](workflow.md) when a fixed set of scenarios or deliberately faulty implementations should affect the decision. Keep the usual goal, guard and observation evidence. Round zero needs no lab result.

## Freeze the experiment before recording the baseline

Review the [lab adapter](lab.md) and its imports. Use synthetic data and offline dependencies. The adapter executes with your Node permissions. Give it a stable original implementation and make its candidate factory exercise the actual scoped code. Include the relevant project files in `start`. Set generation options in the adapter.

After `start`, run this command from the skill folder to inspect the suite.

```sh
node scripts/hc.mjs assess ROOT RUN TRUSTED_ADAPTER.mjs
```

Use the full suite’s `lab.seed` and `lab.corpusHash` in `RUN/plan.json`. Name the mutants that must be tested. This example uses one scenario, `["count"]`, and one mutant.

```json
{
  "lab": {
    "seed": 0,
    "corpusHash": "9626f84e30f339335bb0ceb7864bd5acc1e41fd364a82a9ed13b751aa724e213",
    "mutants": ["offByOne"]
  }
}
```

Merge the `lab` field into the existing plan. Use `[]` for a suite without mutants. To pin the adapter file too, copy the top-level `adapterHash` into `plan.lab.adapterHash`. Both hashes use 64 lowercase hexadecimal digits. The corpus hash covers ordered action sequences. The adapter hash covers the entry file alone. Freeze imported fixtures separately and verify the connection to the project by inspection.

## Save the candidate evidence

After preparing candidate packet 1, write the full JSON output to a new UTF-8 file in that packet. Substitute the actual round, kept ID and candidate revision in later rounds.

```sh
node scripts/hc.mjs assess ROOT RUN TRUSTED_ADAPTER.mjs > RUN/1/lab.json
node scripts/hc.mjs diff ROOT RUN
node scripts/hc.mjs run check RUN 1 0 REV1
```

Check that `revision` matches the packet and `diff`. The command verifies the checkout and compares the scope, selected source revision and adapter bytes before and after the child process. It writes JSON to stdout. Exit 0 indicates a passing lab, 1 a failing lab, and 2 a pending outcome. Inspect the saved result even on a nonzero exit.

The runner reads the saved file during `check`, `record` and history verification. It never launches the adapter. A confirmed behavior failure rejects the candidate even though the lab skips mutation testing in that case. Any surviving mutant also fails the suite. Missing required trials, invalid trials, replay results, stale hashes, malformed evidence and pending results leave the decision pending. Correct the evidence on the same revision before recording. Preserve recorded packets.

For diagnosis, pass the minimized action array from `lab.counterexample.path` to [lab replay](lab.md) in its own JSON file. Collect a fresh full suite for the next candidate.
