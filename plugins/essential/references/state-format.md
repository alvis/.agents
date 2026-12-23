# State-file format

Use this convention for every work-state document. State is typed MDCX: [`scripts/state-model.ts`](../scripts/state-model.ts) owns every kind, path, field, enum, ref pattern, and requiredness rule, [state-model.md](state-model.md) names the vocabulary, and [`examples/state/`](../examples/state/) holds one valid document per kind. This page owns only the lifecycle meaning the schema cannot express. Essential owns the convention; domain skills own task definitions and evidence.

## Read and write through the codec

Every reader and writer decodes and encodes state through [`scripts/state-codec.ts`](../scripts/state-codec.ts): it parses each `.mdcx` document, validates it against its kind, resolves its links inside the state root, and checks the cross-entity invariants. A legacy `.md` state document stays as it is and is read and written by hand [under the lease](../directions/lease.md#writing-under-the-lease) (`docs/architecture/decisions/state/adr-4-state-tools.md`): a stream is legacy when its directory holds `state.md` and no `state.mdcx`, and an operation that needs MDCX on it returns `{status: "legacy_stream", issues}` (exit 6, defined in `scripts/state-codec/document.ts`) naming the stream and its legacy path. A legacy root document (`overview.md`, `actors.md`, `backlogs.md`, a `MEMORY.md`) never stands in for its `.mdcx` counterpart: MDCX work uses or creates the `.mdcx` beside it and the legacy file stays byte-for-byte as written. A command that lists state lists every legacy file as legacy Markdown state and carries on. Writers write only through the lease-verified protocol in [lease.md](../directions/lease.md#writing-under-the-lease).

## Roles and authority

- The root `state.mdcx` (`role: root`) is the complete execution registry: every parent and numbered subtask is one `state:task` entity in it, even when a child document refines a subset for detailed resumption.
- A child stream document (`role: child`) names its `parentTask` and cannot introduce a task absent from the root registry. The main agent reconciles it with the root before dispatch or handover.
- The root registry is the approved definition source; consumers never guess among planning files. `state/plan.mdcx` holds task-keyed detail only and cannot introduce or redefine tasks.
- New evidence lives outside the registry, in `state/evidence.mdcx` and its numbered segments `state/<NNN>-evidence.mdcx` (kind `evidence-log`), so the registry grows only by task entries. The index lists the segments as the journal's does, a full segment is followed by a new one under the soft limit in [output-manifest.md](output-manifest.md), and a task links its evidence as `state/<NNN>-evidence.mdcx#ev-<slug>`. Evidence already in `state.mdcx` stays there and stays valid; a reader resolves an `ev-` node in either place by its link.
- The charter, `goal.mdcx`, owns the goal, scope, success criteria (`sc-N`), specification provenance, and workspace anchors; the root state never restates them and tasks cite criteria by link.

A charter is approved only when the user agreed to its success criteria, as [approval binding](approvals.md) derives from the stream's approval nodes; `reconstructed: true` means a later reader wrote them from what the work had already done. A criterion cited against a reconstructed charter is a description, never an operator commitment, so it cannot close work on the user's behalf — get the charter approved first. A stream with no `goal.mdcx` has no charter: at phase `planned` that is the honest bootstrap state, and past it the absence is a defect to repair, never a shape to run under, because nothing can show the work is done.

`planRevision` counts approved definition changes, starting at `1`. `stateRevision` is a monotonic counter bumped on every main-agent write of the stream, progress and definition alike; it orders journal events and lets the lease and doctor detect a stale writer. `writtenUnder` records the revision of the state contract the document was bootstrapped or last rewritten against — provenance only; the current contracts always judge, and it lets the doctor report drift as "written under X, current is Y".

## Specification provenance

The charter's `specification` attribute owns every specification anchor, and every stream carries it, including a generic coding stream with source kind `none`. The local materialization and its receipt are revision-bound partners: agents consume `spec/` only while the receipt's base equals the accepted base. A new stream may stay `pending` until the user decides, but not after active execution begins. The global overview records only whether an external authority exists; it never duplicates these anchors.

## Locators and receipt hashes

An agent cites evidence by URI alone; `revision` is only a hint that the target may have changed. A receipt hash is written by the tools and never by an agent, as `<tag>:<hex>`; a `sha256` digest has exactly 64 hex digits. `mdcx-c1:sha256` digests the canonical content of the one node a `<path>.mdcx#<ref>` URI cites, without its position, so a change to any other node leaves it unchanged; `c1` is contextual-markdown's normalizer version. `file:sha256` digests the bytes of a whole file, for any other URI, including a fragment on a file that is not MDCX. Approval subjects and receipts and the charter's materialization receipt hold whole-file hashes; a binding compares their digest, so an untagged hash an existing file holds still binds the same bytes. Recorded hashes are never rewritten. The tools keep a hasher for every tag still in use: a library upgrade that changes the canonical form adds a new tag and keeps the old version computing its own.

A locator URI with no scheme resolves against the citing document like a link, except that one whose first path segment is `works` is relative to the state root, as the migration wrote evidence locators, and reads as `archive/<id>/` when the citing document sits in that archived stream; [`state-codec/links.ts`](../scripts/state-codec/links.ts) `locatorTarget` is the one resolver. A check looks for the cited file and node first, then words its result and never prints a hash: present (a URI alone), removed since recorded, unchanged, changed since recorded, or unverified (legacy hash) for an untagged SHA-256, which is never a mismatch. It reports cannot verify, with the reason, for an unknown tag, a node tag on a whole file or a file tag on a node, a malformed digest, a cited document that no longer parses, a target that could not be read, or a ref several nodes carry when none of them matches. [`state-codec/receipt.ts`](../scripts/state-codec/receipt.ts) computes and checks them.

## Phase and blockers

Where a stream sits in the pipeline and what is stopping it are independent facts, so they are separate attributes. Carried in one field, a stream blocked on an operator either lies as "active" or, marked "blocked", loses its place in the pipeline.

`phase` is ordered and terminal at the end, except `parked`, which sets a live stream aside off that order:

| Phase | Entry evidence |
| --- | --- |
| `planned` | main-agent-selected Work ID and bootstrap |
| `working` | an owner exists and at least one required leaf is runnable |
| `reviewing` | every required leaf `done` and the applicable submission recorded: pull request(s) for coding work; reviewed deliverables and required accepter for non-coding work |
| `completed` | coding work observed merged or present on the default branch; non-coding work explicitly accepted with a promotion receipt listing durable paths or evidenced `not-required` |
| `parked` | the user's approval of `state.mdcx` as it stood, linked from the root's `state:parking` node, which records the phase it left; the directory sits in `archive/` while the stream stays parked |
| `archived` | completed; the directory has left `works/` |

`blockedOn` is orthogonal to phase and optional: write it only when the stream is stopped. In `planned` or `working` it names an execution blocker; in `reviewing` it may name the external landing or acceptance wait even though every required executable leaf is already `done`. `unknown` is a first-class value meaning "stopped, and nobody recorded why"; an absent attribute means not blocked. Collapsing the two makes a forgotten stream read exactly like a healthy one. Placeholder spellings name nothing and are rejected, because an unnamed blocker cannot be chased.

Duration is never typed into a blocker. It derives at read time from the last journal `status` event ([overviews.md](overviews.md)), so a stored day count cannot rot against the events that define it. A next action is never a blocker value either: archival readiness derives from phase `completed`, recorded landing evidence, and the days since it; the doctor's `retention` check computes it.

Keep phase, blocker, task status, attempt outcome, review state, and sync state in their separately named attributes; never reuse one vocabulary for another.

## Task identity

The schema enforces each task's ref shape and per-status evidence; these rules govern how the registry evolves:

- Give every top-level task one mnemonic ID of three capitals and every subtask its parent ID plus `01` through `99`, for example `task-LFE01`. Permit only that one child level; promote deeper work to another parent.
- Assign IDs before approval. Never rename, recycle, or reuse an ID.
- Retain every assigned ID as history. An approved revision makes removed unfinished scope an optional `cancelled` tombstone, or `superseded` when identified tasks replace it; never delete its entity.
- Treat a parent with children as a derived roll-up, not executable work. A parent with no children is an executable leaf.
- Parent dependencies reference parents; subtask dependencies reference siblings under the same parent. Prohibit cross-parent partial dependencies; promote that boundary to a parent.
- Treat entity order and diagrams as presentation only.

The `summary` and `targets` are the task's immutable definition. The `owner` carries delivery role, agent, planned and observed settings, the plan checkpoint, and the task's [declared review](../directions/plan.md#declare-reviews), distinguishing planned settings from observed execution; children share their parent's checkpoint, which lets [checkpoint gates](../directions/orchestration.md#gate-each-checkpoint) find a checkpoint's tasks after takeover. Before execution the observed settings are absent. Select task settings under [delegation](../directions/delegate.md) and do not infer an unexposed value; [making plans](../directions/plan.md) owns setting resolution, presentation, checkpoint grouping, and approved-baseline comparisons.

Replacement targets of a superseded task must exist, differ from it, and form no replacement cycle. Required work cannot remain cancelled or superseded: an approved revision makes the retired task optional, transfers required obligations and acceptance mappings to replacements when replacing work, and updates obsolete dependency edges and assumption or issue mappings. Cancellation removes scope without replacement; supersession preserves where its obligations went.

Validity is orthogonal to status (see Essential's [truth.md](truth.md)). Statuses are history and are never falsified; `done` is terminal. When later truth invalidates a done task's result or a recorded evidence node, set its `validity` to `stale` — or `unknown` when unverified — with the reason, and add remediation tasks with new IDs. A task without `validity` is current.

## DAG and roll-up semantics

`dependsOn` is the authoritative graph, and it is acyclic. A chain is a linear DAG; use a branching DAG only when dependencies justify it. Generated graph text or Mermaid is presentation only and never redefines the registry.

Derive a parent with children as follows:

- `planned`: all considered children are planned.
- `working`: a child is working, or completed child work leaves runnable work.
- `done`: every required child is done; when a parent has only optional children, every child is terminal and at least one is done.
- `failed`: an unresolved required child failed.
- `blocked`: required work remains but no child is running or runnable.
- `superseded`: all children are optional and terminal, none is done, and at least one is superseded.
- `cancelled`: all children are optional and cancelled.

A terminal child is done, superseded, or cancelled. For an all-optional terminal family, a completed child takes precedence over replaced children in the parent roll-up. Completed tasks remain done when later evidence becomes stale; create new remediation tasks instead of superseding history.

A failed leaf blocks only its downstream closure; independent siblings remain runnable. The main agent alone changes task status after reconciling a result that carries the task ref, attempt outcome, and evidence. A dependency edge that still names a cancelled or superseded predecessor is blocked; supersession does not satisfy dependencies or silently redirect them to replacements, so an approved plan revision must replace obsolete edges before execution. Reconcile a planned leaf downstream of any failed, blocked, cancelled, or superseded predecessor to `blocked` with its unblock action. Leave ordinary future work `planned` while it waits only on planned or working predecessors. An executable task may become `working`, `done`, or `failed` only after every own dependency and every predecessor of its parent is `done`; a task that cannot be attempted is `blocked`, never `failed`.

A `planned` or `working` stream with a runnable required executable leaf carries no `blockedOn`; its execution blocker requires unfinished required work and no runnable required leaf. `reviewing` requires every required executable leaf to be `done` and the stream's `submission` entity recorded, and may carry the external landing or acceptance wait as its blocker. `completed` is terminal and reachable only with that submission and the applicable landing evidence; that transition clears a resolved submission blocker and retains only a separate unresolved blocker whose owner and carrier remain independently valid. [stream-completion.md](../directions/stream-completion.md) states both in full. Passing tests do not reach `completed` while review, sync, publication, or history anchoring remains required.

## Completion receipt

A stream entering phase `completed` adds the `completion` entity to `state.mdcx`, holding its landing evidence, a promotion receipt that lists every promoted durable path or evidences `not-required`, every outlives-me item with the owner that took it, and each decision's disposition. Its overview row derives from that entity, so parity is not a copy step — it is the check that nothing consequential was ever overview-only, and the row can be dropped on schedule without reading anything back out of it. An outlives-me item with no owner blocks completion; [retirement.md](../directions/retirement.md) owns that rule and what dropping the row costs.

## Reading state and definition changes

Before dispatch, review, handover, takeover, cleanup, or retirement, load the stream through the codec and proceed on that reading; a decode failure stops the action and routes to `essential:doctor`. The plan definition is the root task registry itself — task refs, summaries and targets, `dependsOn` edges, requiredness, and acceptance links. A definition change takes effect the moment it is written and downstream reconciliation follows the DAG rules above, while progress updates (status, owner observations, evidence) never change the definition.

## Change control and history

Plans change during execution; that is the normal path, not an exception. When a mid-execution finding may change how, what, or why work is executed, follow the journal → classify (task-local / plan-level / spec-level) → resume procedure in Essential's [change-control.md](../directions/change-control.md).

`state/journal.mdcx` is append-only: one `state:event` per status transition, decision, plan or charter revision, sync event, sweep, review record, or lease event, newest last, never rewritten or deleted. Its ref `event-<stateRevision>-<sequence>` records the state revision the writer was at. The subject follows the stable-reference contract in [naming.md](naming.md): a Work ID, task ref, PR ID, or full Git commit SHA, never an ordinal-only label such as `slice 1`; `invalidates` names outputs or evidence the event made stale, and `decision` links the decision document a `decision` or `sweep` event records. A bulk rewrite across many streams — a migration, a backfill, a reformat — takes `sweep`, never `status`: `Last progress` reads `status` events only ([overviews.md](overviews.md)), so booking a sweep as `status` dates every stream it touched to the day it ran and reports long-dead streams as fresh. `state/revisions.mdcx` is the same discipline at plan granularity: one `state:revision` per approved plan or charter revision, linking the approval node that approved it ([approval binding](approvals.md)). Neither document is ever the plan authority; both make the registry auditable and reconstructible.
