# Inspect reverse dependencies one evidence page at a time

Use Lens when a change has many readers, when you need to reconstruct a dependency path without jumping between pages, or to explain how a test reaches a changed file. Build a private [Atlas](atlas.md) outside the checkout first. Run these commands from the skill directory. Replace ROOT, STORE and the file path with the same choices throughout.

```sh
node scripts/hc.mjs atlas build ROOT STORE
node scripts/hc.mjs lens ROOT STORE src/rules.py --depth 8 --limit 15 --bytes 32768
node scripts/hc.mjs lens ROOT STORE src/rules.py --depth 8 --cursor TOKEN
node scripts/hc.mjs lens ROOT STORE src/rules.py --html-ar > ../private/impact-ar.html
```

Save to a **new private path outside ROOT** using UTF-8 redirection. The shell can overwrite an existing file. The HTML contains relative paths, reference names, file hashes and index metadata. Keep it with the private run. Omit the HTML flag for JSON or use `--html` for English.

## Follow a path

- The target is a project-relative file. Each result starts with a candidate reader and ends at the target. For a reminder worker that imports a router which imports the rules file, follow the worker's reference to the router, then the router's reference to the rules. The path order follows references. The search itself starts from the rules file and works backwards.
- Inspect each hop's one-based `line`, `relation`, `name`, `parser` and source hash. Where available, `scope` identifies the containing symbol, `member` the imported member and `definition` the one-based line in `to`. A call through an alias can have different local and imported names. Check the actual statements before planning edits.
- Lens shows **one shortest static path per reachable external file**. The first parent in breadth-first traversal wins ties. For multiple sites on that link, it favors a call, then a resolved definition, then index order. `sites` counts recorded references on the chosen link. Inspect other sites with `atlas show`. Cycles never add a second copy of a reader. Alternative paths, intra-file reachability and runtime routing need separate checks. Test labels are path heuristics.
- Check `graphGaps` for skipped files, lexical or path-only analysis, unresolved references, ambiguous targets and other index limitations. A depth cutoff with additional known readers sets `depthLimited`. `total` counts reachable files within that depth. A partial page, depth cutoff or graph gap sets `incomplete`. Even on the last page `exhaustive` is always false. Check [disconnected readers](links.md), configuration and [runtime observations](graph.md) before deciding that an edit is safe.

## Keep the answer bounded

| Option | Default | Allowed range |
| --- | ---: | ---: |
| `--depth` | 6 | 1–64 hops |
| `--limit` | 100 | 1–10,000 paths |
| `--bytes` | 65,536 | 4,096–4,194,304 UTF-8 bytes |

The byte limit covers the pretty-printed JSON and final newline. It excludes HTML presentation and any shell transformations. Each path appears intact, with all its evidence on the same page. When one record cannot fit, raise the budget and retry with the same cursor. Every query still checks all eligible file hashes and rebuilds reverse links.

Pass the full `next` token to `--cursor` until `next` is null. Preserve the root, index, target and depth. You can adjust the page count or bytes mid-query. Keep the pages' offsets in order and compare their combined file count with `total`. The cursor detects changes to the query and snapshot, including changed parser results or analysis limits. It grants no access and does not authenticate a caller. Rebuild a stale Atlas and restart from the first page. Concurrent edits can still invalidate an exported page, so refresh before acting.

In the offline viewer, use the search field, direct / indirect / test filters and previous / next buttons for groups of eight paths within the current export. Press Enter on a step to reveal its evidence. If another export is available, copy the displayed depth and cursor options into a fresh command. The viewer never contacts the checkout or a server.
