# From a source lead to a browser check

## Shortlist first

Run from the skill directory. Put captures, metrics and all real application inputs outside the target and the public skill.

~~~sh
node scripts/hc.mjs focus ROOT
node scripts/hc.mjs focus score REPORT.json ORACLE.json
~~~

The first command reads authored files once, combining [operation and policy evidence](operations.md). It prefers actual writes and consequences over route declarations, UI wrappers, code examples and setup assertions. A transfer can hide behind a save or a branch. Some wrappers perform real work. Reopen operations and policies for deferred entries, gaps, conflicts or disputed results. Match the revision and source id. No candidate supplies an authoritative requirement.

For evaluation, fix the file scope, label every eligible line without viewing predictions and keep answers outside the scanned tree. Record the source revision independently and verify it matches the report. A revision pin cannot certify the completeness of human labels. Include negative files and an untouched confirmation set. Score the old and new tool on identical inputs. A minimal oracle looks like this.

~~~json
{
  "revision": "0000000000000000000000000000000000000000000000000000000000000000",
  "exhaustive": true,
  "files": ["stock.js", "helper.js"],
  "rows": [{"file":"stock.js","line":7,"task":"operations","kind":"transfer"}]
}
~~~

Use tasks operations or policies. Supported kinds are update, delete, transfer and restore. For structured history supply the one-based record number in line. The unit is a unique task, file, line and kind. A wrong kind adds one extra and one miss. Undefined ratios return null. The result includes at most 100 examples per error category. Review out-of-scope counts and extraction limits. Avoid optimizer feedback on your held-out measurement.

## Prepare disposable data

The Python helpers work with Python 3.10+ and the standard library. A browser harness additionally needs the synchronous Playwright API, an available browser and the application's own fixture setup. Add the skill scripts directory to the harness import path. Use synthetic inputs and a disposable development configuration, bound to loopback with outbound traffic disabled. Never copy a production database or enable real delivery.

~~~python
from fixture_plan import schema_plan, materialize, form_plan

plan = schema_plan(test_connection, ["stores", "bins"], seed=3)
parent = materialize(plan, "stores", {})
child = materialize(plan, "bins", {"stores": inserted_store_id})
form = form_plan(page.locator("form#edit"), plan, table="bins")
~~~

The planner reads SQLite schema metadata only. It proposes required values, single-key relations, insertion order and visible controls with matching columns. Review gaps, references, defaults, unknown types, unique constraints, triggers and application validation. Handle cycles and private fields with native factories. Pass an existing parent key from the harness for each required reference. No insert or form submission is automatic. The generated value is a test input. Derive the expected effect separately.

If migrations dominate time, create a pristine test-only fixture once. Close all writers and checkpoint the database before copying. Pin application, migration, schema and fixture revisions. Restore a new disposable copy per independent run and check its integrity and initial state. Invalidate on drift. Report cold setup, restoration, seeding, operation and verification times separately.

## Observe the job lifecycle

Use QueueTrace from queue_trace.py once per case. Connect to real test signals or a recording backend. A queue insertion alone cannot establish downstream completion. Only supply a correlation from a verified job mapping or an isolated worker dedicated to this case.

~~~python
from queue_trace import QueueTrace
trace = QueueTrace("rename", expected=1, delivery=True)
# Call from the appropriate native observer for each observed stage.
def record(job_id, stage, attempt, correlation, parent=None):
    trace.note(str(job_id), stage, attempt=attempt, correlation=correlation, parent=parent)
~~~

Each job starts queued, started, then succeeded or failed. Record retry with the failed attempt number and increment on its next start. Preserve the logical job id across attempts. Record delivered only on independent acknowledgement. Set expected to the required job count where known. An unspecified count cannot detect an entirely absent second job. QueueTrace preserves ordering, duplicates, parents, wait and execution intervals at the observer. Monitor the real downstream reader too. An in-process signal cannot prove that a remote consumer updated.

## Compare an actual browser and storage

~~~python
from journey import observe
report = observe(
    page, case="rename", action=submit_and_wait, stored=read_independent_db,
    visible=read_visible_values, expected={"title": "Sample record"},
    checks=unaffected_controls, reload=navigate_to_read_view,
    trace=trace, timeout_ms=5000,
)
~~~

- Open the actual form first. Supply zero-argument callbacks. The action submits once and waits for the application's response. There is no automatic resubmission. A timeout or exception requires a new isolated fixture. The settle deadline bounds polling between callbacks. Set individual browser, database and worker deadlines too.
- The database reader runs before the action, while settling and after a fresh GET. Return None for absence or an exact scalar dictionary. The visible reader must independently read displayed values after navigation. Normalize only agreed presentation differences. The checks callback returns a nonempty dictionary of named booleans. Use controls for unrelated data and downstream consumer state. Exact digests are recorded instead of raw values. Digests and control names still belong in private evidence.
- Default to one successful write response and a changed projection. Use response_match only to scope a documented submission. Identify any unrelated periodic requests narrowly with background_match, review the recorded count and retain failures. The reload callback must perform a fresh main-frame GET at the same local origin. Omit it to visit the current URL. The observer does not isolate the network for you.
- Omit trace for unobserved queues. Report that coverage as unknown. For an explicitly expected no-op use require_change=False with separate controls. Test stale UI, wrong expected outcomes and a delayed worker independently. Preserve the reason for each review.

Save ordered JSON arrays from two fresh processes. Run the pair checker on identical case sequences.

~~~sh
python scripts/journey_pair.py FIRST.json REPEAT.json
~~~

A matched pair requires consistent projection digests, response, controls and valid recorded job transitions. Different run-local job identifiers and timing are allowed. The checker cannot prove independent execution, see omitted events or infer business policy. Keep raw worker evidence and compare notification destinations and effects independently. Exit 2 means review. A deliberate negative control is useful only if its specific expected mismatch is observed.

For cost comparisons measure elapsed time on identical machines, report output bytes and separate model, tool and infrastructure charges. Missing billing data stays unknown. A shorter report does not imply a specific dollar saving.
