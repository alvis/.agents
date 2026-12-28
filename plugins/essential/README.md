# Essential

The backbone every other plugin depends on. Essential owns the cross-plugin **state lifecycle**: how work gets a durable identity, how its state survives crashes and machine moves, how decisions and approvals stay honest as reality changes, and how work retires without losing anything consequential. It also carries the research/decision skills and the agent installer.

## The contracts

Contracts load progressively: Claude Code and Codex inject the small `hooks/ALLAGENT.md`, `hooks/MAINAGENT.md`, and `hooks/SUBAGENT.md` entry points; everything else is read at the moment it matters. Once per session, `hooks/STOP.md` blocks with a state reminder. Grok delivers context through hooks alone, attached to the call after each session's one refused first call and later as PostToolUse context, and ignores `SessionStart`, `UserPromptSubmit`, and `SubagentStart` output.

| Reference | Read when | Owns |
| --- | --- | --- |
| `references/state-systems.md` | Before using project documentation, work state, or an external specification | The two required systems, optional external authority, access boundary, and specification selection |
| `references/state.md` | Before creating or rewriting any lifecycle-managed artifact | Resolver/bootstrap, main-agent lease and write protocol, journal discipline, overviews, reviews, spec freshness, promotion, retirement |
| `references/state-format.md` | When writing or changing a `state.mdcx` | Task table shape, stable IDs, mark/status pairs, DAG and roll-ups, change control, journal grammar |
| `references/truth.md` | Once per work stream | Six kinds of truth, the five constitutional rules, validity, `capability_id` |
| `directions/adr-authoring.md` | When creating, accepting, clarifying, or indexing an ADR | Identity, effective-record placement, authoring, clarification, the explaining board, and indexing |
| `directions/adr-supersession.md` | When replacing an accepted architectural choice | Successor creation, archive placement, historical preservation, and index updates |
| `directions/adr-review.md` | When finding the ADRs that govern a change, checking ADR integrity, or reading history | Search by meaning, records that bind all work, integrity review, and targeted archive inspection |
| `templates/state/decisions/decision.mdcx` | When preparing a work-local decision | MDCX front matter, causal fields, and section placeholders |
| `directions/backlog.md` | When work surfaces an issue outside its goal, and when that work lands | Capture, item and index format, adoption, after-landing triage, issue-text privacy |
| `templates/state/backlogs/backlog.mdcx` | When recording a backlog item | MDCX front matter, history, and section placeholders |
| `directions/decisions.md` | When accepting/superseding/closing work-local decisions | Blast-radius sweep, supersession, decision completion gate |
| `references/approvals.md` | When recording approvals or durable claims that age | The approval binding tuple, freshness metadata |
| `references/anchors.md` | For non-git anchors or cross-stream initiatives | Anchor declarations, adapter contract, initiative manifests |
| `./directions/lease.md` | On `lease_lost`, when bootstrapping a stream, or before writing a file the state tools do not own | Whose lease may be taken and when, the main-agent-only first-use bootstrap, files written outside the tools, release moments |
| `references/overviews.md` | When reconciling lazy overviews | Proposals-vs-changes, child statuses, deviation provenance |
| `references/reviews.md` | When writing review artifacts | The seven review areas plus plugin-namespaced areas, finding lifecycle |
| `references/spec-lifecycle.md` | When materializing or revalidating specs | Mirrors, freshness sweep, completion verification |
| `references/durable-documentation.md` | Before writing versioned project documentation | Entrypoint authority, capability/domain content, template ownership, terminology, migration |
| `references/work-memory-topology.md` | When creating, or locating work files | Commented state-root file map |
| `references/state-model.md` | When reading or writing typed MDCX state | Document kinds, entity blocks, refs, links, and the executable schema authority |
| `references/state-tools.md` | Before reading, searching, or changing MDCX work state | What the four state tools' definitions leave out: ops, intents, effects, replies, caller rules, and recipes |
| `references/state-recovery.md` | When a state call got no answer, was blocked, or landed only in part | Resending keyed writes, lost leases, interrupted parks and plan saves, unidentified Codex calls, receipt retention |
| `references/local-retrieval.md` | Before searching the repository's own docs, code, or work state for evidence | The `qmd-index ensure` gate, collection choice, typed qmd queries, opening hits before citing, workspace-change search, the `rg` fallback |
| `./directions/change-control.md` | On a mid-execution finding | Task-local / plan-level / spec-level routing |
| `./directions/retirement.md` | When promoting, parking, or retiring | Promotion provenance, idle-stream parking, retirement gates |
| `./directions/subagent.md` | At the start of an assigned subagent task | The whole worker contract: stable reference, report shape and ceiling, read-only state and resolver gate, escalation, ineligibility transfer |
| `references/output-manifest.md` | When returning a `generated_files` manifest, or writing Markdown into the state root | Manifest shape, the 16,384-byte work-Markdown rule the writer observes, the general length rule |
| `./directions/delegate.md` | Before dispatching a subagent or composing a first task handover | Specialist routing, required prompt fields, extensible Context, message ceiling, teammate naming, nesting, model and effort selection |
| `references/models.md` | When interpreting portable minimums or native profiles | Model Tier, Effort, task shapes, provider mapping |

Templates: `templates/memory.md` (agent memory), `templates/docs/*.template.md` (shared durable directory entrypoints), and `./templates/initiative.md` (Essential's initiative-domain semantic authority). Domain plugins own their own semantic templates.

## The tools

- **`scripts/resolve-state-workspace`** — resolves the work identity and paths, enforces symlink/traversal safety, and performs the main-agent-only no-clobber bootstrap of `goal.mdcx`, `state.mdcx`, `state/working.mdcx`, and `state/journal.mdcx`.
- **`scripts/state-lease`** — the on-disk main-agent lease (`ensure | acquire | heartbeat | release | status | takeover`). The file stores only the token's SHA-256 digest, so reading it never confers the lease; exactly one live token may write main-agent-owned state; a live foreign lease is never replaced; an expired foreign lease yields only to an explicit, journaled takeover.
- **`scripts/state-write`** — the lease-verified write path: verifies the presented token, refuses free/expired/foreign leases, renews a lease whose heartbeat has aged, and applies the temp-write + rename (a write in place where the filesystem refuses rename-over) in one call, so a working main agent can never expire its own lease by working. The state tools use the same writer (`scripts/state-tools/lease-write.ts`) in their own process.
- **`skills/doctor/scripts/state-doctor`** — read-only state-root structural checker for stream and overview findings. [The doctor skill](skills/doctor/SKILL.md) owns when and how to invoke it and repair findings.

## Skills

| Skill | Use when |
| --- | --- |
| `essential:discover` | Every decision, explanation, and status answer as an interactive board, plus finding material unknowns before planning: blindspot passes, brainstorms, interviews, multi-round planning interviews, reference extraction, disposable prototypes. A decision converges under its [decide contract](skills/discover/directions/decide.md), which records the approved decision with causal metadata and hands off to the owner. |
| `essential:plan` | Planning a delivery from overview to subtasks: runs each plugin's `research` skill, settles unknowns through `essential:discover`, writes charter, milestones, and subtasks, and re-plans work found mid-build. |
| `essential:deep-research` | Multi-source fact-finding with adversarial claim verification and citations. |
| `essential:autoresearch` | Metric-driven optimization loops (define metric → evolve candidates → verify → mutate). |
| `essential:handover` | Pausing work: persists all stream state, updates the global overview, releases leases. |
| `essential:sync` | Writing delivered work back to external trackers and design documents: task status, deviation comments, and approved document edits. |
| `essential:finalize` | Closing out finished work: invokes every applicable end-of-work skill from any plugin, such as `coding:finalize`, or records the work stream's completion when none applies. |
| `essential:takeover` | Resuming paused work from the on-disk work directories: checks leases, resolves blocking decisions, and drives streams to their success criteria. |
| [`essential:doctor`](skills/doctor/SKILL.md) | Structural diagnosis and scoped repair of the state root. |
| `essential:handoff` | A zero-context cross-domain orchestration plan another agent can execute verbatim. |
| `essential:install` | Installing or refreshing native specialist agents. |
| `essential:uninstall` | Removing owned agents while preserving edited or unrelated files. |
| `essential:install-output-styles` | Installing bundled Claude Code output styles into `~/.claude/output-styles/`. |
| `essential:install-statusline` | Installing the bundled Bullet Train statusline. |

## How state stays trustworthy

- **Append first, reconcile second.** Every transition lands in `state/journal.mdcx` (with actor `capability_id`, `rev:<N>`, event type, and what it invalidates) before tables update; crash loss is bounded to one line.
- **One writer.** The lease holder alone writes `goal.mdcx`, `state.mdcx`, `state/*.mdcx`, overviews, and `review.mdcx`; workers return deltas.
- **Done stays done.** Invalidation sets a task's `validity` to `stale` with a reason and spawns remediation tasks; history is never falsified.
- **The state root becomes disposable only after durable promotion and closure.** It is not byte-reconstructible. Decisions, approvals, artifact identities, unresolved risks, and reusable conclusions need durable carriers first; back up `~/.agents/states/`.
