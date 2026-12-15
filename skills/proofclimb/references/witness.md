# Can the regression checks detect each fault?

From the skill folder, run `node scripts/hc.mjs witness MATRIX.json` or `node scripts/witness.mjs MATRIX.json`. This offline command reads one file and writes one JSON report to stdout. It never runs tests, loads adapters, modifies a project or finishes a mission.

Use it when a repair has a known-good control and independently reproducible faults. A test that stops at its first failure can miss a second defect. A failing test command can also mean a broken setup. Collect the outcome of each named assertion separately.

## Collect the matrix

1. Before the repair, name one observable check per independent fault. Add nearby behaviors that must stay stable as guards. Each check ID represents one concrete expectation. Run checks independently so that one failure cannot hide another.
2. Freeze the tests, inputs, expected values and runtime. Use equivalent clean copies with isolated state. Collect results on the original broken baseline, a verified clean control, a separate copy of the control with each fault introduced alone, and the final candidate. Verify the differences between copies. Keep the original logs and hashes in a private folder outside the project.
3. Use `assertion` only when **that named expectation** ran and reported the wrong value. Use `pass` when the expectation was actually checked and matched. Record a setup failure, timeout, crash or unrelated exception as `error`. Use `blocked` for a skipped, unreachable or unavailable check. A process exit code alone is insufficient.
4. Run the command and review the discrepancies. Repeat the whole matrix after changing an assertion, fixture or runtime. Keep attempts separate. If the faults genuinely interact, use separate controlled experiments and record the interaction explicitly. Without a clean control or isolated reproductions, report the gap and retain the available evidence.

## Example

A synthetic receipt shows two defects. The amount rounds incorrectly and the unit label is wrong. The quantity must stay unchanged. Repeated characters below stand in for SHA-256 digests.

```json
{
  "schema_version": "1",
  "faults": [{"id": "rounding", "check": "amount"}, {"id": "label", "check": "unit"}],
  "guards": ["quantity"],
  "runs": [
    {
      "variant": "baseline",
      "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "results": {"amount": "assertion", "unit": "assertion", "quantity": "pass"}
    },
    {
      "variant": "clean",
      "revision": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "results": {"amount": "pass", "unit": "pass", "quantity": "pass"}
    },
    {
      "variant": "rounding",
      "revision": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "results": {"amount": "assertion", "unit": "pass", "quantity": "pass"}
    },
    {
      "variant": "label",
      "revision": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "results": {"amount": "pass", "unit": "assertion", "quantity": "pass"}
    },
    {
      "variant": "candidate",
      "revision": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "results": {"amount": "pass", "unit": "pass", "quantity": "pass"}
    }
  ]
}
```

The example returns two witnessed faults and one passing guard. Change `unit` to `pass` on the isolated `label` run. The candidate still passes both checks, but only one fault is witnessed. The `missed-fault` issue identifies the missing evidence.

## Input and limits

- Supply a regular UTF-8 JSON file up to 1 MiB without symbolic or hard links. Include exactly the fields shown. Duplicate JSON keys, including escaped aliases, are invalid. The nesting limit is four containers.
- Declare 1–64 faults and at most 128 checks including guards. Use `guards: []` when none apply. Use distinct fault IDs and distinct check IDs across all faults and guards. Names match `[a-z][a-z0-9._-]{0,63}`. Avoid `constructor` and `prototype`. The fault IDs `baseline`, `clean` and `candidate` are reserved.
- Supply one run per variant, up to 67 total, in any order. Each isolated run uses its fault ID as the variant. Each run must give the exact same set of named results. Omitted runs or checks require review. Repeated or undeclared variants are invalid.
- Use lowercase SHA-256 digests of the scoped implementation snapshot (`revision`), frozen checks with fixtures and runner (`suite`), and a stable runtime manifest including tool versions, dependencies and relevant non-sensitive settings (`environment`). Use the same hashing procedure throughout. Exclude ephemeral paths and timestamps. Each revision must be distinct except for a candidate that restores the clean version exactly, or a single fault replaying the baseline.

## Interpret the report

A check discriminates its fault when it raises its named assertion on baseline and on **only** its own isolated fault, and passes on the clean control and every other isolated fault. The report counts this once in `summary.discriminated`. It counts the fault once in `summary.witnessed` if that check also passes on the candidate. A guard must pass everywhere. A noncomparable or unobserved candidate outcome gives `candidatePassed: null`.

| Cause | What to inspect |
| --- | --- |
| `error`, `blocked` | Restore the setup or reach the skipped expectation. |
| `missing-run`, `missing-check`, `unexpected-check` | Check the manifest and collection logs. |
| `suite-changed`, `environment-changed`, `revision-reused` | Verify the digests, isolate the correct changes and repeat. |
| `baseline-pass`, `missed-fault` | Reproduce the symptom and check that the assertion covers it. |
| `clean-assertion`, `cross-assertion` | Investigate the control, shared causes and assertion specificity. |
| `candidate-assertion`, `guard-assertion` | Review the remaining defect or changed invariant. |

`pass` exits 0 only when every comparison and guard succeeds. Any discrepancy returns `review` and exits 2. A row with a manifest, digest or identity mismatch contributes no passing evidence. Counts for unaffected checks are diagnostic. `causes` and `totalIssues` count all discrepancies, while `issues` shows up to 100 with a `truncated` flag. Malformed input returns a reason and a null summary.

The report includes `source_sha256` of the supplied bytes. It checks consistency of supplied observations. Verify the actual runs, matching fingerprints, completeness, independence and correctness against private records. This comparison cannot establish cause from mislabeled results or certify untested behavior.
