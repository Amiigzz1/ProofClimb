# Compare histories, attribution and paired outcomes

Run `node examples/continuity/relations.mjs` from the distribution root. Use only synthetic data and trusted synchronous callbacks. Run on a disposable model that can accept any order of the declared actions. Map a real business question to one of the following checks.

## Did the process change?

Use `mineProcess(events)` and `replayProcess(referenceEvents, observedEvents, {limit:32})` from `scripts/process.mjs`. Supply records in confirmed execution order. Do not break timestamp ties arbitrarily. Model plausible orders separately with [schedules](scenarios.md).

```js
const events = [
  {id:'1',action:'file',objects:[{type:'case',id:'a'}]},
  {id:'2',action:'file',objects:[{type:'case',id:'b'}]},
  {id:'3',action:'ship',objects:[{type:'case',id:'a'},{type:'case',id:'b'}]}
]
```

Events have unique IDs. Object identity includes type. A shared event belongs to each linked object. Consecutive actions for one object form an edge even if another object acts in between. Inspect traversal count, distinct event pairs and distinct object support separately. Each edge includes a sample pair of event IDs. Both orders for the same type suggest a test. They do not establish independence.

Replay compares start and end sets, edges, whole action sequences and participation by object type, including multiplicity. Extra and missing patterns require review. Inspect missing counts even if there are no new deviations. The report ignores frequency changes, exact participants and cross-object timing. Verify actual payees and amounts separately. Use 1–16384 events, 1–16 distinct objects per event, at most 65536 links and nonblank labels up to 128 characters. The limit bounds displayed deviations from 1 to 256.

## Who supplied this value?

Use `traceOrigins(records, output)` from `scripts/origins.mjs`. Give every immutable field version a unique ID. Record its actor and action, the direct versions supplying values and the indirect versions affecting eligibility, ordering or selection. Preserve original IDs as strings. Supply revisions in execution order with inputs before outputs. Declare external inputs explicitly. Unknown references fail the check.

```js
const records = [
  {id:'earned',actor:'west',activity:'stamp',direct:[],indirect:[]},
  {id:'active',actor:'east',activity:'move',direct:[],indirect:[]},
  {id:'display',actor:'desk',activity:'west',direct:['earned'],indirect:['active']}
]
```

Trace the displayed value and compare the actual source and control roots with the contract. A version with no direct parent starts a value. A path crossing any indirect edge stays indirect. One ancestor can have both roles. Check downstream consumers from the changed revision, then verify each writer and reader across restart and rollback. A fingerprint binds the declared records. It cannot validate a missing dependency. Limits are 8192 revisions, 128 dependencies per revision, 65536 dependencies overall and nonblank labels up to 128 characters.

## Can a related test expose an incorrect result?

Call `checkPairs(cases, run, holds, applies)` from `scripts/pairs.mjs`. Define the relation from an independent contract. For example, if moving a ticket preserves already earned credit, read the original desk before and after a move. Compare credit even when the absolute amount is unknown. Also test a control where a different stamp really changes credit. Equality alone can pass when both results are wrong.

```js
const cases = [{id:'earned',source:['stamp','west'],followup:['stamp','move','west']}]
const result = checkPairs(cases, runFromEmptyDesk, (left,right)=>left.credit===right.credit)
```

Use 1–256 unique labeled cases. Each contains two distinct lists of 1–64 action tokens. The optional `applies(pair)` guard defaults to true. Supply pure Boolean predicates and a fresh model per run. Return a small plain JSON projection up to 64 KiB. Encode large identifiers as strings. Each applicable case runs source, follow-up, follow-up, source to check repeatability. Inspect `holds(left,right,pair)` against both observations. Exceptions propagate. Violations take precedence over review. Skips and unstable runs stay visible and prevent a clean result. The returned hashes identify observations, so preserve the adapter revision and actual data separately for replay.

## Propose cases from a model

Extend [inference](infer.md) with `relations:{limit:32}` alongside a trusted adapter. Use the selected source, short pilot, declared transfers, motifs and original fresh paths. The planner ranks reversals by observed support and tries changed deadlines, queue order, repeated work, competing predecessors and rights after a second handoff. The original paths are generated histories, not production telemetry. Treat roles and temporal units as hypotheses. Confirm a real transfer or reversal succeeded before relying on a result.

For explicit attribution, supply `relations:{records,output:'display',executions:['e1','e2','e3'],limit:32}`. Use one execution ID per record. All fields from one event share one ID and action, appear together and generate one step. Repeat actions use different IDs. Map each relevant activity to a policy token. Limit the relevant chain to 64 executions. Adjacent swaps may be invalid and need a rejection check.

Inspect `report.relations.cases`, `omitted` and `report.relationCoverage`. A limit of 1–64 bounds proposed comparisons. The planner proposes the transformed side for continuity checks. An ID under source or followup indicates that sequence begins an actual fresh path. A fixture confirms the follow-up with its requested save point. Neither establishes that a pair ran or satisfied a business rule. Run reviewed pairs separately using `checkPairs`, including any missing side. Count that work separately. Keep the previous frozen plan because a fixed budget may displace earlier probes.

## Source studies

- [PM4Py](https://github.com/process-intelligence-solutions/pm4py/blob/035cf45457d4b6f66d0324111a2350a6fd52ae06/pm4py/statistics/ocel/edge_metrics.py#L253-L280) and [Rust4PM](https://github.com/aarkue/rust4pm/blob/058b7567e405ef653622e955f33a7be49be453ff/process_mining/src/discovery/object_centric/variants.rs#L21-L46) informed per-object adjacency and trace comparison.
- [OpenLineage](https://github.com/OpenLineage/OpenLineage/blob/807fcc5a0d20df0f3b263e660d1818e78d7c1382/integration/spark/shared/src/main/java/io/openlineage/spark/agent/lifecycle/plan/column/ColumnLevelLineageBuilder.java#L333-L359) and [PROV](https://github.com/trungdong/prov/blob/fedc6dc0797f21ce7b81523afa4e2babdccba15d/src/prov/model/bundle.py#L1430-L1471) informed field dependencies and explicit derivations.
- [GeMTest](https://github.com/tum-i4/gemtest/blob/f13150ebf86ddf5e350dfba351381581beb23ddb/gemtest/metamorphic_relation.py#L454-L470) and [Metamorph](https://github.com/parag-labs/metamorph/blob/633dc686a04921b55e617b206a8395b2215dcd60/src/metamorph/engine.py#L37-L65) informed paired execution and applicability. The helpers above are independent implementations with no added runtime dependencies.
