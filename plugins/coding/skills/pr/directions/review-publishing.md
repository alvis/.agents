# Publishing review communication

<purpose>
Load this from the publication step of `coding:pr review` and for any PR review supplement, review status, or discussion reply. Read and follow [inline-review.md](../templates/inline-review.md) and [overall-review.md](../templates/overall-review.md) before preparing a review assessment. Those templates own presentation; [review-publication.ts](../scripts/review-publication.ts) consumes them and owns assessment fields, semantic-evidence bindings, receipts, live validation, and transport. Never bypass approval by hand-rendering a publication payload.
</purpose>

## Roles and artifacts

<roles>
The independent reviewer writes a structured assessment and runs `approve`; the publication owner receives only the resulting approval artifact and runs `publish`. The publisher never receives loose notes as authority to summarize the review. Each records a distinct logical `agent_id` and its capability; both may use the same authenticated GitHub login. Both files are secret-free temporary artifacts and remain outside the reviewed tree.

Use exactly one discriminated message class:

- `review` carries the complete semantic assessment and its bound inline findings. It is the only class with a substantive verdict.
- `review-supplement` selects finding IDs from one attached, validated `review` receipt. It can publish derived evidence or unanchored findings as a PR issue comment but cannot introduce, restate, or replace a verdict.
- `status` selects one contract-defined status value. It has no free-form body.
- `discussion-reply` binds an independently classified exact body to a target issue or inline comment, or binds a thread-resolution operation to the `thread_comment_id` of a comment in that thread. A reply body that contains an overall assessment or verdict is invalid regardless of its label.

The review assessment must substantively cover intent and behavior, goal and requirement alignment, every applicable static standard with evidence, test-sensitivity reasoning, executed test evidence or a scoped runtime-test waiver, reuse, minimality, limitations or an explicit complete-review state, findings, trust caps, and a substantive verdict. The independent reviewer—not heading detection or the publication agent—owns the quality of that reasoning. A runtime-test waiver replaces only execution evidence; all static, sensitivity, limitation, finding, and verdict fields remain mandatory.

### Minimality evidence

`assessment.minimality` records the audit under `essential:references/working-attitude.md#logical-change-units` in the following fields.

<report>

```yaml
minimality:
  contract: <approved scope reference and revision, or null if unresolved>
  scope:
    result: within_scope | extra_scope | unverified
    evidence: <comparison against approved scope, or missing authority/coverage>
  implementation:
    result: minimal | removable | unverified
    evidence: <simpler alternatives considered and necessity, or coverage gap>
  units:
    - location: <affected paths and code/content locations>
      purpose: <one cohesive purpose>
      basis: <approved requirement, demonstrated defect, or applicable standard; null if unestablished>
      removal_impact: <required outcome, readability, boundary, or validation lost on removal; null if none established>
```

</report>

Verified scope requires a resolved contract and nonempty inventory; `within_scope` requires a governing basis for every unit, and `minimal` requires every removal impact. `extra_scope` or `removable` requires a blocking finding under the code-review evidence threshold. An unresolved contract requires `scope.result: unverified`. Either unverified verdict requires `partial-review`, incomplete limitations, and a named missing authority or coverage gap; it cannot publish an uncapped passing review. The executable enforces these structural relationships and renders the evidence. It cannot prove that a stated basis is approved, a removal impact is true, or the inventory is complete; those remain the independent reviewer's responsibility. Versioned receipts from the prior free-text contract must be replaced, never relabeled.
</roles>

## Approve

<approve>
Set `REVIEW_PUBLICATION` to the absolute path of `scripts/review-publication.ts` only while preparing artifacts. Print the blank assessment with `bun run "$REVIEW_PUBLICATION" form --kind review`, or the `review-supplement`, `status` or `discussion-reply` kind, and fill every field from the pinned review evidence instead of reading the executable for the shape. Each blank shows the values the parser accepts, a list opens with how many entries it takes, and the parser refuses any field left blank. The templates map their presentation to these assessment inputs:

| Input under `assessment` | Evidence to supply |
| --- | --- |
| `statistics` | Counts from the reviewed PR surface, not the whole stack. The zone remains in `review_context.zone`. |
| `summary` | The opening review judgment: state whether the change meets its goal and name any material finding. Do not use this field to narrate the changed workflow. |
| `previous_reports` | The changed dispositions selected by the review-to-review comparison in [review.md](review.md): each entry carries the original report's `label` and `url`, its latest `verdict`, and the `evidence` that changed it. |
| `standards` | One entry per selected standard, with the `scans` paths read (a `plugin:`-prefixed `standard` names that plugin's scan) and every rule ID checked. `passes` needs at least one rule and no violation; `violates` needs a violating rule whose `evidence` names location and correction. |
| `alerts` | `must_change`, `worth_considering`, and `unanchored` carry the corresponding template alert text, or `null` when omitted. Supply `must_change` exactly for `REQUEST_CHANGES` with anchored blockers, capped or not, `worth_considering` only for substantive `PASS` with anchored optional findings, and `unanchored` whenever unanchored findings exist. |
| `verdict_sentence` | The template's closing sentence: what clears the blockers, what could not be trusted, or what to watch after a passing review. The renderer selects the glyph and alert. |

Set `review_context.human_signoff_required` from the PR's human review requirement without reading or checking human approvals. Set each `review_context.ci.expected_checks` entry to `{ "name": "...", "workflow": ".github/workflows/ci.yml" }` for a discovered workflow file, `link_prefix` for a provider whose check link is not a GitHub Actions run, or `app_id` for a required check discovered from branch protection or a ruleset before its first observation. A workflow check's Actions run link is resolved to its workflow file path and pinned head; its display name alone is insufficient. A configured `app_id: -1` explicitly permits any provider for that required context; a positive ID is matched against check runs for the pinned head. Use `*` only as a trailing stable matrix-job name prefix. Bind the discovered source so an unrelated passing check with the same name cannot satisfy it. Set `expected_sources_confirmed` to `true` only after workflow, branch protection, and ruleset discovery under [review.md](review.md#discover-ci-sources). Run `policy-hash` in that discovery step and copy its `required_policy_sha256` into `review_context.ci`; publication and later updates stop if the classic protection or effective branch rules change. An unapproved neutral result remains pending. A known failure, a `REQUEST_CHANGES` verdict or red CI, takes precedence over pending or not-run CI whatever trust caps the review carries; a cap only stops a pass from claiming full verification. The reviewer approves the pending, not-run, no-checks, green, and red renderings together; the no-checks rendering is the not-run body for a head with no check at all. Inspect all five `ci_variants` bodies; the receipt binds their exact bytes and preserves one review event and one inline-comment set.

Keep findings as raw title, body, and evidence; never pre-render badges or inline markup into them. The executable reads its adjacent installed templates, selects their applicable sections, and substitutes literal tokens. Missing or malformed templates block approval and publication. Then issue the receipt:

```bash
bun run "$REVIEW_PUBLICATION" approve \
  --assessment "$REVIEW_ASSESSMENT" >"$REVIEW_APPROVAL"
```

A supplement additionally passes `--parent-approval "$PARENT_REVIEW_APPROVAL"`. Approval performs structural validation and deterministic template rendering, then binds the contract version, template content digests, repository and PR, reviewer and publisher identities, head and base revisions, semantic-evidence digest, normalized assessment digest, exact rendered UTF-8 payload bytes and digest, inline anchors, substantive verdict, submitted event, trust caps, and any parent review receipt. It does not infer semantic adequacy from nonempty strings; running `approve` is the independent reviewer's explicit semantic approval of the assessment and rendered result. Inspect the decoded `payload_utf8_base64` against the templates before handing off the artifact.

Run `validate --approval "$REVIEW_APPROVAL"` to inspect an artifact without GitHub access. Validation regenerates the receipt and fails on missing, malformed, altered, or internally inconsistent content. Any assessment, template, body, anchor, event, identity, parent, or receipt change requires the independent reviewer to issue a new artifact, and so does a revision change that `carry-over` refuses. When only the head or base moved while the governing contract and discussion stand as reviewed, the publication owner runs, in a checkout that holds the reviewed and the new commits:

```bash
bun run "$REVIEW_PUBLICATION" carry-over --approval "$REVIEW_APPROVAL" \
  --head "$NEW_HEAD_OID" --base "$NEW_BASE_OID" >"$CARRIED_APPROVAL"
```

Run it once for each PR of a stack. It issues an approval only when the PR changes the same paths with the same modes and contents, and the base movement touched none of them and nothing under `.github/`, which decides the expected checks; otherwise it names what differs for the reviewer's next mission. The carried approval embeds the original one and keeps its reviewer, reviewed revision and verdict; the body names both revisions, and a native review repeats no inline comments. An approval with a trust cap is refused, because a cap names evidence that must be looked at again, and hosted CI is read live at publication as for any review. The base ref stays the one reviewed. Approvals under an earlier `contract_version` are stale; prepare and approve a current assessment instead of relabeling an old receipt.
</approve>

## Publish

<publish>
The publication owner invokes the resolved script path literally; shell variables, aliases, compound commands, and extra flags are not the supported hook form:

```bash
bun run /absolute/path/to/plugins/coding/skills/pr/scripts/review-publication.ts publish --approval /absolute/path/to/review-approval.json
```

The publisher first regenerates the approved payload in memory, re-reads the PR head OID, base ref and OID, PR author, and authenticated publisher, validates the target comment or review thread for replies and thread operations, and reads live hosted CI. It sends the approved pending, not-run, no-checks, green, or red bytes through one `gh api --input -` call, and reports a no-checks head's `ci_state` as `not_run`. The [opening marker](../templates/overall-review.md) states which of those CI states, trust caps, and human sign-off the body reflects; pending CI also gets an explicit wait sentence. The publisher reads the same runs as the poll contract's `checks` action, the newest run of each check, and classifies them by [the poll contract](create-update.md#poll-contract). So a cancelled run that a newer run of the same check replaced never publishes failed, and a skipped expected check, or a head with no passing check when none are expected, publishes not run, never passed. Before any write, compare the authenticated GitHub publisher with the live PR author case-insensitively on each stack member. Stop on missing or changed identities. Apply this choice to every initial review, re-review, remediation and monitor update.

- Same account — use only the issue comments API through `publish`. Put the complete independent review, located findings, verification evidence and substantive verdict in one ordinary PR conversation comment. Never try a formal review (even `COMMENT`), pending review, inline comment, approval or change request. The receipt has a null `submitted_event`. The publisher searches all comment pages for its marked review on this PR and edits it in place. For changed evidence or a new revision, approve the complete replacement and run `publish` again. Include dispositions and supplements in that replacement. Never split off findings or fall back to another transport.
- Different accounts — submit a native review with pinned `commit_id` and inline findings. Submit `REQUEST_CHANGES` for every blocking verdict, capped or not, otherwise `COMMENT`. Never approve.

Capture the returned `review_id` (conversation comment ID or native review ID) and `ci_state` with the receipt and pinned revision for the active monitor.

When the active monitor reports a CI change for any conversation review or a native review posted while CI was pending or not run, the publication owner invokes the guarded update route with that ID and the original receipt:

```bash
bun run /absolute/path/to/plugins/coding/skills/pr/scripts/review-publication.ts update --approval /absolute/path/to/review-approval.json --review-id 123
```

The update route verifies the pinned PR, publisher and exact approved body before and after polling CI. It patches the same conversation comment by ID for any CI change, including reruns. For a native review it also checks the review commit and updates only pending or not-run bodies, preserving the event and inline comments. An unchanged state returns that `ci_state` without a write; a write returns its revalidated `ci_state`, review ID, and GitHub response. The parent acts on that returned state under [the poll contract](create-update.md#poll-contract): confirmed red routes the owning create/update parent to serialized repair, green finishes that review's CI update, and pending or not run waits for the next CI wake. A head with [no hosted checks by design](create-update.md#poll-contract) keeps its not-run body, and the parent takes step 6's apply and landing handoff without waiting for green. A changed head/base, author, or review body blocks the update. For a changed head or base, [carry the approval over](#approve) and publish it; where carry-over refuses, and for any other change, a new exact-revision review is required; inaccessible CI requires a concrete access fix. The publication owner uses the existing [watcher](monitor.md) when one runs and keeps it after terminal CI. For a standalone `coding:pr review`, start or reuse one watcher with the same read-only CI contract, saved receipt, review ID, and pinned revision; report red without taking ownership of code repair. The [review artifact lifecycle](review.md#locate-or-create-the-review-tree) retains the approval receipt through any monitored update. The independent reviewer does not schedule or update its own review.

`publish --dry-run` is available to the reviewer outside the guarded publication form: it performs live metadata reads and returns the exact outgoing payload without the final write. A publication failure or GitHub 422 never authorizes editing or retrying a receipt. Re-anchor or reclassify the finding in the structured assessment, have the independent reviewer approve the new exact payload, and publish that new artifact.
</publish>

## T3 relay

<relay>
For self-authored assessments always run [publish](#publish) directly. The T3 review relay refuses them. For other PRs when the harness requires T3, use the same independent [approval](#approve) for each initial or follow-up review, supplement, status, reply, or thread operation. Keep overall assessments and verdicts in a review with its template-rendered inline findings. Never summarize one in a discussion reply. Give every reply its own classified exact-body receipt and every resolution or reopening its own target-bound receipt.

```bash
bun run "$REVIEW_PUBLICATION" validate --approval "$REVIEW_APPROVAL"
bun run "$REVIEW_PUBLICATION" t3 --approval "$REVIEW_APPROVAL"
```

The second command performs the publisher's live reads and prints `{tool, arguments}` without posting. Call that tool once with those exact arguments. For `functions.exec`, append `--wrapper` to the second command and pass stdout verbatim as the entire tool input. Never evaluate it in a shell. To check the wrapper before dispatch with a source checkout or an unverified hook installation, pipe that output through the guard and require an explicit allow:

```bash
set -o pipefail
bun run "$REVIEW_PUBLICATION" t3 --approval "$REVIEW_APPROVAL" --wrapper |
  jq -Rs '{tool_name:"functions.exec",tool_input:.}' |
  bun --install=force "$REVIEW_PUBLICATION" guard |
  jq -se 'length == 1 and (.[0].hookSpecificOutput.permissionDecision // .[0].decision) == "allow"'
```

The relay maps the approved event to `comment` or `request-changes`, pins `expectedHeadSha`, and translates inline sides and ranges for `pull_request_review`. It maps discussion operations to `pull_request_respond`, resolving an inline comment to its live thread through GitHub GraphQL. Verify that T3's default connection uses the same github.com publisher as the local GitHub CLI. After submission read back the PR, check the published revision, body and anchors, and capture the review ID and CI state for monitoring. T3 documents a head check only for approval, which this contract never submits. A moved revision or an ambiguous response requires reconciliation before another write.

The CLI indexes the approval path and digest by the exact tool and arguments in a private per-user temporary directory. Keep the file accessible to the hook under the same user and temporary root. The guard revalidates the receipt and repeats the live reads. If CI changes, regenerate the relay. A changed target requires fresh approval. A matching call can be replayed while the receipt remains accessible, so check the discussion for duplicates.
</relay>

## Guarded routes and limits

<limits>
The global PreToolUse gate stops direct review and review-comment writes; it is not a sandbox. It denies raw `gh pr review` and `gh pr comment`, `gh api` writes to the protected pull-request review REST routes, and the protected review GraphQL mutations, including body-file or stdin forms and global `-R`/`--repo`/`--hostname` options. The protected REST routes are `pulls/{n}/reviews`, `pulls/{n}/reviews/{id}`, `pulls/{n}/reviews/{id}/events`, `pulls/{n}/reviews/{id}/dismissals`, `pulls/{n}/comments`, `pulls/{n}/comments/{id}/replies`, `pulls/{n}/ccr/comments/{id}/resolve` and `/unresolve`, `pulls/comments/{id}`, and `pulls/reviews/{id}`, under `repos/{owner}/{repo}` or the `repositories/{id}` alias, as relative paths or full URLs. A slot matches its literal value or an expansion that could hold it, and one variable may stand for `{owner}/{repo}`, such as `$GITHUB_REPOSITORY`; `repos/$REPOSITORY/issues/$N/comments` stays an issue route. The protected mutations are `addPullRequestReview`, `addPullRequestReviewComment`, `addPullRequestReviewThread`, `addPullRequestReviewThreadReply`, `deletePullRequestReview`, `deletePullRequestReviewComment`, `dismissPullRequestReview`, `resolveReviewThread`, `submitPullRequestReview`, `unresolveReviewThread`, `updatePullRequestReview`, and `updatePullRequestReviewComment`. Issue comments are outside the gate: `gh issue comment`, the coding `gh-issue-comment.ts` drop-in, REST `issues/{n}/comments` and `issues/comments/{id}`, and the `addComment`, `updateIssueComment`, and `deleteIssueComment` mutations are left to issue triage, whose wrapper behaviour is in [GitHub issue directions](../../issue/directions/github.md). None of these routes checks whether a number names an issue or a pull request: a pull-request number is accepted and writes that pull request's conversation comments. The coding [`gh-pr-comment.ts`](../../../scripts/gh-pr-comment.ts) drop-in posts plain, non-review comments: the gate denies it only for an inline `--body`/`-b` that reads as a review verdict, and the script itself refuses any such body, inline or from a file, on both routes. In the native Claude, Codex, and Grok hooks and the OpenCode V2 adapter, the gate reads a whole script when its text names a protected route, mutation or subcommand: every command in its loops, functions, substitutions, pipelines and heredocs, behind launchers such as `rtk`, `env` and `xargs`, and inside `bash -c`, `eval` or a script it writes, with the values the script itself assigns put in place. So read-only `gh`, `gh api` and GraphQL queries pass in any of those forms. A part it cannot resolve, such as a method from the environment, a query from a file, or text that spells a write in or beside a command that could run it, is refused only when the script also shows a sign of writing; put the values in the command or split the write-shaped text off. The gate treats every word whose basename is `gh`, in any letter case, as a possible `gh` command, so it also refuses a command where such a word is only an argument followed by words it cannot read as `gh` options, such as a repository named `gh` in `gh issue list --repo acme/gh --state open`, and any command with more than eight such words; it fails closed, so reorder the options or run the read another way.

Native enforcement requires a harness that delivers the call to PreToolUse. The gate covers bare and namespaced `pull_request_review` and `pull_request_respond`, and refuses the GitHub connector's direct review, dismissal, reply, edit and thread-resolution tools. For visible `functions.exec` source, it parses literal dot and bracket access on `tools`, including optional chains, and accepts only the generated single call with JSON arguments. Bun needs network access on first use to cache Acorn and its walker. A parser failure blocks the candidate call. It cannot see hidden dispatch, computed names, arbitrary aliases or other runtimes. A source checkout alone does not activate hooks in a running session. A manual check verifies only the supplied input.

A script whose text names no protected route, mutation or subcommand after a `gh` is out of scope: a script file it only runs, a GraphQL query it only names by file inside a compound command, a variable standing for `pulls` or for `gh` itself, an option or brace expansion between `pr` and its subcommand, an existing `gh` alias or extension, `curl`, and other SDK or MCP clients. Issue-comment routes can post, edit, or delete pull-request conversation comments, including publisher receipt comments, without a receipt; the maintainer accepts this so issue triage can publish. The receipt provides exact-content and revision consistency, not cryptographic proof against a malicious process with the same filesystem and command authority. The publisher's final metadata read and GitHub's write are not atomic, so a remote revision change after that read remains a race; `commit_id` prevents silent inline relocation, but GitHub supplies no compare-and-publish primitive.

Agent instructions require the independent reviewer to own semantic approval and the publisher to relay only its receipt. Executable checks enforce receipt structure, exact bytes, supported shell routes, live bindings, event derivation, and transport; they cannot independently judge prose quality or authenticate a logical agent beyond the exposed GitHub identity and recorded capability.
</limits>

## Re-review hygiene

<hygiene>
The PR re-review ledger uses `still_applies`, `fixed`, and `does_not_apply`; local review-code finding statuses remain owned by that skill's report template. Reopen a settled finding only when new evidence invalidates its prior disposition. Do not repost an existing finding. For a changed disposition, record it in the next independently approved assessment or exact-body discussion reply, and let the contract render and publish it.
</hygiene>
