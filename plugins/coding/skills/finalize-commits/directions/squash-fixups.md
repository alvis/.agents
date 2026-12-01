# Auto-Squash Fixups — detect + squash (jj + git)

<purpose>
Referenced from SKILL.md Step 6. Folds fixup-style commits into their targets before QA so each commit reads as one authored change. Detection here is read-only; the squash itself is applied by `coding:commit` after approval, guarded by its [VCS-specific backup and recovery](../../commit/SKILL.md#backup-and-recovery).
</purpose>

## Detect

<detect>
### git

- `fixup!`/`squash!` subjects: a commit whose subject starts with `fixup! ` or `squash! ` names its target by the target's subject.
- List candidates oldest-first across `@{upstream}..HEAD`:

```bash
git log --reverse --format='%H %s' @{upstream}..HEAD | grep -E '^[0-9a-f]+ (fixup|squash)! '
```

### jj

jj has no literal `fixup!` convention; instead detect **absorb candidates** — uncommitted or late edits that belong to an earlier commit's lines:

- `jj absorb --dry-run` (preview which hunks would flow into which ancestor).
- Also treat any mutable commit whose description starts with `fixup!`/`squash!` (e.g. imported from git) as an explicit target reference.

Report `status`, `summary`, `outputs.squashed`, `outputs.new_targets`, and `issues`; use empty arrays when no fixups are found.
</detect>

## Squash (delegated to `coding:commit`)

<squash>
After approval, invoke `coding:commit` with the target and requested operation — it owns autosquash, absorb, rollback, and all other history mutations. The operations to request:

### git

```bash
git rebase --autosquash --interactive @{upstream}~1   # autosquash orders fixup!/squash! onto targets
```

Prefer non-interactive where the sequence is unambiguous: `GIT_SEQUENCE_EDITOR=:` accepts the autosquash plan.

### jj

```bash
jj absorb                                  # flow eligible hunks into the ancestors that own those lines
jj squash --from <src> --into <dst>        # explicit fixup commit → its target
```

For an explicit `fixup!`-described commit, resolve `<dst>` from the referenced subject, then request `jj squash --from <fixup-rev> --into <dst>`.
</squash>

## After squashing

<follow-up>
- `coding:commit` runs its VCS-specific integrity verification; on failure it rolls back (`jj op restore` / `git reset --hard ORIG_HEAD`) and the run STOPs.
- Re-enumerate targets (per SKILL.md Step 1) so the QA loop walks the post-squash stack.
- Reassess the affected commit and all dependent later commits through the per-commit QA reference. Under [deterministic evidence reuse](../../../directions/validation.md#reuse-deterministic-check-evidence), rerun failed, missing, or invalidated legs; retain unaffected passes with their original evidence. Neither a new commit ID nor an unchanged patch ID decides validity alone. Applicable isolated install/lock and current publication gates still execute; classify documentation-only changes before mechanical setup under the owning QA reference.
- The squashed commit's message must still describe its full contents — if the fold changed what the commit does, message conformance in `qa-loop.md` Step 6 will catch and reword it.
</follow-up>
