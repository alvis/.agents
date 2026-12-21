# Jujutsu guide

<purpose>
This is the coding plugin's canonical source for how to run Jujutsu (`jj`). [History](history.md) owns when to use `jj` and local mutation ownership; [publication](publication.md) owns remote publication. Route-specific references retain exact transactions, non-`jj` gates, and handoffs where their owning skill needs them.

Read through the situation guide for shared setup and safety, then read only the recipe selected there. Reuse the guide within the task; its state checks still run at each operation that requires them.

<IMPORTANT>
Never rewrite shared or merged history — squashing, rebasing, abandoning, or describing a change that has landed or that another author's work builds on. Correct it with a new change unless explicit authority permits rewriting shared history. Your own unmerged PR heads that no other author builds on are not shared history: `coding:commit` authorizes folding fixes into their owning change even after a push. This applies to every operation below, not only the merged-work row of the situation guide.

Never use `--all` for routine publication. Push all and only the bookmarks selected by the PR workflow, then verify every remote head and PR base. After every rewrite, verify the stack is linear, conflict-free, and self-contained; run [applicable affected gates](validation.md#classify-documentation-only-changes) before publication.
</IMPORTANT>
</purpose>

## Setup when first using `jj`

<setup>
First apply `essential:directions/establish-work-stream.md#select-the-workspace`. This guide runs only after jj is selected; a selected Git worktree or Git checkout uses Git. Never install, initialize, or replace that arrangement implicitly.

For selected jj work, `jj` requires 0.44+ — run `coding:sync-tool --only jj --check`. If installation or upgrade is required and not already authorized by the selection, ask before running `coding:sync-tool --only jj`, then repeat the check.

After the user selects jj initialization, initialize from the repository's primary Git checkout:

```bash
jj git init --colocate
```

A linked Git worktree cannot be initialized in place. This limitation does not authorize replacing a user's Git worktree choice. For selected jj work, prove colocation before creating its separate workspace:

```bash
GIT_HEAD=$(git rev-parse HEAD) || exit $?
JJ_HEAD=$(jj log -r @- --no-graph -T 'commit_id') || exit $?
[ "$GIT_HEAD" = "$JJ_HEAD" ]
```

Use the selected location, collision-checked name, and verified base:

```bash
jj workspace add <selected-workspace-path> --name <workspace-name> \
  --revision <base-revision>
```

Each jj workspace has its own `@` and shares the repository's operation log. Never edit another workspace's working-copy change. Publication does not authorize workspace deletion; `coding:cleanup` owns separately authorized retirement.
</setup>

## Working model

<model>
- `@` is the working-copy change. Most `jj` commands snapshot the filesystem before they run, so a dirty working copy is normal.
- Change IDs survive rewrites; commit IDs do not. Use change IDs while shaping local history and exact commit IDs when binding review or publication evidence.
- Bookmarks are the Git-facing branch refs. Move only the bookmark owned by the selected change or stack.
- Capture the current operation before a rewrite:

```bash
jj op log -n1 --no-graph -T 'self.id().short()'
```

  Restore that operation with `jj op restore <operation-id>` when the owning workflow's integrity check requires rollback.
</model>

## Situation guide

<situations>
| Situation | `jj` route | Owning detail |
| --- | --- | --- |
| Inspect current work | `jj status`; `jj diff --stat`; `jj log -r 'visible_heads()'` | `coding:commit` pre-flight |
| Start a change | `jj new <base>` then `jj describe @ -m "<conventional-subject>"` | [local save](../skills/commit/directions/save.md) |
| Split mixed work | `jj split` or `jj split <paths>` | [split workflow](../skills/commit/directions/split.md) |
| Interactively reorder or abandon a mutable stack | `jj arrange <revset>` after capturing the operation ID | [arrange mutable history](#arrange-mutable-history) |
| Apply a deterministic formatter or content fixer across revisions | configure `fix.tools`, then run `jj fix -s <revset>` | [fix files across revisions](#fix-files-across-revisions) |
| Advance the closest or named bookmark to a descendant | `jj bookmark advance [<name>] --to <revision>` | [advance bookmarks](#advance-bookmarks) |
| Run a read-only task across revisions | `jj run --ignore-changes --root -r <revision> -- <command>` | [run tasks across revisions](#run-tasks-across-revisions) |
| Fix a review bug in a mutable stacked change | save the stack tip; `jj edit <owning-change>`; fix and verify; `jj edit <saved-tip>`; republish the affected suffix with `coding:pr update` | [stacked review fixes](#fix-a-review-bug-in-a-stack) |
| Distribute retrospective fixes | `jj absorb`, then targeted `jj squash --from @ --into <ancestor>` for leftovers | [retrospective workflow](../skills/commit/directions/retrospective.md) |
| Reorder a stack | `jj rebase --insert-before` or `--insert-after` through `coding:commit` | [reorder workflow](../skills/commit/directions/reorder.md) |
| Work in parallel | `jj workspace add` from a shared initialized repository | [work in parallel](#work-in-parallel) |
| Remove a truly empty change | `jj abandon <change>` after proving it is empty | [empty-change scenario](../skills/commit/directions/empty.md) |
| Resolve a divergent change ID | inspect both sides, preserve unique content, then abandon only the redundant side | [divergence scenario](../skills/commit/directions/divergent.md) |
| Correct already-merged work | create a corrective change unless explicit authority permits rewriting shared history | [merged-change workflow](../skills/commit/directions/merged.md) |
| Move selected hunks to an existing branch | use the scoped partial-to-branch route; do not improvise a mixed Git/`jj` sequence | [partial-to-branch workflow](../skills/commit/directions/partial.md) |
| Publish a change or stack | move only selected bookmarks and hand off to `coding:pr create|update` | [PR publication](../skills/pr/directions/create-update.md) |
| Merge a stack | land a GitHub PR stack through `gh stack merge`; merge an ungrouped linear stack bottom-up and let `coding:pr merge` repair remaining topology | [GitHub stacks](../skills/pr/references/github-stacks.md#merge-and-navigate), [PR merge](../skills/pr/directions/merge.md) |
| Retire stale state | inventory registered workspaces and changes; preserve anything dirty, divergent, unreachable, or unproved | `coding:cleanup` |
</situations>

## Arrange mutable history

<history>
Use `jj arrange` when a human needs a visual, interactive reordering or abandonment pass over an already partitioned mutable stack:

```bash
jj op log -n1 --no-graph -T 'self.id().short()'
jj arrange '<root-change>::<stack-tip>'
```

This rewrites history and therefore belongs to `coding:commit`. Keep immutable or merged revisions outside the selected revset. After the TUI exits, inspect the graph, conflicts, descriptions, and content equivalence before accepting the operation. Prefer explicit `jj rebase --insert-before` or `--insert-after` when the desired order is already known or execution is non-interactive.
</history>

## Fix files across revisions

<file-fixes>
Use `jj fix` for deterministic stdin-to-stdout tools such as Prettier. Define the tool once in repository configuration; this example resolves the repository-local Prettier executable through pnpm and preserves filename-aware parsing:

```toml
[fix.tools.prettier]
command = ["pnpm", "--dir=$root", "exec", "prettier", "--stdin-filepath=$path"]
patterns = [
  "glob:'**/*.js'",
  "glob:'**/*.jsx'",
  "glob:'**/*.ts'",
  "glob:'**/*.tsx'",
  "glob:'**/*.json'",
  "glob:'**/*.md'",
  "glob:'**/*.yaml'",
  "glob:'**/*.yml'",
]
```

`jj fix -s` also rewrites every descendant of each source revision. First prove that the source's mutable descendant set contains only the stack you intend to rewrite:

```bash
jj op log -n1 --no-graph -T 'self.id().short()'
jj log -r '<earliest-change>:: & mutable()'
jj fix -s '<earliest-change>' --all-lines
jj op show -p
```

`jj fix` rewrites matching revisions and descendants, deduplicates identical file contents, and saves output only from tools that exit successfully. Tools must therefore be deterministic and must read stdin and write the replacement to stdout. If the inspected descendant set includes an unrelated change, stop and isolate the intended history instead of using that source. Run the rewrite through `coding:commit`, inspect the operation diff, and rerun the affected tests before publication.
</file-fixes>

## Advance bookmarks

<bookmarks>
Use `jj bookmark advance` when a bookmark already behind a selected descendant should move forward without spelling out its current revision:

```bash
jj bookmark list
jj bookmark advance feature/01-api --to <descendant-change>
jj bookmark list feature/01-api
```

With no bookmark name, the command advances the closest bookmarks reachable from the target (which defaults to `@`). Name each bookmark explicitly in publication-sensitive work so an adjacent bookmark cannot move accidentally. The command moves only forward; sideways or backwards movement needs a different, explicitly authorized route. Bookmark mutation belongs to `coding:commit`; remote publication still belongs to `coding:pr`.
</bookmarks>

## Run tasks across revisions

<task-runs>
Use `jj run` to execute the same command in isolated working copies without moving the current workspace:

```bash
jj run --ignore-changes --root -r '<revision>' -- <test-or-lint-command>
```

`--ignore-changes` is mandatory for validation because `jj run` otherwise amends successful revisions with command output. Add `--clean` when cached ignored artifacts could invalidate the result. Run one exact revision per invocation when result order or bookmark attribution matters; `JJ_CHANGE_ID`, `JJ_COMMIT_ID`, and `JJ_WORKSPACE_ROOT` identify the active surface.

Higher-level workflows own the revision set, execution order, failure attribution, and any explicit skip. Follow their reference instead of choosing an ad hoc revset or inferring a skip from another flag.

`coding:pr create|update` requires this runner for its local publication gate: it validates the selected tip first, then each PR bookmark bottom-up through the tip. It stops at the earliest failing surface so the owning bookmark/PR is fixed before publication. The [documentation-only exemption](validation.md#classify-documentation-only-changes) makes the local gate inapplicable; otherwise only that action's explicit `--no-verify` skips it.
</task-runs>

## Fix a review bug in a stack

<review-fix>
When review finds a bug in a stack whose rewrite is authorized, repair the earliest mutable change that owns the faulty artifact. Your own unmerged PR revisions carry that authority under `coding:commit`; a pushed revision that another author's work builds on does not, so create a corrective change for it instead.

1. Resolve and inspect the owning change and its descendants. Record the current stack-tip change ID before switching revisions.
2. Confirm it is mutable and not merged into the destination. Check the owning change and every descendant that will be rebased for publication; require rewrite authority, as defined above, for each pushed revision before continuing.
3. Capture the current operation ID.
4. Run `jj edit <owning-change>`.
5. Apply the bug fix and run the focused validation while `@` is that change.
6. Run `jj edit <saved-stack-tip-change-id>` to return `@` to the automatically rebased stack tip. If the owning change was already the tip, remain there. Use `jj new <saved-stack-tip-change-id>` only when the caller deliberately needs a new change above the completed stack.
7. Verify the repaired chain, then invoke `coding:pr update` for every affected PR from the edited change through the stack tip.

If the target is immutable or already merged, stop using `jj edit` and take the corrective-change route. If fixes belong to multiple ancestors, use the retrospective route instead of serial edits.
</review-fix>

## Work in parallel

<parallel>
Select the work location under `essential:directions/establish-work-stream.md#select-the-workspace`. Within that selected workspace, independent tasks may use additional workspaces; dependent tasks sharing files proceed sequentially there. This ordering rule never overrides the initial isolation selection.

1. Record the default workspace's current change ID and inspect visible heads.
2. Reuse the selected work ID and create the workspace with `jj workspace add` at the intended base revision.
3. Work only from the new directory's own `@`; never reach across workspaces with `jj edit`.
4. Finish with one of these explicit dispositions:
   - keep the parallel change independent and publish it separately;
   - integrate it above the default change with `jj rebase -s <parallel-change> -d <default-change>`; or
   - create an intentional merge change with `jj new <default-change> <parallel-change>`.
5. Verify the resulting graph and retain the workspace. Separately authorized retirement routes to `coding:cleanup`, which forgets the registration before removing its directory.

If `jj workspace add` cannot resolve the base, fetch the selected remote and retry only after confirming the exact revision. If two workspaces edited the same change ID, stop normal integration and use the divergence route.
</parallel>

## Inspection and recovery

<recovery>
| Command | Purpose |
| --- | --- |
| `jj log -r '<revset>'` | Inspect the exact change or stack surface. |
| `jj diff [--from <a> --to <b>]` | Inspect current or revision-to-revision content. |
| `jj file annotate -r <rev> <file>` | Attribute lines before a retrospective fix. |
| `jj op log` | Inspect history-shaping operations. |
| `jj op restore <operation-id>` | Restore `jj` repository state to a captured operation. |
| `jj workspace list` | Inventory registered `jj` workspaces. |
</recovery>
