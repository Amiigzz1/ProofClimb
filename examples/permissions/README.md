# Who can publish a draft?

An editorial team wants only editors to publish. Authors previously published their own drafts. The toolbar and the application service must agree, and a denied action must leave the entire draft unchanged.

| Actor | Edit | Publish |
| --- | --- | --- |
| Author, own draft | Yes | No |
| Author, another writer's draft | No | No |
| Editor, same site | Yes | Yes |
| Editor, different site | No | No |
| Viewer | No | No |

Run from the repository root with Node.js 20 or newer. All data stays in memory.

```sh
node examples/permissions/evaluate.mjs baseline
node examples/permissions/evaluate.mjs ui-only
node examples/permissions/evaluate.mjs candidate
node --test examples/permissions/permissions.test.mjs
```

The first two commands intentionally exit 1. The baseline fails both publishing checks. The UI-only version hides the control but the service still publishes the draft. The candidate shares one revised policy across both paths and exits 0. The test suite expects all three outcomes.

Try changing the editor rule in [site.mjs](site.mjs) and run the candidate check again. Even when both author publishing checks pass, losing the editor's ability to publish should rule out the change. This exercise models business rules only. A real application needs checks against its own storage, service and rendered UI.
