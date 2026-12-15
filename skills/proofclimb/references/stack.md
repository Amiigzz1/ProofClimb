# From PHP and TypeScript calls to observable writes

Use a disposable local instance with synthetic records, external integrations disabled and separate state for each run. Keep application code, dependency directories, browser output, labels and database evidence out of the skill repository.

## 1. Select a source pass

From the repository root, the default focus command needs only Node. For a second opinion on PHP, JS, TS and JSX or TSX, use trusted, separately installed parsers. The following optional setup uses an empty tools directory outside the application.

~~~sh
npm install --prefix "$HOME/.codex/proofclimb-tools/syntax-v1" --ignore-scripts --no-audit --no-fund --save-exact typescript@5.9.3 php-parser@3.2.5
node skills/proofclimb/scripts/hc.mjs focus /absolute/project
node skills/proofclimb/scripts/hc.mjs focus /absolute/project --ast
~~~

Alternatively pass --parsers ABS_NODE_MODULES. Only point it at modules you trust to run. Keep the generated lockfile for repeat installs. Parser code runs with normal user permissions. Missing dependencies fail the requested pass. A syntax failure retains lexical candidates with an ast-fallback gap. Check ast.parsed, fallback, excluded, reached, gaps and skipped before interpreting results.

The parser uses call positions, method scopes, local field assignments, mutation hooks, payload markers and surrounding action names. An alias, a scoped save or an apparent transfer is a lead. Check dispatch, actual model type, service boundaries, database changes and asynchronous consumers. Reopen the wider operations report for calls excluded by the shortlist. Dynamic properties, conditional execution, macro or framework magic and cross-file aliases can be missed.

For a repeated review in one Node process, import prepareFocus from the skill's scripts/focus.mjs and call it with the project and absolute parser directory. It returns a refresh function. Each refresh reads file contents, reruns policy collection and reuses parsed operation rows only for matching path and content hashes. Its per-session cache resets at 2,048 files or 8 MiB of serialized rows. Restart after parser changes. A fresh CLI invocation has no warm cache.

## 2. Plan related rows for MySQL or PostgreSQL

Put the trusted skill scripts directory on the Python import path. Supply a DB-API connection with positional rows and %s binding to a disposable database. Examples use caller-provided objects.

~~~python
from sql_plan import inspect_schema, build_row, read_row

plan = inspect_schema(db, "postgresql", ["shelves", "books"], seed=17)
if plan["gaps"]:
    raise ValueError("Review unresolved fixture constraints")
proposal = build_row(plan, "books", {"shelves": shelf_id}, overrides={"title": "Atlas"})
stored = read_row(db, plan, "books", book_id, fields=["title", "shelf_id"])
~~~

Use mysql for a MySQL connection. Check schema identity, table order, required columns, generated fields and references. The inspector reads metadata. The reader projects only the requested fields and checks the returned single integer or text key. For composite or other keys, use a reviewed application adapter. Use the application's test factory for writes and let the real database enforce uniqueness, checks and triggers. The caller owns sessions, transaction visibility, timeouts and cleanup. Use a fresh read after commit. Field filtering cannot identify every confidential field. Keep projections synthetic.

## 3. Check competing submissions

~~~python
from overlap import race

def worker(account):
    def prepare(submit):
        with open_local_editor(account) as editor:
            editor.wait_for_form()
            result = submit(editor.save_once)
            return editor.check_response(result)
    return prepare

result = race({"a": worker("first"), "b": worker("second")},
              verify=read_joint_invariants, timeout_s=45)
~~~

Give each worker a distinct browser context and connection created on its own thread. Prepare all data before the barrier. Enclose only the measured operation, including its response, in submit. Return a real boolean. For an expected conflict, verify the exact status and winner. Have verify return a nonempty map of named booleans after the workers close. Compare versions, counts, sums, independent readers and unchanged controls. Positive overlap measures callback intervals. It does not establish a database lock order. Include an intentionally broken control in a disposable copy.

No overlap, incomplete workers, failed checks or an elapsed deadline require review. The deadline bounds waiting for workers. It cannot cancel a running callback. Set separate connection, browser and verification timeouts. If unjoined is true, isolate the instance until every worker stops. Never blindly resubmit.

## 4. Generate a Playwright plan from the rendered UI

~~~python
from browser_plan import discover, generate, perform

form = page.locator("form").first
controls = discover(form)
plan = generate(form, ["Title", "Active"], submit="Save")
# Inspect the plan before passing this callback to the journey observer.
def action():
    return perform(form, plan, {"Title": "Atlas", "Active": True})
~~~

Use synchronous Playwright and a fresh, loopback-only context. Block outside requests and service workers in the harness before loading the app. Origin checks cannot prevent a request that has already left the page. Scope to one stable form or dialog. Wait for the specific request and populated input rather than an arbitrary sleep. Omit fields to propose all named eligible fields. Submission is explicit. Choose one button or press="Enter" on the final field. Supply overrides mapping reviewed names to unique selectors only for ambiguous controls. Avoid position-only selectors. Unlabelled controls or visually identical replacements may be indistinguishable. Plans omit supplied values but may contain labels and selectors. Review them locally.

The executor revalidates targets before editing and before each step. A partial action can already have side effects. On drift inspect the page and database before retrying on a fresh fixture. Handle custom dropdowns, navigation and asynchronous application readiness in the harness.

## 5. Verify, repeat and measure

Use [journey observation](journey.md) to wrap the action once. Bind the intended response, reload in a fresh view and compare independent storage with explicit expected values. Include unchanged siblings, unrelated accounts and a failing expectation. Replay on a clean instance and compare the two results with journey_pair.py. Keep the confidence of source classification separate from runtime evidence.

Pin file hashes and independently label operation kind, file and line before measuring. Report precision, recall, sample size and false cases alongside elapsed time. Keep tuning and unseen samples separate. Measure parser startup, repeated scans and cached refreshes independently. Track model charges only when provider usage is available.

Run node --test with PROOF_PARSERS set to the absolute tools node_modules directory for parser coverage. Run the Python suites individually from the repository root.

~~~sh
python -B tests/sql_plan.py
python -B tests/overlap.py
python -B tests/browser_plan.py
~~~

The browser suite needs Python Playwright and Chromium. Set PROOF_BROWSER_CHANNEL to chrome to use an existing Chrome installation. A skipped browser suite supplies no browser evidence.
