# Inspect a local investigation

Use a dashboard when a reviewer needs to explore connected decisions, open questions and test evidence together. It is a read-only snapshot. No project commands, reviewers or external services run when the page opens.

From the skill directory, save JSON **outputs** from the relevant helpers in the same private directory, here called `RUN`. Use a single revision and fixture for comparable data. Any subset of these files works.

| Snapshot | Contents |
| --- | --- |
| `graph.json` | `hc.mjs graph ROOT FILE` for nodes, connections and possible rules |
| `rules.json` | Rule classifications and their comparison with declared policy |
| `runtime.json` | `hc.mjs runtime GRAPH_JSON EVENTS_JSON` for matched and unexpected effects |
| `relationships.json` | Output of `hc.mjs coverage RUN ID REVISION` for counts, gaps, leads and questions. Keep the input contract in `coverage.json`. |
| `board.json` | `hc.mjs plan RUN` for tasks, dependencies and blockers |
| `team.json` | `hc.mjs team RUN` for assignments, conflicting reviews and open findings |
| `adapt.json` | `hc.mjs adapt ROOT RUN` for affected tasks, risk and estimates |
| `lab.json` | Saved output of an experiment on a reviewed, trusted adapter |
| `report.json` | `hc.mjs report ROOT RUN` for before and after results, files and kept revision |
| `memory.json` | Project memory recall output with stale and fresh findings |
| `benchmark.json` | Benchmark output with passed cases, totals and metrics |
| `history.json` | `hc.mjs history RUN` for recorded rounds and recovery guidance |

For example, in a new private directory outside the project, save a graph and render it. Replace the uppercase arguments and use UTF-8 for redirected output. Avoid overwriting existing snapshots. Review helper errors separately. A pending result may still be useful evidence.

```sh
node scripts/hc.mjs graph ROOT FILE > RUN/graph.json
node scripts/hc.mjs dashboard RUN > RUN/dashboard.html
node scripts/hc.mjs dashboard RUN --ar > RUN/dashboard-ar.html
```

For a [survey](coordination.md) or a coordinated run with a graph, use `node scripts/hc.mjs overview ROOT RUN --ar > RUN/review.html` to recalculate the board, reviews, rule comparisons, plan changes and available recorded history. Refresh standalone observations, coverage and memory separately. When no standalone lab or relationship snapshot is provided, recorded summaries are available from a scoped report.

Open either file locally. The language button switches the interface. Source labels and notes retain their original text. Search or filter the explorer and select a node to trace direct connections. Up to four neighbors per direction appear on the diagram. Expand the full list to see every recorded edge, direction and line when available.

The work tab shows role assignments and expandable tasks. Inspect evidence for baseline and kept checks, experiment outcomes and recorded runtime effects. The review count combines findings across the included snapshots. A single issue can have several entries. An empty list cannot establish that unexamined behavior is safe. Review actual revision fingerprints before deciding whether to continue.

Keep recovery recommendations separate from actual restoration evidence. Preserve the original run log.

The renderer accepts a regular directory and unlinked JSON files up to 8 MiB each. It embeds selected metadata from the named snapshots, including labels, paths, identifiers, notes, conflicts and failure descriptions. Check all inputs for private material before sharing an exported page. Regenerate the dashboard after any changes.
