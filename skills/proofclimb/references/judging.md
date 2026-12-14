# Independent assessment

Use a panel when the user wants one or when the agreed outcome needs independent qualitative judgment. Ordinary correctness and business-policy changes can use executable checks alone. For mixed work, a panel evaluates the qualitative question while the functional checks retain veto power.

## Agree on the comparison

Read saved choices first. For unresolved choices, propose the scope, protected decisions, three to five concrete criteria with success definitions, coverage, independent judges and round limit together. Settle what materially affects the review before sending packets or editing for an open-ended design climb. An explicit request for a quick review means no implementation.

Choose independent judges with the required capabilities, preferably three from different providers when available. Confirm their identities and permission to share each type of evidence. Keep them independent of the implementer and one another. Do not score your own change, substitute a model, or invent a vote. Offer manual review if automation is unavailable. If independent judgment is required and unavailable, leave that decision pending. Distinguish any separately authorized unscored work.

For N judges, a single review uses N assessments. A climb needs 2N for calibration and 2N per judged candidate, plus retries. Give a realistic cost/time estimate when known. [Panel instructions](panel.md) describe packet creation and reply collection. Use fresh sessions. Give a judge only the assigned packet, never its parent, other votes or your preferred outcome. Local helpers do not send anything.

If a project already uses the separate `design-hillclimb` council and requests its automated design workflow or a legacy resume, use its original visual instructions and storage for that review. Preserve the functional gates here. Keep one evidence format per run and never combine scores from two different panels.

## Choose the evidence

- **Design.** Capture the same task, data, viewport, theme, locale, direction and interaction states using a real renderer. Include a neutral manifest. Inspect the captures. Check long text, keyboard interaction, zoom, scrolling, loading, failure and responsive behavior where relevant. Agree before a separate measurable cleanup. Keep original and scored baseline distinct.
- **Software.** Use a neutral description of the task and the public behavior, matching input/output fixtures, minimal relevant excerpts and sanitized traces. For maintainability, ask where a second change would be made and what consumers could drift. Do not turn the author's patch description into evidence.
- **Both.** Use consistent paths and scrub version hints, identifiers, private records and unrelated files. Keep the user's settled choices fixed. Require concrete observations and locations. Label unobservable claims as such. Validate findings yourself against the actual program before acting.

## Make the call

For a one-time review, group important findings, disagreements, strengths and evidence by impact. There is no baseline variation or winner.

For a climb, score the same initial packet twice. Use the first scores as baseline. Noise is the largest absolute movement of any judge on any score, at least one point. Freeze the brief, roster and criteria. Score each eligible candidate, then collect separate blind A/B votes against the last kept packet. A strict majority of the full panel must prefer it, and no individual score, including overall, may fall by more than the noise. Ties lose. Missing or invalid replies stay pending. An exact noise-sized drop is allowed. Verify reported regressions with the applicable functional checks.

For a panel target, require every judge to give at least 9 overall and no high-severity findings. Also satisfy any other agreed goals. Report one verdict per judge, the score table, variation, blind counts, decisive drops and important open findings. Cite before/after evidence where permitted. Recheck actual behavior on the final version. If a correction changes the judged evidence, judge it again within budget or state the gap.
