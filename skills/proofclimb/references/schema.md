# Review SQL and Laravel schema declarations

Use `node scripts/hc.mjs schema ROOT FILE...` from the skill folder. Supply literal project-relative migration paths in their intended application order. The reader opens only the listed source files. It never runs PHP, applies SQL, reads database rows or contacts a database.

```sh
node scripts/hc.mjs schema ROOT database/schema.sql database/migrations/2026_01_12_add_editor.php
```

The result is a **source** map. Each entry in `tables` describes a declaration such as a table creation or a later alteration. Keep multiple entries for the same table in order. They are observations at different source locations. Use the one-based `file` and `line` fields to inspect each definition. `revision` fingerprints the file list, order and content.

- Follow `relations` from the referencing table to the referenced table, including ordered column pairs and any declared delete/update actions. Check `externalTargets` against migrations outside this input. An implicit SQL target column is null until the parent key has been verified. `inferred` marks a convention that needs confirmation.
- For PHP, inspect literal `Schema::create` and `Schema::table` callbacks inside `up()`. Rollback methods are excluded. For standalone migration snippets, use only the forward operations. The parser recognizes common Blueprint columns, timestamps, nullable flags, indexes, explicit foreign keys, `foreignId(...)->constrained()` and common cascade modifiers. A conventional target such as `category_id` → `categories` is a guess. Verify irregular plurals, custom keys and application configuration.
- For SQL, review common CREATE TABLE statements with inline and table-level constraints, composite foreign keys, simple indexes and separate CREATE INDEX declarations. Check database-specific type behavior and nullability separately. A null `nullable` flag indicates that the declaration alone is insufficient.
- Exit 0 and `mapped` mean supported declarations were found without recognized gaps. Exit 2 and `pending` indicate invalid input, unsupported operations or unresolved declarations. Preserve any partial results. Review `unresolved` for raw queries, dynamic identifiers, conditionals, drop/rename operations and unsupported constraints. This bounded parser can miss aliases, generated names, helper functions and dialect-specific syntax.

The input limit is 256 UTF-8 files ending in .php or .sql, each up to 1 MiB and 16 MiB combined, with fewer than 200,000 tokens and 80 nesting levels per file. Use simple, non-sensitive identifiers. Keep names, paths and digests private. The output omits comments, SQL text, defaults and data literals.

Before editing a relationship, check the effective schema, migration history and actual writes in an authorized local fixture. Trace disconnected readers using [links](links.md). Exercise transaction boundaries, cascades, historical reads and deferred work using [behavior checks](behavior.md) or project-native tests. A source reference cannot prove that the migration ran or that a live database enforces it.
