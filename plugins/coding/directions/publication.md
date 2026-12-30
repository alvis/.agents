# Publication workflow

<purpose>
Read this before authoring, creating, updating, reviewing, or merging a pull request or stack.

`coding:pr create|update` exclusively owns branch publication, pull-request bases, and CI. `coding:pr merge` owns merging; [GitHub stacks](../skills/pr/references/github-stacks.md#merge-and-navigate) owns how a GitHub PR stack lands. Creating or updating a pull request must use those skills, never hand-written `git`, `jj`, or `gh` publication commands. A coding PreToolUse hook refuses to create or merge a pull request until the session has loaded `coding:pr`, refuses a create that is not a draft, and leaves draft only to the ready drop-in that verifies a passing review; [the compatibility matrix](../../../COMPATIBILITY.md) owns which commands and tools it covers in each harness.

The selected `coding:pr` action owns publication review and closure. Reuse applicable independent evidence under [review ownership and evidence](review-evidence.md), but always verify the actual head and base, all discussions and dispositions, required authorization and every expected hosted CI check. For PR creation and updates, [advisory local checks](../skills/pr/directions/create-update.md#2-run-feasible-local-checks-for-early-feedback) never block publication or change hosted coverage. No current independent evidence means no approval.

Apply [command output](output.md) to remote inventories, discussion, diffs, logs, checks, and JSON. Page complete remote collections into a retained artifact, then emit only the fields and failure evidence needed for the selected decision.

For `jj` publication mechanics, read only the shared setup and safety sections plus the selected publication recipe in the [Jujutsu guide](jj.md). Push all and only the bookmarks selected by `coding:pr`, then verify each remote head and pull-request base.
</purpose>
