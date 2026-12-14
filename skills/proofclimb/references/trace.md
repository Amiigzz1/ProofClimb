# Trace a claim to its evidence

Use this when the current behavior matters to the next decision. A review can end with a useful partial map. An unresolved required outcome cannot authorize a change as successful.

## Find the first decision

1. Identify the actual project, target environment and revision. When multiple copies exist, compare relevant file fingerprints with an authoritative revision where available. Keep local behavior and deployed behavior distinct. A newer timestamp alone does not make a working copy authoritative.
2. Choose a concrete input and a neighboring case expected to behave differently. Work back from the observation to the operation that decides it, then follow the result through any queue, persistence, cache or downstream consumer that matters. Record path and symbol for each consequential branch. Mark which steps you have actually exercised.
3. Before using a screen or command in a read-only review, check for automatic synchronization, writes on load or queued effects when there is reason to suspect them. Prefer saved evidence or a disposable fixture if the operation may change real data. If the live configuration is unavailable, report the predicate and leave its current value open.
4. Record only what each observation establishes. A visible button, a reachable route, an operation returning success and a saved change are separate claims. A failure at one boundary can be clear even when its cause is still unknown.

For a human report use one short row per material claim. Include the scenario, observed result, boundary, evidence location, environment and any unresolved question. Group repeated results. Show the next useful check for each material gap. Avoid presenting an unobserved ability as prohibited.

| Layer | A claim it can establish | A limit |
| --- | --- | --- |
| `source` | A particular revision contains a reachable decision branch | Activation in production is unverified |
| `config` | A setting has the observed value in the inspected environment | Its effect still needs a behavior check |
| `ui` | A control is visible or a layout works in a tested state | It does not certify persistence |
| `execution` | A tested call or job produced a particular result | Later effects may still be pending |
| `state` | A fresh read shows the intended change or absence of unintended writes | The read must match the operation and fixture |
| `artifact` | Opening the generated export confirms its contents | A success message alone cannot establish this |
| `model` | A simulation or reimplementation predicts a result under stated assumptions | Supporting observation only. It cannot be the required layer or establish the application's behavior. |

Choose the layer from the actual goal. For a layout task a UI observation can be conclusive. For multi-layer goals split the assertions. Resolve conflicting results on the same build with the same flags, actor, fixture and timing. Preserve both observations until reconciled. Keep the dependent decision pending, then continue independent work.

## Optional local ledger

For broad reviews or consequential checks with several evidence sources, use `scripts/trace.mjs`. A short review can use the table directly. The CLI reads files only. It checks consistency of the supplied classifications, while the agent inspects the actual evidence and remains responsible for accurate observations.

In private scratch storage, save a `RUN/plan.json` like the example below. A standalone review needs only the `proof` object. For [the runner](runner.md), give each named goal and guard exactly one required layer.

```json
{
  "objective": "Keep the edited title after reopening the draft",
  "budget": 2,
  "goals": ["draft-persisted"],
  "guards": ["other-draft-intact"],
  "proof": {"draft-persisted":"state","other-draft-intact":"state"}
}
```

Save sanitized observation files in `RUN/0/`. Put the private index at `RUN/traces/0.json` outside the packet. For [scoped runs](workflow.md), `node scripts/hc.mjs packet ROOT RUN` creates both the directory and a blank index. A row with null result and null file stays inconclusive. Every confirmed result needs an observation file. Use a stable tested revision, replacing the example label.

```json
{
  "revision": "baseline-version",
  "observations": [
    {"check":"draft-persisted","layer":"ui","result":true,"file":"banner.txt"},
    {"check":"draft-persisted","layer":"state","result":false,"file":"fresh-read.json"},
    {"check":"other-draft-intact","layer":"state","result":true,"file":"fresh-read.json"}
  ]
}
```

```sh
node scripts/trace.mjs RUN 0 baseline-version
```

Here the banner appeared but a fresh read disproved persistence. The state observation decides. If the fresh read is missing, the persistence claim remains unresolved. If two equivalent state observations disagree, it is a conflict. Use `null` for an inconclusive run. Each path must be relative to the round folder and point to a nonempty regular file. Never put unsanitized artifacts in a packet.

Read the JSON claims, including missing layers and conflicts. Exit 0 means all required observations agree on success, 1 means there is a confirmed failure and no unresolved claim, and 2 means incomplete or invalid evidence. A confirmed baseline failure is often the expected reproduction. The runner accepts it for a goal, but requires passing baseline guards.

When using the runner with `proof`, it derives the checks from this ledger. Omit `checks.json` or supply exactly matching values. The runner binds the ledger digest and packet to each recorded decision. Do not put revision labels or the private ledger inside material sent to judges. For a mixed run, preview functional evidence before asking for votes.
