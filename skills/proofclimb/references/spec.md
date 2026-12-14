# Compare a change contract with the mission

Use this when similar words hide different rules across screens, jobs or historic data. Decide what is allowed to change before approving implementation. Keep the JSON and all observations private. The command only reads files.

Run from the distribution root to inspect the bundled library example. In an installed skill, replace the script path and supply your own contract.

```sh
node skills/proofclimb/scripts/hc.mjs spec examples/spec/contract.json
node skills/proofclimb/scripts/hc.mjs spec CONTRACT.json ROOT RUN
```

- `mapped` means the declared comparison and decision links are internally consistent. Use it to prepare a [mission](mission.md). No application has been checked.
- `review` identifies gaps. Before implementation, pending observations and an incomplete mission are expected. Fix mapping errors and unresolved decisions before relying on the affected work. Inspect `totalGaps` and `truncated` when more than 500 gaps exist.
- `matched` requires a complete live mission, matching contract digest, application checks on the current scoped inputs and no detected gaps. Read `referencedOnly` before making baseline claims. A missing path in the contract can hide an entire consumer. Use [review and evidence checks](fleet.md) and [shared data links](links.md) independently.

## Write the smallest useful comparison

Write one JSON object with `version: 1` and three arrays. Use UTF-8 up to 1 MiB, a maximum of 500 rows per list, 32 levels of nesting, distinct IDs with 1–96 ASCII letters, digits, underscores or hyphens, and explicit project-relative paths using forward slashes. Keep IDs stable across edits.

1. **baseline** records `id`, observed `value` and a `source` pointing to an actual readback or fixture. A source reference by itself is unverified. To measure it in the mission add a `probe` with `task`, `check` and `layer`. Use a discovery task before every writer touching the affected paths. Empty baselines are for new behavior.
2. **decisions** records `id`, `question`, optional prerequisite IDs in `after`, and the settled `choice` with a concrete `authority` reference. Omit the answer or reference to leave a decision open. Ask the returned `questions` first. Later decisions wait for their prerequisites. An unresolved policy belongs in the affected task's `decisions` as the exact question too. The comparison cannot pause execution itself.
3. **rules** assigns each baseline ID a disposition. Name the `actor`, concrete trigger in `when`, and one observable `subject`. Keep meanings such as `member.currentBranch` and `receipt.issuedBranch` distinct. Matching actor, trigger and subject combinations are compared after Unicode normalization, lowercasing and whitespace folding. Synonyms and conflicting business intent still need a person to review the wording.

Each rule requires `expect` and `effect`. Use a typed JSON result. Represent an unknown branch as an object such as `{"branch":null}` since a bare null cannot be checked by a mission gate.

| Effect | Required comparison |
| --- | --- |
| `retained` | The exact same typed value must remain observable. |
| `changed` | The ID already exists and its expected value changes. |
| `added` | The ID has no baseline entry. |
| `removed` | Record `reason` and `migration`. Test for absence with `expect: false` and a previously present result. |

List every relevant reader and writer in `impact`. For each change in an existing system, put one or more retained rule IDs in `controls`. Set `policy` to a decision ID or explicitly to null for an independently established rule. Only rules without a policy reference may use an optional `area` such as `historical-data`, `jobs` or `recovery`. Give each rule an owning task ID in `owner`, a verification task ID in `verify`, a unique `check` within that task, and an application `layer` of `execution`, `state` or `ui`.

## Bind it to observed results

1. Review each `mapping` entry against the intended change. In the private plan, copy its `check` object into the specified verification task's `gate.checks`. Include each optional `probes` check in its discovery gate. Use the actual decision reference on every policy check. Assign independent reviewers where needed.
2. Include the returned `pin` object as an additional check in the final verification gate. It binds the full parsed contract to the mission approval. Whitespace between tokens does not matter. Reordering object fields may change the digest. Changes to rules or the pin require the normal plan review and approval.
3. For changed behavior the owning implementation task must write an affected file. The verifier must depend directly or transitively on the owner and every affected writer. Its scope must cover the declared readers and writers. The control checks must follow the change. Map all writes and policy checks.
4. Use [mission evidence reports](fleet.md) to record actual observed values. Have each verifier re-read the contract independently and report its measured `pin.expect` as the artifact observation for `contract`. Never fill in the expected application outputs from the plan. The contract digest only identifies the reviewed document.
5. Run the live comparison again. Discovery evidence may describe an older revision by design. `probes` exposes this separately. Historical verification results, stale reports and a changed checkout prevent acceptance. A contract check cannot establish who made a decision or whether a reported measurement is truthful.

## Exercise the transfer example

A worker reads current membership. A clerk prints the loan's issued branch, and the next day's export is a separate reader. Verify that a rejected move preserves membership, that replaying a reminder for the same loan and event leaves the count at one, and that a second event changes it to two.

On a private copy, remove the authority for `future`. The worker's destination and the dependent delivery decision both need review. Only the earlier question is ready to ask. Change the expected receipt branch without changing its retained designation to reproduce a second, independent gap. The example uses invented decisions. Never reuse them as product policy.
