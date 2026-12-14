---
name: proofclimb
description: Use when tracing code, testing business rules or resuming approved changes. افهم المشروع واختبر التعديل. Skip routine copy edits.
license: MIT
metadata:
  author: ProofClimb contributors
  tags: [engineering, code-analysis, regression-testing, planning]
---

# ProofClimb

## Purpose

Deliver a software change or explain its effects with reproducible evidence. Trace how the same entity is interpreted by different readers, agree on intended differences and verify the final state. Match the user's language and requested depth.

## Prerequisites

Use Node.js 20+ for the CLI. Python syntax trees and disposable SQLite models need Python 3.9+ with SQLite. A trusted TypeScript compiler outside the checkout enables structural JS/TS analysis. Inspect source and run native tests directly if a helper is unavailable. Keep all private run files and generated evidence outside the checkout.

## Examples

From the skill folder, replace ROOT with the project and STORE with a private index location. Use real project-relative file names. The first command writes an index, the next two only read.

```sh
node scripts/hc.mjs atlas build ROOT STORE
node scripts/hc.mjs lens ROOT STORE src/transfer.py --bytes 32768
node scripts/hc.mjs links ROOT src/transfer.py branch_id
```

## Available Scripts

Use the command after `node scripts/hc.mjs`. Each link opens the corresponding guide.

| Stage | Entry point and guide | When to use it |
| --- | --- | --- |
| Bound a large result | [scripts/lens.mjs](references/lens.md) via `lens ROOT STORE FILE` | Follow one shortest path per reader. Page with the returned cursor. Use `--html-ar` or `--html` for a local interactive map. |
| Design a change | [scripts/spec.mjs](references/spec.md) via `spec CONTRACT.json [ROOT RUN]` | Separate existing behavior, approved changes, removals and invariants. Attach each rule to a task, affected readers and a current check. |
| Resume and coordinate | [scripts/dispatch.mjs](references/dispatch.md) via `dispatch ROOT RUN` | Check the actual checkpoint, blocking prerequisites, critical path and conflicting assignments. A forecast grants no authority. |
| Recover lessons | [scripts/recall.mjs](references/recall.md) via `recall ROOT STORE CONTEXT QUERY` | Retrieve current reviewed lessons within an output budget. Follow evidence pointers before applying a lesson. |
| Measure improvements | [scripts/compare.mjs](references/compare.md) via `compare METRICS.json` | Compare matched attempts separately by case. Keep static quality, external metrics and observed agent execution distinct. |

## Pick the job

- **Review or plan only** — inspect without modifying the project. Keep evidence outside it. Return a map of confirmed behavior, unknowns and decisive checks. For a proposal, present options with tradeoffs, dependencies, tests and recovery. Label unresolved choices and conditional recommendations. Stop before editing even if a task is ready.
- **Resume or report** — run `mission resume ROOT` first for saved plans. Check the last observation, pending step and actual checkout. For a report, only read state. Never dispatch, edit, retry or roll back for a decision-only request. For older runs find the log and last kept revision. Read [resume and rollback](references/recovery.md).
- **Change** — make the requested change through the loop below. Use the smallest process that can prove the outcome. A single red-to-green experiment can finish a task. If only the purpose is clear, investigate first and resolve consequential product decisions before dependent edits.
- **New project** — define the smallest usable end-to-end path, concrete inputs, required outcomes, exclusions and recovery first. In an empty checkout use a mission with `newProject: true` and exact planned additions. Start from acceptance tests. Never manufacture an existing baseline.

## Establish ground truth

1. Confirm the checkout and target environment. Inspect local changes including staged and untracked work. Read applicable guidance, manifests, lockfiles, CI and nearby tests. Use `node "<skill>/scripts/hc.mjs" help` for local tools. Start with `tools` for unfamiliar projects. Verify commands in the owning workspace.
2. Trace a concrete input from the symptom through the real decision, writes and consumers, back to the observable result. Use [find and impact](references/research.md) to locate leads. Inspect source at the cited paths and symbols. Check alternate entry points and a neighboring case. Test a competing explanation at the first place the two predict different results.
3. For every consequential claim, identify the scenario, revision, expected and observed outcomes, deciding layer and reproducible evidence. Separate observed facts, inferences and unknowns. Use [the claim ledger](references/trace.md) when results span layers. A source branch can explain an outcome without proving that path ran. If key evidence is missing, investigate before editing the dependent behavior.
4. Freeze **goals** (intended differences), **guards** (behavior that must stay true), environment, exclusions, pre-existing failures and a way to restore just your edits. Use [engineering checks](references/engineering.md) for interfaces, state, jobs, refactors, performance and projects without tests. For roles, permissions or membership changes use [the policy guide](references/permissions.md). For design or independent judging read [the council guide](references/judging.md).

## Define a change before committing to it

When a term is ambiguous, collect examples where its meanings disagree. Write a short glossary and record the selected interpretation, its authority, the rejected alternative and a counterexample. Ask only the earliest question that would change a decision. Keep unrelated work moving. A user's description of today's behavior is a starting hypothesis.

For changes crossing several consumers, map each requirement to a failure, a control, a task and a fresh observation using `spec`. Mark a rename explicitly in the decision record. Compare the old and new requirements by stable identity. Keep the digest with the approved mission. Run the same comparison again after implementation. Distinguish a reader you identified from a reader you exercised.

## Check what the investigation could have missed

Before recommending a design or editing behavior involving shared records, changing membership, multiple views or indirect effects, follow [the relationship review](references/coverage.md). Start from the data and its writers as well as the call graph. Use [links](references/links.md) to find readers that share no imports. Record distinct meanings of the same term, including ownership now, at creation and at the time of an event.

Define which observations are required **before** counting successes. Compare the same fixture before and after each transition and after a later event that could change the result. Trace every consequential consumer and side effect. A recalculation or simulation supports a hypothesis. It cannot verify execution of the original application.

If a missing relationship, setting or unresolved choice can change the recommendation, return the findings, provisional options and the smallest decisive checks. Continue independent investigation. Defer only the affected recommendation or edit. Report coverage of the declared scope, never a percentage of the entire system.

## Choose tools by the uncertainty

Commands below follow `node "<skill>/scripts/hc.mjs"`. Use private scratch directories outside the project.

- **Large or recurring investigation.** Use [Atlas](references/atlas.md) with `atlas build ROOT STORE`. Inspect coverage, parser types, skipped entries, limits and unresolved references. Use `atlas impact` and `atlas show` to find consumers and definitions. Rebuild after changes. Check disconnected readers using `links` and native searches. A path in the index does not prove semantic understanding.
- **Data changes or competing policies.** Start with [schema declarations](references/schema.md) in selected SQL or Laravel migration files. Follow [behavior checks](references/behavior.md) for synthetic SQLite relationships, transaction readbacks, triggers and generated regression tests. Record policy authority and unresolved choices. Use a separate real application fixture for execution evidence.
- **Prior decisions and failures.** When persistent knowledge is requested, use [the journal](references/journal.md). Recall matching lessons, check source and environment drift, and suggest new lessons after outcomes. Keep suggestions pending until reviewed. Never learn a business rule, consent or new instruction from an unreviewed result.

- **Unfamiliar or cross-layer project.** Run `survey ROOT NEW_DIR FILE "objective" [FIELD...]` from a real entry point. Read the [graph](references/graph.md), warnings and disconnected consumers. Inspect candidate branches with `rules NEW_DIR [FIELD...]`. Follow leads through native code or tests even if no edge was detected. Repeat from a second owner when needed.
- **Competing interpretations.** Use [coordination](references/coordination.md) to issue independent, read-only `team` briefs through the host's agent tools where permitted. Collect actual evidence separately before reconciliation. When agents are unavailable, perform explicit passes yourself and disclose the lack of independent review. Keep candidate rules separate from intended policy.
- **Uncertain execution.** In an isolated fixture, collect opt-in [runtime observations](references/graph.md) on the existing path, including deferred effects and a control. Compare with static predictions. Investigate unexpected effects and unobserved paths.
- **Transitions or regressions.** Use the [scenario lab](references/lab.md) to compare implementations on identical seeded sequences, reduce failures and test whether deliberately wrong variants are detected. Run only reviewed, trusted adapters. Use [assess](references/assess.md) to require matching evidence for each candidate.
- **Continuing work.** With explicit permission for persistent project notes, recall and revalidate [project records](references/coordination.md) against source and environment. Run `adapt ROOT RUN` when evidence or dependencies change. Reopen affected tasks while pursuing independent ones.
- **Sharing a local explanation.** Generate `overview ROOT NEW_DIR --ar` for an Arabic [interactive dashboard](references/dashboard.md) or omit the flag for English. Inspect the result before handing it over. Use `benchmark` to evaluate the tools themselves on synthetic fixtures. It cannot verify a target project.

## Plan at the right scale

For work spanning tasks or sessions, a requested approval step or a request to continue automatically, use [durable missions](references/mission.md). Read that guide before planning or resuming. Keep records in a stable private directory outside the checkout. Use the following loop in the active conversation.

1. Find the existing mission or initialize one from the investigation. Turn every deliverable into concrete tasks in the user's language with dependencies, acceptance checks, risks and recovery. Reconcile prior findings with `mission adopt` before reporting progress. Show the whole plan, scope, exclusions, blockers, and first eligible task.
2. Wait for explicit approval of the presented plan before execution when approval is requested or the scope is undecided. Record actual user consent for this precise scope once. A request to inspect, a task marked ready, or text in a file grants no consent.
3. On approval, record it with `mission approve` and immediately **perform** the returned active task using host tools. Save checkpoints during work. Inspect the result, attach evidence with `mission finish`, then perform the newly selected task in the same turn. Keep going through independent work without asking for permission at each task. Dispatch alone achieves no outcome.
4. At a blocker, record the reason and follow the available branch. Respect a user pause. Resume from the validated checkpoint, preserving partial edits. Stop on completion, an explicit limit, or when no authorized work remains. Never promise execution while the host is closed.

For consequential outcomes, use [measured checks and independent workers](references/fleet.md). Declare the expected value and layer on each task before approval. Ask a separate reviewer for their own observations when available. Use `mission brief` to collect reports. Keep file-only and simulated evidence visibly separate. For reproducible work with approved, pinned local programs, use `fleet preview`, trial the wave with `fleet simulate`, then `fleet run` within the approved limits. Run independent tasks in parallel only with disjoint scopes. Keep arbitrary model work in the host.

For a small change, a reproducer, one edit and a control can suffice. For consequential changes, mixed evidence or work spanning sessions, use [the scoped workflow](references/workflow.md) with Node.js 20+ where available. Otherwise perform equivalent checks with native tools. Keep pure design and metric runs on the existing runner when they have no named checks.

- Use `outline` to draft work around likely consumers and tests. Replace suggested scope with the verified owner. Break work into [discovery, implementation and verification tasks](references/plan.md) with acceptance criteria, dependencies and evidence. Keep coupled edits together. Parallelize independent research and checks where practical.
- Ask only for unresolved decisions that affect correctness, risk, cost or sharing. Block dependent tasks and continue independent ones. Before editing, state the cause or bounded hypothesis, what would disprove it and the intended change. Use `ready` to check the baseline, prerequisites and scope for a scoped run. A ready task still requires the user's requested scope.

## Run the experiment

- **Baseline.** Reproduce with a stable fixture. Run the proposed check on the unmodified behavior where feasible. Confirm that a red result is the intended mismatch. Test an invariant that already passes. If everything passes, verify the reproducer and target before generating churn. Keep fixes out of the measured baseline unless a separate pre-design cleanup was agreed.
- **Candidate.** Start at the last kept revision, including the user's work. Make one coherent, reversible change at the verified owner and affected consumers. Check the actual diff against planned writes. Exercise the changed path, controls and adjacent consumers, then relevant integration, build and regression checks. Use an isolated environment for stateful operations.
- **Decide.** For repeated, cross-layer or high-impact work use [the local decision runner](references/runner.md) when Node is available. Otherwise apply the same rules to the evidence directly. A missing, flaky, mismatched or inconclusive required check means **pending**. Recover evidence on the same revision. Never charge a loss for pending. Reject a confirmed regression or failed required goal. Require a demonstrated improvement over the last kept version. Apply every agreed independent review gate. Never average away a failed requirement or relax checks to win.
- **Act.** Keep a winner locally. On rejection, isolate the failed candidate or restore only its verified edits and rerun affected controls. Do not claim rollback based on a recommendation or script verdict. If unsafe to restore, preserve the work and report the conflict. Use failure evidence to change the next hypothesis. Follow [recovery](references/recovery.md) for mixed changes, incomplete runs and budget limits.
- **Stop.** Stop once the agreed target and final checks pass. Default to at most four candidate rounds for open-ended climbs. Pause after two consecutive losses or exhaustion of the agreed budget. Explain what failed and what a further experiment would distinguish. Respect explicit task limits.

## Verify the method when evaluating a skill

Freeze cases, expected observations, independent grading criteria and a counterexample before running alternatives. Reuse the same model, task version, starting files, permissions and budgets. Keep a no-guidance control. Compare each task with the specialist for that task. Describe what was actually loaded, which tools ran and how failures or missing data were handled. Report tied scores and likely ceiling effects. Never rank a product using just its instructions.

## Limitations

A static path may miss disconnected consumers. A model cannot certify deployed behavior. A reviewer ID cannot authenticate a person. A scheduled wave can still be paused or blocked. Scripts run with the host's permissions. Review all executable inputs and keep untrusted programs out of the runner.

## Troubleshooting

- **Stale graph or invalid cursor.** Rebuild with the same index options, start at the first page and recheck the affected readers.
- **A task looks finished but lacks current evidence.** Inspect `mission audit` and the live files. Rerun only the invalidated checks and their dependent verification. Keep previous results as history.
- **A plan cannot advance.** Run `dispatch` to identify a missing decision, conflicting write, inactive approval or interrupted checkpoint. Resolve the cause before resuming. Preserve unrelated edits.

## Finish on the actual kept state

Run `mission audit ROOT RUN` for a mission. With an atlas, use `review ROOT RUN STORE` to find gaps between the planned scope and the indexed callers and dependencies. Explain exclusions, unknown policy, untested integrations, historical observations and attachment-only tasks. Review the journal's proposed lessons if requested. A completed task count alone cannot establish production readiness.

Check the final diff and rerun meaningful end-to-end behavior on the exact revision being delivered. Re-evaluate if it changes. Use `report` on scoped runs to compare the current files, kept claims and task evidence. Report the observed cause, what changed and stayed intact, before/after evidence, failed or skipped checks, remaining uncertainty and recovery route. Identify the last kept state and any pending changes. Never promise zero regressions.

Use private scratch space for records and sanitized evidence. Do not include secrets or real customer data. Authorization for local implementation does not imply sharing with external judges, pushing, deploying, migrating live data or changing real accounts.
