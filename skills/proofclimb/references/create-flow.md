# Extract a create flow and assess the evidence

Start with the real local app package and one ordinary successful example. Keep discovery artifacts private. From the distribution, run `python -B examples/continuity/create_flow.py` and `python -B tests/create_flow.py` in a disposable Python environment with Django installed. The example configures a stand-alone application. Run it in a new process. The general decision tool needs only Node 20+.

## Django create forms

Use `scripts/django_flow.py` in an initialized Django test process. Prepare one trusted factory per workflow. Retain the native URL, view, form, template and database writes. The factory returns a fresh Django test client, local path in `url`, target model class in `model`, and `defaults` containing a normal form submission using synthetic string values. Supply the context key in `form` when it differs from `form`. Enable template tracking using Django's test setup. Keep dates and settings reproducible.

Use a single in-memory SQLite database with the actual schema, fewer than 501 seeded target records, no routers and only in-memory or dummy email. Disable external services, files, task dispatch and other side effects separately. Transaction rollback cannot undo external work. Isolate the whole process. Only use trusted code. The helper runs the factory, model, form and view with the caller's privileges.

```python
import json
from pathlib import Path
from django_flow import discover, exercise

plan = discover(fresh, revision)
# Save the plan independently and inspect the scope before executing it.
Path("private-plan.json").write_text(json.dumps(plan), encoding="utf8")
# Later, load the original and its separately retained pin.
original = json.loads(Path("private-plan.json").read_text(encoding="utf8"))
result = exercise(fresh, original, saved_pin, max_cases=48)
Path("cases.json").write_text(json.dumps(result["judgments"]), encoding="utf8")
```

Run from a private working directory. Supply a lowercase SHA-256 revision covering the fixture, settings, package, dependencies and templates. The caller must maintain this identity independently. Discovery adds its own pin for the route, form structure, schema, proposed inputs and source hints. Exercise checks the plan again. A failed control or changed plan blocks the proposed checks. An exception during a trial leaves the result unresolved.

- Read [Django model metadata](https://docs.djangoproject.com/en/5.2/ref/models/meta/) and columns separately from [rendered form fields](https://docs.djangoproject.com/en/5.2/ref/forms/fields/). A matching name is only a candidate. Direct constructor arguments using cleaned form data can supply additional source lines. Dynamic aliases, service layers, custom form fields and alternate submit targets may require manual tracing.
- Select a single matching POST form, excluding hidden, disabled and unsupported inputs. Vary one field of the ordinary fixture at a time. Look for omitted text, whitespace, replacement values, declared length boundaries up to 512, alternative simple choices, neighboring integers and a leap day. Review `untested` and `matchingForms`. A field in the markup may be conditionally hidden in the browser. The test client may submit values that a browser prevents a user from typing.
- Run controls and every chosen probe twice with separate [rollback scopes](https://docs.djangoproject.com/en/5.2/topics/db/transactions/). Read the target before rollback. An accepted create requires one new key, no removed key, a success or redirect response and no applicable bound-field error. A rejection requires a bound-field error without an added or removed target key. Check pre-existing row contents and related tables separately. Redirect destinations and background consumers require their own checks.
- Infer a column only when the ordinary input matches it and independent changes have one common matching column. Consider ambiguous or absent links unresolved. Review source hints and test counterexamples. Direct field cleaning, request acceptance and the stored value are different observations. The whitespace rule for Django's built-in stripping text field applies only to direct field cleaning. No storage contract is inferred from that rule.
- `complete` describes execution of the generated cases and resolution of competing observed links. It cannot certify untested fields or business policy. Use [browser checks](https://docs.djangoproject.com/en/5.2/topics/testing/tools/) for actual submission, client-side validity, reloads and downstream user-visible state. Keep browser and test-client evidence distinct.

## Classify a difference

Use `node scripts/hc.mjs judge cases.json` in the skill, or `judge(records)` from `scripts/judge.mjs`. The input is a list of 1–1,024 cases (up to 8 MiB). Any framework can provide the same format. Use unique case IDs and exact plain JSON values. Map comparisons to the same operation, actor, data scope, effective time and revision. Here is a fictional independent requirement.

```json
[{
  "id": "destination",
  "observations": {
    "left": "north", "right": "south", "repeatLeft": "north", "repeatRight": "south",
    "control": true, "scope": "new-reservations", "revision": "release-7", "origin": "application"
  },
  "rules": [{
    "id": "dispatch", "authority": "approved", "scope": "new-reservations",
    "revision": "release-7", "origin": "operations", "source": "Decision 12, section 2",
    "relation": "expected", "expected": "south"
  }]
}]
```

Use a real decision, specification or published contract. Verify who approved it, its scope and effective date. The tool checks declared provenance labels, not the truth of a citation. A model's own output, inferred rules and implementation examples cannot be promoted by relabeling them. The tool does not fetch sources. Preserve the original evidence, configuration and pin.

| Observation | Result |
| --- | --- |
| Both observations repeat, a control succeeds and an independent precise rule specifies the changed result | intended |
| A precise requirement holds and the two observations agree | supported |
| The repeated result conflicts with a consistent, applicable requirement | regression, a contract mismatch to reproduce and investigate |
| Missing evidence, an unstable result, a failed control, competing requirements or only a general expectation of difference | review |

Only approved or documented rules with an exact scope and revision and a separate origin can establish a requirement. Use `equal` for preservation or `expected` with the exact right-hand result. A `different` rule alone cannot choose a correct outcome. Record guesses as `learned` or `implementation`. For Django flows, pass independent rules via `rules=` to `exercise` using the exact case scope emitted during an earlier dry run. Confirm the expected result independently of that run. Use `write` for acceptance or rejection and `storage` for cleaned, literal or other representation. For exact stored values, provide a separate application observation.

The CLI returns 0 for consistent evidence, 1 for a contract mismatch and 2 for review or invalid input. Inspect each case even if a mismatch dominates the exit status. Never authorize a production change from a label alone. Preserve the case, rerun independently, check earlier behavior and seek a business decision for unresolved policy.
