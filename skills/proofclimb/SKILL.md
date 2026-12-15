---
name: proofclimb
description: Use when tracing code across PHP, Laravel or JS, generating contrasting tests, testing business rules or resuming approved changes. افهم المشروع واختبر التعديل. Skip routine copy edits.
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
- **Evaluation** — use the [comparison protocol](references/compare.md) and [extended workflow](references/playbook.md). Freeze unseen checks and budgets, test the runner on a working reference, include a no-guidance control, disclose what actually ran and report ties per case. Keep estimated cost separate from billing.

## Before an edit spans layers or interacting conditions

- For Laravel, PHP and JS/TS use [bridge](references/bridge.md) to locate callers, HTTP verbs, paths and fields. Trace an actual request through the route, controller, service, persistence and response to the consumer. Verify uncertain paths manually. A matching path alone cannot prove a contract.
- For multiple inputs use [contrast](references/contrast.md). List independently variable inputs and admissible values. Pick examples that separate competing rules, then keep one input fixed while varying another. Include the reverse direction and swap values that were equal in the example. Try a boundary in both modes, including an unaffected control. Before fixing one branch check the same rule in its sibling branches. If no tool is available, make a small table by hand.
- Obtain expected results from an independent contract. Run the cases against the original before coding, then on the exact candidate. Track untested interactions separately. An example without an expected result remains open.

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
| Inspect callers or shared fields | [atlas](references/atlas.md), [lens](references/lens.md), [links](references/links.md) |
| Define a contract and test it | [spec CONTRACT.json](references/spec.md), [preflight BEFORE.json](references/preflight.md), [witness MATRIX.json](references/witness.md) |
| Follow dependencies and review prior decisions | [dispatch ROOT RUN](references/dispatch.md), [recall ROOT STORE CONTEXT QUERY](references/recall.md) |
| Compare paired measurements | [compare METRICS.json](references/compare.md) |
