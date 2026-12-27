# Delegating work

<purpose>
Read this before dispatching a subagent or composing a first task handover. Whether to delegate, which substrate, scope, uncertainty, teammate retirement, and review responsibility stay in [orchestration.md](orchestration.md).
</purpose>

## Delegate well

<delegation>
- **Route to the best runtime specialist.** Inspect every available agent's description immediately before each spawn. Classify the requested action and deliverable from its verbs and acceptance criteria before matching subject area, tools, independence, and context: shared nouns do not establish ownership — implementing a component and designing it have different owners. Add no unrequested prerequisite stage because a specialist's workflow mentions one. Routing rows and collaboration edges are defaults, not limits; never invent an unavailable agent, and honor each description's "Must use" and "Use proactively" triggers.
- **Give full context once.** Compose the first task handover from "First handover" below, naming the standards and paths the worker needs — never ask it to find them.
- **Never narrow a capability's own steps.** A brief that routes work through a skill or capability, publication included, leaves that capability's steps intact, such as its draft state, review, monitoring, and readiness; it narrows one only by quoting the user's own words authorizing it. The recipient treats an unquoted narrowing as an inference and follows the capability.
- **One bounded task per subagent.** Give each worker one task with explicit scope and a stopping condition. Return discoveries outside that scope as findings; do not turn them into additional work. Estimate its context load before launching — base, files, tool output, generated output — and never hand a worker more than its measured remaining context can safely hold.
- **Parallelize justified dispatches.** Once delegation is warranted, batch independent tasks into one dispatch request; serialize tasks that need earlier results. Do not split bounded inline work merely because parallelism is possible.
- **Reuse a teammate for what only it knows, and address it only by `agent_id`.** Keep related work with a live teammate whose context the task needs and still fits, above all when briefing a replacement would mean writing that context out again: a written token costs several times what a reloaded one does. Spawn fresh when the task is unrelated to that context, when a follow-up such as a re-review during an in-flight fix would block the teammate, or when it has been idle for over 5 minutes and a short brief naming files, commits, or reports lets a new agent recover what the task needs. Five minutes is how long a Claude Code subagent's prompt cache lasts; after it, one message reloads the teammate's whole context at full price. Communication always targets the runtime `agent_id`; a role, `subagent_type`, configured name, or label is never an address.
- **Delegate continuing work directly when the owner is known.** Knowing the best teammate's `agent_id`, message it directly; knowing the teammate but not the ID, ask the main agent to resolve it; with no known owner, ask it to suggest one — it applies the reuse rule above to living teammates with matching folder or feature history, else spawns and returns a new named teammate's `agent_id`. Without a direct teammate-messaging capability, return the compact hand-off to the caller.
- **Synthesize.** Collect what returns, identify patterns, and consolidate it into actionable results.

For lifecycle work, apply [complete-plan reads](../references/state.md#complete-plan-reads) before dispatch and give the worker the resolved canonical paths plus applicable linked detail.
</delegation>

## First handover

<handoff>
This section owns the prompt interface; task-specific instructions add detail without restating or renaming its blocks. Put the stable reference alone on the first line — the Work ID, else the runtime Task ID, or a PR ID or commit SHA for Git history; an ordinal or semantic task label is never a substitute. [naming.md](../references/naming.md) owns the identifier shapes, read only when you must mint a new name. Then write one tag block per concern under the governance authoring standard's `AUT-BOUN-01`, each tag alone on its line and closed, with no Markdown headings:

```text
[stable-reference]

<goal>
[verifiable outcome, expected quality bar, and why it matters]
</goal>

<requirements>
- [mandatory deliverable, behavior, acceptance criterion, or required reference]
</requirements>

<boundary>
- [files, actions, permissions, or responsibilities the agent must not cross]
</boundary>

<directions>
- [non-binding hints that may help achieve the goal]
</directions>

<context>
Path: /absolute/path/to/work

<decisions>
- Adopt indexed event replay — decisions/event-model.mdcx
</decisions>

<recent-work>
- Parser migration landed; conversion remains — state/journal.mdcx
</recent-work>
</context>
```

Put mandatory behavior, acceptance criteria, and required standards in `<requirements>`; keep `<directions>` advisory. Name required standards as the `scan.md` paths selected under [standards.md](standards.md) for the work, never a domain pointer such as "follow React standards", and require the report to cite the rule IDs applied. Add a top-level block only for a concern the five do not hold, such as `<inputs>`, `<gotchas>` for known traps, or `<start>` for the first action. `<context>` extends the interface to fit the task: `<decisions>` and `<recent-work>` are standard nested blocks, and authors may add others such as `<inputs>`, `<risks>`, `<dependencies>`, or `<references>` without changing or duplicating the top-level blocks.

- `<decisions>` and `<recent-work>` may each hold several items, and `<recent-work>` excludes decisions.
- Each item summary contains 1–19 words; its label and path do not count.
- Omit an empty nested block rather than writing a placeholder.
- Where two or more items share a container, put an absolute `Path:` before them and give those items relative paths; use the deepest useful shared container. Nested blocks with different containers each take their own; an item with no shared container carries an absolute path.
</handoff>

## Keep messages disciplined

<messages>
- **4,096 characters is a hard ceiling.** Inspect the body of every dispatch and direct message, the first handover included; externalize detail before sending if it would exceed 4,096 characters. A lead or reviewer receiving an overlong inline body returns `blocked: externalize message` rather than adjudicating it.
- **Reference durable artifacts.** Put long evidence, decisions, and state in a task-owned file at a known-readable absolute path rather than pasting it inline; send the path plus at most two lines on what it holds and why it matters; the recipient chooses whether to read it. Never persist secrets or transient credentials.
- **Use terse deltas after dispatch.** Prefix every delta with the same stable reference the handover carried — never an ordinal such as `slice 1` — then prefer `ok`, `blocked: <one line>` with optional `need: <one line>`, `decision: <one line>`, `artifact: <absolute path>` plus one line, `hold: <one line>`, or `cancel: <one line>`. Do not restate rails, paths, or evidence already delivered.
- **Do not narrate lifecycle events.** Record idle, completion, and availability changes silently unless they alter the task; an idle-only notice gets no reply.
- **Minimize round trips.** Batch related decisions, keep at most one unresolved request on a task edge, and send again only for changed state, a blocker, a decision, or a requested result. Reconcile crossed messages once; ignore stale updates.
</messages>

## Name teammates

<naming>
Only the main agent assigns a configurable teammate `name` or label. Use `<short-name>-<role>-<task>` in lowercase kebab-case:

- Take the short name from the three preferences ending the role's description: `tech-lead` preferring Raj gives `raj-tech-lead-fix-auth`.
- Keep the role equal to the role-only definition name and the task an ultra-short verb-object. Give parallel tasks distinct semantic qualifiers (`…-audit-auth-api`, `…-audit-auth-ui`).
- Where a living teammate already uses the chosen short name, take another preference; add a numeric suffix only once all three collide.
- Configured names are human-readable labels, not addresses: capture the returned `agent_id`.
</naming>

## Nest only one-off

<nesting>
- Nesting is exceptional and one-off: consider it only where a subagent-dispatch capability exists and the helper's single returned artifact or summary ends the delegation. A leaf-by-charter never spawns, whatever the runtime supports.
- The nested call supplies its `subagent_type` (for example, `test-reporter`), task, context, and the supported model and effort launch settings selected below — never a configured name or standing nested teammate. If the runtime cannot set or expose the required pair, do not launch it as eligible.
- **Bound exceptional fan-out.** Declare a task-wide child-spawn budget before the first one-off nested spawn; default to three. Hand-offs to known `agent_id`s don't spend it.
- Continuing or collaborative work is not nesting: route it by `agent_id` under "Delegate well".
- Rely on the native nesting ceiling: keep no second depth counter, never delegate to an ancestor, and never reuse a sibling edge.
</nesting>

## Select model and effort

<staffing>
Apply this procedure to named roles, generic agents, nested launches, and reused teammates. [Model tiers and effort](../references/models.md) defines the axes and is the sole provider mapping.

1. Assess the anticipated lifetime task, including verification, likely repairs, and expected follow-ups. Choose Model Tier for framing and judgment, and Effort for investigation, dependent steps, and checking. Ordinary mixed work is Capable + Deliberate; focused recognition may be Capable or Expert + Instinctive. A search, a test or check run, and a cold read of a board are Capable, whatever model the caller runs on.
2. Take the maximum **independently** on each axis across task needs, the role's `requirements.model` and `requirements.effort`, and every anticipated skill's minimums. A skill floor is not a fixed launch setting.
3. A launch selecting Routine requires at least Deliberate, even if its skill minimum is Routine + Instinctive. A stronger model may run Instinctive and still satisfy that skill minimum. Resolve the pair through controls the active harness actually supports and set both explicitly where available, the model on every launch: an omitted model inherits the caller's, which is usually the most expensive one. On Claude Code the dispatch hook refuses an `Agent` call without `model`; pass the model that [the table](../references/models.md) gives for the selected tier. Preserve native API field names and restrictions; report an unsupported profile or unavailable control rather than silently substituting settings.
4. Record the portable profile, native settings, and task reason, distinguishing planned from observed execution. A missing or unexposed native value cannot prove eligibility. Before unexpected work exceeds either selected axis, reassign or relaunch at a suitable configuration; do not treat a warm agent's original launch as silently upgraded.

Check ownership against the *observed* model and effort when exposed, including main sessions and nested agents. If the harness cannot establish that both minimums are met, transfer the task to a qualified owner or report the unsupported control. [ALLAGENT.md](../hooks/ALLAGENT.md) owns the ineligibility handoff.

### Select a reviewer

Every independent reviewer runs one step above the work it reviews; a cold read of a board judges no work, so it stays Capable. Derive the reviewer's task needs this way, then resolve them through steps 2–4 of [Select model and effort](#select-model-and-effort):

- **Baseline.** Take the implementor's observed Model Tier and Effort, or the planned pair when observed settings are not exposed. With several implementors, take the highest tier and the highest effort among them independently. A human implementor gives no baseline; assess the review's own needs as step 1 does.
- **Step up.** Raise the tier one level at the same effort: Routine becomes Capable, Capable becomes Expert. An Expert implementor below Exhaustive keeps Expert and raises effort one level.
- **Ceiling.** For an Expert + Exhaustive implementor, use an Expert model at Exhaustive from another configured provider that can launch that profile, because a different model family has different blind spots. When no other provider can, use the same profile in a fresh agent carrying none of the implementor's context.
</staffing>
