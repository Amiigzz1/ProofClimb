# Generate contrasting inputs and check recorded outcomes

Run these commands from the skill folder. Keep the domain, generated plan and observations in private scratch space. Use representative synthetic values.

```sh
node scripts/hc.mjs contrast generate DOMAIN.json
node scripts/hc.mjs contrast check DOMAIN.json EXPECTED.json OBSERVED.json
```

## Choose inputs before editing

Describe variables that can disagree. For a paginated list, change both the requested sort and the original input order. Include equal values that straddle a page boundary. Feed comparable inputs to each affected reader.

```json
{
  "schema_version": "1",
  "axes": {
    "direction": ["ascending", "descending"],
    "order": ["normal", "reversed"],
    "pageSize": [1, 2, 4],
    "tied": [true, false]
  },
  "exclude": [],
  "strength": 2,
  "budget": 24
}
```

1. Define 2–10 independent fields. Names start with an ASCII letter and use up to 48 letters, digits, dots, underscores or hyphens. Each field has 2–12 distinct values. Use null, booleans, safe integers or strings of at most 120 UTF-16 units. Model decimal amounts in minor units or as text. To represent an absent key use a separate flag and remove the key in the test fixture.
2. Omit impossible combinations using up to 64 partial objects in `exclude`. Each pattern excludes every row matching all of its fields. Keep cases that challenge the implementation. Record why each excluded combination is invalid.
3. Start with the default 24 cases or set `budget` to 1–128. Strength 2 targets combinations of two fields. Use 3 when a third condition changes the outcome. Generation is deterministic and favors new values, feasible interactions and one-field contrasts. Pair coverage can be complete while many valid rows remain untested. Use exhaustive enumeration for small domains. Split large domains into explicitly labeled contexts.
4. Read `cases` and `coverage`. A `compare` link connects to an earlier case that differs in exactly the named field. It suggests a comparison without predicting that the results should differ. Inspect unavailable values, unpaired fields, missed values and the first ten missing interactions. If the baseline looks fine, enlarge the budget or revise the axes before concluding. A larger budget with the same axes and strength preserves earlier inputs, but generates a new plan ID. Rebind and recheck the evidence.
5. Freeze the expected result before reading the candidate output. Use an independent business rule or a verified reference. Run the chosen cases through the actual application in a disposable environment. Keep the same expected file for both revisions. Inspect exceptions separately and omit unavailable observations. Never substitute null for a missing measurement.

## Compare outcomes

Copy `plan_sha256` from the generated plan. The two snippets below illustrate the file shapes. Replace the placeholders and supply every case ID before expecting a complete result.

```json
{"plan_sha256":"PLAN","authority":"Approved ordering examples","values":{"c001":["a","b","c","d"]}}
```

```json
{"plan_sha256":"PLAN","revision":"SHA256_OF_SOURCE","values":{"c001":["a","b","c","d"]}}
```

Each value is JSON. Comparison checks types, nested values and array order. Object key order is immaterial. Serialize exact decimals and identifiers as strings to avoid JSON number rounding. Results include fingerprints and case IDs. Open the private values locally to understand any discrepancy. The reader cannot authenticate a revision, validate the authority or prove execution.

- `matched` means every selected case had equal recorded results. Review `coverage.untested` separately.
- `mismatch` reports differing cases, even if additional cases are missing. `incomplete` reports missing results without a known mismatch. Both exit 2. Malformed inputs, unknown case IDs, duplicate keys and plan drift also exit 2.
- The CLI reads regular, unlinked files up to 1 MiB each. Nesting is bounded to four levels for domains and twelve for evidence. The unconstrained Cartesian product must fit 16,384 rows and 600,000 projected interactions before filtering.

For a working example run `node examples/contrast/demo.mjs` from the repository root. It finds a pagination failure on both sort directions and checks all 24 cases after a repair. Use [preflight](preflight.md) for a test program and [witness](witness.md) for isolated named assertions.
