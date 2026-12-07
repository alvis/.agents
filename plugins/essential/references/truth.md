# Truth model

Read this once per work stream, alongside the state lifecycle. It defines what kind of truth each artifact carries and the rules that keep a moving project from drifting.

## Six kinds of truth

| Kind | Question it answers | Carried by |
| --- | --- | --- |
| Contract | What are we trying to make now? | `goal.mdcx`, canonical specs, briefs |
| Decision | Why this, and what replaced the old choice? | `decisions/`, ADRs, product/production decision records |
| Execution state | What is happening right now? | `state.mdcx`, `state/*.mdcx`, overviews |
| Evidence | What was verified, against which exact inputs? | task `evidence` attributes, `reviews/*.mdcx`, receipts |
| Artifact | What was actually produced? | outputs identified by revision or hash |
| Memory | What reusable lesson may help future work? | agent memory (`templates/memory.md`) |

Never let one kind impersonate another: a completed task is execution history, not proof its result is still valid; a passing test is evidence about one revision; an accepted decision is history, not necessarily the current contract; memory is a hint, never current project truth.

The state root is the **operational projection** of the work — the richest view of it, but not the record of record. Records of record are versioned `docs/` and external anchors (task, PR, Notion). Every event that [the persistence rule](state.md#persistence-and-the-main-agent-lease) defines is stored in the journal and its owning state, decision, or discovery file when it happens; steps are never stored on their own. The projection is not byte-reconstructible. It becomes disposable only after accepted decisions, approved contracts, artifact identities, unresolved risks, and reusable conclusions have durable carriers and closure is recorded.

## Constitutional rules

1. Never edit an accepted decision into its replacement — supersede it.
2. Never approve an artifact without naming its exact revision or hash.
3. Never treat `done` as synonymous with `current`: status is history, validity is now.
4. Every derived artifact names the exact inputs it was derived from.
5. Deleting the state root must never erase an accepted decision, approved contract, published artifact identity, or unresolved critical risk.

## Validity

Validity is a dimension orthogonal to task status: `current` (default, unwritten), `stale`, or `unknown`. A `done` task is terminal history and never flips back; when reality invalidates its result, set its `validity` to `stale` with the reason or superseding id, in the typed form [state-format.md](state-format.md#task-identity) owns, and add new remediation tasks with new IDs. Recompute only what the changed truth touched — never restart everything, never falsify history.

## Capability identity

Actors record a stable `capability_id`: `<plugin>:<skill>` for skill-driven work, or the reserved `pm`, `user`, `worker:<role>`. Display names may change; recorded identity does not.
