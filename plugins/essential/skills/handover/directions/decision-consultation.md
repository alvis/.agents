# Decision consultation

<purpose>
Consult every unresolved material architecture, technology, product, security, data, migration, configuration, or scope decision before handover. Low-impact reversible assumptions may remain as `state:note` risk entities in `state.mdcx` only with evidence, impact, and a recheck trigger.

For each decision, present context and viable options with tradeoffs, always including:

- **Perform research** — dispatch bounded research using [delegate.md](../../../directions/delegate.md), with the unresolved decision and evidence paths in Context. The researcher returns bounded proposed content and evidence; the main agent stores the lowercase child under `proposals/` with status `open`.
- **Defer decision** — record owner/deadline, blocked tasks, and a pivot signal.

Process outcomes:

- Finalized: the main agent prepares the record from [the decision template](../../../templates/state/decisions/decision.mdcx) and follows [the decision lifecycle](../../../directions/decisions.md) for writing, acceptance, supersession, and reconciliation.
- Research: a delegated researcher returns the proposed child content, headline, status, and evidence; the main agent writes the `proposals/` child and reconciles `proposals.mdcx`.
- Deferred: the main agent keeps the question, options, recommendation, owner/deadline, and affected blocked tasks as a `state:question` in `state/unresolved.mdcx`; it creates a decision child only when durable decision history already exists.

If the user is unavailable, defer rather than decide. Batch five or more questions by dependency, placing blockers first. Every created or materially rewritten child belongs in `generated_files`; never update `state/working.mdcx` from a delegated decision/research subtask.
</purpose>
