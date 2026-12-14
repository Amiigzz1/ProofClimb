---
name: proofclimb
description: Investigate software from symptom to decision owners. Map data relationships and lifecycle effects, check observed behavior against business rules, coordinate independent reviews, plan dependent tasks and compare reversible changes. Use for codebase investigations, impact analysis, roles and permissions, root-cause fixes, regression testing, performance experiments and iterative design reviews. افهم علاقات المشروع وأثبت السلوك قبل الاقتراح أو التعديل. Skip the full loop for routine isolated edits.
---

# ProofClimb

Own the implementation and the verification. Let reproducible observations and independent reviewers decide what improves. Describe the actual limits of the evidence in the user's language.

## Pick the job

- **Review or plan only** — inspect without modifying the project. Keep evidence outside it. Return a map of confirmed behavior, unknowns and decisive checks. For a proposal, present options with tradeoffs, dependencies, tests and recovery. Label unresolved choices and conditional recommendations. Stop before editing even if a task is ready.
- **Resume or report** — find the run log, evidence and last kept revision first. For a report, use saved results only. Never dispatch, edit, retry or roll back for a decision-only request. For continued work, reconcile the working tree with the log before changing it. Read [resume and rollback](references/recovery.md).
- **Change** — make the requested change through the loop below. Use the smallest process that can prove the outcome. A single red-to-green experiment can finish a task. If only the purpose is clear, investigate first and resolve consequential product decisions before dependent edits.

## Establish ground truth

1. Confirm the checkout and target environment. Inspect local changes including staged and untracked work. Read applicable guidance, manifests, lockfiles, CI and nearby tests. Use `node "<skill>/scripts/hc.mjs" help` for local tools. Start with `tools` for unfamiliar projects. Verify commands in the owning workspace.
2. Trace a concrete input from the symptom through the real decision, writes and consumers, back to the observable result. Use [find and impact](references/research.md) to locate leads. Inspect source at the cited paths and symbols. Check alternate entry points and a neighboring case. Test a competing explanation at the first place the two predict different results.
3. For every consequential claim, identify the scenario, revision, expected and observed outcomes, deciding layer and reproducible evidence. Separate observed facts, inferences and unknowns. Use [the claim ledger](references/trace.md) when results span layers. A source branch can explain an outcome without proving that path ran. If key evidence is missing, investigate before editing the dependent behavior.
4. Freeze **goals** (intended differences), **guards** (behavior that must stay true), environment, exclusions, pre-existing failures and a way to restore just your edits. Use [engineering checks](references/engineering.md) for interfaces, state, jobs, refactors, performance and projects without tests. For roles, permissions or membership changes use [the policy guide](references/permissions.md). For design or independent judging read [the council guide](references/judging.md).

## Check what the investigation could have missed

Before recommending a design or editing behavior involving shared records, changing membership, multiple views or indirect effects, follow [the relationship review](references/coverage.md). Start from the data and its writers as well as the call graph. Use [links](references/links.md) to find readers that share no imports. Record distinct meanings of the same term, including ownership now, at creation and at the time of an event.

Define which observations are required **before** counting successes. Compare the same fixture before and after each transition and after a later event that could change the result. Trace every consequential consumer and side effect. A recalculation or simulation supports a hypothesis. It cannot verify execution of the original application.

If a missing relationship, setting or unresolved choice can change the recommendation, return the findings, provisional options and the smallest decisive checks. Continue independent investigation. Defer only the affected recommendation or edit. Report coverage of the declared scope, never a percentage of the entire system.

## Choose tools by the uncertainty

Commands below follow `node "<skill>/scripts/hc.mjs"`. Use private scratch directories outside the project.

- **Unfamiliar or cross-layer project.** Run `survey ROOT NEW_DIR FILE "objective" [FIELD...]` from a real entry point. Read the [graph](references/graph.md), warnings and disconnected consumers. Inspect candidate branches with `rules NEW_DIR [FIELD...]`. Follow leads through native code or tests even if no edge was detected. Repeat from a second owner when needed.
- **Competing interpretations.** Use [coordination](references/coordination.md) to issue independent, read-only `team` briefs through the host's agent tools where permitted. Collect actual evidence separately before reconciliation. When agents are unavailable, perform explicit passes yourself and disclose the lack of independent review. Keep candidate rules separate from intended policy.
- **Uncertain execution.** In an isolated fixture, collect opt-in [runtime observations](references/graph.md) on the existing path, including deferred effects and a control. Compare with static predictions. Investigate unexpected effects and unobserved paths.
- **Transitions or regressions.** Use the [scenario lab](references/lab.md) to compare implementations on identical seeded sequences, reduce failures and test whether deliberately wrong variants are detected. Run only reviewed, trusted adapters. Use [assess](references/assess.md) to require matching evidence for each candidate.
- **Continuing work.** With explicit permission for persistent project notes, recall and revalidate [project records](references/coordination.md) against source and environment. Run `adapt ROOT RUN` when evidence or dependencies change. Reopen affected tasks while pursuing independent ones.
- **Sharing a local explanation.** Generate `overview ROOT NEW_DIR --ar` for an Arabic [interactive dashboard](references/dashboard.md) or omit the flag for English. Inspect the result before handing it over. Use `benchmark` to evaluate the tools themselves on synthetic fixtures. It cannot verify a target project.

## Plan at the right scale

For a small change, a reproducer, one edit and a control can suffice. For consequential changes, mixed evidence or work spanning sessions, use [the scoped workflow](references/workflow.md) with Node.js 20+ where available. Otherwise perform equivalent checks with native tools. Keep pure design and metric runs on the existing runner when they have no named checks.

- Use `outline` to draft work around likely consumers and tests. Replace suggested scope with the verified owner. Break work into [discovery, implementation and verification tasks](references/plan.md) with acceptance criteria, dependencies and evidence. Keep coupled edits together. Parallelize independent research and checks where practical.
- Ask only for unresolved decisions that affect correctness, risk, cost or sharing. Block dependent tasks and continue independent ones. Before editing, state the cause or bounded hypothesis, what would disprove it and the intended change. Use `ready` to check the baseline, prerequisites and scope for a scoped run. A ready task still requires the user's requested scope.

## Run the experiment

- **Baseline.** Reproduce with a stable fixture. Run the proposed check on the unmodified behavior where feasible. Confirm that a red result is the intended mismatch. Test an invariant that already passes. If everything passes, verify the reproducer and target before generating churn. Keep fixes out of the measured baseline unless a separate pre-design cleanup was agreed.
- **Candidate.** Start at the last kept revision, including the user's work. Make one coherent, reversible change at the verified owner and affected consumers. Check the actual diff against planned writes. Exercise the changed path, controls and adjacent consumers, then relevant integration, build and regression checks. Use an isolated environment for stateful operations.
- **Decide.** For repeated, cross-layer or high-impact work use [the local decision runner](references/runner.md) when Node is available. Otherwise apply the same rules to the evidence directly. A missing, flaky, mismatched or inconclusive required check means **pending**. Recover evidence on the same revision. Never charge a loss for pending. Reject a confirmed regression or failed required goal. Require a demonstrated improvement over the last kept version. Apply every agreed independent review gate. Never average away a failed requirement or relax checks to win.
- **Act.** Keep a winner locally. On rejection, isolate the failed candidate or restore only its verified edits and rerun affected controls. Do not claim rollback based on a recommendation or script verdict. If unsafe to restore, preserve the work and report the conflict. Use failure evidence to change the next hypothesis. Follow [recovery](references/recovery.md) for mixed changes, incomplete runs and budget limits.
- **Stop.** Stop once the agreed target and final checks pass. Default to at most four candidate rounds for open-ended climbs. Pause after two consecutive losses or exhaustion of the agreed budget. Explain what failed and what a further experiment would distinguish. Respect explicit task limits.

## Finish on the actual kept state

Check the final diff and rerun meaningful end-to-end behavior on the exact revision being delivered. Re-evaluate if it changes. Use `report` on scoped runs to compare the current files, kept claims and task evidence. Report the observed cause, what changed and stayed intact, before/after evidence, failed or skipped checks, remaining uncertainty and recovery route. Identify the last kept state and any pending changes. Never promise zero regressions.

Use private scratch space for records and sanitized evidence. Do not include secrets or real customer data. Authorization for local implementation does not imply sharing with external judges, pushing, deploying, migrating live data or changing real accounts.
