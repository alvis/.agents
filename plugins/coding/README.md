# Coding

General code production: writing, fixing, refactoring, testing, linting, documenting, and publishing code with history you can trust. Depends on `essential`. Every workflow follows the state contract — worker skills return evidence and manifests; the main agent reconciles state.

## History safety

Two mechanisms make saves and publication safe around AI-driven edits:

- **One `jj` playbook.** [`./directions/jj.md`](directions/jj.md) owns initialization, workspaces, stacked-review fixes, history shaping, publication handoffs, and recovery for every coding skill.

- **Scoped saves.** Lifecycle saves run through `coding:commit` with a sealed path manifest (`--paths-from=<manifest> --manifest-sha256=<sha>`), so a save touches exactly the reviewed file set and preserves unrelated staged or dirty developer work. Any writer after sealing invalidates the manifest.
- **Per-commit QA.** `coding:finalize-commits` verifies every unpushed commit in isolation before `coding:pr create` publishes initially draft PRs, promotes approved surfaces to ready for review, and drives CI to green. The [PR monitor](skills/pr/directions/monitor.md) owns continued feedback and landing observation. History mutation belongs to `coding:commit` alone.

## Skills

| Skill | Use when |
| --- | --- |
| `coding:research` | Pre-planning research for a coding task: related PRs, ADRs, docs, and code, through semantic search when available, as an evidence brief for `essential:plan`. |
| `coding:write-code` | New functions, features, modules, or endpoints via a TDD lifecycle. |
| `coding:draft-code` | Typed skeletons with canonical `TODO(implementation)` placeholders. |
| `coding:complete-code` | Completing explicit production stubs and draft sentinels. |
| `coding:test` | Tests matched to the change type (new code, logic change, bug fix, refactor, performance) and test maintenance: pending markers, coverage gaps, fixtures, redundancy cleanup. |
| `coding:fix` | Diagnosed failures: broken tests, type errors, lint failures, red CI. |
| `coding:refactor` | Behavior-preserving structural improvement of green code. |
| `coding:modernize` | Version-supported syntax/API upgrades. |
| `coding:lint` | Mechanical standards enforcement over a selected scope. |
| `coding:review-code` | Post-implementation / pre-merge review into canonical review artifacts. |
| `coding:document` | Source-backed package and architecture docs after meaningful changes. |
| `coding:commit` | All history mutation: scoped saves, split/absorb, stacking, reordering. |
| `coding:finalize-commits` | Isolated per-commit QA before publishing a stack. |
| `coding:issue` | Create, update, find, and triage GitHub issues with repository templates, bounded search, and code-linked evidence. |
| `coding:triage` | Backlog triage across repositories: investigate issues through `coding:issue`, file them under GitHub Projects, and launch delivery. |
| `coding:advance` | Deliver a project's next unblocked task, an issue, or a problem from discovery boards to merge-ready PRs. |
| `coding:pr` | Create or update PRs initially as drafts, promote approved surfaces to ready for review, publish external reviews, and merge linear stacks through explicit subcommands. |
| `coding:finalize` | Finished coding work only: settles, links, and merges its PRs after the user confirms, then updates trackers and the work stream and cleans up its checkouts. |
| `coding:setup-project` | Project/monorepo scaffolding when structure is missing. |
| `coding:cleanup` | Evidence-based retirement of abandoned worktrees and workspaces, orphan branches, and work dirs, for one work stream or a whole repository. |
| `coding:find-unused` | Read-only dead-code discovery. |
| `coding:sync-tool` | Installing/updating registered CLI tools (brew, jj, gh, …). |

`skills/commit/SKILL.md` carries commit, branch, and local-history directions; the action references under `skills/pr/directions/` carry pull-request directions. `standards/git/` scans rendered PR messages and implementation-diff size and composition; `skills/pr/templates/message.md` owns the PR body shape, [the review templates](skills/pr/SKILL.md) own review presentation, and `skills/pr/scripts/review-publication.ts` consumes those templates and owns review assessment, approval, and publication. Other `standards/` directories carry implementation-scannable policy that `lint` and reviewers enforce; React and Web route their standards through the same executors.
