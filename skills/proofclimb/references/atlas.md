# Index a large checkout and revisit changed code

Use Atlas when the quick [research scan](research.md) reaches its limits, for repeat visits or to trace imports, calls and inheritance across modules. Choose a private, persistent STORE outside ROOT. Its parent must already exist. Use Node.js 20+ from the skill directory. Keep separate stores for different checkouts.

```sh
node scripts/hc.mjs atlas build ROOT STORE
node scripts/hc.mjs atlas status ROOT STORE
node scripts/hc.mjs atlas find ROOT STORE SaveDraft
node scripts/hc.mjs atlas show ROOT STORE src/draft.ts --limit 200
node scripts/hc.mjs atlas impact ROOT STORE src/draft.ts --depth 6 --limit 100
```

For a deeper JavaScript or TypeScript pass, explicitly choose a trusted compiler installation **outside the project**.

```sh
node scripts/hc.mjs atlas build ROOT STORE --typescript /absolute/path/to/typescript/lib/typescript.js
```

The compiler itself executes with local privileges. Supply only a reviewed installation. Set `PROOFCLIMB_TYPESCRIPT` to that absolute path for repeated builds and the optional integration test. Omitting both selects lexical JS/TS analysis on the next build. Queries never need the compiler. Atlas uses the TypeScript parser on the source text without loading the project's tsconfig, plugins or modules. The optional Python analyzer uses the standard library's `ast.parse` in isolated mode with `python3` (`python` on Windows). Keep a trusted Python 3.8+ on PATH. Both parsers run locally.

## Use the result

1. Check `scanned`, `coverage`, `counts.parsers`, `skipped`, `reached` and `warnings` first. `astFiles` counts AST parses and `lexicalFiles` counts heuristic parses. `pathOnlyFiles` have a path and digest but no symbol analysis. A missing parser or invalid syntax may produce lexical leads. `incomplete` flags known traversal, parser, ambiguity or result limits. A false value cannot establish full semantic coverage.
2. `find` is a case-insensitive substring query over paths and recorded names, including imported members. Use the separate `find ROOT LITERAL` command for text search. `show` returns a file's hash, definitions, references and inbound locations. Rows use one-based lines. `scope` records the containing declaration when available. `to` points to a candidate project file, and `definition` to a matching symbol line when available. A file match alone does not prove which implementation ran.
3. `impact` returns one shortest reverse dependency path per file. Follow `via` to the starting file. Inspect tests, readers in adjacent services and runtime resolution. Combine the result with [shared data links](links.md) and [runtime observations](graph.md). Keep the original scope, chosen file hashes and actual observations with your task evidence.
4. After edits, run `status` or a query. Exit 2 with `stale: true` means the selected files or coverage changed. Results are withheld. Inspect changes and run `build` against the same STORE. Every pass checks source bytes, including same-size changes with preserved timestamps. Unchanged extracts are reused and the full graph is relinked to account for new, removed and ambiguous targets. `parsed` and `reused` count file records. A removal can also mean a file left the selected scope. Failed and truncated parses are retried. The checks are per file, so work on a stable checkout and check again before acting.
5. For a new baseline, preserve old evidence. `atlas.json` contains private paths, identifiers, line numbers, relationship hints and hashes. A successful build replaces this checkpoint atomically. A checksum detects accidental damage. Keep a backup if needed. With a stale `atlas.lock`, verify the writer has exited before retiring it. Build a fresh store if the checkpoint is damaged.

## Coverage and budgets

AST analysis covers common Python imports, aliases, class bases, function and method calls, and TypeScript API declarations, local imports, class heritage and calls. PHP class names and fallback JS/TS/Python imports are lexical leads. Name resolution can miss generated clients, namespace aliases, overloaded symbols, package rules, dynamic dispatch, local shadowing, alternate roots and dependency injection. Review `counts.dynamic`, `filtered`, `ambiguous` and `unresolved`. File and symbol targets count linked references, including local calls. A successful query does not verify execution, data ownership or permissions.

The scan skips hidden, dependency, sensitive, generated and unsupported paths using the research filters. It skips links, hard links, invalid UTF-8, binary and unreadable content. Skipped directories count once. No directory count ceiling applies separately from the entry budget. A large file can exhaust the total byte budget. Narrow ROOT or use a higher budget, then repeat the scan. Existing stores retain their last traversal limits until overridden.

| Build option | Default | Maximum |
| --- | ---: | ---: |
| `--max-files` | 100,000 | 250,000 |
| `--max-entries` | 300,000 | 1,000,000 |
| `--max-depth` | 64 | 256 |
| `--max-file-bytes` | 4 MiB | 16 MiB |
| `--max-bytes` | 512 MiB | 8 GiB |
| `--max-records` | 300,000 | 1,000,000 |

Use positive integer values in bytes for byte limits. A file contributes at most 10,000 symbol and reference records. The serialized store must fit 128 MiB. Queries default to 100 results, with a maximum of 10,000 per list. Impact depth defaults to 6 and allows up to 64. Check `truncated` before treating a short list as exhaustive.

## Reproduce the scale check

From a source checkout of ProofClimb, run `node examples/atlas/scale.mjs`. This creates and removes a disposable tree of 4,202 files, checks all 54,600 import references, detects a single edit, checks the number of fresh parses and measures reverse impact. It prints a JSON report. Use `--files 10000` to change the scale. Supported counts range from 3 to 100,000. Larger fixtures reduce per-file padding and import density to stay within the default budgets. Allow for local disk and memory use. The results describe synthetic static inputs.
