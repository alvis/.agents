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
- Diagnosis never mutates anything. Repairs and migrations happen only after explicit user approval, per stream, under that stream's main-agent lease.
- Repair only the files needed to continue the current reading, even if diagnosis reports other findings.
- Never falsify history: journal lines, tombstones, completed marks, and superseded decisions are preserved; migration reshapes structure, not truth. Unrecognized files are reported and preserved, never deleted, renamed, or reinterpreted by guesswork.
</boundaries>

## State gate


<state>
Before creating or materially rewriting a project artifact, read the absolute `state.md` path injected by Essential; if unavailable, stop artifact writes and report the missing contract. Read its work-state contract sibling and `truth.md` as well — together with `scripts/state-model.ts` they define the current canonical topology and document kinds. Run the resolver read-only to locate the active workspace and the state root; on `remote_required`, report per the contract. On `work_id_required`, identify the affected stream for a stream diagnosis; an observed overview issue or explicit global request may be diagnosed without selecting a stream, but repair still needs an owning stream lease. On `migration_required`, diagnose that stream anyway: the doctor reports each legacy path.
</state>

## Workflow

<workflow>
1. **Scope.** Resolve the affected work ID, supplied as `[work-id]` or identified by the state reading that revealed the issue, and diagnose only that stream with `--work-dir <work_dir>`. If the affected stream is unknown, identify it before stream diagnosis. Use `--state-dir <state_root>` only when the observed problem is in needed `<state-root>/overview.mdcx`, or for an explicit global or overview investigation; findings in other streams do not expand the repair scope.
2. **Run the doctor.** Invoke `"$ESSENTIAL_ROOT/skills/doctor/scripts/state-doctor" --json` with the selected scope, passing `--strict` through when given. It loads the scope through the state codec, so every parse, schema, graph, and invariant failure arrives as a finding whose `check` is the codec's issue code, followed by the lifecycle checks the schema cannot express. It prints every finding, then exits 6 when any is `migration_required` (the state contract's exit policy), otherwise 1 under `--strict` when any is an error. Collect the findings; the doctor is read-only and does not judge prose.
3. **Inspect only what the reading needs.** Compare the affected documents with the current contracts. A document's `writtenUnder` explains contract drift but confers no authority: current contracts judge the needed repair. Classify relevant observations:
   - **defect** — a codec finding (`parse_error`, `schema_violation`, `graph_violation`, `invariant_violation`) in a needed document, a lease conflict, a stream past `planned` with no charter, or a `completed` stream with no applicable landing evidence;
   - **legacy** — `migration_required`: legacy Markdown state no reader accepts;
   - **informational** — unrecognized-but-harmless files and lifecycle warnings. A codec failure in a needed document blocks every lifecycle check that reads it; a zero result for a document that did not decode proves nothing.
4. **Propose the needed repair.** Name the specific state documents required to continue reading, the findings that block that reading, the proposed changes, and the history preserved. Report incidental findings without proposing retrospective repairs. For a missing needed stream after state loss, offer recovery from a copy, identify any facts lost since that copy, then resume through `essential:takeover`. Use the applicable entry in **Repairs** below. For an overview repair, select the stream whose row is needed, or the current work stream for a global overview attribute; if neither is identifiable, leave diagnosis read-only until an owner is selected. Ask for explicit user approval of the concrete repair; questions about prose meaning go to the user instead of becoming silent edits.
5. **Repair under the lease.** For every approved repair, including an overview repair, check the selected stream's `lease.json` via `state-lease` — a live foreign lease stops repair with a report; an expired lease is claimed with the explicit `takeover` verb and journaled. Without an owning stream lease, do not write under the state root. Apply only the approved changes to documents needed for the reading: journal first, preserve recorded history, and write through the codec and the contract's write protocol so a repair that does not validate never lands. Release the lease when done.
6. **Confirm.** Re-run the doctor with `--work-dir` for the repaired stream, or `--state-dir` for an approved overview repair. Confirm the blocking findings are gone; report incidental or unresolved findings without expanding repairs. Return every created or materially rewritten path in `generated_files`.
</workflow>

## Repairs

<migration>
Use an entry only when its finding blocks the needed reading and the proposed repair has explicit approval. These offers never rewrite what a record already claims about the past.

| `check` | Offer |
|---|---|
| `migration_required` | Name each legacy path and its expected `.mdcx` kind. Never hand-convert legacy Markdown state and never read it as state; offer the state-wide migration in **Migration** below. |
| `interrupted-migration` | A `migrate-state` run stopped part-way through the stream or the state-root documents; an unreadable marker means its status is unknown. Offer to resume it with the same plan digest or to restore it from the backup, both per **Migration**. Never finish the scope by hand. |
| `parse_error` / `schema_violation` | Correct the named attribute, entity, or ref to the kind's schema in `scripts/state-model.ts`, copying the shape of its example under `examples/state/`. A value the schema rejects as a placeholder needs the real value or the recorded truth (`unknown` for an unrecorded blocker), never another placeholder. |
| `graph_violation` | Point the dangling, escaping, or cross-stream link at the document and ref it means, or remove a link to something that never existed. A link that crosses into another stream's `works/` directory moves to the state-root document that may hold it. Never create a symlink or a placeholder target. |
| `invariant_violation` | Repair the cross-entity rule the codec names — a missing dependency or replacement target, a dependency cycle, a completed root without its `completion` entity, a review roll-up that disagrees with its areas, an index row that does not resolve — by fixing the out-of-date side, never by falsifying history. |
| `charter` | A stream past `planned` without `goal.mdcx` has no success criteria: write the charter with the user and record its approval under [approval binding](../../references/approvals.md) only where they approved it; reconstruct from recorded history otherwise and mark it `reconstructed: true`. |
| `specification-provenance` | Resolve a `pending` specification before `working`; never infer anchors from the global overview. |
| `last-progress` / `journal-freshness` | Derive the row's `lastProgress` from the last genuine journal `status` event, or record the missing transition. Never write a `status` event to make a stale stream look fresh. |
| `blocked-on` | Name a blocker that has stayed `unknown` past a working week, or confirm with the user that it is no longer blocking. |
| `overview-row` | Rebuild the stream's row from its decoded `state.mdcx`; every row attribute derives from the stream. A `location` no tree stated is removed, never inferred. |
| `merge-evidence` | For coding work, record merged pull request(s) or the observation on the default branch. For non-coding work, record explicit acceptance and a promotion receipt listing every promoted durable path or evidenced `not-required`. Without the applicable landing evidence, return the stream to `reviewing`; an author's assertion alone is never evidence. |
| `retention` (`warning`) | Once the applicable landing evidence has aged three days, move `works/<id>/` to `<state-root>/archive/<id>/` **first**, then drop the overview row. While the stream sits in `works/` the row is its only index, so dropping it first hides live work; the order is not negotiable. |
| `retention` (`info`) | A completed stream with a named `blockedOn` **does not archive**, however old: `archive/` is resolver-skipped, so archiving drops its open question out of the overview. Answer the named blocker, or give its answer a carrier that outlives the stream; the stream archives then and not before. `unknown` names no question, so it holds nothing and archives on the ordinary schedule. |
| `size` | A stream document is over the 16,384-byte limit, or the root `state.mdcx` is too close to it for another write. For a full root, offer `move-evidence` (usage and exit codes in `scripts/move-evidence.ts`): `plan` names the settled evidence nodes, or the `--ref`s the user picks, the child `state/<name>.mdcx` they move to, and the bytes before and after; `apply` takes the approved digest under the lease. Its one `sweep` event records the move, so every older journal link still resolves and the journal is never rewritten. Split any other document at a heading seam, the original linking the rest. |
| `work-id-naming` | **Report only.** A work ID is an identity and is never renamed or reused; the fix is forward-only, on the next stream. |

Two rules bind every repair above:

- **Journal a bulk repair as `sweep`, never `status`.** A `status` event dates today against a transition made weeks ago and destroys the freshness signal the repair exists to produce.
- **Absent is not empty.** Where a stream has no `state/unresolved.mdcx`, the overview's awaiting questions record *no source*, never "no open questions".
</migration>

## Migration

<legacy-migration>
`"$ESSENTIAL_ROOT/skills/doctor/scripts/migrate-state"` converts a whole legacy state root to MDCX. Each verb prints one JSON object; `migrate-state.ts` holds the usage and exit codes. Never point `--backup-dir` inside `~/.agents/states` or the state root: the CLI refuses it.

1. **Plan.** Run `plan --state-dir <state_root>`. It writes only `plan.json` and `report.json` into the backup directory and prints that directory. A root with no legacy state document plans `nothing_to_migrate`; stop there. Otherwise show the user the plan digest, the per-kind counts, the residue count, the blocked scopes with their reasons, the parked streams it moves to `archive/`, and the `actors.mdcx` it writes.
2. **Approve the plan.** Ask the user to approve that exact digest. Any change to the state root after the plan makes `apply` refuse with `state_changed`; plan again and ask again.
3. **Apply.** Take the owning stream's lease, then run `apply --state-dir <state_root> --backup-dir <dir> --approve <plan digest> --owner-work <id> --token <token>`. Pass every other stream's token as `--lease <id>=<token>`, or pass `--acquire`. `--acquire` skips a stream whose lease is held or expired and never takes it over. Apply backs up and verifies every file it may change, writes `actors.mdcx`, then migrates each scope: it retains every legacy file under `<scope>/artifacts/legacy-state/`, commits through the codec, and journals one `sweep` event per stream. A failed commit rolls back only its own scope. After an interruption, rerun `apply` with the same digest; it resumes from `progress.jsonl`. A resumed scope reports `changed` instead of rolling back over files a session added or changed in it since the interruption; `--discard-changes` removes them only with the user's approval. A run lock refusal (exit 4, `locked`) names a run that may still be alive; add `--break-lock` only after confirming that run is gone.
4. **Verify.** Run `verify --state-dir <state_root> --backup-dir <dir>`. It lists the scopes that are not sealed, differ from the plan, fail the codec, or still hold legacy files. It also reports raw and unverified history totals and the manifest digest. Then re-run the doctor with `--state-dir`.
5. **Restore, only on request.** Ask the user to approve the manifest digest, then run `restore --state-dir <state_root> --backup-dir <dir> --approve <manifest digest> --owner-work <id> --token <token>`, passing the other streams' leases as in step 3. A stream whose lease another session holds is skipped and restore reports `partial`. Restore refuses over files edited or added since the migration; `--discard-changes` overrides that only with the user's approval. Restore keeps `actors.mdcx` while any remaining document links an actor it would drop. A run killed between creating `<state_root>/.actors.mdcx.lock` and marking it leaves an empty folder that looks like a live state-write's lock; `--break-lock` clears that folder, or a lock a killed migration marked as its own, only while no state-write or other migration runs on this machine, so confirm none runs on another machine sharing the state root first.

A blocked scope stays legacy and is reported with its reason. The marker `<scope>/artifacts/legacy-state/MIGRATION.json`, or `legacy/MIGRATION.json` for the state-root documents, makes the doctor report an interrupted scope as `interrupted-migration`.
</legacy-migration>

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
