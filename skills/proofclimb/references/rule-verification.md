# Review native declarations and keep regression cases

Run the [field scan](field-rules.md) and [isolated probes](rule-trials.md) first. Use the scripts folder on your Python path. Keep reports outside the project. The scanner reads source without loading the project. Native verification belongs in a trusted disposable test harness. Only bind reviewed, already loaded models or validators. Never derive an import, PHP include, shell command, or database connection from scan output.

## Identify and verify additional rules

The input `graded` is the list of declarations already checked on this snapshot. Use full rows with file, owner, operation, layer, field, rule, value, any choice types and uniqueness scope. Preserve type and scope when matching. Track uncovered and negative reference items separately.

~~~python
from business_rules import RuleIndex
from rule_verify import additional, django_reader, review

index = RuleIndex()
report = index.scan(root)
extra = additional(report, graded)
read_models = django_reader({("orders/models.py", "Shipment"): Shipment})
result = review(root, report, read_models, selected=extra, index=index)
~~~

One call receives distinct fields rather than a query per constraint. It receives no expected rule values. The Django reader inspects model field metadata, validator bounds, choices and selected uniqueness constraints. Inspect overrides separately. A model default may supply a required value. Empty strings, missing keys and explicit null have different meanings. Metadata alone cannot establish the result of a submission.

For Laravel, register validators from the real request in an isolated application test, with the intended actor, record, method and synthetic payload. Pass the field descriptors from the Python callback to your own trusted harness as JSON. Load the companion helper from the installed scripts folder.

~~~php
require_once $scripts . '/rule_laravel.php';
$bindings = [
    'app/Http/Requests/StoreParcelRequest.php' => [
        'StoreParcelRequest' => ['create' => $testedValidator],
    ],
];
$answers = \ProofClimb\observeFields($items, $bindings);
echo json_encode((object) $answers, JSON_THROW_ON_ERROR);
~~~

The helper reads expanded native declarations using Laravel's parser. It does not call the application, run a validator or return raw request data. Supply separate observations when the request context changes. A nullable field may still be required in a particular branch. Exercise that branch with the field missing, null and populated before drawing conclusions about optional input. For filtered or current-record uniqueness, try an unchanged row, another row with the same key, and an unrelated scope in a disposable database. Check writes and rollback separately. The generic reader withholds verdicts on unresolved scopes.

Custom readers take a list of dictionaries with `id`, `file`, `owner`, `layer`, `field` and `action`. Return a dictionary keyed by those opaque IDs. Each entry maps supported rule names to independently observed native values. Omit unknowns. The comparison marks each selection supported, different or unverified. Discovery gaps, ambiguous declarations and mismatches require human review. Record the harness revision and environment separately.

## Connect a test result

A scenario on a candidate records the test, request, status and assertion lines together with the input shape and expected outcome. Confirm the route, owner, subject, branch and assertion in the original file. Pest `input-member` and `action-member` links require an explicit choice in the payload and a success assertion. For local payload helpers, only explicit overrides in a final parameter spread are considered. `output-member` records a successful response assertion. A readback can be caused by a default. These examples cannot establish the full choice set. A successful current-record update cannot establish uniqueness alone.

Pass execution receipts from a trusted runner as `receipts=` to `review`. Each receipt needs the scan revision, test file and its SHA-256, candidate line, test start line, case identifier, owner, action, rule, fields covered, kind and status. Use keys `revision`, `file`, `sha256`, `line`, `test`, `case`, `owner`, `action`, `rule`, `fields`, `kind`, `status`. Mark an original test in its project as `project`, or a body run with substitute bindings as `replay`. Choose `passed`, `failed` or `skipped` from the actual runner. A missing receipt means no execution evidence. Retain external runner logs and proof of line coverage. Receipts match supplied evidence and cannot authenticate its origin. Refuse ambiguous links. Receipt matching is independent of the field selection.

## Learn from misses

Use a fixed source snapshot, independent answers and plausible negative controls. Include the declaration fields described above, a Boolean `present` and optional `linked` and `test` anchors, each with file and line. Do not copy predictions as expectations.

~~~python
from rule_regressions import freeze, replay

bundle = freeze(previous_report, reviewed_examples)
# Store bundle and retain the returned pin independently before iterating.
result = replay(candidate_report, bundle, trusted_pin)
~~~

A replay distinguishes fixed, retained, regressed and unresolved checks. A missing expected dependency or assertion is still unresolved. Use a fresh reviewed bundle after source drift. Reproduce failures with small independent fixtures and run them on every change. Keep a separate unseen project for evaluation. Never train on its results and reuse it as an independent measure.
