# Field rules and related writes

Start in the installed skill directory. Use a trusted local checkout with synthetic examples. Keep source paths, reports, generated values and browser evidence private.

## Follow a delegated workflow

Trace the concrete request, static action, injected service and model declarations separately. The PHP reader follows a bounded set of typed calls, read-only property bindings, static maps and literal ranges. Inspect exceptions to uniqueness and the actual route binding. Python can link sibling option modules, simple split helpers and subclass consumers. Method references and name matches are candidate links. Unsupported paths, overrides, runtime configuration or omitted values may change the result.

For literal Pest requests and Python response assertions inspect the recorded request, status, input and expected outcome. Use [native verification and regression checks](rule-verification.md) to separate declaration evidence from execution and carry confirmed misses into a repeatable local evaluation.

## Find constraints before changing a workflow

~~~sh
python -B scripts/business_rules.py /absolute/project
~~~

This command uses the Python standard library. It reads Python and PHP as text and emits JSON. It never imports the project. Each rule has an owner, field, operation, validation layer and declaration location. Evidence and typed request consumers include file digests. Inspect the exact action, conditional branches, conversion scope and effective settings before accepting a rule. The default decision is review.

- Django models and forms support selected field kwargs, numeric and length validators, imported constants, choice sets and nested enums. Required on an editable model field refers to validation with blank disabled. Nullability, database enforcement and serializer behavior are separate questions.
- PHP supports a subset of literal Laravel request rules, parent helpers, trait calls, ordered merges, literal nested keys, explicit removals, enum case names, simple id exclusions and selected SimpleValidator constructors. A conversion in a request helper suggests a unit of measurement. Check that the conversion applies to this operation and actor. Validate any uniqueness exception against the actual current record. Simple branches keep shared rules or infer create and update from an id check. Review all such scopes, especially zero identifiers, localized fields and nested array keys.
- An inherited field in a single abstract Django chain points to the subclass and includes the parent declaration in evidence. Explicit shadowing stops inheritance. Complex hierarchies, runtime overrides, rebinding, decorators and monkey patches need separate inspection. Arithmetic on bounded literal integers, static dictionary lookups, constants and selected equal branches can resolve. Recheck configuration against deployed values.
- Check `group_constraints` separately. A unique pair allows repeated individual values. Conditional uniqueness stays a review item. In PHP, `scoped_unique` indicates a filtered declaration and needs an actor-specific test. For request builders and inherited forms verify the actual receiver and branch. Recognized configuration keys supply candidate choices, never proof of the live configuration.
- For Django `choices`, the public `value` array remains text for compatibility. Where present, `choice_types` is parallel to it. Restore entries tagged `int` before comparing with native validators. Blank choices may appear. A required field marked `has_default` might permit omission. A field marked `allows_null` still needs a separate blank validation check.
- Django unittest readbacks, duplicate submissions, simple parameter loops and selected Laravel responses can supply candidates. Confirm the model, route, submitted values and exact assertion. An HTTP failure alone cannot identify which check rejected the input.
- Proposals in challenges refer to zero-based rule indices. Try both sides of each boundary and keep other inputs valid. A non-violation concerns only that constraint. A conflict suppresses the corresponding proposals. Inspect unknown validators, formulae and dynamic overrides manually. The proposed cases never submit a form.
- The resolver follows selected import aliases, re-exports, zero-argument functions, Django enum members, exact decimal limits and simple class methods that compute the longest stored key. It skips recognized enum nonmembers. Unresolved, cyclic and unsupported paths need review.
- PHP request keys can refer to scalar class and interface constants. Check the scope of a route merge or dynamic dispatch in the originating method. The helper follows a bounded set of literal method tables. Typed consumers show a possible use of a request class. No execution path is guaranteed.
- PHP and Python test candidates locate potential corroboration in nearby assertions. Check setup, method, actor, concrete expected result and whether the test actually ran. Class names and imports can be ambiguous. A consumer or reported constraint can be unreachable in the deployed configuration. Use [workflow checks](autoflow.md) to observe a real transition.

Use [generated rule checks](rule-trials.md) to turn a reviewed selection into a pinned plan and run it against a separate field validator.

For repeated scans in one Python process, add the installed scripts directory to the trusted import path and use the same index.

~~~python
from business_rules import RuleIndex, challenges
index = RuleIndex()
first = index.scan(project)
second = index.scan(project)
cases = list(challenges(second))
~~~

All selected files are read and hashed again. A changed or missing dependency triggers recomputation of links. The parser cache retains up to 512 files and four million source characters, approximately. Small unchanged reports may be reused. Discard the index at the end of the investigation. The scanner caps individual files at 256 KiB, total reads at 16 MiB, directory entries at 40,000 and accepted files at 2,048. Inspect scanned, reached, conflicts and gaps. Skipped files, excluded directories, unhandled expressions and the 8,000-rule cap prevent a completeness claim. Contact field metadata can include flags and bounds. Live database projections still exclude private fields.

## Observe a disposable native database

Use an isolated server owned by the test harness, bound to a loopback address. Never point it at a forwarded, shared or production service. The caller provides a trusted DB-API adapter, application bootstrap and Playwright. Use dedicated autocommit connections. The adapter must expose the actual host and port. The control connection needs permission to create and drop temporary trial databases. Prefer a read-only connection for observation.

~~~python
from contextlib import closing
from sql_trials import Observer, provision
from autoflow import design, run

def trial(engine, port, connect, initialize, serve, show_plan):
    with provision(engine=engine, host="127.0.0.1", port=port,
                   connect=connect, initialize=initialize, serve=serve) as (name, app):
        with closing(connect(name)) as db:
            observer = Observer(db, engine, ["orders", "lines", "allocations"],
                                watch={"lines": "insert:1", "allocations": "unchanged"})
            form = app.create_form()
            plan = design(form, observer, table="orders", action="create", fields=["title"])
            if plan["decision"] != "ready":
                return plan
            reviewed_pin = show_plan(plan)
            return run(form, observer, plan, reviewed_pin, reload=app.open_saved_order)
~~~

Use engine "mysql" or "postgresql". Implement connect(None) for the control database and connect(name) for the generated database on the same server. The helper verifies the connection, creates a random fresh database and calls initialize(name) to run the application's own migrations and seed a small synthetic fixture. The optional serve(name) context manager should start the application against that database, wait for readiness and stop every worker and client on exit. The example expects application-specific navigation callbacks. Review the plan and retain its pin separately before submitting. Compare a second run with a fresh database. On failure, inspect cleanup before retrying. The helper drops only its own database on exit. External services, mail, files, queues and server installation are outside this lifecycle.

## Interpret the checks

Select up to 32 tables with at most 500 rows each. The target needs a single primary key. A watch-only table without one can use distinct projected rows for observation, unchanged checks or inserts. Restrict each projection to 128 supported columns and 4 MiB of small scalar values. Check catalog gaps for omitted fields. An unchanged projection says nothing about excluded columns. Avoid concurrent writers and wait for background work independently.

Automatic links follow declared foreign keys from parents to descendants. Add a reviewed missing reference with links=[{"from": "lines", "field": "order_id", "to": "orders"}]. Reference fields are unavailable as generated inputs. Compare before and after graphs to see related inserts, removals and updates. Updates count association in either snapshot. Check exact new ownership independently if reassignment matters.

The default observe policy reports counts without grading the table. Use unchanged or insert:N, update:N and delete:N for positive exact counts. These policies reject unexpected change types and unrelated rows. They cannot establish column values or causal ordering. An empty or incomplete trail still needs review. A matching target or matching row count alone cannot confirm downstream behavior.

AutoFlow distinguishes a missing UI read from a named control with an unexpected value. Decimal scale can normalize for numeric columns, with the raw comparison reported separately. A matched round trip demonstrates consistency for that sample. An unexpected value seen in both storage and the UI may be intentional. Confirm it using independent evidence before labeling it a defect.
