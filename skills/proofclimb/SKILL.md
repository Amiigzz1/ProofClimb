---
name: proofclimb
description: Infer workflows and test rules from code and data, trace behavior, test upgrades, or verify merged changes and resume approved work. Use for regression-sensitive changes including Laravel, PHP, Node.js, React, ERP and CRM. افهم المشروع واختبر التعديل. Skip routine copy edits.
license: MIT
metadata:
  author: ProofClimb contributors
  tags: [engineering, code-analysis, regression-testing, planning]
---

# ProofClimb

## Purpose

Explain behavior or deliver a change with reproducible evidence. Match the user's language. Preserve their existing work. A request to inspect, compare, design or plan grants no permission to edit that project. For a review, keep evidence outside it and return the observed behavior, unknowns and decisive next checks. Never start implementation from a progress question.

## First choose the path

- **Focused fix** — use the experiment below. A single verified change can finish it.
- **Architecture, data or shared rules** — read [relationship coverage](references/coverage.md) and the [extended workflow](references/playbook.md). Trace one record from creation through transitions and later events. Compare current ownership, ownership at creation and historical attribution across every affected reader, including jobs, exports and disconnected readers. Check the effects in both directions. Use [permissions](references/permissions.md) for roles or membership and [engineering](references/engineering.md) for interfaces, performance and state.
- **Plan, ongoing work or multiple tasks** — read [durable missions](references/mission.md) and the [extended workflow](references/playbook.md). Run `mission resume ROOT` first when resuming. Verify checkout, scope, evidence and approval. Show dependencies, checks and recovery. If approval was requested, wait for it. Once authorized, perform the ready task, save evidence and continue eligible work in the active session. Use [recovery](references/recovery.md) for drift or interrupted work. A report only reads state.
- **New project** — agree on a thin end-to-end outcome, inputs, exclusions, checks and recovery. Start from acceptance tests. In an empty checkout use `newProject: true` with exact planned additions. No invented baseline.
- **Trace rules and indirect writes** — use [field rules and related rows](references/field-rules.md) for Django or PHP declarations, test candidates and boundary cases. Run `python -B scripts/business_rules.py ROOT` before edits. Follow definitions and callers to their actual file and line. For [generated rule checks](references/rule-trials.md) compare against an independent validator. Check inherited overrides, defaults, compound keys and scope. Review changed, removed and ungraded claims. Report declaration, candidate assertion, executed test and whole-workflow evidence separately. Use disposable MySQL or PostgreSQL databases and check the related rows as well as the target.
- **Discover and run a local create or edit** — start with [automatic workflow checks](references/autoflow.md) and `autoflow ROOT`. Review source candidates, isolate a copy of the test database and check a rendered form against independent expectations. Keep unmatched fields, action-specific evidence and manual setup visible.
- **Laravel or React writes, MySQL, PostgreSQL or concurrent users** — use [stack checks](references/stack.md). Compare focus with optional parser evidence, review related fixtures, generate a Playwright plan from local controls and check overlapping submissions against fresh durable state. Record disagreements and cost separately.
- **Browser, queues, noisy source hits or fixture generation** — follow [journey checks](references/journey.md). Start with `focus ROOT`, verify omitted leads and generate reviewed fixture proposals. Submit once in a local test app. Compare a fresh browser read with independent storage, expected results and actual downstream effects. Repeat on a clean fixture.
- **End-to-end behavior or uncertain intent** — [extract create flows and judge evidence](references/create-flow.md). Trace the rendered input through handling and storage. Distinguish verified policy, implementation behavior and unresolved decisions. Check a real browser separately.
- **No trusted reference or known failure count** — [test related operations and budget the search](references/adaptive.md). Separate learned hypotheses from accepted requirements. Recheck discrepancies under the real settings and report untested inputs and stopping reasons.
- **Evaluation** — use the [comparison protocol](references/compare.md) and [extended workflow](references/playbook.md). Freeze unseen checks and budgets, test the runner on a working reference, include a no-guidance control, disclose what actually ran and report ties per case. Keep estimated cost separate from billing.

## Before an edit spans layers or interacting conditions

- For updates, deletes, transfers, restorations and merges follow [business operations](references/operations.md). Use `operations ROOT` and `policies ROOT` for full evidence behind the shortlist. Compare indirect changes, controls and event order with `effects` on two fresh isolated captures. Treat inferred rules as hypotheses. Report omitted tables, services and fields.
- For Laravel, PHP and JS/TS use [bridge](references/bridge.md) to locate callers, HTTP verbs, paths and fields. Trace an actual request through the route, controller, service, persistence and response to the consumer. Verify uncertain paths manually. A matching path alone cannot prove a contract.
- For multiple inputs use [contrast](references/contrast.md). List independently variable inputs and admissible values. Pick examples that separate competing rules, then keep one input fixed while varying another. Include the reverse direction and swap values that were equal in the example. Try a boundary in both modes, including an unaffected control. Before fixing one branch check the same rule in its sibling branches. If no tool is available, make a small table by hand.
- Obtain expected results from an independent contract. Run the cases against the original before coding, then on the exact candidate. Track untested interactions separately. An example without an expected result remains open.

## Preserve behavior across changes

For existing state, interacting rules or combined edits, apply the relevant checks below. Use [continuity](references/continuity.md) to generate histories and check independent observations, or run equivalent native tests. In a constrained context carry these obligations into the implementation itself.

Before writing cycles by hand, [infer test cases](references/infer.md) from the affected branches, data relationships and, when available, a trusted synthetic reference. Verify each proposed guard, owner and time boundary. For long prerequisites or past failures, [search reachable workflows and reuse verified examples](references/journeys.md). Keep previous paths and compare independent outcomes. For overlapping owners, repeated cycles or deadlines, [mine traces and check temporal obligations](references/temporal.md). Run old plans alongside supplemental studies and keep unresolved obligations open. For shared resources, decision thresholds or competing operations, [solve small input constraints and replay actor orders](references/scenarios.md). Check real execution independently. For ordering, attribution or missing absolute expectations, [trace object histories and verify paired outcomes](references/relations.md). Run both sides separately and flag missing evidence. For finite rules or limited time, [check a model and prioritize tests by coverage and cost](references/guided.md). Keep confirmed failures and report omitted checks. For logs, interrupted work or duplicate records, [extend the plan, check stateful properties and reconcile outputs](references/workflow-checks.md). For historical order, competing priorities or effects that surface later, [audit checkpoints and generate ordering contrasts](references/chronology.md). Keep diagnostic timing separate from release evidence. A learned example describes observed behavior and may itself contain a defect.

1. **Read yesterday's data.** Trace each changed writer through storage to every reader. Use an actual old writer or a saved fixture from it. Exercise fresh creation, direct resume from that snapshot and rebuilding from the original log separately. Preserve wire formats, prior keys and comparison rules. Handle missing legacy fields without overwriting explicit false, empty or zero values. Check the old reader on new output if rollback is required. If a faulty writer may have persisted bad data, use [historical recovery](references/restore.md) on disposable copies. Compare direct reads and independently controlled replay. Test the proposed migration twice, subsequent restarts and exact rollback. Never repair from an unverified history.
2. **Keep the exceptions.** Carry the entire discovery checklist into the edit, including unselected probes. Split it into requested changes, working behavior, exclusions and unresolved choices. A broad request does not cancel a narrow exception. Trace fast paths, fallbacks and batch paths. Preserve each unaffected reader's ordering, shape, identity and side effects. Fix the smallest deciding branch.
3. **Follow time.** Compare the output and persisted effects at each transition, including a restart and a later reversal or correction. Separate current state, time of the event and time of reporting. Test histories that converge on the same final state but require different intermediate observations. Move the save point to both sides of a handoff. Compare the same record with no handoff, reading both people's views and historical totals at opening and after a later action.
4. **Try to falsify the repair.** Derive a plausible wrong fix and the smallest input that distinguishes it. Replay an identical operation, then change one payload field under the same key. Check rejected actions leave no partial changes. Omit, repeat or swap neighboring events and vary a boundary. Use the contract to judge each variation. For cumulative rewards, due dates and reversals, [repeat a complete cycle](references/continuity.md#exercise-a-complete-business-cycle) across resets, partial completion and transfers. Extend the frozen plan and inspect missing cases. For stateful changes use [continuity exploration](references/continuity.md#explore-within-a-budget) with a fixed seed and retain existing paths for release checks. Inspect omissions, then reproduce each exposed alternative with the trusted helper or native tests. Keep the shortest confirmed sequence and the original. State when minimization stopped early. Count an untested or surviving alternative explicitly.
5. **Recheck the merge.** On the exact combined revision, rerun the original controls, all affected checks and at least one interaction spanning edits. Have a separate reviewer reproduce them from frozen inputs without seeing the author's results. Compare observations by step. A stale run, missing reviewer or disagreement leaves independent verification open. Report any narrower checks that succeeded. Never promote branch-only results to merged evidence.

## Run a focused experiment

1. **Bound the change.** Check the working tree, existing edits, local instructions, dependency versions and native test command. Trace one concrete input from its public entry point through the deciding branch and back to the output. Read the smallest relevant owners first. Request more source only to resolve a named uncertainty. A file match is a lead. Distinguish observed execution, source evidence, inference and unknowns.
2. **Separate the promises.** For each reported symptom name a failing example, a nearby working control and an alternative explanation. Make the examples distinguish plausible causes. Deliberately break accidental agreements between values, order, representation and identity. Try ties, missing values and boundaries where relevant. A clean reference can share a defect. Check against the stated contract too. Freeze intended changes, invariants, exclusions and rollback. Resolve consequential business choices with the owner before editing dependent behavior. Continue unrelated work.
3. **Prove each failure.** Use the public application interface and small synthetic fixtures. Start with an ordinary successful round trip. Check how the actual client consumes returned values and how fixtures cross file or process boundaries. Give each symptom its own named check. Run every check even when the first one fails. Keep setup errors distinct from assertion failures. Check the baseline and a known-good control with the same interpreter, plugins and settings. When a control is available, run [preflight](references/preflight.md) before changing production code. A failed control invalidates that test as repair evidence. Fix the fixture or driver, preserve the assertions and repeat the checks. Never change a public contract to accommodate a faulty test. Where possible isolate one defect at a time and confirm only its expected check fails. Use [witness](references/witness.md) to evaluate these observations. Keep unobserved cases pending.
4. **Make one reversible repair.** State the cause and what would disprove it. Fix it at the verified owner. For every additional change, identify the example that needs it. If an existing rule looks questionable but no failing case depends on it, preserve it and report the uncertainty. Avoid moving unrelated logic, incidental cleanup and speculative changes. Add focused regression coverage.
5. **Try the smaller patch.** Review the actual diff. On a disposable copy omit a questionable change and rerun the affected checks. If outcomes stay equivalent, prefer the smaller supported patch. Never discard user edits or relax a check. Exercise adjacent readers and native tests on the exact final state. A passing example alone cannot establish full coverage.
6. **Decide and report.** Reject a confirmed regression or missed requirement. Missing, conflicting or flaky evidence stays pending. Isolate or revert only your own rejected edits when safe, then verify recovery. Use the [decision runner](references/runner.md) for repeated or high-impact changes and [independent checks](references/fleet.md) when warranted. Report the revision, before and after, preserved behavior, failed or skipped checks, evidence, limits and recovery. Never promise zero regressions.

## Prerequisites and tools

Use Node.js 20+ for the CLI. Python syntax trees and disposable SQLite models need Python 3.9+ with SQLite. A trusted TypeScript compiler outside the checkout enables structural JS/TS analysis. Use native tools when a helper is unavailable. Scripts inherit host permissions. Review executable inputs. Keep private evidence and optional persistent records outside the checkout. Local approval never implies sharing with external judges, pushing, deploying or changing live data.

From the skill folder use `node scripts/hc.mjs help`. Replace ROOT, STORE and example paths with the actual checkout, a private store and project-relative files. The first command writes an index. The next two read evidence.

```sh
node scripts/hc.mjs atlas build ROOT STORE
node scripts/hc.mjs lens ROOT STORE src/transfer.py --bytes 32768
node scripts/hc.mjs links ROOT src/transfer.py branch_id
```

## Available Scripts

Use each command after `node scripts/hc.mjs`. See the [extended workflow](references/playbook.md) for choosing tools, task execution, verification and troubleshooting.

| Goal | Command and guide |
| --- | --- |
| Trace a web contract or generate cases | [bridge ROOT](references/bridge.md), [contrast generate DOMAIN.json](references/contrast.md) |
| Test old snapshots and merged behavior | [continuity plan POLICY.json and continuity check](references/continuity.md) |
| Derive workflow probes | [infer ROOT POLICY.json](references/infer.md) |
| Rehearse a historical repair | [restore pin ARCHIVE.json and restore check](references/restore.md) |
| Inspect callers or shared fields | [atlas](references/atlas.md), [lens](references/lens.md), [links](references/links.md) |
| Define a contract and test it | [spec CONTRACT.json](references/spec.md), [preflight BEFORE.json](references/preflight.md), [witness MATRIX.json](references/witness.md) |
| Follow dependencies and review prior decisions | [dispatch ROOT RUN](references/dispatch.md), [recall ROOT STORE CONTEXT QUERY](references/recall.md) |
| Extract Django create cases or assess a behavioral difference | [Django workflow and judge FILE.json](references/create-flow.md) |
| Learn candidate relations from separate observation groups | [observations FILE.json](references/adaptive.md) |
| Compare paired measurements | [compare METRICS.json](references/compare.md) |
