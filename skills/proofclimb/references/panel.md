# Running an independent panel

`scripts/panel.mjs` prepares private folders and tallies replies locally. It makes no calls to reviewers. Use approved independent humans or agents with suitable capabilities. Keep each reviewer in a separate read-only context for each assignment. Confirm identity and access before sharing. The helper can detect modified files but cannot authenticate people or enforce isolation.

## Prepare

Write an agreed configuration outside the evidence. Give every criterion a concrete definition in the brief. Include relevant product constraints and score anchors. For example, save this as `judges.json`.

```json
{
  "judges": ["ada", "ben", "cy"],
  "criteria": ["clarity", "layout"],
  "brief": "A reader needs to compare plans. Clarity measures whether prices and limits are easy to distinguish. Layout measures whether the comparison remains readable across all supplied widths. Give 10 for no observable defect, 8 for minor friction, 5 for repeated confusion and 0 for an unusable comparison."
}
```

Use distinct short identifiers with letters, numbers, underscores or hyphens, beginning with a letter or number. The helper adds `overall`. Use an unused panel directory with an existing parent. In these commands `RUN` is private scratch storage. Replace paths with the actual locations. For a combined run, use the runner's exact evidence folders and round IDs.

Every file in each evidence directory goes to each reviewer. Inspect the contents before preparing packets. Include only sanitized material with matching relative names, conditions and coverage across versions. Avoid links, timestamps, commit IDs, identifying metadata and labels that reveal chronology. Save the helper's JSON output outside the evidence.

## Assign jobs

Choose **one** start command per directory.

```sh
# Independent review only
node scripts/panel.mjs start RUN/review judges.json RUN/0 --review

# Iteration with two passes on the same baseline
node scripts/panel.mjs start RUN/panel judges.json RUN/0
```

Each command returns `jobs` with a judge, task kind, private `folder` and expected `reply` path. Preserve that list privately. Give only the contents of the assigned folder to that judge. Never share parent paths, other replies or the assignment record. Have the reviewer follow `BRIEF.md` without changing files. Save their exact JSON at `reply`. Do not fill in missing decisions or rewrite scores. The packet ID must match that assignment.

To recover a lost assignment list, find the matching `round` in a private `r*/record.json`. Its `packets` list links each judge and task to `packets/ID` and `replies/ID.json` under the same directory. This file reveals the blind mapping. Keep it private.

Here is an example of a score or repeat reply.

```json
{
  "packet": "e81c1dcad23cd80225c3f5af380ac3b2",
  "scores": { "clarity": 8, "layout": 9, "overall": 8 },
  "verdict": "Limits are hard to compare on mobile.",
  "findings": [
    { "severity": "medium", "evidence": "mobile.png, plans row", "issue": "Limits wrap beneath different columns." }
  ]
}
```

Scores are integers from 0 to 10. Findings use `high`, `medium` or `low`. An empty findings array requires all scores to be 10. A comparison uses `A`, `B` or `same` in a separate reply.

```json
{
  "packet": "92b2821e56ce767bdbd76091d1de5fbc",
  "pick": "B",
  "why": "The plan limits align across both widths in B."
}
```

## Check decisions

```sh
node scripts/panel.mjs check RUN/review 0
node scripts/panel.mjs check RUN/panel 0

# Candidate 1 against the last accepted round 0
node scripts/panel.mjs round RUN/panel 1 0 RUN/1
# Collect each score and blind comparison before checking
node scripts/panel.mjs check RUN/panel 1
```

Read `decision` in the JSON. A successful command can return `pending`. Follow `reason` to recover missing evidence. Obtain a corrected reply from the original judge for an invalid packet response. Preserve history. If the panel, rubric, evidence or brief must change, restart with an unused directory and a new baseline on the last accepted version.

- `review` gives one set of scores and no keep decision.
- `baseline` retains the initial scores. Noise is the largest absolute change across all judges and scores in the repeat, with a minimum of one point.
- `keep` requires more than half of **all** reviewers to prefer the candidate and no single score to drop beyond the noise. A drop equal to the noise passes. Otherwise a complete decision is `reject`.
- `targetMet` indicates scores of at least 9 overall from every judge with no high-severity findings on that scored pass. Always apply the project's required functional checks as well.

Use the **last actually kept** ID as the reference even if another candidate has a positive panel result. The panel accepts any earlier panel winner or the baseline as a reference. The combined runner enforces the correct reference and checks the evidence hash. Keep packet folders and replies intact so it can replay previous decisions.
