![ProofClimb. The fix worked. What else changed? A Codex skill for catching regressions.](docs/proofclimb.svg)

[العربية](README.ar.md) · [Try the demo](#try-it-offline) · [Install](#install-for-codex) · [How it works](#how-it-works) · [Contribute](CONTRIBUTING.md)

**ProofClimb helps Codex trace a bug through an existing codebase, reproduce it, and catch fixes that break something else.** You can run the demo without Codex.

A reader switches library branches. Reminders should go to the new branch. The original receipt must stay with the old one. Two patches fix delivery. Only one preserves the receipt.

## Trace a decision across sources

Use the [local knowledge graph](skills/proofclimb/references/knowledge.md) to follow dependencies across code, tables and documents. Check who was responsible on a given date, inspect conflicting evidence and propose regression cases around a handoff. The offline explorer links each assertion to its source. Keep the generated index private.

## Try it offline

Clone once with Git or [download the source](https://github.com/Amiigzz1/ProofClimb/archive/refs/heads/main.zip). Run the demo with Node.js 20 or newer. It needs no package install, model account or API key.

```sh
git clone https://github.com/Amiigzz1/ProofClimb.git
cd ProofClimb
node demo.mjs
```

| What the demo actually runs | Reminder destination | Historical receipt | Decision |
| --- | --- | --- | --- |
| Original code | Old branch | Intact | Baseline |
| Change both fields | New branch | Rewritten | Reject and restore |
| Change only the reminder | New branch | Intact | Keep |

Open the local file URL printed at the end. Follow `loan.desk_id` in **Relationships**, inspect before and after in **Evidence**, then open **History** to see why the first patch failed.

![Recorded dashboard walkthrough showing the data graph, tasks, observed checks, rejected patch and accepted patch](docs/walkthrough.gif)

The [demo](examples/study/demo.mjs) runs real JavaScript in a disposable fixture with predefined patches. It verifies restoration, tests event sequences and injects two deliberate faults. It writes a temporary HTML file by default. Use `node demo.mjs --ar` for Arabic or `node demo.mjs --out ../review.html` to save a new file. The demo leaves your project alone.

## Install for Codex

From the cloned repository, run this once.

```sh
node install.mjs
```

The installer copies only [the skill](skills/proofclimb) to `$CODEX_HOME/skills/proofclimb` or `~/.codex/skills/proofclimb`. It stops if the destination exists. If you used Hillclimb, keep your old logs and move the old `hillclimb` skill folder outside the skills directory after comparing local changes. Existing benchmark files still work. The separate design skill can stay installed.

Start a fresh Codex session in your project and try a review first.

> $proofclimb Our CSV export disagrees with the preview after a transfer. Trace both paths, find any scheduled readers, reproduce the difference on synthetic data and show the evidence. Stop before editing.

When the intended rule is clear, ask for a change.

> $proofclimb Fix reminders after a branch transfer. Keep the original receipt and send exactly one notification. Compare the old and new behavior, verify recovery and show any checks you couldn't run.

## Approve once and pick up in another session

> $proofclimb Plan the reminder fix in stages. Show me the tasks, dependencies, checks and recovery steps. Wait for my approval, then carry out the local work and save evidence as you go.

After approval, Codex takes the first eligible task and moves to the next one as each result is recorded. A blocked branch can wait while independent work continues. In another chat on the same checkout, say **“$proofclimb resume the reminder fix.”** The skill looks up the private run, checks the selected files and evidence, and identifies the last checkpoint. Execution requires an active Codex session.

The [mission guide](skills/proofclimb/references/mission.md) covers importing a survey, tracking a partial edit and recovering from changes. Keep the private run outside the project. Approval covers the agreed plan and local scope only. The offline dashboard shows the current task, dependencies, checks, outcomes and evidence paths.

## Try two workers and an independent review

```sh
node examples/delivery/demo.mjs --en ../delivery.html
```

This offline walkthrough creates a disposable library application. It simulates a plan approval for the example, runs two independent changes in parallel, checks each in a fresh process and resumes for the final application test. Look at the selected files, author and reviewer reports, and three proposed lessons. Try [the scheduling and evidence guide](skills/proofclimb/references/fleet.md) to define your own checks.

| Task | What to use | Boundary |
| --- | --- | --- |
| Find code affected by a change | [Atlas](skills/proofclimb/references/atlas.md) hashes files, reuses unchanged extracts and rebuilds links. | Python AST uses Python. JS/TS AST needs an explicitly trusted TypeScript compiler. Lexical and path-only results are labeled. |
| Trace data relationships | [Schema](skills/proofclimb/references/schema.md) maps tables, keys, indexes and foreign key actions in selected SQL and Laravel migrations. | Inferred names and unsupported declarations need review. Confirm which migrations actually ran. |
| Test rules, transactions and deferred effects | [Behavior](skills/proofclimb/references/behavior.md) inspects a disposable SQLite schema and generates regression tests. | Requires Python 3.9+ with SQLite. Verify the actual application separately. |
| Track what was actually verified | [Mission audit and review](skills/proofclimb/references/fleet.md) compare expected values, evidence layers, scope, reviewers and index gaps. | An attached note and a machine-checked result are reported separately. |
| Continue approved work | [Fleet](skills/proofclimb/references/fleet.md) runs pinned local programs on copies, across bounded invocations. [Mission backup](skills/proofclimb/references/mission.md) carries progress to a matching checkout. | Programs have local OS privileges. Inspect code first. Use trusted isolated fixtures. No service starts on installation. |
| Reuse a decision or a correction | [Journal](skills/proofclimb/references/journal.md) proposes lessons, checks drift and transfers reviewed summaries. | Decisions need explicit authority and fresh evidence. |

### Which readers could still be wrong?

Run `node examples/spec/demo.mjs` for a transfer that changes future reminders and protects historical receipts. To inspect only the rules, run `node skills/proofclimb/scripts/hc.mjs spec examples/spec/contract.json`. The contract declares two changes and four invariants. Try removing a rule in a private copy and inspect the resulting gap.

1. [Lens](skills/proofclimb/references/lens.md) follows static reader paths with source lines. Page within a byte budget or open an offline English or Arabic map. Follow separate data consumers too.
2. [Spec](skills/proofclimb/references/spec.md) maps the allowed changes, decisions, baseline and controls to the live mission. A mapped proposal still needs evidence.
3. [Dispatch](skills/proofclimb/references/dispatch.md) previews blockers, critical paths and conflicting assignments. Reviewing a forecast never starts work.
4. [Recall](skills/proofclimb/references/recall.md) retrieves current reviewed lessons with source links, match reasons and exclusions.
5. [Compare](skills/proofclimb/references/compare.md) separates cases, missing observations and paired outcomes in supplied custom metrics. This command runs offline. It does not execute an evaluator or call a model.

To reproduce a scale experiment, run `node examples/atlas/scale.mjs`. For larger profiles, set `--files N` up to 100000 and allow additional local storage and time. See the [limits](skills/proofclimb/references/atlas.md#coverage-and-budgets).

## How it works

1. **Trace the decision.** Follow the input, writer and readers. Find consumers such as a scheduled report that never imports the writer.
2. **Record the baseline.** Reproduce the issue, identify the intended change and declare the behavior that must survive.
3. **Test a candidate.** Compare implementations on the same sequence of events. Reduce failing cases and check whether the tests detect deliberately faulty variants.
4. **Keep, reject or wait.** A confirmed regression rejects a fix. Missing evidence leaves it pending. The agent verifies recovery on the actual files before another attempt.

| Try a different failure | What to watch |
| --- | --- |
| `node examples/permissions/demo.mjs` | Hiding a button leaves the business rule unchanged. |
| `node examples/investigation/demo.mjs` | A “Saved” message appears even though reopening the file gives the old title. |
| `node examples/relationships/demo.mjs` | One missing observation leaves 17 of 18 cases verified. |
| `node examples/runtime/demo.mjs` | An unexpected background notification reopens the investigation. |

## Investigate before editing

From the repository root, try a read-only [survey](skills/proofclimb/references/coordination.md) and an offline benchmark. Use a fresh private directory for the survey. The sample lab executes a trusted adapter from this repository.

```sh
node skills/proofclimb/scripts/hc.mjs survey examples/runtime ../review service.mjs "Trace writes and deferred effects"
node skills/proofclimb/scripts/hc.mjs overview examples/runtime ../review > ../review/index.html
node skills/proofclimb/scripts/hc.mjs lab examples/lab/passing.mjs
node skills/proofclimb/scripts/hc.mjs benchmark > ../benchmark.json
node skills/proofclimb/scripts/hc.mjs benchmark --against ../benchmark.json
```

Use `--ar` before redirection for an Arabic dashboard. Scores cover a fixed synthetic suite. The decision-location metric ranks the planted branch given specific field names. It cannot estimate how much of a real project has been understood.

## Local tools

The entry point is `node skills/proofclimb/scripts/hc.mjs help`. Explore the included publishing example from the repository root.

```sh
node skills/proofclimb/scripts/hc.mjs find examples/permissions policy
node skills/proofclimb/scripts/hc.mjs outline . examples/permissions/site.mjs
```

| Tool | Use |
| --- | --- |
| [mission](skills/proofclimb/references/mission.md) | Plan in stages, record approval, schedule dependent tasks, save checkpoints and resume across conversations. |
| [survey, team, rules, adapt](skills/proofclimb/references/coordination.md) | Draft tasks, dispatch briefs through the host, pin reviewers' evidence, surface conflicts and revisit affected work. |
| [graph, runtime](skills/proofclimb/references/graph.md) | Locate decisions and compare predicted effects with observed calls in Node or SQLite. |
| [bridge](skills/proofclimb/references/bridge.md) | Trace a JS, TS, Vue or Svelte request to a Laravel route, PHP action, validation fields and downstream calls. Check line references and unresolved alternatives before editing. |
| [Constraints and schedules](skills/proofclimb/references/scenarios.md) | Find inputs for alternative integer decisions. Reorder explicit actor steps, then replay against a trusted model. Try `node examples/continuity/scenarios.mjs`. |
| [Process, origins and paired tests](skills/proofclimb/references/relations.md) | Trace field versions and event order. Compare two executions against an independent rule with `node examples/continuity/relations.mjs`. |
| [Model checks and test selection](skills/proofclimb/references/guided.md) | Replay a short invariant failure, prioritize coverage per cost and reuse a pinned comparison with `node examples/continuity/guided.mjs`. |
| [Process logs and stateful checks](skills/proofclimb/references/workflow-checks.md) | Extend a retained test plan, replay property violations and reconcile duplicate rows with `node examples/continuity/workflow-check.mjs`. |
| [Field rules and related writes](skills/proofclimb/references/field-rules.md) | Trace compound PHP rules, inherited fields, typed choices and grouped uniqueness. Trace delegated actions and [verify additional declarations](skills/proofclimb/references/rule-verification.md) against native metadata, executed assertions and retained regressions. Link upstream assertions, [run generated field checks](skills/proofclimb/references/rule-trials.md) and observe related writes in disposable MySQL and PostgreSQL databases. |
| [Automatic workflow checks](skills/proofclimb/references/autoflow.md) | Discover candidate routes, clone a synthetic SQLite fixture, pair rendered fields with storage, and check creation and editing against fresh UI, database and source evidence. |
| [PHP, TypeScript, SQL and concurrent edits](skills/proofclimb/references/stack.md) | Compare optional syntax analysis, plan MySQL or PostgreSQL fixtures, generate Playwright actions and check simultaneous submissions against shared state. |
| [Browser and worker checks](skills/proofclimb/references/journey.md) | Score a source shortlist, propose SQLite fixtures, and compare a real Playwright submission with independent storage reads and observed jobs. |
| [Business operations](skills/proofclimb/references/operations.md) | Find candidate updates, deletes, transfers and restores across Laravel, PHP, Node.js and React. Match policy hints and compare repeated database and service observations. |
| [Form to database](skills/proofclimb/references/create-flow.md) | Extract create checks from an isolated Django application. Assess repeated differences against independent requirements in any stack. |
| [No reference model](skills/proofclimb/references/adaptive.md) | Test related operations, challenge observed rules and stop or expand within budget. Try `node examples/continuity/adaptive.mjs`. |
| [Historical order and priorities](skills/proofclimb/references/chronology.md) | Check saved state against later decisions, infer ordering and follow distant effects with `node examples/continuity/chronology.mjs`. |
| [Temporal checks](skills/proofclimb/references/temporal.md) | Mine recurring steps, search a trusted reference and check deadlines per entity. Try `node examples/continuity/temporal.mjs`. |
| [Guided workflow search](skills/proofclimb/references/journeys.md) | Exercise long prerequisites using a trusted reference. Prioritize less visited transitions, retain the original plan and carry reviewed failures into the next study. Try `node examples/continuity/sequence.mjs`. |
| [infer](skills/proofclimb/references/infer.md) | Derive test sequences from JS, TS, PHP and declared data relationships. A trusted local reference can supply replayable characterization examples. Keep your existing plan and review inferred cases before accepting a change. Try `node examples/continuity/infer.mjs`. |
| [restore](skills/proofclimb/references/restore.md) | Check damaged saves against a verified journal, rehearse repeatable migration and test rollback on copies. Try `node examples/restore/demo.mjs`. |
| [continuity](skills/proofclimb/references/continuity.md) | Test fresh starts, old snapshots, event replay and rollback. Generate counterexamples, lock expected outcomes, then compare two runs against the exact combined source. Try `node examples/continuity/demo.mjs --transfer` for a [local example](examples/continuity/demo.mjs) with simulated roles. [Extend prior paths](skills/proofclimb/references/continuity.md#exercise-a-complete-business-cycle) with repeated cycles, time boundaries and reversals. It varies the save point around a handoff, checks both desks, then reduces a failure to three actions. [Choose a seed and budget](skills/proofclimb/references/continuity.md#explore-within-a-budget). |
| [contrast](skills/proofclimb/references/contrast.md) | Generate pairs or triples of input conditions and compare independently expected values with observations. Run [the pagination demo](examples/contrast/demo.mjs) with Node.js to exercise both directions of a tied sort. |
| [preflight](skills/proofclimb/references/preflight.md), [witness](skills/proofclimb/references/witness.md) | Check a regression program against a working reference before edits. Connect each failure to an isolated fault and recheck the final result with the same controls. Both commands read recorded evidence. |
| [lab](skills/proofclimb/references/lab.md), [assess](skills/proofclimb/references/assess.md) | Generate and shrink stateful scenarios, compare old and new behavior, test deliberate faults and require candidate evidence. |
| [memory, benchmark](skills/proofclimb/references/coordination.md) | Keep opt-in local project notes with stale evidence checks. Measure the helpers on known fixtures. |
| [overview, dashboard, history](skills/proofclimb/references/dashboard.md) | Explore a bilingual offline snapshot and replay the saved decision history. |
| [map, tools](skills/proofclimb/references/workflow.md) | Locate manifests, local guidance, CI, likely test commands and conflicts between package managers. |
| [find, impact](skills/proofclimb/references/research.md) | Search for literal text and trace potential JS/TS, Python and PHP consumers. Confirm dynamic paths separately. |
| [links](skills/proofclimb/references/links.md) | Look for shared fields and potential readers and writers across files without direct imports. |
| [coverage](skills/proofclimb/references/coverage.md) | Compare observers, phases and effects before redesign. Report gaps and separate simulations from execution. Protect the recorded outcomes unless an intended change is declared. |
| [outline, plan](skills/proofclimb/references/plan.md) | Draft tasks from potential consumers and tests. Check dependencies, decisions, conflicting writes and stale evidence. |
| [start, diff, ready](skills/proofclimb/references/workflow.md) | Fingerprint selected files and check a proposed edit against the recorded baseline, working copy and task prerequisites. |
| [packet, trace](skills/proofclimb/references/trace.md) | Prepare a blank ledger for the current revision. Distinguish evidence from source, configuration, UI, execution, state and generated files. Keep incomplete or conflicting observations pending. |
| [run](skills/proofclimb/references/runner.md) | Preview decisions, record rounds and replay evidence. Existing unscoped runs still support simple boolean checks. |
| [report](skills/proofclimb/references/workflow.md) | Compare results per check, then flag unfinished tasks or unexpected scoped changes. Use `--html` or `--html-ar` for an offline, expandable report. |
| [panel](skills/proofclimb/references/panel.md) | Prepare blind reviews and tally independent replies against a fixed rubric with a repeated baseline. |

The helpers run locally. The host handles actual agent dispatch, authorized edits and recovery. A brief never counts as a completed review. The `lab` and `assess` commands execute supplied JavaScript with your permissions. Inspect adapters and imports first. Use disposable test environments. The subprocess has normal user privileges. The optional SQLite observer requires Python 3 with SQLite support.

Evidence is only as good as its coverage. Passing a suite does not prove every path is safe. ProofClimb reports missing checks, unresolved requirements and any difference between a verdict and what was actually applied.

### Guides

[Engineering and migration checks](skills/proofclimb/references/engineering.md) · [Roles and permissions](skills/proofclimb/references/permissions.md) · [Design and independent review](skills/proofclimb/references/judging.md) · [Recovery and resuming](skills/proofclimb/references/recovery.md)

## Help us find a missing case

Run `node --test` to run the suite. If you find a relationship the tool missed, [share a small synthetic example](CONTRIBUTING.md) with the expected result, the surprising result and a control. Keep real project evidence private.

## License and credits

ProofClimb is available under the [MIT License](LICENSE).

The design review loop in [design-hillclimb](https://github.com/amElnagdy/design-hillclimb) inspired ProofClimb. See [third-party notices](THIRD_PARTY_NOTICES.md).
