# Generate scenarios and check observable behavior

Use this lab when combinations of events, old versus new behavior, or weak assertions are a risk. The lab **executes a trusted JavaScript adapter**. Inspect the adapter, imports and fixture code before using it. Choose synthetic inputs, isolated data and local substitutes for integrations. Never aim these checks at real accounts, live jobs, customer data or external services.

From the distribution root with Node.js 20+ try the following. For an installed copy, use the absolute path to `scripts/hc.mjs` and a trusted adapter outside the project.

```sh
node skills/proofclimb/scripts/hc.mjs lab examples/lab/passing.mjs
node skills/proofclimb/scripts/hc.mjs lab examples/lab/broken.mjs --runs 0
```

The first example compares two small library implementations and tries three deliberately faulty versions. The second exits 1. Its reminder goes to the issuing desk after a transfer. The lab reduces the reproducer to `lend → move → notify`. Each scenario checks history, current desk and the actual reminder queue. This demonstrates the fixture only.

## Write one adapter

Export a default object from a trusted `.mjs` file. A factory returns a fresh step function for each independent execution. Both functions may be asynchronous. Return a nonempty object of named, plain JSON observations after **every** step. Keep stable record identifiers and ordered effects where they matter. Counting rows alone can miss a substitution.

```js
function cart() {
  let items = 0
  return action => {
    if (action === 'add') items++
    if (action === 'clear') items = 0
    return { items }
  }
}
export default {
  seed: 17, runs: 24, steps: 6,
  actions: ['add', 'clear'],
  examples: [['add', 'clear']],
  baseline: cart,
  candidate: cart,
  controls: { nonnegative: ({ after }) => after.items >= 0 },
  properties: { emptyAfterClear: ({ after, path }) => path.at(-1) !== 'clear' || after.items === 0 },
  mutants: { forgetClear: () => () => ({ items: 1 }) }
}
```

- Replace the example factories with the original and candidate operations. Keep databases, queues and clocks independent and reset between factory calls. Use a bounded, deterministic fixture. Where results depend on interleaving, represent the scheduling choices as explicit actions.
- The optional synchronous `enabled(path)` returns currently valid action names based on the abstract history. Use an independent rule. Deriving it from the candidate could hide missing operations. Provide important paths as `examples`. The seeded generator attempts `runs` additional paths of up to `steps` actions, deduplicating them. `--runs 0` runs declared examples and intended changes only.
- Each path runs twice with fresh factories. Unstable observations or failed baseline `controls` keep the comparison pending. Controls must pass on every version. `properties` check the candidate and each mutant even when the original and candidate agree. Give each check a stable name and return a Boolean from `({ before, after, path })`. The two observations are original and trial outputs for the same prefix.
- Every changed field is unexpected by default. Freeze each intended exception before comparison with `expected: [{ path: ['add'], field: 'items', from: 1, to: 2 }]`. The exception is specific to that exact prefix. The original must equal `from` and the trial must reach `to`. If the change persists at later steps, account for those observations too. Missing or additional named fields remain differences. Every declared expected path runs during a full suite.
- Pass faulty factory variants in `mutants` or import `replaceSource` from `scripts/lab-mutants.mjs`. For example, `replaceSource(new URL('./cart.mjs', import.meta.url), 'items = 0', 'items = 1')` returns a factory that alters one unique literal in a temporary copy of a trusted standalone module exporting the factory. An optional fourth argument selects a named export. The source remains unchanged. Use manual variants for modules with relative dependencies. Keep mutable state inside the factory.

## Read and replay

The CLI outputs JSON. A clean suite exits 0. Confirmed differences, broken properties and surviving mutants exit 1. Invalid input, nondeterminism or inconclusive execution exit 2. Review `reason`, `scope`, `allowed`, `failureCount`, `differenceCount` and mutation results. Only the first 50 distinct failures and differences are listed. Hashes compare observations without printing their contents. Preserve the tested revision, adapter and private raw evidence separately.

A failing candidate skips mutation testing. The reducer deletes chunks and individual actions while preserving the first failure kind, field and triggering action, with up to 128 attempts. It does not guarantee a global minimum. Use `--replay FILE.json` with either a saved failure report or a JSON action array to run only the minimized path. Check `scope` before using a result. A replay never proves the full suite. Re-run the original seed and full suite after a change.

A mutant is `killed` when a declared check or observable difference catches the fault. A survivor has no observed failure under this suite. Inspect whether it is equivalent or exposes a missing test. An exception or invalid mutation counts as `invalid`. The score is killed divided by killed plus survived, or null if neither exists. Invalid trials and skipped work cannot certify quality. Add a case that catches a meaningful survivor, then rerun the unmodified suite and mutants together.

The CLI uses a child process, a disposable working directory, a minimal environment and a 30-second timeout. This is ordinary Node execution with user permissions. It provides no sandbox for unknown code. A trusted adapter should produce no console output. Keep labels and paths free of sensitive information. The programmatic `await runLab(spec, options)` export runs in the caller's process. Options support `seed`, `runs`, `steps` and `replay`. Defaults are seed 2026, 40 attempts and eight steps. Split bigger jobs into repeatable groups when the budget is reached.
