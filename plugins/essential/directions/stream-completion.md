# Finishing a work stream

<purpose>
Read this when a stream's execution finishes, and when a `reviewing` stream is settled on resume. Everyday planning does not need it — the always-read contract states only the rule, and the detail lives here.
</purpose>

## One stream at a time

<focus>
Work **one** stream to completion before starting another. Parallel streams split attention and leave an overview full of things nobody is finishing. The rule is measurable in the stream's own fields ([state-format.md](../references/state-format.md)): at most one stream sits at phase `working` or `reviewing`. No check enforces this; the fields make it countable.

A `reviewing` stream still holds that slot. Submission does not free capacity — **landing** does, because a verdict can send the work back, and a second front opened while the first can still return is exactly the split the rule exists to prevent. Capacity is freed by a stream reaching `completed`, or by parking or handing it over. Being blocked frees nothing: a stream waiting on someone else records `- Blocked on: <who or what>` and stays in the pipeline at the phase it reached.
</focus>

## Execution finished is not terminal

<finish>
Finished execution lands in phase `reviewing`, never straight in a terminal state unless the work has already landed. The submission evidence depends on what the stream delivers:

1. For coding work, propose the pull request(s) through [coding:pr create](../../coding/skills/pr/SKILL.md). For non-coding work, name the reviewed deliverables and the person whose explicit acceptance is required.
2. Run `state_stream submit` ([state-tools.md](../references/state-tools.md)) with that submission and `blockedOn` naming the reviewer, CI, or accepter, so whoever resumes can check the submission without rediscovering it. Put the changes that finish the stream, such as the last task's `finish`, in the same call's `ops`. It applies them, records the submission, sets phase `reviewing`, journals the move, and reconciles the stream's `overview.mdcx` row in one write.
3. When a verdict sends the work back, run `state_stream reopen` with why; the stream returns to `working` with its submission kept, and `submit` again replaces that submission once the work is redone.

`reviewing` requires every required executable leaf to be `done` **and** the applicable submission recorded. Such a stream is not resumable — there is no next task to hand anyone — and it is not a mere index marker either: it holds the one-stream-at-a-time slot until its verdict arrives.
</finish>

## `completed` requires landing evidence

<landing>
`completed` is terminal and reachable **only** with a recorded submission, **only** on the landing evidence appropriate to the stream:

- **Coding work:** every required recorded pull request observed merged with its merge timestamp and revision (`gh pr view <n> --json state,mergedAt,mergeCommit`), or the stream's changes observed present on the default branch when no PR exists. Verify the charter success criteria and remaining required deliveries; one merged stack member or a closed-unmerged PR cannot complete the stream. `coding:skills/pr/directions/monitor.md` owns immediate merge observations and the watcher's lifetime; its executor returns landing evidence to the main-agent lease holder for reconciliation.
- **Non-coding work:** explicit acceptance records the accepter, accepted artifact, and revision, and the promotion receipt lists every durable result promoted out of the transient state root into its authoritative destination or evidences `not required` when none exists.

Run `state_stream complete` first, with the evidence nodes it cites in its `ops` when they are not recorded yet, passing the landing evidence, the promotion receipt, and for coding work each pull request that merged since submission with its `mergedRevision`; it writes the completion receipt and the overview row, and refuses while any recorded pull request is unmerged. A stream whose work landed before anyone submitted it passes its `submission` to the same call. Then [triage the stream's backlog items](backlog.md#after-landing), [publish the retrospective with `state_stream` `publish`](journals.md), and acknowledge persistence before treating completion as finished. Return that evidence to the publication owner for thread settlement under `coding:skills/pr/directions/monitor.md`; release the main-agent lease before settlement. [Retirement](retirement.md) remains a later, separately gated archival action. The project history remains available after the overview's recent view rolls over or the stream archives.

On this transition, `complete` removes the `Blocked on:` value that named the now-met submission wait. Pass `blockedOn` to retain a blocker only when it is independently unresolved and still has a concrete owner or durable carrier; completion does not erase that separate question, and retirement remains gated on its resolution.

An author's assertion that the work is finished is never landing evidence. For non-coding work the author may also be the accepter only when the charter explicitly grants that authority. Passing tests are not landing evidence while review, sync, publication, durable promotion, or history anchoring remains required.

[essential:takeover](../skills/takeover/SKILL.md) settles every `reviewing` stream against this rule before it offers the next task, and asks — never assumes — whether a settled stream's source tree should be removed, routing any removal to [coding:cleanup](../../coding/skills/cleanup/SKILL.md).
</landing>
