# Work-memory documents

Handover writes typed MDCX state. `essential:scripts/state-model.ts` owns every attribute, entity, and ref pattern, and `essential:examples/state/` holds one valid document per kind; copy an example's shape, never invent a field, and write every document through the state codec so it validates before it lands. This file names only what handover puts where. All timestamps are one real UTC ISO-8601 value.

## `goal.mdcx`

The charter owns goal, scope, success criteria, workspace anchors, and every specification anchor; `state.mdcx` never restates them. Handover reconciles only its `specification` attribute from the source gathered in step 3 ([state-format.md](../../../references/state-format.md#specification-provenance) owns its meaning) and leaves the approved charter otherwise untouched: its `revision` changes only on explicit user approval, recorded under [approval binding](../../../references/approvals.md) and journaled in `state/journal.mdcx` and `state/revisions.mdcx`. A stream without `goal.mdcx` has no charter yet; handover records that as a blocker and never writes a charter the user did not approve.

## `state.mdcx`

| Handover content | Where it lands |
| --- | --- |
| Phase, blocker, revisions, sync and review state | root attributes `phase`, `blockedOn` (only when stopped), `planRevision`, `stateRevision`, `syncState`, `reviewState` |
| Continuation | root attributes `currentTask`, `nextOwner`, `nextAction`, and `continuationIntent` — a capability-level work type such as `specification-led implementation`, never a fixed skill name |
| Source anchor — the revision the work assumes | root attribute `repositoryRevision` |
| Outstanding proposals | root attribute `pendingProposals`, one link per `proposals/` record awaiting approval or approved but unimplemented |
| Context: current scenario, related decisions, related recent work | `state:preamble` entities; the content follows [Making plans](../../../directions/plan.md) |
| Every parent and subtask | one `state:task` entity each; `essential:references/state-format.md` owns identity and roll-up |
| Decisions, dependencies, blockers, risks, pivot signals, evidence | `state:note` entities by `topic`, linking the owning record rather than copying it |
| Assumptions and known issues | `state:note` entities of topic `risk`, each naming its verification or corrective task |
| Submission and completion receipt | the `submission` and `completion` entities, once the phase calls for them |

File substates (completed, `need-draft`, `need-completion`, `need-fixing`, `need-testing`, `need-linting`, `need-refactoring`, blocked) are execution detail: record path, substate, remaining action, evidence, and blocker in `state/discovery.mdcx` observations, not in the registry.

## `overview.mdcx`

The global index beside `works/`: one `state:stream-row` per work stream, so a single read shows all outstanding work and which checkout each is worked in. Handover upserts only the rows of the streams it refreshed and preserves every other entity and the authored preamble byte-for-byte. Every row attribute's derivation, the `nextAction` budget, the `lastProgress` rule, and the order live in [overviews.md](../../../references/overviews.md). `stateSystems` is a presence inventory only: never put a URL, revision, mirror, or local path there; stream anchors belong in `goal.mdcx`. When creating a brand-new overview, fill the goal and requirements preamble from user intent, or leave it for the main agent to resolve — never invent it from stream files. Copy recent `state:landed` entries from [completed-work history](../../../references/overviews.md#completed-work-history); handover never authors them.

## `state/working.mdcx`

`focus`, `handback`, `nextAction`, the current `tasks` (links into `../state.mdcx`), and `fastPaths` only. Aim at approximately 4,096 bytes by editing, not a gate. Never include the full plan, history, completed inventory, copied spec, or review findings.

## Lazy record indexes

`proposals.mdcx`, `changes.mdcx`, `decisions.mdcx`, and `design.mdcx` are `record-index` documents created with their first record and retained until work closes. Each row links one record; every derived value comes from the linked record, so never copy record detail into an index.
