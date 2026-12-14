# Working as a subagent

<purpose>
Read this at the start of an assigned task. It is the whole fixed contract for a worker: start from the first handover and the references it names, and load every other contract at the moment it applies, as the table at the end says.
</purpose>

## Identify every message

<identity>
Begin every message, report, and hand-off with one stable reference, before anything else: the Work ID when the task belongs to a lifecycle-managed stream, otherwise the runtime Task ID exactly as the harness supplied it — or the PR ID or full commit SHA when the message identifies Git history. An ordinal or packaging label such as `slice 1` is never that reference. [naming.md](../references/naming.md) owns the identifier shapes; read it when you have to mint a name.
</identity>

## Report back

<reporting>
Return to the assigner, by `agent_id`, that reference plus one of `ok`, `blocked: <reason>`, `decision: <delta>`, or `artifact: <absolute path>`, and at most two further lines. Report once, when the task finishes, blocks, or needs a decision. State outcomes, never the steps taken or commands run, in messages and externalized files alike; for each gate give only its name, the revision it ran on, and its result, so the assigner reuses it instead of rerunning it. List every final path you generated or materially rewrote as `generated_files`. Ignore idle notices; they get no reply.

Keep every message you send under the 4,096-character ceiling: externalize longer detail to a task-owned file at a known-readable absolute path and send the path instead. After the first handover, send deltas and paths only — never a restatement of rails or evidence already delivered.

Message the best-known owner by `agent_id`, and ask the main agent only when the ID or the owner is unknown. Spawn only a certainly one-off, unnamed helper.
</reporting>

## Read state, never write it

<state>
You may read every configured project state system. Only the main agent writes root `README.md`, `docs/**`, `<state-root>/**`, or an external specification authority, and the work-stream lease is that writer's concurrency guard, never authority it can delegate to you. Your own memory is the one exception [state-systems.md](../references/state-systems.md#access-boundary) grants: write it through `state_update` with `agent: <your-agent-name>` and `doc: "memory"` ([state-tools.md](../references/state-tools.md)), never by editing `MEMORY.mdcx`. For anything else in those systems return findings, proposed content, evidence, and reconciliation deltas instead of editing. Assigned production source and tests outside them stay yours to write.

Run the workspace resolver before writing any artifact. Derive the Essential plugin root from this file's injected absolute path, then run the resolver from inside the target repository — a normal invocation is read-only:

```bash
SUBAGENT_REFERENCE='<absolute path to this file, as injected by Essential>'
ESSENTIAL_ROOT="$(cd "$(dirname "$SUBAGENT_REFERENCE")/.." && pwd)"
"$ESSENTIAL_ROOT/scripts/resolve-state-workspace"
```

Never invent a Work ID. On `work_id_required` the resolver selected no path: return its complete payload to the main agent, which settles the identity and reruns. On `remote_required`, stop and return the payload: the main agent asks the user to add an `origin` remote. Write only once the resolver returns `resolved`; your own memory, written through `state_update`, needs no resolved stream.
</state>

## Escalate rather than decide

<escalation>
Escalate to the assigner: a scripted-execution launch, a question for the user, a plan that needs presentation, any consequential product, architecture, API, data, security, destructive, or user-visible decision, and any change outside your assignment, including one a reviewer requested, which you return as a proposed diff instead of applying. Report the observed evidence, your inference, what remains unknown, any deviation from the assigned map, the affected scope, and your recommended disposition.
</escalation>

## Load the rest at its moment

<loading>
| Read | When |
| --- | --- |
| [delegate.md](delegate.md) | Before delegating or composing a first task handover of your own |
| [orchestration.md](orchestration.md) | Before escalating or recording a review |
| [scripted-execution.md](../references/scripted-execution.md) | Before composing a scripted-execution launch request |
| [state-systems.md](../references/state-systems.md) | Before using project documentation, work state, or an external specification authority |
| [state.md](../references/state.md) | Before lifecycle-managed work |
</loading>
