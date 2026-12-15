# Follow a JavaScript request into Laravel

Run from the skill folder with Node.js 20 or later. No PHP runtime, package install, app configuration or local server is needed.

```sh
node scripts/hc.mjs bridge ROOT
node scripts/hc.mjs bridge ROOT --method PATCH --path '/api/books/{id}' --limit 20
node scripts/hc.mjs bridge ROOT --api-prefix /v2 --path /v2/orders
```

Replace ROOT with the project directory. Quote placeholders in your shell. The standalone equivalent is `node scripts/bridge.mjs ROOT` with the same flags. Keep the JSON private. It contains project-relative paths, route labels, local URL shapes, identifiers and line numbers. Query values, request bodies, source snippets and response literals are omitted.

## Read one trace

Consider a PATCH call with a literal body containing `name` and a controller whose form request requires `title`.

1. In `traces`, open the file at `client.line`. Check the HTTP method, payload and how the caller reads the response.
2. Read the matching route declaration in `routes`. A `candidate` means one plausible route and a matching PHP method were visible. It does not establish whether the route is mounted or the call occurred. Check the prefix, constraints, active registration and request transformations with the owning application.
3. Inspect `action.validation`, `inputs`, `response` and `formRequests`. Follow `calls` to the referenced class or method and then, when visible, one more call into a dependency. A `class-only` observation can occur with dynamic ORM methods.
4. A `required-key-not-in-literal-body` entry would point to the declaration for `title`. Check whether another layer supplies it before proposing an edit. A `read-key-not-in-literal-response` entry points to the client read. Check alternate returns and response transformations.
5. Exercise a normal case and an input that makes the competing explanations differ. Observe the actual request, handler and returned payload in an approved isolated fixture. Use [preflight](preflight.md) for a regression program and [witness](witness.md) for per-assertion observations when applicable.

Direct checks such as `if (!reply.ok)` or `if (reply.status !== 200)` can select a different response. For a matching request, `client.reads` preserves the guard and its source line. `conditionalReads` separates reads outside the observed return status, or reads whose return status is unknown, from `differences`. The scanner assumes status 200 for a direct array return or a JSON helper without a status argument. It also recognizes literal JSON statuses such as 201. A guard allowing that status still participates in the comparison. Verify error envelopes and success payloads separately. This heuristic covers direct branches with braces and same-line returns or throws. It does not infer a general control-flow graph, compound conditions or middleware responses.

Use [links](links.md) for shared identifiers without explicit calls and [schema](schema.md) for declaration-level table evidence. Verify field meaning at each reader.

## Scope and uncertainty

- Reads PHP route files immediately inside directories named `routes`. Supports literal verbs, `any`, `match`, simple nested groups, prefixes, controller groups, array handlers, invokable classes, literal names and basic `resource` or `apiResource` declarations with `only` or `except`. The assumed prefix for `routes/api.php` is `/api`. Set `--api-prefix /` for no prefix. Other route files start at the root.
- Reads ordinary namespaces, simple class imports and aliases, typed parameters and properties, static calls, direct validation arrays, form request `rules`, common input accessors and top-level literal returns. A field marked `required` indicates the literal rule was seen. Conditions and additional data sources still need inspection.
- Looks for direct `fetch`, Axios calls and common default Axios imports in JS or TS and inline Vue or Svelte script blocks. Traces simple awaited response variables, fetch JSON reads and Axios data properties. Handles local absolute paths, simple template placeholders, identifier concatenation and literal `route('name', ...)` helpers. One placeholder matches one segment. Static and parameterized paths can overlap. Queries and fragments are discarded.
- `ambiguous` retains route alternatives without choosing one. `method-mismatch` means the path or route name had other verbs. `unmatched` means no indexed match. `ambiguous-action` and `unresolved-action` leave the handler undecided. `otherRoutes` contains declarations without a selected method match. None of these results establishes unused code or a defect.
- The parser groups tokens and inspects common patterns. It can miss or misinterpret wrappers, aliases, custom bindings, route macros, conditional registration, heredocs, regular expressions, nested templates, shadowing, traits, inheritance, casts and dynamic serializers. Treat `gaps` as examples of uncertainty. A lack of differences is inconclusive.
- `revision` fingerprints the bounded source scan. Review `scanned`, `skipped`, `reached` and `summary` before relying on a unique match. The scanner follows [Atlas](atlas.md) exclusions and skips links. Tests, docs and Blade output are excluded from matching. Limits are 120,000 entries, 30,000 files, depth 48, 1 MiB per file, 64 MiB total, 100,000 tokens per parsed section, 4,000 routes, 4,000 clients, 10,000 classes, 30,000 methods and four million comparisons. Narrow ROOT or inspect the missing sources separately if a scan limit is reached.
- `--method` filters clients and remaining declarations. `--path` selects overlapping local path shapes. `--limit` controls combined trace and remaining-route rows, default 80, range 1–300. Up to eight matching alternatives per client, 256 tracked await bindings per scope, 40 fields per shape, 12 first-hop calls and six calls per second hop are shown. Trace rows share a 1 MiB output budget. Filtering and output limits do not expand the source scan.
- Exit 0 means a report was generated, including reports with no matches or incomplete coverage. Exit 2 indicates invalid options or a root that cannot be scanned.
