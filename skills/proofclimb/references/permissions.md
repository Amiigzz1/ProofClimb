# Roles and permissions

Start from the product rule. Use synthetic identities, test records and the project's own test interfaces. Keep real memberships, deployments and live data untouched unless explicitly part of the authorized task.

## Derive the policy

Use [the relationship review](coverage.md) before treating any role or scope as a single rule. Separate account type, lifecycle status, active membership, inherited configuration, recorded ownership and attribution. Compare list, detail, operation, assignment, background effects, messages, report and export wherever present. Inspect selection, aggregation, grouping and display labels separately. Two observers can count the same record. Compare identifiers as well as totals.

Exercise a transfer with distinct previous and current principals, an old record, a later record and a relevant setting changed independently. Test direct reassignment and automatic redistribution as separate events. For suspension, removal or role changes, follow affected dependents, unchanged history, pending work and restoration. Distinguish an event's recorded actor from entitlement to a related outcome. Never infer the intended rule from the existing discrepancy.

Find the definition used by the application. Read the existing permission specification, role or capability definitions, scope relationships, and the tests that demonstrate current behavior. Trace one allowed action and one refusal through the actual implementation. Check which layer owns the decision and how each consumer learns it. A role label, menu or disabled button provides evidence about presentation only.

Build a small before/after matrix covering the meaningful differences. A useful row contains **actor and memberships × action × resource scope and state → current → requested → decision owner → test**. Identify what must remain unchanged. Separate policy changes from fixes where the code already contradicts a settled rule.

For an inventory, reconcile role definitions, configured assignments and the active policy in the same environment. Identify which values are defaults and which can be overridden. Record visibility, the operation's decision and its resulting state as separate claims using [the evidence layers](trace.md). Keep conditional results explicit. When the effective configuration is unavailable, show its condition and label the current outcome unknown. Use synthetic scenarios in the report.

If the user asks to “change roles” without specifying the policy, return the observed matrix and ask only for the unresolved cells. Examples include who publishes, whether a role is scoped to one site, what happens to existing assignments or how overlapping roles combine. Preserve the current rule elsewhere. Do not invent role hierarchies, silently broaden access, or substitute an example policy.

## Implement the narrowest coherent change

- Change the existing decision owner. Depending on the application this can be a service, policy module, framework, database rule or platform configuration. Use the existing capability interface where practical. Keep all enforcement paths consistent with the decision and keep the UI in sync.
- Trace affected routes, background work, lists and detail views, bulk operations, exports, role management, and cached permission projections **where they exist**. Choose representative paths from the actual call graph. Avoid a second independent policy in presentation code.
- For existing assignments or schema changes, define old-to-new mappings, unmapped values, transition behavior, continuity of administration, rollback and verification counts. Rehearse against a disposable copy. Preserve the old mapping until interoperability and restoration are proven.
- Treat an undefined grant as unresolved. Apply the documented fallback. Do not add permissive defaults or convert an explicit denial into a silent success.

## Prove the change

Use ordinary unit, service and integration fixtures. Include the rendered flow when it changed. Check both the observable result and persisted state after a refusal, including any unintended write or queued work. Account separately for intended audit events. Verify that allowed work still succeeds. Where relevant, exercise different sites, ownership, overlapping or removed memberships, disabled roles, state transitions and refresh after a role update.

For example, if the new policy reserves publishing for editors while authors retain draft editing, require both “author has no publish control” and “service declines author publish and preserves the draft” as goals. Guard editor publishing, author editing, read-only access and site boundaries. A control-only change fails. These are synthetic examples, never defaults for a real product.

Report the matrix delta and evidence per changed layer. Unverified enforcement, migration or scope is a gap. No design score or majority vote can approve it.
