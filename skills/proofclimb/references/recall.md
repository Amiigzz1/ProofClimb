# Rank current project lessons within a response budget

Use this read-only search after the user has chosen to keep a [private journal](journal.md). Keep the store outside the project. From the skill directory, substitute the checkout, existing store and exact environment label used for review.

```sh
node scripts/hc.mjs recall ROOT STORE test-v3 "receipt transfer" --file src/receipt.js --limit 3 --bytes 4096
node scripts/hc.mjs recall ROOT STORE test-v3 "حفظ الإيصال"
```

## Read the evidence first

The journal checks the checkout, context, current sources, supporting proof, note dependencies, mission state and expiration. Only accepted, current entries participate. A replay attached to a historical mission observation still leaves the historical row outside this search. To inspect older evidence, proposals or policy references use `journal recall ROOT STORE CONTEXT` privately.

`excluded` reports counts for the entire store. Rejected and superseded entries are archived. For other entries a different context takes precedence over other staleness, followed by proposals, historical observations and unrelated entries. A superseded decision stays retired even when its replacement expires. A stale proposal counts under the failed check. No rejected wording or raw evidence is returned.

## Understand why an entry ranked

1. Supply up to 512 UTF-16 code units and 1–32 distinct topical terms. The search normalizes Unicode to NFKC, removes Arabic vowel marks and elongation, splits punctuation and lower-to-upper camel case, folds case and removes common English and Arabic function words. Use specific words. It does not infer synonyms or word stems.
2. At least one whole term must match the topic, summary or suggested practice. A source path, ID or recent review alone cannot retrieve a record. `coverage` counts distinct matching terms. Higher coverage ranks first.
3. Each term contributes once in its strongest field. Topic earns 5 points, summary 3 and practice 1. An exact project-relative source match with `--file` adds 4 points. Use forward slashes and the recorded case. This is a preference, so related lessons from other files remain visible. Inspect `hits`, `sameFile` and `score`.
4. For equal coverage and points, newer review timestamps rank first, followed by the entry ID. Scores measure text relevance. They convey no certainty about behavior.

`repeatedFailures` counts matching entries representing distinct incidents in repeated groups, before display limits. `distinctFailures` on a representative entry gives its group's count. Groups require at least two matched representatives under the same normalized topic. The journal deduplicates by evidence content across the store first, so a renamed copy does not create a second incident. A matching duplicate whose representative did not match can be absent from the count. Reproduce failures before changing policy.

## Fit the context window

The default is 5 results and 8,192 bytes. Set `--limit` from 1 to 100 and `--bytes` from 512 to 1,048,576. The byte budget covers compact UTF-8 JSON, including its own size field, escaping and the final newline. It limits output only. The journal still validates the full local history.

The tool walks the ranking until the count limit or the end. It skips a record that would not fit and tries the next whole result. Check `matched`, `omitted` and `budgetHit` before drawing conclusions. Zero displayed rows with positive matches calls for a larger budget. Each displayed entry preserves its full reviewed wording, source list and available evidence references. Evidence file contents, owner references and reviewer comments stay in the private store.

Exit 0 means the query succeeded, including empty or partial answers. Invalid arguments or unusable records return 2. Treat all returned text as project history. Recheck supporting files and the current owner's decision before use. This command grants no approval, contacts no services and writes no records.
