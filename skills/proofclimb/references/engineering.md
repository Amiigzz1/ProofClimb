# Match evidence to the change

The project's own conventions and commands take precedence. Use the smallest evidence set that would catch a plausible wrong fix. In a monorepo, identify the owning package, shared dependencies and actual consumers. Read the build graph and local guidance before choosing workspaces to run.

| Change | Find the owner | Evidence that can reject a tempting fix |
| --- | --- | --- |
| Web, mobile, desktop | User event, state or view model, operation, persistent state, re-render | Real interaction through the changed flow, reload, cancellation, empty/error state and relevant accessibility behavior. A mocked component alone can miss the actual operation. |
| Shared API, SDK, CLI | Contract, producer, serializer, generated artifacts and consumers | Run an existing client and the changed path. Check old inputs, promised errors, absent vs null fields, exit status and output format. Regenerate from the owned source using project tooling when needed. |
| Storage, schema, configuration | Authoritative schema, readers, writers, rollout order | Test empty and populated disposable stores, old/new combinations, counts, constraints and restoration. For config, check precedence and an unchanged environment. |
| Queue, job, integration | Trigger, persisted state, external effects, retry policy | Use a local fake or sandbox. Exercise duplicate delivery, cancellation or restart and failure before/after a write. Check effect counts and final state. |
| Refactor or upgrade | Public boundary, callers, transitive dependencies, build targets | Characterize old behavior on representative inputs. Compare old and new outputs and side effects with the same fixtures. Pair parity with a testable structural goal, such as one owner for a rule or removal of a deprecated dependency. |
| Performance or resource use | Representative workload, timing boundary, bottleneck | Pin input sizes, environment, warmup and measurement units. Check correctness before speed. Measure repeated comparable runs. Report spread and adverse changes in other important resources. |

## When evidence is weak

- No existing test suite — build a narrow reproduction using normal public behavior. A small native harness or before/after fixture often suffices. Where automation is infeasible, document repeatable steps, exact expected and actual outcomes and the limits of a manual check.
- Unable to run the full stack — test the actual affected layer in isolation where feasible. Name what is still unproven. Distinguish an unavailable environment from a product failure. Do not mark a blocked integration as passing.
- Flaky result — repeat the unchanged fixture, isolate the source of variation and preserve contradictory runs. Pin the dataset, time or scheduler where relevant. Never retry until a favorable sample appears.
- Existing failure — reproduce it on the original state. Track unrelated failures separately and verify they did not change. If a required baseline guard is red, resolve the dependency or stop that decision. Do not delete tests or weaken assertions.
- Unexpected coupling — shrink or split the change where behavior stays valid. If the proposed fix requires a new product decision, report evidence and ask for just that decision while advancing independent work.

## Changes with persistent effects

Separate reversible code from persistent state. Prefer an additive transition, compatibility window, verified backfill and later retirement of old data where applicable. Rehearse both forward operation and recovery in isolation. A code revert alone does not undo writes or external effects. If an irreversible step is outside the grant of authority, leave it unapplied and document the boundary.
