# Locate a decision and its consumers

Start with an observable name from the request, such as a field, rule, action or message. Use a narrow project root and a stable working tree. Run these examples from the ProofClimb repository with Node.js 20 or newer.

```sh
node skills/proofclimb/scripts/research.mjs find examples/permissions policy --limit 12
node skills/proofclimb/scripts/research.mjs impact . examples/permissions/site.mjs --depth 2
```

The first search points to the `policy` definition in `site.mjs`, its tests and the README. The second follows imports back from that file. The test imports it directly. The demo reaches it through `evaluate.mjs`. Inspect those lines and verify one allowed and one denied action before deciding which layer owns a change.

## Read a report

- `find ROOT LITERAL [--limit N]` matches a single case-sensitive string literally. It returns one hit per matching line, interleaving candidate definitions, tests, uses and docs. The default limit is 40, valid from 1 to 200. `counts` covers all matching lines scanned, including omitted hits. String literals and comments can match.
- `impact ROOT FILE [--depth N]` takes a root-relative file. Each dependent gives the file and line that reference `via`. Depth 1 is a direct consumer. The report shows one shortest chain per file, up to 200 dependents. Depth defaults to 3, valid from 1 to 8.
- Paths are relative to the supplied root. Lines start at 1. `hashes` maps each cited file to the SHA-256 of its raw bytes. Recheck the file when its hash changes. File names and hashes can be sensitive. Keep reports local.
- Exit 0 means the command produced JSON. Inspect `incomplete`, `warnings`, `skipped` and `limitations` before relying on it. Exit 2 means invalid arguments, an unreadable root or an unavailable target. The synchronous export `research(mode, dir, value, count)` returns the same report and throws on invalid input.

## Check gaps

Resolution is heuristic. It covers common relative JS/TS imports, re-exports, literal `require` and `import()`, Python package imports under the root or `src`, and PHP class names found in declarations and references. Confirm ambiguous paths using the project's own tooling. Search separately for aliases, runtime registration, events, templates, data consumers and other languages. An empty result leaves these paths open.

The helper reads local files without executing project code, writing files or making network requests. It scans common UTF-8 source, config and documentation extensions. It skips links, hidden paths, common dependencies, generated outputs, likely private or key files, binary content and files with lines over 4,096 characters. Name filters cannot identify every secret. Avoid sensitive roots and search terms.

The scan stops at 15,000 entries, 1,500 directories, 12 directory levels, 4,000 scanned files or 32 MiB of input. Individual files are capped at 512 KiB. The graph uses up to 50,000 references and 50,000 PHP declarations. Narrow the root or investigate omitted areas separately when the scan hits a limit.
