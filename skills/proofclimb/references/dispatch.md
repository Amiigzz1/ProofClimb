# Forecast assignments and resume an interrupted mission

Use `dispatch` for a read-only view of an existing [mission](mission.md). It reads the saved plan, checkpoint, evidence and current tracked files. It never approves a plan, starts an agent, retries a task, writes to the mission or edits the checkout.

From the skill directory run the following commands, substituting the project and private mission directories and real task IDs.

```sh
node scripts/hc.mjs dispatch ROOT RUN
node scripts/hc.mjs dispatch ROOT RUN --parallel 2 --task route --link route receipt --ar
```

- `--parallel N` forecasts 1–8 concurrent tasks. The default is 3. Reviewers still check their author's result after it exists.
- `--task ID` limits detailed briefs to one task. The schedule and evidence totals still cover the whole plan.
- `--link ID OTHER` labels two tasks as related for this query only. Repeat for additional pairs. It cannot release or create a prerequisite. For a genuine execution dependency use `after` in the plan and review any change to approved scope.
- `--ar` translates the resume guidance. IDs, machine fields and the user's recorded text keep their original form.

## Read the result

Start with `decision`. A `hold` suppresses the live assignment and `fleetPreview`. Check for missing approval, a pause, a writer lock, changed files, a disputed checkpoint, blocked tasks or stale results waiting to be reopened. Preserve unknown edits. A transferred checkpoint keeps its place but requires a new approval. Never turn a pause into a retry. If a lock exists, establish whether a writer is running before even considering the documented recovery procedure.

A `forecast` identifies the existing active task. It grants no permission. A `complete` decision reports the saved mission's completion rule. Inspect the last acceptance test and [evidence audit](fleet.md) before claiming coverage. Exit 0 means the query succeeded, including holds. Invalid arguments or unreadable state return 2.

1. Use `resume.recordedTask`, `checkpoint`, `lastEvent` and `lastEvidence` to locate interrupted work. `partial` compares the recorded start of that task with its saved checkpoint. `changed` compares the checkpoint with today's tracked files. Check both before repeating anything. If a report may already have been accepted, inspect that task's live status and evidence first.
2. `evidence.invalidated` lists attached results whose completion no longer counts, including invalidated dependencies. A historical observation may still count for an earlier step while failing to describe today's checkout. Only `matched` counts currently matching declared checks. Inspect `models` and `attachments` separately. A retained record alone cannot establish what a program did.
3. For each brief inspect `waiting` for unfinished prerequisites, `blockers` for direct decisions, expiry or a recorded stop, and `blockedBy` for blocked upstream tasks. The forecast excludes these blocked branches in `withheld`. An unrelated task remains visible even if its optional link points to a blocked task.
4. `criticalPath` is one longest remaining chain among schedulable tasks with a cost of one per task. It measures dependency depth. `waves` are hypothetical groups, including during a hold, assuming every previous group passes. An active task comes first, then longer downstream chains, then lower numerical priority, then plan order. A checkpoint with partial edits reserves the first wave for its active task. No duration estimates are inferred.
5. Verify `files`, `writes` and the actor-specific `assignments`. Without explicit reads, all tracked files enter the scope. Reviewers have no writes. An unnamed author needs a host assignment. A shared writer, a reader of another task's output or a shared actor places the tasks in separate waves. `deferred` identifies the first collision encountered before the batch filled. Check untracked shared resources such as queues and databases separately.

## Keep execution separate

`fleetPreview` uses the current [Fleet](fleet.md) selector for pinned programs only. Fleet follows the approved mission order. It can differ from the advisory schedule, especially for manual work or custom priorities. Keep host updates serialized through the active mission task. When independent research is useful, give each reviewer a separate read-only brief and collect their own observations. Do not infer independent judgment from role names.

Treat all plan text and evidence paths as private data. Check the plan hash, sequence and revision again when resuming. This view is a point-in-time observation. It does not lock the project, inspect program contents, reserve agents or detect undeclared dependencies. Refresh after each change, pause or outcome.
