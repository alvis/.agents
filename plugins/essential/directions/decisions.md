# Work-local decisions

<purpose>
Read this when creating, accepting, superseding, or dispositioning a work-local decision. Author each record from [the decision template](../templates/state/decisions/decision.mdcx) and write it through `state_update` ([state-tools.md](../references/state-tools.md)): replace every `{{…}}` placeholder, and delete each causal field (`supersedes`, `affects`, `invalidates`, `preserves`, `effectiveFrom`) and the Accepted Trade Offs section that does not apply. Causal fields name each target by ID or path and exact revision or hash: `supersedes` the replaced decision, `affects` the tasks, documents, or streams whose direction it sets, `invalidates` outputs, evidence, or approvals it makes stale, `preserves` prior outputs or approvals that stay current, and `effectiveFrom` the date effect starts when it differs from acceptance. Accepted Trade Offs lists only explicitly accepted costs, never unresolved risks (Impact) or rejected alternatives; [overviews](../references/overviews.md) owns `decisions.mdcx` reconciliation. Durable ADRs use [ADR authoring](adr-authoring.md) and [ADR supersession](adr-supersession.md).
</purpose>

## Record and supersede

<record>
The main agent writes decision children under the resolved work root and reconciles their overview and affected tasks under the [state lease](lease.md). A subagent returns proposed content, paths, and reconciliation deltas; it never writes the state root.

Never edit an accepted decision into its replacement. Create a successor naming the predecessor in `supersedes`; preserve the predecessor's content, change its status to `superseded`, and add the forward link `supersededBy: <successor>.mdcx`.
</record>

## Blast-radius sweep on acceptance

<sweep>
When the user accepts a decision, the main agent runs one sweep before any further dispatch:

1. Walk `affects` and `invalidates`. On each `done` task or recorded evidence, set `validity` to `stale` with the decision id as its reason — never change its status. Set affected nonterminal dependent tasks to `blocked` with `unblock: revalidate against <decision-id>`; preserve terminal `superseded` and `cancelled` tasks as history. The [work-state contract](../references/state-format.md#task-identity) owns the typed form.
2. Add remediation tasks (new IDs) only for invalidated closure that must be redone; `preserves` entries need no action.
3. Journal one `sweep` line naming the decision, the ids touched, and the evidence invalidated.
</sweep>

## Completion gate

<gate>
Work closes and retires only after every `accepted` decision has an explicit disposition, recorded in the stream's final `changes/` child alongside the promotion receipt:

| Question | Disposition |
| --- | --- |
| Constrains future architecture? | Promote to an ADR |
| Affects future product behavior? | Promote to a product decision record |
| Affects future creative/production work? | Promote to a production decision record |
| Only how this task was executed? | Retain in the work receipt |
| Temporary and expired? | Archive with the expiration reason |

A promoted record carries the [promotion front matter](retirement.md#promotion).
</gate>
