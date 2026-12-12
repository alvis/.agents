---
name: finalize
description: "Finalize finished coding work only: confirm every change is pushed, green, and reviewed, link its issues, show the user what will merge and get their confirmation, merge the PR or stack, update trackers and work state, then clean up its local checkouts. Use when essential:finalize or the user asks to finalize, land, or close out code changes."
requirements:
  model: capable
  effort: deliberate
---

# Finalize

<purpose>
Take finished code changes from published pull requests to merged, tracked, and recorded. `essential:finalize` dispatches here for coding work; the steps themselves live in `coding:directions/finalize.md`.
</purpose>

## Boundaries

<boundaries>
<IMPORTANT>
Trigger only when the work being finalized is a code change in a Git or jj repository delivered through GitHub pull requests. Work with no code change — a specification, design, document outside a repository, research, or analysis — is not coding work even when it mentions code; leave it to its own domain's end-of-work skill and do nothing here.
</IMPORTANT>

- Use for: finalizing, landing, or closing out finished coding work, singly or as a stack.
- Do not use for: per-commit QA before publication (`coding:finalize-commits`), publishing or merging a PR on its own (`coding:pr`), or pausing unfinished work (`essential:handover`).
- Only the main agent holding the work's lease runs this skill, because it merges and writes trackers and the state root.
</boundaries>

## Inputs

<inputs>
- **Optional**: a Work ID, work directory, PR or stack number or URL. Default: the PRs this session created or updated, plus those recorded by any work stream whose lease this session holds.
- **Prerequisites**: authenticated `gh`.
</inputs>

## Workflow

<workflow>
Confirm the work is coding work under the boundary above; if it is not, report that and stop. Otherwise read `coding:directions/finalize.md` and follow it step by step, in order, without skipping a step that has anything to do.
</workflow>

## Completion

<completion>
Report each PR with its merge state, method, and merge commit; the issues linked; the trackers updated with their results; the work-stream transition; the checkouts and branches cleaned up or kept; and any step left pending with what unblocks it. Until the user confirms the merge, report the work as awaiting confirmation, not finalized.
</completion>
