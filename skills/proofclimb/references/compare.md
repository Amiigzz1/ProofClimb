# Compare paired custom measurements

Use `node scripts/hc.mjs compare METRICS.json` from the skill folder. The standalone equivalent is `node scripts/compare.mjs METRICS.json`.

This is an offline reader for a strict subset of the external custom-metric **input** format of [NVIDIA SkillEvaluator](https://github.com/NVIDIA/SkillEvaluator) v1.4. The input is the file you would give to `skillevaluator tier3 import-metrics`. Keep generated reports separate. No evaluator dependency, agent execution, network call or judge is involved. A successful comparison establishes arithmetic on supplied values only. It never awards a formal Tier 3 result.

## Set up a comparison

1. Pick one skill and one specialty per input. Freeze the dataset, including negative or unchanged controls, the metric definitions, their direction and the number of attempts in advance. Use an external run manifest to record every planned case, attempt and failure.
2. Repeat the same task with the skill enabled and absent. Keep the agent, model, fixture, environment, time and tool budget the same. Start each attempt on a fresh copy. Vary which arm goes first. Do not allow a prior attempt to teach the next one the answer.
3. Score actual outputs against an independent check or a blinded judge with a written rubric. Keep the output, grader version, judge identity and raw evidence alongside the private source. Keep unavailable scores null. Distinguish missing observations from a genuine measured zero.
4. For a second skill repeat the comparison against its own matching no-skill baseline. A different skill in the `without_skill` arm would mislabel that measurement. Check matching fixtures and controls across files manually. Never mix specialties into a leaderboard.

## Input example

The numbers below are invented to demonstrate the format.

```json
{
  "schema_version": "1",
  "evaluation": {
    "dataset_id": "library-routing",
    "dataset_version": "1",
    "skill_id": "example",
    "skill_version": "revision-1",
    "agent": "example-agent",
    "agent_version": "1",
    "model": "fixture",
    "environment": "local-model-only"
  },
  "provenance": {
    "producer": "fixture-generator",
    "run_id": "example-01",
    "created_at": "2026-01-01T00:00:00Z"
  },
  "metric_definitions": {
    "field_match": {
      "version": "1",
      "unit": "fraction",
      "direction": "higher_is_better",
      "aggregation": "mean"
    },
    "wasted_fraction": {
      "version": "1",
      "unit": "fraction",
      "direction": "lower_is_better",
      "aggregation": "mean"
    }
  },
  "observations": [
    {
      "case_id": "preserve-receipt",
      "attempt": 1,
      "arm": "without_skill",
      "custom_metrics": {"field_match": 0.5, "wasted_fraction": 0.4}
    },
    {
      "case_id": "preserve-receipt",
      "attempt": 1,
      "arm": "with_skill",
      "custom_metrics": {"field_match": 1, "wasted_fraction": 0.2}
    }
  ]
}
```

Use non-sensitive labels only. Reports include evaluation and provenance labels, identifiers, metric definitions and the source SHA-256. Do not supply credentials, private customer data or the answer keys in these fields.

- Use one regular UTF-8 JSON file up to 4 MiB, up to 1,000 observations and up to 128 custom metrics. Include exactly the documented fields. Supply names and versions up to 256 characters. Time includes seconds and a timezone.
- Case IDs are strings of up to 128 ASCII letters, digits, dots, hyphens or underscores. Start with a letter or digit. Avoid reserved device names, trailing dots and case variants. Metric names start with an ASCII letter and use the same character set up to 256 characters. Avoid evaluator-reserved names such as `accuracy` and `overall`, or aliases differing only by case and separators.
- Use an integer attempt number starting at 1, contiguous through the same final attempt in every case. Both arms must report the same named metrics exactly once per attempt. Scores are finite JSON numbers between zero and one inclusive. Booleans and numeric strings are invalid.

## Interpret the result

The raw `delta` is the with-skill mean minus the without-skill mean. `improvement` reverses its sign for lower-is-better measures. A positive improvement is a win for the with-skill arm. In the sample the two improvements are 0.5 and 0.2. Displayed differences and win decisions use twelve decimal places.

- Each case reports its mean effect and counts of wins, ties and losses **over attempts**. The summary for each metric averages cases equally and counts wins, ties and losses **over cases**. Metrics stay separate.
- A missing arm, absent or null metric, unequal number of attempts or a gap in numbering yields `review`, a null summary and exit code 2. Complete case measurements may still be available. Up to 100 issues are listed with the full count in `totalGaps`. A malformed file also exits 2 with a reason.
- `compared` exits 0. ProofClimb labels inputs with fewer than ten cases or fewer than two attempts per case `exploratory`. Larger balanced imports are `descriptive`. These local labels do not establish statistical significance, negative coverage or adequate evaluation quality.
- Missing entire cases or an omitted final attempt in every case cannot be inferred from the file. Compare with the planned manifest before interpreting results. The format cannot verify judge independence, correct installation, execution conditions or truthful provenance.
