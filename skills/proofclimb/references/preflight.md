# Can the test program reproduce the problem before a repair?

Run `node scripts/hc.mjs preflight BEFORE.json` from the skill folder, or use `node scripts/preflight.mjs BEFORE.json`. This read-only command compares recorded outcomes from one test program. It runs no tests, loads no project code and makes no edits.

## Collect the observations

1. Write the regression test and review its expectations. Freeze its code, fixtures, expected values and runner. Keep inputs and logs in a private folder outside the source tree.
2. Run that same program in equivalent disposable environments on a known-good `clean` control and the original broken `baseline`. When possible, replay it on a separate copy containing just each individual fault. Verify the contents of each copy. Give each optional fault a unique name.
3. Record `pass` for a completed program whose expectations passed. Use `assertion` only after confirming the intended behavioral mismatch in the log. Use `error` for crashes, failed setup or timeouts and `blocked` when the check was skipped or could not be reached. A nonzero exit alone cannot distinguish these outcomes.
4. Review the report before editing production code. If the test or environment changes, repeat the observations. After a repair, use [witness](witness.md) with separate named checks, guards and the candidate. A program that stops at its first failure cannot establish which assertions would have failed independently.

## Example

A receipt has two independent symptoms. The program reports a mismatch on the broken baseline and on either fault in isolation. The repeated characters below are placeholders for digests.

```json
{
  "schema_version": "1",
  "runs": [
    {
      "variant": "clean",
      "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "result": "pass"
    },
    {
      "variant": "baseline",
      "revision": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "result": "assertion"
    },
    {
      "variant": "rounding",
      "revision": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "result": "assertion"
    },
    {
      "variant": "label",
      "revision": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      "suite": "1111111111111111111111111111111111111111111111111111111111111111",
      "environment": "2222222222222222222222222222222222222222222222222222222222222222",
      "result": "assertion"
    }
  ]
}
```

The example returns `ready`. Change the isolated `label` result to `pass` and the report flags `missed-fault`. Removing both optional fault rows allows a control-only comparison and reports `summary.isolation` as `missing`. Include every attempted replay, including blocked attempts. The file has no fault manifest, so the command cannot infer an omitted variant.

## Input limits

- Use exactly the fields shown, with schema version `"1"`. Supply a regular UTF-8 JSON file up to 1 MiB without symbolic or hard links. Duplicate keys including escaped aliases, extra fields, repeated variants and nesting beyond four containers are rejected.
- Include one `clean` and one `baseline` row in any order. Up to 64 additional fault variants are optional. Use names matching `[a-z][a-z0-9._-]{0,63}`, such as `fault-0` or `rounding`. The names `candidate`, `constructor` and `prototype` are unavailable.
- Use lowercase SHA-256 digests for the implementation snapshot (`revision`), frozen test program with inputs and runner (`suite`), and runtime manifest with relevant dependency versions and settings (`environment`). Exclude ephemeral paths and timestamps. Every revision must be distinct except that one isolated fault may match baseline if it is the only fault supplied.

## Interpreting the JSON

`ready` exits 0 when the clean program passed, the baseline and each supplied fault produced an assertion, and the digests are comparable. `summary.isolation` reports only whether isolated rows were supplied. The command cannot verify the execution, expected behavior or independence of the recordings. It cannot assess a candidate or authorize changes.

`review` exits 2. For malformed input the summary is null and a reason is supplied. Valid inputs include `source_sha256` of the input bytes. The report counts every discrepancy under `causes` and `totalIssues`, lists the first 100 in `issues` and sets `truncated` if more remain.

| Cause | Next step |
| --- | --- |
| `missing-run` | Collect the missing control. |
| `clean-assertion` | Check the expected value and the known-good control. |
| `baseline-pass`, `missed-fault` | Reproduce the behavior and strengthen the test. |
| `error`, `blocked` | Restore the setup or reach the skipped test, then repeat. |
| `suite-changed`, `environment-changed` | Repeat with identical tests, inputs and environment. |
| `revision-reused` | Check each snapshot and verify that each isolated variant contains just its intended change. |
