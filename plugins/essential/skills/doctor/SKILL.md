---
name: doctor
description: Diagnose a structural issue observed while reading needed state files, including overview.mdcx, or fulfill an explicit state diagnostic request. Check one affected stream by default; use the state-wide scope for an observed overview issue or explicit global investigation. Propose only repairs needed for the reading, with approval and an owning stream lease.
requirements:
  model: capable
  effort: deliberate
argument-hint: "[work-id] [--strict]"
---

# Doctor

<purpose>
Diagnose an observed problem while reading needed state work memory, or fulfill an explicit state diagnostic request. The state root is shared by every checkout. Diagnosis is mechanical (`state-doctor`); judge any needed repair against the current Essential contracts, never a version token or memory.
</purpose>

## Boundaries

<boundaries>
- Use when a needed state file is damaged, unreadable, or structurally inconsistent, or when the user explicitly requests state diagnosis. Do not implement, review, or resume the work itself (`essential:takeover` owns resumption) and do not touch another repository's `works/`.
- Diagnosis never mutates anything. Repairs happen only after explicit user approval, per stream, under that stream's main-agent lease.
- Repair only the files needed to continue the current reading, even if diagnosis reports other findings.
- Never falsify history: journal lines, tombstones, completed marks, and superseded decisions are preserved. Unrecognized files are reported and preserved, never deleted, renamed, or reinterpreted by guesswork.
</boundaries>

## State gate


<state>
Before creating or materially rewriting a project artifact, read the absolute `state.md` path injected by Essential; if unavailable, stop artifact writes and report the missing contract. Read its work-state contract sibling and `truth.md` as well — together with `scripts/state-model.ts` they define the current canonical topology and document kinds. Run the resolver read-only to locate the active workspace and the state root; on `remote_required`, report per the contract. On `work_id_required`, identify the affected stream for a stream diagnosis; an observed overview issue or explicit global request may be diagnosed without selecting a stream, but repair still needs an owning stream lease. On `legacy_stream`, diagnose that stream anyway: the doctor lists each legacy path as informational and leaves the legacy files to hand editing.
</state>

## Workflow

<workflow>
1. **Scope.** Resolve the affected work ID, supplied as `[work-id]` or identified by the state reading that revealed the issue, and diagnose only that stream. If the affected stream is unknown, identify it before stream diagnosis. Diagnose the state-wide scope only when the observed problem is in needed `<state-root>/overview.mdcx`, or for an explicit global or overview investigation; findings in other streams do not expand the repair scope.
2. **Run the doctor.** Call [`state_stream`](../../references/state-tools.md#state_stream) `check`: with the affected `stream` for a stream, or with `scope: "state"` for the state-wide scope. Under `--strict`, treat any error finding as blocking. Either way the doctor loads the scope through the state codec, so every parse, schema, graph, and invariant failure arrives as a finding whose `check` is the codec's issue code, followed by the lifecycle checks the schema cannot express. Collect the findings; the doctor is read-only and does not judge prose.
3. **Inspect only what the reading needs.** Compare the affected documents with the current contracts. A document's `writtenUnder` explains contract drift but confers no authority: current contracts judge the needed repair. Classify relevant observations:
   - **defect** — a codec finding (`parse_error`, `schema_violation`, `graph_violation`, `invariant_violation`) in a needed document, a lease conflict, a stream past `planned` with no charter, or a `completed` stream with no applicable landing evidence;
   - **legacy** — `legacy_stream`: legacy Markdown state handled by hand, never a defect;
   - **informational** — unrecognized-but-harmless files and lifecycle warnings. A codec failure in a needed document blocks every lifecycle check that reads it; a zero result for a document that did not decode proves nothing.
4. **Propose the needed repair.** Name the specific state documents required to continue reading, the findings that block that reading, the proposed changes, and the history preserved. Report incidental findings without proposing retrospective repairs. For a missing needed stream after state loss, offer recovery from a copy, identify any facts lost since that copy, then resume through `essential:takeover`. Use the applicable entry in **Repairs** below. For an overview repair, select the stream whose row is needed, or the current work stream for a global overview attribute; if neither is identifiable, leave diagnosis read-only until an owner is selected. Ask for explicit user approval of the concrete repair; questions about prose meaning go to the user instead of becoming silent edits.
5. **Repair under the lease.** For every approved repair, including an overview repair, write under the selected stream's lease, which the first `state_update` takes when it is free. A live foreign lease refuses the write: stop the repair and report it. Take an expired one as [lease.md](../../directions/lease.md) orders. Without an owning stream lease, do not write under the state root. Apply only the approved changes to documents needed for the reading: journal first, preserve recorded history, and write through `state_update` ([state-tools.md](../../references/state-tools.md)) so a repair that does not validate never lands. Release the lease when done.
6. **Confirm.** Re-run `state_stream` `check` for the repaired stream, or with `scope: "state"` for an approved overview repair. Confirm the blocking findings are gone; report incidental or unresolved findings without expanding repairs. Return every created or materially rewritten path in `generated_files`.
</workflow>

## Repairs

<repairs>
Use an entry only when its finding blocks the needed reading and the proposed repair has explicit approval. These offers never rewrite what a record already claims about the past.

| `check` | Offer |
|---|---|
| `legacy_stream` | **Report only.** Name each legacy path; the stream is read and written by hand under the state-write lease, so nothing is converted. |
| `parse_error` / `schema_violation` | Correct the named attribute, entity, or ref to the kind's schema in `scripts/state-model.ts`, copying the shape of its example under `examples/state/`. A value the schema rejects as a placeholder needs the real value or the recorded truth (`unknown` for an unrecorded blocker), never another placeholder. |
| `graph_violation` | Point the dangling, escaping, or cross-stream link at the document and ref it means, or remove a link to something that never existed. A link that crosses into another stream's `works/` directory moves to the state-root document that may hold it. Never create a symlink or a placeholder target. |
| `invariant_violation` | Repair the cross-entity rule the codec names — a missing dependency or replacement target, a dependency cycle, a completed root without its `completion` entity, a review roll-up that disagrees with its areas, an index row that does not resolve — by fixing the out-of-date side, never by falsifying history. |
| `charter` | A stream past `planned` without `goal.mdcx` has no success criteria: write the charter with the user and record its approval under [approval binding](../../references/approvals.md) only where they approved it; reconstruct from recorded history otherwise and mark it `reconstructed: true`. |
| `specification-provenance` | Resolve a `pending` specification before `working`; never infer anchors from the global overview. |
| `last-progress` / `journal-freshness` | Derive the row's `lastProgress` from the last genuine journal `status` event, or record the missing transition. Never write a `status` event to make a stale stream look fresh: a row older than `STALE_DAYS` goes to [the stale-stream check](../../directions/stale-streams.md), which looks for the forgotten update. |
| `blocked-on` | Name a blocker that has stayed `unknown` past a working week, or confirm with the user that it is no longer blocking. |
| `overview-row` | Rebuild the stream's row from its decoded `state.mdcx`; every row attribute derives from the stream. A `location` no tree stated is removed, never inferred. |
| `merge-evidence` | For coding work, record merged pull request(s) or the observation on the default branch. For non-coding work, record explicit acceptance and a promotion receipt listing every promoted durable path or evidenced `not-required`. Without the applicable landing evidence, return the stream to `reviewing`; an author's assertion alone is never evidence. |
| `retention` (`warning`) | Once the applicable landing evidence has aged three days, move `works/<id>/` to `<state-root>/archive/<id>/` **first**, then drop the overview row. While the stream sits in `works/` the row is its only index, so dropping it first hides live work; the order is not negotiable. |
| `retention` (`info`) | A completed stream with a named `blockedOn` **does not archive**, however old: `archive/` is resolver-skipped, so archiving drops its open question out of the overview. Answer the named blocker, or give its answer a carrier that outlives the stream; the stream archives then and not before. `unknown` names no question, so it holds nothing and archives on the ordinary schedule. |
| `work-id-naming` | **Report only.** A work ID is an identity and is never renamed or reused; the fix is forward-only, on the next stream. |

Two rules bind every repair above:

- **Journal a bulk repair as `sweep`, never `status`.** A `status` event dates today against a transition made weeks ago and destroys the freshness signal the repair exists to produce.
- **Absent is not empty.** Where a stream has no `state/unresolved.mdcx`, the overview's awaiting questions record *no source*, never "no open questions".
</repairs>

## Verification

<verification>
- Diagnosis ran read-only; nothing changed before user approval.
- Every applied repair traces to an approved finding that blocked the needed reading; unrecognized files and legacy Markdown state were preserved and reported.
- No journal event, tombstone, completed status, or superseded decision was removed or reworded; bulk repairs were journaled as `sweep` under the stream's lease, and no work ID was renamed.
- Every repaired document decodes through the codec, and the post-repair doctor run confirms the blocking findings are resolved.
</verification>

## Completion

<completion>
Report the scope, relevant findings by classification and severity, approval decisions, repaired paths and journal events, incidental findings left untouched, the post-repair doctor result, and `generated_files`.
</completion>
