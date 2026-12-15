# Discover and check a local form workflow

Use this path when the app has test data and the question is whether a create or edit survives a fresh read. Keep the source, databases, generated plans, screenshots and evidence outside the skill distribution. Use synthetic data and an isolated instance. Review any application startup code before running it.

## 1. Discover without launching the project

~~~sh
node scripts/hc.mjs autoflow /absolute/project
~~~

This reads source with the existing bounded scanner. Inspect stack, flows, skipped, reached and gaps. A resource groups candidate layers by name and operation. Each edge includes a file hash and line. Conventional Laravel group routes, Blade form targets, JS or TS client calls, some React RPC clients and SQL declarations provide leads. Inspect the owning files before trusting a path. Name matches can combine unrelated endpoints. Dynamic registrations, unsupported groups, custom verbs, SQL dialects and generated clients can leave gaps. The scan never starts a package script or follows a URL.

## 2. Prepare a repeatable trial

Use Python with the trusted skill scripts directory on the import path. First review the application's dependencies, supported test settings, migrations, native fixtures and external jobs. Set up a synthetic test identity through the application's own test facilities. Disable external integrations. Keep the source checkout separate from mutable storage.

~~~python
from contextlib import closing
import sqlite3
from trial_space import fresh, ready

with fresh(seed_db, private_parent) as path:
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        with local_test_server(path) as page:
            ready(health_url)
            # Inspect or exercise the local app here.
~~~

The caller supplies a closed, trusted SQLite seed, an existing private parent, a local server context manager and a read-only HTTP health URL with an explicit port. The seed can include committed WAL changes. Each run gets an independent copy removed on exit. Confirm the application and observer use that copy. Close all server workers, browser contexts and DB connections before leaving. The helper cannot roll back files, emails, queues or other services. Startup, migrations, identity and application-specific navigation remain caller responsibilities.

Use synchronous Python Playwright in an isolated context with service workers blocked and network access restricted to the test application. These checks require loopback. They cannot contain external requests by themselves.

## 3. Select a conservative route chain

For a conventional server-rendered form, review the source report and select a resource. The following example assumes the app is already running and the page is on its local origin.

~~~python
from workflow_chain import plan_chain, run_chain

chain = plan_chain(report, "books")
# Review the exact two writes and retain the original pin separately.
outcome = run_chain(page, db, chain, retained_pin, root=source_root)
~~~

A ready chain needs exactly one GET and one POST per operation, form evidence, matching prefixes and conventional resource paths. Capped, ambiguous and unsupported routes stay in review. Revalidation checks route and form source hashes and the rendered submission target. A chain opens the create page, submits once, compares the added key against the baseline and reopens its edit form. Only a matching create with a single new positive integer key advances to one update. The other rows in the observed table must stay unchanged. Rerun discovery if configuration, other source or dependencies change. The pin detects drift, it does not authorize writes.

## 4. Inspect one rendered form or component

For a single-page application or custom routes, navigate using the application's own UI and wait for readiness. Scope to one form or editor. Pass a fresh SQLite observer with no open transaction or follow [field rules and related writes](field-rules.md) for a MySQL or PostgreSQL observer. A plan never submits on its own.

~~~python
from autoflow import design, run

proposal = design(scope, db, root=source_root, action="create", seed=17)
# Inspect proposal["decision"], blockers, omitted, inferred, rules and steps.
# After approval, provide the separately saved original pin.
case = run(scope, db, proposal, retained_pin, root=source_root)
~~~

For updates provide key with the actual synthetic target ID. Use another seed. Unknown action, duplicate targets, tied tables, conflicting evidence, ambiguous controls and required fields that cannot be resolved need review. Explicit table, fields, aliases, selectors and submit options narrow the plan. A single textarea may suggest a unique content, text or body column. Inspect inferred mappings carefully. The generated values exercise text, numbers and dates. Selects, attachments, foreign keys and custom widgets may need a trusted adapter. Compare detected and omitted counts with the rendered form, including inputs excluded by the browser inventory. Keep plans private.

A disabled submit control may be activated by filling the form. The executor rechecks it before a single click. For asynchronous APIs, supply response_wait as a predicate for the precise submission response. Use background_match only for independently verified read-only RPCs. Keep unexplained writes visible. Use reload for a fresh GET and visible for an exact application-specific column projection when needed. The default reader checks named controls or a unique generated text marker on the fresh page. A marker alone cannot establish row identity. Compare an independent row-specific view when possible.

The observer checks supported columns on neighboring rows in the selected table. Add independent controls for other columns on the target, excluded fields, other tables and downstream services. It does not monitor transient writes. Limit the fixture to 500 rows and 128 supported columns in the target, with at most 256 tables for automatic selection. For other database engines use the [explicit stack adapters](stack.md).

## 5. Separate evidence from assumptions

Use expectations.infer with source root, table, fields and action. It looks for explicit English or Arabic field requirements and narrow patterns linking test inputs to persistence assertions. An example requirement is “books.title must be trimmed before saving.” Operation-specific statements can start with “On create,” or “On update,”. A Go store creation assertion describes a returned value. It cannot settle an update or prove persistence by itself.

Review the exact source lines, applicability and test status. A supported rule can propose identity, trimming, lowercase or uppercase. Missing evidence stays unknown. A conflict blocks automation. File scans are bounded and never execute discovered code. The in-process cache reuses extracted facts by content digest and operation. It does not exempt files from freshness checks.

A matched round-trip records agreement between proposed values, a fresh UI and the database projection. A linked-evidence result also records an applicable source for every checked field. Neither establishes policy for other paths. Unknown-intent DATE fields accept an exact midnight representation and record both the normalization and whether the raw values matched. No such conversion is applied to datetime columns or arbitrary times.

Repeat on a second clean instance and compare cases with [journey checks](journey.md). Include a deliberately broken fixture in a separate disposable setup. On a timeout, drift, ambiguity or exception, save partial evidence and inspect state before repeating anything. Report preparation, discovery, execution, manual inputs and gaps separately.
