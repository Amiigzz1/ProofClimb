# Contributing to ProofClimb

The most useful contribution is a small case that changes the answer to a real engineering question. A reader that runs from a scheduler, a historical field with the same name as a live one or a case where two actions occur in a surprising order are all good starting points.

## Bring a reproducible case

1. Use a new, synthetic fixture with invented names and values. Keep production data, credentials, work logs and private screenshots out of issues and pull requests.
2. Identify a command that another person can run offline with Node.js 20 or newer. Note your operating system and Node version. The SQLite observer also needs Python 3 with SQLite.
3. Describe the expected result, the actual result and one nearby case that should stay unchanged. Tell us which observation would disprove your explanation.

## Change the smallest relevant part

Add a failing regression test before fixing the behavior. Tests use the built-in Node test runner. Exercise the relevant example and both languages if you edit the dashboard. Keep runtime dependencies optional. Never run an adapter or reproduction from someone else without reviewing the code first.

```sh
node --test
node demo.mjs
node demo.mjs --ar
node skills/proofclimb/scripts/hc.mjs benchmark
```

List the checks you ran, their results and any skipped environments. Mention changed CLI flags or saved formats. A benchmark change should explain the fixture, expected outcome and comparability with earlier runs. Update both README files for changes to the first-run experience.

If you want a small first contribution, add a synthetic counterexample to [the scenario lab](skills/proofclimb/references/lab.md). Show the initial failing path, the reduced path and the control. No live project or external service is needed.
