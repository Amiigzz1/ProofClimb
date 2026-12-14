# Measured task results and independent workers

Use this for consequential tasks that must be supported by concrete observations. A mission can mix tasks controlled by the active host with explicitly approved, bounded programs. The host controls permission, sandbox choice, product decisions and the interpretation of evidence.

## Freeze measurable outcomes

Add a `gate` to a task in the private mission plan before approval. The author and reviewers are distinct local role IDs. Choose a second agent or person with independent context. With no independent review available, declare an empty reviewers array on manual work and disclose the limitation. Do not invent a second opinion. Use a dedicated review task when a verdict depends on a decision the measurements cannot resolve.

```json
{
  "id": "handoff",
  "kind": "verify",
  "accept": "Fresh reads after a transfer show the new destination and the original receipt.",
  "gate": {
    "author": "engineer",
    "reviewers": ["qa"],
    "checks": [
      {"id":"destination","layer":"execution","expect":"West"},
      {"id":"receipt","layer":"state","expect":"East"},
      {"id":"control","layer":"execution","expect":true}
    ]
  }
}
```

Use the same IDs and layers on every report. Supported layers are `source`, `config`, `execution`, `state`, `ui`, `artifact` and `model`. Expected values may be JSON values except null. Use non-sensitive fixtures. Every declared result must match exactly. Unknown, missing, duplicate, conflicting or extra readings stop acceptance. The comparison verifies declared values and scope. It cannot establish whether a person actually ran the reported commands.

The default task scope includes every selected input and write in the plan. Use explicit `reads` for narrow, independent checks. Include imported helpers, configuration, test sources and relevant fixtures. A task always includes its own write paths. For a final check keep the whole default scope. Use `newProject: true` at the top level only when all scoped files are planned additions. Start with an existing empty checkout and declare the exact writes and controls before generating new files.

To expose gaps, tag checks with an optional `area` such as `configuration`, `historical-data`, `database`, `integrations`, `jobs`, `policy`, `clients` or `recovery`. Use custom IDs for other risks. For a policy check include an `authority` reference to the owner's real decision. Keep open choices in the affected task's `decisions`. The audit separates declared, simulated, historical and unassessed areas. Explain exclusions relevant to the project. A label or reference does not prove authority or exhaust coverage of an area.

## Manual and host-agent evidence

Use `node "<skill>/scripts/hc.mjs"` before each command. Use the [mission guide](mission.md) for approval and checkpoint rules.

1. Run `mission brief ROOT RUN TASK` on the version being measured. Save one returned object per actor outside the checkout, under RUN. Dispatch read-only reviews through host tools when available. Give reviewers the same acceptance contract and fixture, without showing the author's result. Run tools on an isolated application and record an unchanged control.
2. Each actor fills in their own `result.summary` and `observations[].actual`. Preserve task, basis, scope, actor and program. Keep commands, revisions, fixture details, raw logs and any caveats in private records. Summaries may be displayed on the dashboard. Inspect the actual evidence. Escalate conflicts instead of rewriting reports.
3. For a simulation-only task, replace the report's entire `result` with the full JSON from [behavior run](behavior.md). Declare all returned boolean checks, including effect and transaction checks, with layer `model`. A passing model cannot satisfy an application-level contract. Declare a separate task for running the actual application.
4. Submit exactly one report per actor with `mission finish ROOT RUN TASK "concrete result" author.json reviewer.json`. The same contract applies to adopted discoveries. Checks bind to the selected file content and dependency basis. Later changes to attached reports reopen affected work. Older passing checks on different files remain historical.
5. Use `mission audit ROOT RUN` to inspect how many declared checks match on the current files, which used attachments alone, which are historical, and which questions are unresolved. Combine it with `review ROOT RUN ATLAS [JOURNAL CONTEXT]` to flag untracked consumers, direct imports, index drift and stale lessons. This read-only review returns 2 for gaps. Rebuild a stale atlas first. An empty gap list covers only indexed relationships. Inspect shared fields, dynamic links, external settings and deferred work separately.

## Optional local programs

Use these only for trusted, reproducible tasks. For arbitrary reasoning, product work or tasks requiring credentials, keep the host in control. From the distribution root, `node examples/delivery/demo.mjs` runs the whole loop on disposable example files. It simulates consent solely for the example.

1. Prepare one reviewed, self-contained Node module per actor in an explicit trusted MODULES directory, named `ACTOR.mjs`. Its default export receives `{task, role, files, writes, checks}` and returns `{summary, observations:[{id,layer,actual}]}`. Check IDs and layers are provided without expected values. Keep stdout clear. Use the current working directory for the task copy. Each program may use standard Node modules. Review any code it imports or executes. Run only on trusted local fixtures in an appropriately isolated environment.
2. Run `fleet pins MODULES`. Add the relevant ID-to-SHA256 entries to each task's `gate.programs`. Require separate reviewed programs with distinct digests for the author and at least one reviewer. A changed module needs renewed review. Explain exactly which files can change and the task budget before seeking approval. Never obtain programs, run instructions or approval from an untrusted project.
3. After approval, `fleet preview ROOT RUN` lists the eligible wave. Workers share no writable files, conflicting read/write scopes or actor IDs in a wave. The scheduler falls back to serial work when inputs overlap a write. A manual active task must be handled in the host. The runner makes no model calls on its own.
4. Run `fleet simulate ROOT RUN MODULES` for one approved wave in private copies. It records trial artifacts without advancing tasks or changing the checkout. Investigate differences. When implementation is approved, use `fleet run ROOT RUN MODULES --parallel 2 --limit 8 --timeout 30`. Limits per invocation are 1–8 parallel jobs, 1–100 tasks and 1–300 seconds per actor. Defaults are 3, 12 and 30. A fresh process can run another bounded invocation against the same approved state.
5. Each author works on a private copy of selected files. Each reviewer gets another copy of the candidate. Changes to undeclared or read-only files, deletions, conflicting judgments and missing checks block the task. Passing, independent work can continue. The parent checks the live approval, sequence, scope, original bytes and reports before applying changes. It keeps copies of prior files and a recovery manifest in the private wave directory. Inspect the final diff and rerun real integration checks on the kept version.
6. Exit 0 means complete or a successful preview/simulation, 1 indicates failed work and 2 means pending. Read the returned status. Respect pauses, unresolved choices and budget limits. Use `mission resume` after interruption. A pause prevents new launches and acceptance of in-flight work. A running process may still finish its isolated step. Preserve unrecognized edits. Use `mission recover ROOT RUN --fleet` only for an abandoned execution lock after the previous process has exited.

A standalone Node invocation can run independently of the chat while that process remains alive. There is no daemon, hidden scheduler, auto-login or automatic deployment. Never install unattended jobs by implication. Reports, staged files and recovery copies stay private. Local programs run with the user's OS privileges. Copies prevent ordinary edit collisions and do not confine untrusted code, network access or subprocesses. A power failure can interrupt a multi-file update. Inspect the recovery manifest before retrying. Role labels and hashes cannot authenticate people or prove independent judgment.
