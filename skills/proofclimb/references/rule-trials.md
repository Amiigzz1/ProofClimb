# Run field checks with traceable evidence

Use these checks before editing a constraint, after changing it and when resuming from a different session. Start with the [declaration scan](field-rules.md) in a trusted checkout. Keep all plans, source locations and results local.

## 1. Follow the evidence

~~~sh
python -B scripts/business_rules.py /absolute/project
python -B scripts/rule_trials.py /absolute/project
~~~

Both commands inspect local source without running the application. The second emits a review plan. Each check has a zero-based source index, identity, declaring file, line, hash, rule pin, evidence, candidate assertions and concrete cases. Open the source at each referenced line. When a request has typed consumers, inspect them in the declaration scan. Confirm which branch, operation, conversion, runtime configuration and actor apply. Digests detect drift in selected files. They do not bind deployed settings or tell you which paths ran.

Interpret each evidence layer separately.

| Evidence | What to verify |
| --- | --- |
| Declaration | Read the exact key, source operation and scope. Trace imported symbols, delegated calls and constant values. |
| Test candidate | Check the test fixture and assertion. A paired request or a rejected input can fail for another reason. A single accepted enum member cannot establish the complete set. |
| Executed project test | Record the test identifier, pinned revision, command, environment and result. The scanner never marks a discovered test as executed. |
| Isolated probe | Pass generated inputs to the original validator and compare its verdicts. A mismatch calls for review of the extraction, the adapter and the intended behavior. |
| Full workflow | Exercise the actual request, service and persistence path in a disposable project. Check neighboring rows separately. |

## 2. Generate and execute a selected batch

Use a Python harness with the installed scripts directory on its import path. Supply your own test adapter. Restrict it to reviewed project classes and fields, initialize only the isolated test environment, and return one boolean per input in the original order. Never import an arbitrary class or run a command taken from a report.

~~~python
from business_rules import RuleIndex
from rule_trials import design, run

index = RuleIndex()
snapshot = index.scan(root)
selected = [i for i, row in enumerate(snapshot["rules"])
            if (row["file"], row["owner"], row["field"], row["rule"])
            == ("app/models.py", "Parcel", "label", "max_length")]
plan = design(snapshot, selected)
~~~

Review the artifact and retain its pin separately. For an example using a trusted Django model already loaded by the test harness, bind the original length validator explicitly. Add separate mappings for other attributes and constraints.

~~~python
from django.core.exceptions import ValidationError
from django.core.validators import MaxLengthValidator

def validate(inputs):
    field = Parcel._meta.get_field("label")
    limit, = [v for v in field.validators if isinstance(v, MaxLengthValidator)]
    results = []
    for item in inputs:
        if (item["file"], item["owner"], item["field"], item["rule"], item["action"]) != (
                "app/models.py", "Parcel", "label", "max_length", "both"):
            raise ValueError("Unmapped declaration")
        try:
            limit(item["value"])
        except ValidationError:
            results.append(False)
        else:
            results.append(True)
    return results

outcome = run(root, plan, separately_retained_pin, validate, index=index)
~~~

A PHP test harness can accept the ordered inputs as JSON, use the project's original Laravel request and validator factory, and return a JSON list of booleans. When missing is true, omit the field entirely. Preserve the difference between an absent key, a null value and an empty string. The adapter receives the operation and stimulus without the expected verdict. Never derive the verdict from the plan's inferred limit. Use the same pinned project and ensure that a preloaded harness reflects current code.

## 3. Know when to stop

- The runner checks the selected-source revision and plan pin before and after execution, rejects incomplete or non-boolean responses and never retries an adapter. Discard evidence if fixtures, application configuration or dependencies change.
- A matched result needs both accepted and rejected cases. Nullable checks observe null acceptance only and remain one-sided. Conflicts, unsupported rules such as uniqueness, numeric choice coercion and unbounded inputs need independent fixtures. Empty selections do not run.
- A batch is limited to 2,048 inputs and 4 MiB of serialized checks. Synthetic boundary strings stop at 4,096 characters. Split the reviewed selection when a budget is reached.
- Report mismatches, skipped cases, gaps and one-sided results explicitly. Validating a single constraint can accept an input rejected by the full field. Confirm with the original suite and [workflow checks](autoflow.md) before changing a business rule.

## Prioritize a rerun and review the remaining claims

~~~python
from business_rules import RuleIndex
from rule_trials import changed_rules, design

index = RuleIndex()
before = index.scan(root)
# After a separately approved edit, rescan all file digests.
after = index.scan(root)
delta = changed_rules(before, after)
proposal = design(after, delta["selected"])
~~~

Keep both snapshots. Review previous-only indices against the old report for removals or changed evidence. The shortlist compares complete records including consumers and test references. Changed gaps, conflicts or grouped constraints widen it to all current rules. Recheck all affected workflows if a dependency may be outside these records, an environment changed, or a source limit was reached. An empty selection gives no new execution evidence. Never carry forward a pass automatically.

Use independent expectations fixed before scanning. Compare field, owner, operation, rule, value, native type and scope. List additional declarations separately and inspect their source lines or run isolated native checks. Keep unresolved cases in the denominator for coverage reporting. Do not assign correctness to ungraded findings. Record first scan, repeated scan, verification time, CPU and paid calls separately. Store local source fingerprints with the measurements.
