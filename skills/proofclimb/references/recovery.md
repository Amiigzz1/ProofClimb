# Recover and resume

## Before editing

Capture a private starting point for the affected scope. Record the original revision plus the working changes, including staged edits, untracked files or assets in the affected paths. A commit ID alone cannot identify a dirty tree. Use a separate scratch copy or scoped snapshots when changes overlap. Keep evidence and recovery material outside the tracked project. Never stash, clean, reset, initialize Git or commit on the user's behalf without the relevant authorization.

For a multi-round run, keep short notes next to the evidence. Record the hypothesis, decision owner, environment, actual commands, observations, tested revision, last accepted revision, recovery method, remaining rounds and **what has actually been applied**. A revision can be a scoped content fingerprint or commit plus a digest of the uncommitted changes. Exclude logs and outputs from that fingerprint.

## After each decision

- **Keep** — verify the accepted state is the one present in the working copy. If testing used a scratch copy, port only the accepted patch and check it on the target. Never push or deploy by implication.
- **Reject** — discard the isolated candidate, or compare the current affected hunks with both snapshots and reverse only the changes you own. Preserve concurrent work. If the expected state differs, isolate the conflicting hunk and leave restoration pending. Verify the restored behavior and record it. Begin the next attempt from the last accepted state.
- **Pending** — keep the candidate identifiable and separate. Recover missing evidence on that exact revision. Never promote it, count it as a loss, or describe it as delivered. If the candidate has changed, rerun affected checks before deciding.

Keep a coupled change together. If an experiment contains independent fixes, isolate a promising subset **once** and re-evaluate every required gate against the same accepted state. Decide whether to try a subset before recording the final loss. With the runner, use a preview for the original attempt, preserve its evidence, and record only the final attempt for that round. If a panel has already seen that ID, use a fresh run and matched baseline, carrying the remaining budget and loss count in the notes. Never relabel a losing packet as a winner.

## Resume

For a [mission](mission.md), `mission resume ROOT` finds the private run for this checkout across sessions. Review its active task, next step, current source, latest evidence and user limits before continuing. Preserve pauses and interrupted edits. Do not replay completed actions.

Read the run status and notes. Match the current tree and environment to the exact tested version, including uncommitted edits. A recorded verdict describes evidence, not the working tree. Resolve any interrupted apply or rollback first, within authorization. On drift, identify intervening changes and recheck the affected scope. Rebaseline if the comparison is no longer valid.

A different rubric, required check, project version, dataset, toolchain or panel can invalidate comparisons. Preserve the old history. If a new baseline is necessary, use the last accepted state and carry over the true remaining budget and consecutive losses. After two consecutive losses pause and present both causes, remaining budget and a materially different next hypothesis. Continue only when agreed. After a pause or budget extension, use a fresh run with the agreed remaining budget.

Legacy design runs may contain `.hillclimb/rounds.md`, score and compare summaries, verdicts and a mapping. Read the agreed roster, criteria, coverage and last kept round. Check the two baseline scores, each judge's per-criterion and overall deltas, blind counts and missing replies manually if formats differ. For a report-only request preserve all files and distinguish the proposed rollback from an executed one. Never feed legacy evidence into a new format as if its fingerprints had been verified.
