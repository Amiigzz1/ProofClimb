# Trace data shared by independent features

A report, job and editor can read the same record without importing one another. Use `links` alongside [import tracing and literal search](research.md). Start with a schema, model or actual writer. From the repository root, try the included publishing example.

```sh
node skills/proofclimb/scripts/links.mjs examples/permissions site.mjs owner
```

Here `evaluate.mjs` constructs state that `site.mjs` reads and changes. Check the source to distinguish fixture setup from an application write.

## Investigate every relevant lead

1. Run `links.mjs ROOT FILE [FIELD ...]` with a project-relative focus file. Supply extra bare field identifiers for project conventions, flags or fields stored elsewhere. The helper recognizes common relationship and lifecycle names such as `owner_id`, `createdBy`, `assigned_to`, `archived_at`, `status` and `isActive`. It groups common camelCase and snake_case spellings.
2. Inspect `fields` and the actual references in `matches`. A qualifier can be a variable, table or query alias. Treat `tickets.lead_id` and `people.lead_id` as separate until the schema and writers establish the relationship. Record which value is current, which is captured on a record and which operations update each. The counts include repeated appearances, tests and documentation.
3. Review `consumers`, including potential writers and schema files. Compare with `impact`. Follow each material new name through its readers and writers. Search for dispatch, configuration, scheduled work, aggregations and clients that use a different vocabulary. Resolve apparent duplicates or record the remaining ambiguity. Repeat from newly identified owners until the consequential paths have an explanation or an explicit gap.
4. Inspect `tests` for missing combinations. Exercise a case where current and historical values diverge and compare each affected surface before and after the change. A static match alone cannot establish a runtime effect. Keep unresolved differences visible in the plan.

## Read the limits

`kind` is an estimate of `read`, `write`, `schema`, `test` or `doc`. Object keys, type declarations and SQL expressions can look like writes. Comments, generic names and aliases can create unrelated hits.

The helper recognizes common single-line SQL strings beginning with `SELECT … FROM`, `UPDATE … SET` or `INSERT INTO`, plus fragments in calls such as `raw`, `selectRaw` and `whereRaw`. It masks common quoted values, labels, comments and parameters. This can hide quoted column names. Inspect multiline statements, composed queries, dynamic keys and indirect mappings with literal search and native project tools.

The command uses the [same bounded local scan](research.md) as `find`. It emits names, locations and hashes. Keep these private. Supply only non-sensitive identifiers. Output is limited to 32 fields, 16 qualifiers per field summary, 240 consumers, 240 test files and 240 sampled matches. Samples retain one line per file, field, qualifier and kind, up to 64 per file. Check `incomplete`, `warnings`, `skipped` and `limitations` before relying on a result. Exit 0 indicates a report was produced. Invalid inputs exit 2.
