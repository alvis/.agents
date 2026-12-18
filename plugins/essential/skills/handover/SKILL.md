---
name: handover
description: Persist work stream state and update the global overview, both in the state root, so the session can pause and any later session resume from the files on disk. Use when pausing coding work; this skill records continuity and does not execute the work.
requirements:
  model: capable
  effort: deliberate
argument-hint: "[work-id-filter]"
---

# Work Handover

<purpose>
Refresh the work-stream memory under the state root — the resolver's `state_root`, the one tree that carries work state whichever worktree or workspace you are in — and update the global `<state-root>/overview.mdcx` beside it, so the session can stop here and a later one pick the work up exactly where it stands. `essential:takeover` owns resumption; it always resumes from the state files on disk.
</purpose>

## Boundaries

<boundaries>
- Use for pausing work streams.
- Handover is scoped to the streams it is pausing. All state already lives in one place — `<state-root>/works/` — so there is no other tree's state to reach into and no cross-tree merge to perform. Refresh the selected streams and upsert their `overview.mdcx` rows; leave every other stream's files and rows byte-for-byte alone.
- Do not perform git history, push, PR, build, test, deployment, review, or implementation work.
- Write to exactly two destinations: `<state-root>/works/<work-id>/**` and `<state-root>/overview.mdcx`. Handover does not promote to `docs/` — promotion belongs to completion, not to a pause — and it creates no continuation file of its own: the state files *are* the continuation.
- Never write a file because the report would be large. A long report is shortened to pointers into the state root, never spilled to disk; the persisted state on disk is already the durable outcome.
- Do not assume the state root is committed.
- Only the main agent may run this workflow because it writes `state/working.mdcx` and reconciles work indexes and the overview.
</boundaries>

## Inputs

<inputs>
- Optional `[work-id-filter]`; otherwise handle every work stream under `<state-root>/works/`. A filter narrows the streams to refresh in full; it never invents a stream.
- Persistence requires only a repository checkout and a resolvable workspace. A pause needs nothing external.
</inputs>

## State gate

<state>
Before creating or materially rewriting a project artifact, read the absolute `state.md` path injected by Essential. If unavailable, stop artifact writes and report the missing contract. Run the resolver: its `state_root` carries every work stream and the global `<state-root>/overview.mdcx`, whichever tree this session is working in. Resolve the work root, conventions, naming, and ownership from that reference before reading or writing state. Handover never mints an empty work item. Hold each selected stream's on-disk main-agent lease before rewriting its state in steps 5–7 with the idempotent `state-lease ensure` verb — it renews a lease this session already holds and acquires a free one; a live foreign lease (`contended`) stops that stream with a report. Perform the rewrites through the lease-verified write path in Essential's `lease.md`, staging each stream's changed documents through the state codec so they validate before any lands, bump `stateRevision` on each main-agent rewrite, and release every lease at completion. On `legacy_stream` from the resolver or the codec, skip that stream's MDCX rewrite and report its legacy paths; its legacy files are edited by hand under the lease, never through the codec.

Persistence always runs and always completes: it refreshes the repository's work state and the global `<state-root>/overview.mdcx`. That is the whole outcome — a session can pause, close, and later resume from those files. Never terminate the run before the overview upsert.
</state>

## Workflow

<workflow>
1. List every `<state-root>/works/<work-id>/` stream per the Essential contract — always the complete set, never narrowed by `[work-id-filter]`, because the overview upsert (step 7) must show every stream. For each stream, load `state.mdcx` with `state_read` ([state-tools.md](../../references/state-tools.md)) to record its `phase`, any separate `blockedOn`, and one-line headline. Partition the streams three ways: `planned` and `working` are **continuable**, whether runnable or currently blocked; `reviewing` is **awaiting landing** — its execution is finished and its applicable submission is recorded, so it is not continuable, but neither is it settled, and `essential:takeover` checks it for the applicable landing evidence; `completed` is an **index-only** row while it remains in `works/`. `archived` streams live outside `works/` and are not indexed here. None of these is an error. Then apply the optional `[work-id-filter]` to the continuable streams to derive the **selected** streams (all continuable streams when no filter is given); only the selected streams get a full refresh (steps 2–6). The filter never removes a stream from step 1 or the overview.
2. For each selected stream, follow [complete-plan reads](essential:references/state.md#complete-plan-reads) and use the root `state.mdcx` read in step 1; read `state/working.mdcx` only for missing navigation. Read, with `state_read`, its existing lazy record indexes, `review.mdcx`, and the `specification` attribute of `goal.mdcx`. Load linked detail, review-area, evidence, and specification bodies only to resolve changed state, reconciliation discrepancies, or unresolved evidence. Read every child's metadata needed to reconcile the selected stream's overviews in step 6; selective body reads never omit that inventory. From the `state.mdcx` task entities, determine which tasks are runnable, which are blocked, the current owner, and the next action; proceed on that decoded reading. Treat repository and runtime evidence as authoritative over stale local memory. Any implementation detail that root state links is procedure keyed by existing task IDs, not plan authority.
3. For each selected stream, gather todos, current revision/bookmark/branch, working-copy status, staged and unstaged changes, untracked files, recent commits, and each specification's location: inline raw text, a repository-relative path, or a Notion reference with its captured revision. Reconcile that source into the `specification` attribute of the stream's `goal.mdcx`. A bootstrap-only pending shape must be resolved before active execution. Classify changed and planned files with the substates in [./templates/documents.md](templates/documents.md).
4. For each selected stream, identify every material unresolved decision. Consult the user using [./directions/decision-consultation.md](directions/decision-consultation.md); route durable decision detail to `decisions/<slug>.mdcx` and let the main agent reconcile `decisions.mdcx`. Reconcile Context's assumption and issue task mappings through the shared authorities linked by [the state template](templates/documents.md), retaining evidence, recheck triggers, planned and observed delivery settings, and retired task history without changing approved snapshots.
5. Generate one UTC ISO-8601 timestamp for the whole run. For each selected stream, rewrite `state.mdcx` through `state_update` as the complete work context, placing each fact where [./templates/documents.md](templates/documents.md) names: phase and blocker, every task with status and evidence, decisions, dependencies, blockers, review and sync state, evidence, and durable promotion, linking the charter rather than restating it. Persist the continuation on the stream root: `currentTask` (the full executable task ref, absent when none), exact `nextOwner`, exact `nextAction`, a `continuationIntent` describing the capability-level work type (never a fixed skill name), and the stream's **source anchor** in `repositoryRevision` — the revision the work assumes. State alone must be enough to route a resume and to tell a checkout which revision to be at. Follow [output-manifest.md](../../references/output-manifest.md).
6. For each selected stream, rewrite `state/working.mdcx` through `state_update` to approximately 4,096 bytes through editorial discipline: current focus, the current task links, immediate handback point, and fast relative paths only. It is not a plan, history, or complete context. Do not mechanically size-gate it. Reconcile that stream's existing lazy `proposals.mdcx`, `changes.mdcx`, `decisions.mdcx`, and `design.mdcx` indexes from their records; never copy record details into an index.
7. Update the global `<state-root>/overview.mdcx` as [./templates/documents.md](templates/documents.md) describes. Immediately before writing, re-read the current `overview.mdcx` with `state_read` so a concurrent update from another session is not lost. Reconcile `stateSystems`: version-controlled documentation and local operational state are `configured`; the external specification authority is `none`, `configured`, or `pending`. This is a presence inventory only; canonical URL, revision, copy, receipt, and verification anchors remain in each stream's `goal.mdcx`.

   Upsert one `state:stream-row` per stream from step 1 — phase, blocker, headline, next action, `location` (the checkout the stream is worked in: absolute path plus tree kind), the link to its `state.mdcx`, and any `docs/` link in `documentations` — excluding all specification links. Write the overview once through `state_update`, and preserve every other row, the authored preamble, and the existing recent-history entities byte-for-byte. Completion publication owns recent-history changes; handover does not backfill them. If no `overview.mdcx` exists yet, create it with `stateSystems`. When the write's status line names `stale=` streams, report them, and the main agent [checks them for forgotten updates](../../directions/stale-streams.md) after this handover. After this write, acknowledge each selected stream's current generation through `essential:directions/checkpoint.md` before releasing its lease. The pause is then complete and resumable from state files.
8. Return every created or materially rewritten path — including the updated `overview.mdcx` — in `generated_files`.
</workflow>

## Verification

<verification>
- Every selected stream's `state.mdcx` (with its continuation attributes) and `state/working.mdcx` were refreshed through the codec and the global `overview.mdcx` was upserted.
- Handover touched only `<state-root>/works/` and `<state-root>/overview.mdcx`; no unselected stream's files were rewritten.
- `overview.mdcx` decodes, carries `stateSystems` and one up-to-date row per stream — each with its phase, blocker, `location`, and documentation-only `documentations` — and every row it did not own is unchanged.
- A takeover could resume every continuable stream from the on-disk state alone — `state.mdcx` names the current task, next owner, next action, continuation intent, and source anchor.
- No path outside the closed write set was created or rewritten: every entry in `generated_files` is under `<state-root>/works/<work-id>/`, or is `<state-root>/overview.mdcx`. No continuation file was written anywhere else, and nothing was written because output was large.
- Each selected stream's documents decode and pass the codec's invariants; `state/working.mdcx` contains only current focus and fast paths.
- Every record index matches its records.
- Decisions, assumptions, deviations, blockers, review dispositions, evidence, promotion, and specification state are preserved per selected stream.
- No secret or credential appears in the report; generated paths identify only the authorized write set and contain no traversal or symlink escape.
- Every held main-agent lease was released and each refreshed stream states its `stateRevision`.
</verification>

## Completion

<completion>
Render every field in [./templates/output.md](templates/output.md), including `generated_files`; a prose summary alone is insufficient. Report the working tree each stream is worked in, the `overview.mdcx` path, the stream count, per-stream updated state paths and work directory, and classification and decision counts. `handover: complete` reports the successful pause once persistence and the `overview.mdcx` upsert land; reserve `handover: blocked` for a failure that prevents persistence itself. Examples live in [./examples/invocations.md](examples/invocations.md).
</completion>
