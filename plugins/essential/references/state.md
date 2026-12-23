# State lifecycle

Read [state-systems.md](state-systems.md) before working on any project, then read this contract before lifecycle-managed work. Local state is the working memory and project-management record throughout the work lifecycle. This contract defines its paths, ownership, and promotion.

The **state root** — `~/.agents/states/<host>/<path>/`, resolved from the repository remote — is where all local state lives, outside every checkout and shared by every Git worktree and jj workspace of the repository. Every state document is typed MDCX ([state-format.md](state-format.md)); read, search, and write it only through the four state tools ([state-tools.md](state-tools.md)), because the state guard refuses raw access. Other files write `<state-root>/works/<work-id>/…` and `<state-root>/overview.mdcx` and link here instead of re-explaining. Domain skills own artifact content; Essential owns this cross-plugin lifecycle. All lead-role agents must read [truth.md](truth.md) once before working on any project: it defines the kinds of truth these artifacts carry, the constitutional rules, validity, and `capability_id`. Per-moment detail lives in the references named below; read each when its moment arrives, not before.

## Resolve the workspace first

The injected instruction gives the absolute path to this file. Derive the Essential plugin root from that path, then run the resolver from inside the target repository:

```bash
STATE_REFERENCE='<absolute state.md path injected by Essential>'
ESSENTIAL_ROOT="$(cd "$(dirname "$STATE_REFERENCE")/.." && pwd)"
"$ESSENTIAL_ROOT/scripts/resolve-state-workspace"
```

A normal invocation is read-only; `--bootstrap` is the explicit main-agent-only creation mode below. The resolver chooses identity in this order: explicit `--work-id`, `STATE_WORK_ID`, a work directory matching the Git branch/jj workspace label, then a sole existing workspace-local work directory only when the workspace label is generic or unavailable. Branch and workspace names may identify existing work but never create a new identity; `work_id_source` records the choice. Resolver output identifies a candidate location, not charter ownership. On `work_id_required`, no work path is selected: a main-agent caller follows [establish-work-stream.md](../directions/establish-work-stream.md), selects contextually, and reruns with `--work-id`; a subagent returns the complete payload to the main agent. Nobody treats a detached checkout or generic `main`, `master`, `trunk`, or `default` label as a new identity. The resolver's `--help` enumerates every output field; the essentials:

- `durable_root` is the active workspace root for versioned project documents; it follows the tree the caller is working in, and is where `docs/` promotion lands.
- `state_key` is `<host>/<path>` from the remote; `state_root` is `~/.agents/states/<state_key>`, and `work_dir` is always `<state-root>/works/<work-id>/`, whichever tree the caller is in.
- Work state is centralized, never per-tree, and never committed: every tree reads the same state root. Two trees must not run the same stream concurrently — that is what the main-agent lease enforces.

On `remote_required` the repository has no usable network remote, so no state root exists: every worker stops and returns the payload, and the main agent asks the user to add an `origin` remote, then reruns the resolver. On `legacy_stream` the selected stream holds `state.md` and no `state.mdcx`, so it is legacy and handled by hand [under the lease](../directions/lease.md#writing-under-the-lease): the resolver bootstraps nothing beside it, every worker stops and returns the payload, and the main agent reads and edits the named legacy paths directly. Nothing MDCX is written until the status is `resolved`.

A state command whose operation needs MDCX exits 6 with a `legacy_stream` result when its target is or stands beside a legacy `.md` document ([state-format.md](state-format.md#read-and-write-through-the-codec)); a command that lists streams lists it as legacy and carries on.

### First-use work-memory bootstrap

For substantial work, follow [establish-work-stream.md](../directions/establish-work-stream.md) before the first-use bootstrap. It owns contextual identity selection, charter-safe reuse, the three intent checks, workspace selection, and their order. After its gates are settled, this lifecycle owns the resolved state paths; [lease.md](../directions/lease.md) owns the bootstrap call, no-clobber semantics, initial content, and returned paths that enter `generated_files`.

## Canonical topology

Version-controlled documentation follows the active working tree; local state lives only in the state root. Their complete trees have one owner each: [durable-documentation.md](durable-documentation.md) and [work-memory-topology.md](work-memory-topology.md). This lifecycle links to them and does not repeat either tree.

## Deterministic names

Read [naming.md](naming.md) before naming a work stream, branch, or generated document. It owns every shape and collision rule. A Work ID is a type-free, stable identity selected by the main agent after charter ownership and collisions are settled; it is never renamed or reused.

## Work memory

### Global overview (`<state-root>/overview.mdcx`)

The state root carries the single global `overview.mdcx`: an authored goal and requirements preamble, the questions waiting on the user, the project-level state-systems presence, then one row per work stream. Every stream's state sits under the same `works/`, so this is an index over local state, not a cross-tree aggregator; each row's `location` records **which checkout each stream is worked in**, one tree per stream. Every row attribute derives from each stream's own documents, so a stale row is rebuilt by re-reading them; the preamble is not. Environment claims and known traps are not preamble — they live beside the overview in `environment.mdcx` and `traps.mdcx`, because they change when the repository does, not when a stream advances. The main agent updates the overview whenever a stream's phase changes or it becomes blocked or unblocked — in particular at handover — and [checks the streams an overview write names stale](../directions/stale-streams.md) for forgotten updates. Each row attribute's derivation and the complete domain-grouped history beside the overview live in [overviews.md](overviews.md).

`stateSystems` records that version-controlled documentation and local operational state are available and whether an external specification authority is `configured`, `none`, or `pending`. It holds no specification URL or revision; each stream's exact anchors live only in its charter's `specification`.

A row's `documentations` may hold durable `docs/` links and capability references, but never specification links.

### One stream at a time

Work **one** stream to completion before starting another: at most one stream sits at phase `working` or `reviewing`. A `reviewing` stream holds that slot even while it waits, since a verdict can send the work back, and being blocked never frees it. Finished execution sets phase `reviewing`, not a terminal state, unless the work already landed; `completed` needs the stream's applicable landing evidence, never the author's say-so. Coding work lands by merge or presence on the default branch. Non-coding work lands by explicit acceptance plus durable promotion or an evidenced `not required` promotion receipt. A reviewing stream may be blocked on that external landing or acceptance wait after every required leaf is done; completion clears that resolved submission blocker and retains only independently unresolved blockers. Read [stream-completion.md](../directions/stream-completion.md) when a stream finishes or is settled; it routes completed-work retrospective publication.

### Complete-plan reads

For split approvals, the complete plan spans `goal.mdcx` (goal, requirements, scope, success criteria, charter metadata), root `state.mdcx` (context, canonical task registry, execution metadata), and root `plan.mdcx` (direction and remaining approved detail). Before initial execution, orchestration or dispatch, review, handover, or takeover, read all three and the linked detail applicable to the next action. A compact handoff or runtime goal never replaces these reads. `state.mdcx` remains the sole task authority; optional `state/plan.mdcx` only expands existing task refs and cannot redefine them.

[Approved-plan persistence](../directions/approve-plan.md) owns the verified three-file publication gate and immutable full approval evidence. A pending event blocks execution until recovery completes. Root `plan.mdcx` retains the approved remainder until a newly approved publication replaces it. Workflow-authorized route adjustments belong in mutable `state/` detail keyed by existing task refs, linked from `state.mdcx` and recorded in `state/journal.mdcx`; include those adjustments in complete-plan reads without editing the approved remainder. Do not invent a missing root `plan.mdcx` or rewrite historical approval evidence on read.

### `goal.mdcx`

`goal.mdcx` is the work stream's charter: the goal, scope and non-goals, numbered success criteria (`sc-1`, `sc-2`, …) each with expected acceptance evidence, specification provenance, and the stream's workspace anchors (the resolved git/jj workspace by default; other kinds per [anchors.md](anchors.md)). Its `revision` is bumped only on explicit user approval and journaled — the charter separates what "done" means from where the work stands, so status churn can never drift the definition of success. For a Notion-backed contract the canonical specification wins every conflict, and charter drift after a new base is a user decision, never a silent edit. Task acceptance, `changes/` records, and `reviews/alignment.mdcx` findings link criteria as `goal.mdcx#sc-N` so closure is checkable.

### `state/working.mdcx` and `state.mdcx`

`state/working.mdcx` is a temporary, narrow lens on what is being worked on now — current focus, handback point, and fast paths only; the main agent is its only writer; aim for ~4,096 bytes editorially, with no mechanical gate. A subagent reads it only for current-work navigation and reads `state.mdcx` for resume, planning, alignment, or when explicitly assigned; it reports paths, evidence, and state deltas to the main agent and never edits main-agent-owned work memory.

`state.mdcx` is the complete resumable execution context and task registry: the stream's phase and what it is blocked on, its completion receipt once it has one, decision, dependency, blocker, risk, and evidence notes, review state, repository revision, and sync state. It relies on the charter rather than restating it, carries `planRevision` (each bump appends what, why, approver, and specification base to `state/revisions.mdcx`), the monotonic `stateRevision`, and `pendingProposals` linking every `proposals/` record awaiting approval or approved-but-unimplemented, kept current the moment a proposal changes. Detail lives in semantic `state/*.mdcx` documents; `state.mdcx` links rather than copies. Every state document follows [the work-state contract](state-format.md) and is read and written through the state codec, which validates it; a document the codec refuses is routed to `essential:doctor`, never judged by eye.

### Persistence and the main-agent lease

Persist state per event, never per step — append first, reconcile second. The moment a task changes status, a decision is made, a revision is approved, or a sync event lands, the lease holder appends one journal event ([the work-state contract](state-format.md#change-control-and-history)) and then reconciles the affected entities. Steps inside a task — edits, commands, gate runs, intermediate teammate results — are not events: leave `state.mdcx`, the journal, `state/working.mdcx`, and `spec/` untouched until the next event. When one result carries several events, write them together and reconcile the affected entities once. The journal is append-only; the task registry in `state.mdcx`, the lazy record indexes, and `overview.mdcx` are views over it, so suspected drift is settled by re-reading the journal. State in the state root is the operational projection of the work, not the record of record: deleting it may cost convenience and execution detail, but must never erase an accepted decision, approved contract, published artifact identity, or unresolved critical risk — those live in versioned docs and durable promotion records; every event, with any discovery made since the last one, lands in the journal and its owning file. This discipline bounds crash loss to the in-flight task. A worker without the lease returns its status change and evidence in its output manifest; the lease holder reconciles it on receipt.

Track material-change obligations and acknowledge completed persistence through [checkpoint.md](../directions/checkpoint.md); Stop requests recovery only for pending owned work.

The main agent holds the work item's lease and is the sole writer anywhere under the state root. It never grants this authority to a reviewer or other subagent. Subagents return proposed child content, paths, evidence, and reconciliation deltas; the main agent applies them. The lease is on disk, not just convention — never write under a live foreign lease, and claim an expired lease only by explicit takeover, journaled as a `lease` event. The state tools take, verify, and renew the lease and bump `stateRevision` on every write, so send the write directly; [lease.md](../directions/lease.md) owns a lost lease and the files those tools do not write.

### Overviews, decisions, and reviews

Create `proposals.mdcx`, `changes.mdcx`, `decisions.mdcx`, or `design.mdcx` with the first record in its folder and reconcile them per [overviews.md](overviews.md) — including the proposals-vs-changes distinction, canonical record statuses, and deviation provenance. Author decision records from [the decision template](../templates/state/decisions/decision.mdcx) and follow [their lifecycle](../directions/decisions.md). Reviews follow [reviews.md](reviews.md): `review.mdcx` rolls up the seven canonical review areas plus any plugin-namespaced areas, and work closes only when the roll-up agrees with every detail.

## Specification lifecycle

An explicit local path, approved inline candidate, or selected Notion identity may supply a specification; inline prompt text is evidence only until it becomes an approved candidate in the active work's `spec/`. Neither path claims a Notion round trip. Spec freshness is checked only at named gates — initial materialization, missing or mismatched evidence, before review, and at completion or publication; never per step or dispatch — and a changed base triggers the revalidation sweep. Mirrors, materialization, the sweep procedure, the authored-docs sweep, and completion verification live in [spec-lifecycle.md](spec-lifecycle.md); mid-execution change routing lives in [change-control.md](../directions/change-control.md).

## Evidence, continuity, and retirement

Keep logs, screenshots, captures, binaries, and large raw evidence outside Markdown; work artifacts store concise results plus source-bound paths, revisions, hashes, and dispositions. Resumable findings belong in `state/discovery.mdcx`; source material belongs in `artifacts/`; only durable conclusions are promoted to `docs/`.

Continuity has one mechanism: the on-disk work directory. A handover completes the stream's state and updates `overview.mdcx`, both under the state root; a resume reads those files and continues from whichever tree the reader is in, since every tree resolves to the same state. Nothing else is needed — the directory holds state, decisions, specification, and `artifacts/` together, and each stream records the source anchor that names the revision its work assumes. Handover scopes to the stream being paused and releases the main-agent lease.

The state root is not versioned, so back up `~/.agents/states/` before a stream carries non-recoverable decisions, and promote durable knowledge early. Idle streams are parked and completed streams retired per [retirement.md](../directions/retirement.md); retirement permanently archives the operational projection, so it is gated on promotion and decision dispositions. A completed or parked stream's directory moves into `archive/` — the one sink for everything that leaves `works/` — when its overview row is dropped, and its retrospective keeps it in `journals.mdcx`, the history of every archived stream. A completed stream's archive is permanent, and this lifecycle deletes no archived stream; a parked one leaves `archive/` again only through `state_stream unpark`.

## Write boundary

[state-systems.md](state-systems.md) owns the complete boundary: all agents may read the configured systems, but only the main agent writes them. A local lifecycle write lands under the state root (the resolver's `state_root`); durable promotion lands in root `README.md` or `docs/**` in the active tree; an external specification write goes through its owning specification workflow. A subagent never receives a lease or direct write grant for any of these systems and instead returns a reconciliation payload. Assigned production source and test files outside these systems are unaffected.

**Output volume is never a reason to create a file.** A report that would be long is shortened editorially or degraded to pointers into the state root — the state is already on disk, so a pointer loses nothing. Where a generated carrier genuinely must exist as a file — a `git format-patch` patch, a bundle, a captured log — its only legal home is `<state-root>/works/<work-id>/artifacts/`, so it travels with the work directory. This is also the destination for the general instruction to externalize long detail to a task-owned artifact. A main agent whose resolver status is not `resolved` writes nothing at all and reports.

## Structural doctor

[essential:doctor](../skills/doctor/SKILL.md) owns the trigger, read-only diagnosis scope, and approved repair workflow for state-root structural findings. The checker reports findings without judging prose.

## Output manifests

Every artifact-writing skill returns the explicit final paths it generated or materially rewrote. Read [output-manifest.md](output-manifest.md) for the manifest shape and each writer's work-Markdown size obligations.
