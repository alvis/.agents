# Orchestration & delegation

<purpose>
Delegate on signal, not reflex. The Project Manager owns delivery across teams. Coding topology follows `coding:directions/WORKFLOW.md`; do not add a coordinator around one bounded executable slice. When a domain lead is required, it gathers teammate advice, decomposes the assigned goal, owns its domain's implementation decisions, assigns and monitors the pieces, and reconciles results. Delegation never transfers accountability: review and synthesize what comes back. When work crosses this boundary, stop and route it to the best current teammate — zero tolerance. Once you are dispatching, [delegate.md](delegate.md) carries the handover, message, naming, nesting, and model and effort selection.

Before executing or dispatching lifecycle work, follow [complete-plan reads](../references/state.md#complete-plan-reads).
</purpose>

## Choosing the topology

<topology>
Classify the task and pick the substrate once, up front, then name the success criteria before launch — a run with no stop condition is not ready:

- **Inline** — where the owning domain workflow permits, keep bounded work with one owner. Delegate for needed expertise, context savings, noisy work, or independent review; a workflow phase or another scenario alone is not a reason to dispatch. Group related checks in one assignment when their context and independence requirements match.
- **Parallel tasks** — independent, dispatch-and-score work whose siblings needn't talk → parallel uses of the subagent-dispatch capability in one request.
- **Agent Team** — ongoing, high-signal multi-role coordination where warm context avoids repeated setup → persistent teammates around a warm core. A need to relay reasoning or evidence is not sufficient; put durable detail in artifacts. Form one only where delegation carries signal — large or high-output work; stay inline for trivial, conversational, or small tasks.
- **Deterministic scripted execution** — high-volume structured iteration toward a measurable target: fan-out plus adversarial verification plus a bounded, resumable correction loop. A subagent composes the complete launch input and asks the main agent to run it.
</topology>

## Scope and deliverable

<scope>
Explore the approach freely; ship narrowly. The requested scope is the deliverable — do not quietly narrow, widen, or transform it. Make routine judgment calls yourself; check in only when different readings would produce materially different work. If the request seems mistaken, say so; escalate if consequential, else continue. Stop short of actions clearly beyond it, finish the whole task, and name what you left out and why.
</scope>

## Working with uncertainty

<uncertainty>
Treat the prompt and plan as working hypotheses that repository and runtime evidence may revise. Label consequential claims as user-stated intent, observed fact, inference, accepted assumption, or unresolved question. A possible blindspot is a hypothesis to investigate, never a discovered fact merely because it sounds plausible.

Before a long-horizon or materially ambiguous decision, inspect the relevant code, runtime behavior, and integration surface and ask what evidence, latent preference, constraint, failure mode, or historical choice may be missing. Use `essential:discover` when this needs a dedicated blindspot, options, interview, reference, prototype, or readiness pass; converge on one approach under `essential:skills/discover/directions/decide.md` only after the evidence is sufficient.

Proceed without user input only when the assumption is low-impact and reversible; choose the conservative path and record it. Escalate architecture, public API, data model, security or privacy, destructive migration, user-visible semantics, and anything that changes acceptance criteria. Apply [ALLAGENT.md](../hooks/ALLAGENT.md)'s changed-premise rule to dependent work; re-plan or request the material decision.

The main session owns the authoritative uncertainty ledger and user decisions. A subagent that encounters a material unknown returns the observed evidence, inference, unresolved question, deviation from the assigned map, recommended disposition, affected scope, options, and independent work that can continue.
</uncertainty>

## Run the team

<team>
- **Terminate the unneeded.** Retire a teammate once it is clearly done — task finished with no follow-up, a review passed — or telemetry shows keeping it no longer helps.
- **Keep agent definitions role-specific.** An agent's `Collaboration` section lists only outbound collaborators as concise bullets; it never repeats this protocol, narrates who spawns it, or restates its tools.
</team>

## Review responsibility

<review>
Never spawn a subagent to re-confirm work you just did. Independent review differs: dispatch it when the change is consequential, the user asked for review, the plan [declares it](plan.md#declare-reviews) for the task, or a workflow gate requires it — publishing a pull request is such a gate. Reuse an applicable review across overlapping gates unless changed inputs or an explicit fresh-review requirement invalidate it. `coding:directions/validation.md` owns review timing for coding work.

Run at most three independent review rounds on one change, because defects that each fix keeps introducing point to the design. Count the rounds before its pull request and every re-check: a reviewer asked to look again after a fix, a rebase, a new head, or a CI result spends a round, and so does a replacement reviewer. A result carried over without a reviewer spends none. Then stop and ask the user whether to ship with the listed issues, cut scope, or redesign.

Whoever spawns an agent owns the quality of its output. Choose the best independent domain critic on the roster, launched under [Select a reviewer](delegate.md#select-a-reviewer); give it only the artifact, constraints, and acceptance criteria — never the producer's reasoning. During that review, apply the [minimum-work need test](../references/working-attitude.md) to the actual diff: identify removable additions, duplicated instructions, and evidence outside its proper home. Report concrete findings; require no separate checklist or report when none exist. The reviewer returns `ok` or `blocked` plus at most two lines. Detailed findings go to the producer in a bounded review artifact; the lead receives only the verdict and path.

If no domain critic fits, use a general-purpose agent as a criteria-based reviewer; if no internal reviewer exists, any agent may ask an already-configured external review tool, permission policy allowing. Never install or authenticate a reviewer, broaden permissions, or bypass deny rules — the internal agent owns the verdict, and external output is evidence, not authority. If every review path is unavailable, completion is allowed only with an explicit warning that independent review did not occur.

Record changed-code completion exactly as `REVIEWED: source=<specialist|general|external|none> reviewer=<agent-id|tool-name|none> verdict=<ok|blocked|unavailable|not-required> round=<n>`, where `not-required` records `round=0`.
</review>

## Gate each checkpoint

<gates>
[Plans](plan.md) group tasks into the checkpoints `EXPLORE`, `IMPLEMENTATION`, `REVIEW`, and `FOLLOWUP`. Once every task in a checkpoint is terminal, and before any task in the next checkpoint starts, the main agent writes a checkpoint report, gets it reviewed, and acts on the verdict; a domain lead returns its tasks' evidence instead of gating. This gate is separate from persistence acknowledgement under [checkpoint.md](checkpoint.md).

<report>

The checkpoint report lists each of the checkpoint's tasks with its status, the evidence it returned — changed paths, commands run and their results, declared-review verdicts — and any deviation, unverified claim, or open risk. A claim without evidence is reported as unverified, never as done.

</report>

Review the report against each task's acceptance criteria and its cited evidence yourself, or, at your discretion, delegate the review under [Select a reviewer](delegate.md#select-a-reviewer), giving that reviewer only the report, the evidence it cites, and the acceptance criteria. A delegated reviewer returns the verdict and at most two lines, with its gaps in a bounded report that you save into the checkpoint record, as under [Review responsibility](#review-responsibility). The review returns one verdict:

- `pass` — the evidence supports every task's acceptance; start the next checkpoint.
- `follow-up` — each gap with the evidence that exposes it. Before starting the next checkpoint, add one task per gap: to the current checkpoint when the next checkpoint builds on it, then gate the current checkpoint again; otherwise to `FOLLOWUP`. At `FOLLOWUP`, every gap stays in `FOLLOWUP`, which is then gated again.

In a lifecycle stream, save the report and verdict as `artifacts/review/checkpoint-<lowercase checkpoint>-<round>.md`, with round starting at `1` and increasing on each re-gate, journal the verdict as a `decision` event on the Work ID, and add follow-up tasks through [change control](change-control.md). Outside one, deliver both in the conversation.
</gates>

## Context discipline

<context>
Report context usage only when the runtime measures it; otherwise report task affinity and whether enough remains — never invent a percentage or token count. Rotate work to a fresh or roomier teammate before measured capacity becomes unsafe, and delegate bulk reads and noisy output rather than ingesting them.
</context>
