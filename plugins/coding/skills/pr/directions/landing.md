# Land pull requests by zone

<purpose>
Load this after [create-update.md](create-update.md#6-promote-verified-surfaces-and-add-human-tasks) promotes a PR, and on every [monitor.md](monitor.md) wake that can change a PR's landing state: a review, a description edit, a CI result, or a merge. This direction owns the zone's landing label, its reviewer tasks, automatic merging, stack landing, the landing status reported per layer, the after-merge learnings comment, and the after-merge sync trigger. The zone is the one `classify-pr-size.ts` computed after any reviewer recount under [`GIT-PR-SIZE-01`](../../../standards/git/rules/GIT-PR-SIZE-01.md); this file restates no threshold. [merge.md](merge.md) owns merge gates and transport, and direction approval under [staged delivery](../../../directions/staged-delivery.md#approve-the-direction) is a separate gate that never merges anything.
</purpose>

## Zone policy

<zones>
| Zone | Landing label | Human reviewer | Merge trigger | Landing |
| --- | --- | --- | --- | --- |
| Green | auto-merge | None: no reviewer tasks | Automatic merge gates | Agent squash-merges |
| Yellow | auto-merge | Reviewer tasks from step 6 | Automatic merge gates plus human approval | Agent squash-merges |
| Red, black | manual-merge | Reviewer tasks from step 6 | None | A human merges; keep listening |

Automatic merging is on by default. An `Automatic merge: disabled` line in the receiving repository's `AGENTS.md` or `CLAUDE.md` on its default branch lands green and yellow PRs like red: manual-merge label, reviewer tasks from step 6, and a human merge. A PR whose diff adds, edits, or archives an ADR under `docs/architecture/decisions/` also lands like red, whatever its zone, because an ADR is a human-approved record and that person's merge is its approval; [Explain proposed ADRs](create-update.md#explain-proposed-adrs) shows them the record first. A `direction-review` draft never lands here; it peels into layers that do.
</zones>

## Apply the landing label

<label>
Select the landing label from the `REPOSITORY_LABELS` inventory discovered for this PR in [create-update.md](create-update.md#discover-and-select-repository-labels): an auto-merge label is one whose name or description says the PR may merge automatically once its checks pass, and a manual-merge label is one whose name or description says a person must merge it. Choose at most one exact name; when none fits, apply no landing label and report it. Never create a label.

Apply it only while substantive AI review is `PASS` and hosted CI is green, or the head has [no hosted checks by design](create-update.md#poll-contract), for the current head and base, through the label endpoint in [Attach selected repository labels](create-update.md#attach-selected-repository-labels); a label-driven merge bot must never see it on an unreviewed head. Record the applied name in `artifacts/pr-monitor.md`. Before the agent pushes a new head, remove the recorded landing label, so no merge bot sees it on the pushed head even for a moment; when the head or base changes any other way, remove it at once. Apply it again only after review and CI pass on the new revision. When a recount, an opt-out, or an ADR change alters the landing, swap the recorded label for the new landing's label, and when a green PR becomes yellow, red, black, opted out, or ADR-changing, run step 6's reviewer-task generator with `--apply` so a person is asked to review. Remove only the label this direction recorded; every other label stays.
</label>

## Check the merge trigger

<trigger>
Fetch fresh evidence on each wake, bound to the PR's current head and base OIDs; an event is a hint, never authority. On a wake with an interactive user present, hand off every board [Explain proposed ADRs](create-update.md#explain-proposed-adrs) or [Present the sign-off board](create-update.md#present-the-sign-off-board) left pending for a PR still open, without delaying any other action.

- **Automatic merge gates.** The latest independent review records a substantive `PASS` under the [review-loop exit gate](review-loop.md#exit-gate); hosted CI is green, or the head has no hosted checks by design, under the [poll contract](create-update.md#poll-contract); the PR is open, ready, and mergeable without conflicts; no current review requests changes; no label whose name or description holds the PR from merging is present; every conversation and inline comment has been consumed, so an unconsumed comment delays the merge until its batch is read and answered; the PR is not `BEHIND` or `DIRTY`, and no base commit that landed after the last green run touches its files; and no unchecked specification-deviation task remains in Verification.
- **Human approval (yellow only).** Either any checked task line inside the managed `coding:reviewer-tasks` block whose revision line names the current head and base, or a GitHub review in state `APPROVED` whose `commit_id` is the current head and whose author is a user account, not a bot or app. The generator clears ticks when the head or base changes, so an older revision's tick or approval never counts.

Never check, add, or edit a reviewer, approver, or direction task, and never submit an `APPROVE` review: approval must come from a person. A PR whose trigger does not hold stays open and monitored.
</trigger>

## Merge

<merge>
Run [merge.md](merge.md)'s preconditions for the PR, then merge it with `--method=squash` through merge.md's transport. Never pass `--force` or any administrator or bypass option. When branch protection, a required approving review, or a merge queue refuses the merge, record GitHub's stated reason as the PR's landing blocker, report it, and keep listening; AI reviews submit `COMMENT`, so a repository that requires an approving review blocks green PRs until a person approves. A queued merge is not a merge until GitHub reports `MERGED`. Landing never repairs code: a red-CI repair runs through [repair.md](repair.md) and republishes, which voids the old evidence, and the repaired head lands only after review and CI pass again.
</merge>

## Land a stack

<stack>
Walk the stack bottom-up from its lowest open layer. A layer is eligible when its own zone's trigger holds at its current head and base; the first layer that is red, black, opted out, ADR-changing, unapproved yellow, or otherwise blocked ends the walk, and no layer above it merges automatically, even when green. A layer above that point carries no auto-merge label until the walk reaches it, so a label-driven merge bot cannot land it early. For a GitHub PR stack, read the repository's visibility with `gh repo view --json visibility --jq .visibility`, then merge with squash as the method through [github-stacks.md](../references/github-stacks.md#merge-and-navigate), where targeting a layer merges it and every unmerged layer below it. In a private repository, merge the eligible bottom run atomically with its highest eligible layer as the target. In a public repository, target only the lowest open layer, so each layer lands on the default branch separately and triggers its own CI run; the walk resumes on a later wake, once the restacked next layer passes review and CI again. For a conventional linear stack, validate the whole open stack through merge.md, then run its step 6 for the lowest layer only: merge that layer, and restack and retarget every remaining open layer as its descendants without merging any of them; each restacked layer has a new head, so its review, CI, and approval evidence is rebound before the walk resumes on a later wake.
</stack>

## Landing status

<status>
Report each layer's landing as one status, so a person sees at a glance which PRs need them. Take the first row that holds, top to bottom, from this direction's evidence for the current head and base. A waiting layer ranks above a hand merge because merging a stacked PR can also land the open layers below it. Always write the words beside the emoji, so the status survives a screen reader and a plain-text reply. Once the sign-off board has shown a layer's status, report each later change to it, from an approval, a recount, or a merge, in chat on the wake that observes it, rather than showing the board again.

| Emoji | Status | Holds when |
| --- | --- | --- |
| ✅ | Merged | GitHub reports the PR `MERGED`. |
| ⛔ | Blocked | Review, CI, a conflict, a refused merge, a holding label, or an unchecked specification-deviation task stops it, and the agent cannot clear it alone. |
| ⏳ | Waits | A lower open layer ends the [stack walk](#land-a-stack), or review or CI is still running on its current head, or the agent is repairing it. Name what it waits for and what follows, as in "⏳ Waits for #212, then you merge it". |
| ✋ | You merge it | It lands as manual-merge under [Zone policy](#zone-policy): red, black, opted out, or ADR-changing. |
| 🟡 | Merges by itself after you approve | Yellow, and the human approval [the merge trigger](#check-the-merge-trigger) needs is missing. |
| 🟢 | Merges by itself | Green, or yellow with that approval; the agent merges once the gates hold. |
</status>

## After merge

<aftermath>
After GitHub reports a PR `MERGED`, whether the agent or a person merged it, a review-learnings comment is optional. Post at most one, and only when the PR received review feedback, a human review or comment or an AI review finding, and at least one point from that feedback teaches a lesson that applies to other work. Otherwise post nothing; the merge is complete without it.

1. Fetch the complete discussion: `source "${CODING_PR_SKILL_DIR}/scripts/fetch-review-loop-discussion.sh" "$PR_URL"` returns issue comments, review bodies, inline comments, and threads. Pair them with the dispositions the review loop recorded.
2. When an issue comment already carries this PR's `coding:review-learnings` marker, stop: the comment is posted once per PR. Only the lease-holding main agent posts it, and [monitor.md](monitor.md#consume-events) serializes its wakes, so the check and the post never race.
3. Author the body from [learnings.md](../templates/learnings.md) under `coding:directions/authorship.md`, keeping only the points that pass its generality test. When none passes, stop without posting.
4. Post it with `bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-comment.ts" "$PR_NUMBER" --repo "$HOST/$OWNER/$REPO" --body-file <body>`, read it back, and record its URL in `artifacts/pr-monitor.md` before [landing and settlement](monitor.md#landing-and-settlement) continues.

For a stack, post one comment per merged PR covering that PR's own reviews.

Then hand the merge to `essential:sync` on this work's location, or on the PR URL when the PR has no work stream, whether or not a learnings comment was posted, so the external tasks and documents the PR body names reflect what merged. The lease holder runs it when it reconciles this merge under [landing and settlement](monitor.md#landing-and-settlement). Sync's pending items never block landing and settlement.
</aftermath>
