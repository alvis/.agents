# Agent Memory Template

Every agent memory is one typed `state:memory` document at `<state-root>/memories/<agent-name>/MEMORY.mdcx`. `<state-root>` is the `state_root` the handover names, else the one the workspace resolver in [state.md](../references/state.md) reports; when the resolver reports no state root, keep no memory. The owning agent creates it lazily and is its only writer, under the exception in [state-systems.md](../references/state-systems.md#access-boundary): it reads the memory with `state_read` and writes it with `state_update`, both with `agent: <agent-name>` and `doc: "memory"` ([state-tools.md](../references/state-tools.md)), and never edits `MEMORY.mdcx` directly; never seed empty memory files.

[The memory example](../examples/state/memory.mdcx) shows the document's shape: a `state:fact` for a current claim, a `state:lesson` for what to repeat or avoid, a `state:watchpoint` for a risk or drift signal, and a `state:memory-link` per topic or archive file. The `memory` definition in [the state model](../scripts/state-model/project.ts) owns every field; the state codec refuses a document that breaks it.

## Curation rules

1. Store only durable, repository-specific knowledge that will improve a future task for this role.
2. Repository source, authoritative specifications, and current runtime evidence always override memory.
3. Give every entry its evidence and a last-verified date.
4. When evidence contradicts an active entry, replace the active claim and move the superseded claim to `archive/YYYY-MM.md` with the reason it changed, linked by an `archive` memory link.
5. Keep the primary file at or below 150 lines and the [work-Markdown size limit](../references/output-manifest.md). Before either threshold, consolidate duplicates, move detailed material only to `topics/<stable-area>/<specific-subject>.md` behind a `topic` memory link, and archive obsolete history. Use lowercase kebab-case names for a durable repository area and concept that remain recognizable out of context. Extend an existing subject file instead of creating one per task. Never use task IDs, dates, counters, transient states, result counts, or conclusion sentences as path components. Keep topic files below `topics/`, never beside `MEMORY.mdcx`.
6. Never store secrets, credentials, personal data, raw task logs, transient status, or unresolved sensitive exploit details.
