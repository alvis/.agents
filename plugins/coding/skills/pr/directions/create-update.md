# Create or Update Pull Requests

## Workflow at a glance

<overview>
1. Resolve the requested change or linear stack, its GitHub push remote, open PRs, exact heads and bases, required PR shape, and known issue identities; search for issues only when none is known and the user permits search.
2. Audit submitted files and apply every relevant standard; run applicable pull-request tests and lint through `jj run`: integrated tip first, then every independently publishable surface bottom-up.
3. Publish saved bookmarks bottom-up, author and scan each PR body, apply its available archetype label, and verify the remote head, base, draft state, body, and labels.
4. Automatically run the PR review loop with the independent delivery reviewer or a fresh independent replacement, consuming valid source evidence under `coding:directions/review-evidence.md`, converging findings by repairing the owning change and restarting invalidated discovery and verification gates. Skip this step only for `ACTION=create` with an explicit `--no-review` or equivalent request.
5. Start the [PR watcher](monitor.md) after each PR is created, keep it through review and landing except while a user decision is pending, and consume its CI observations through the poll contract; repair red surfaces and republish without hiding blockers.

Load the complete workflow from `coding:pr create` or `coding:pr update`; `coding:pr author` loads only [Author the PR text](#author-the-pr-text). Turn one saved change or stack into live draft PRs, automatically review them after publication, then make each ready once AI review passes and hosted CI passes, or has not run because its checks skip drafts or the head has none by design, on its exact revision. An explicitly unreviewed creation stays draft even after green CI. This workflow composes deterministic Conventional Commits PR text, publishes bottom-up, and owns hosted CI convergence and the [PR monitor](monitor.md) through landing or an explicit monitoring blocker. Repair obeys the **Coherence Mandate**: produce one continuous work; rewrite over restructure, restructure over integrate, never append. Dissolve new content into the existing structure. Visible seams, parallel paths, addenda, vestigial helpers, and tack-ons are forbidden.

Reviewers own size-standard findings and reviewability judgments. This workflow owns pull-request authoring and publication directions, deterministic zone calculation, and the gates below. Scan each implementation diff and rendered PR body against `coding:standards/git/`; [message.md](../templates/message.md) owns the bundled body shape.
</overview>

## Pull-request directions

<directions>
- Format the title as a Conventional Commit subject, except that a [`direction-review` draft](../../../directions/staged-delivery.md#build-the-draft) on a `wip/<work-id>` head takes the `wip` title staged delivery derives from that subject.
- Never write an issue-closing keyword in the PR title or body. Associate every issue the PR resolves as PR metadata, the manual Development link that `directions/issues.md` under `CODING_PR_SKILL_DIR` sets and verifies, and list it in the body's Related section as a plain reference like every related issue.
- Open every human-authored PR as a draft. A documented incident may authorize a hotfix exception, published only through `gh-pr-create.ts --hotfix-incident <incident-url> --user-words "<their words>"` on the user's own words authorizing it; automated dependency or generator PRs follow their platform configuration.
- Use a repository-local PR template when present; otherwise render [message.md](../templates/message.md). Keep labels and size bookkeeping out of the title and body.
- Before submission, inspect every changed file under `GIT-PR-TYPE-05` for a durable purpose and remove prohibited artifacts through the implementation/history owner. Select and apply every relevant standard through `essential:directions/standards.md`; fix violations and record green revision-bound evidence in Verification before publication.
- Bind authoring and review evidence to the exact head and base OIDs. Verify reusable source evidence and any content-equivalent mapping under `coding:directions/review-evidence.md`; always bind publication checks to the actual head/base pair.
- Make each PR independently valid and reviewable. Keep its tests and package lockfiles with the implementation that needs them.
- Keep each PR draft through publication and review authoring; [step 6](#6-promote-verified-surfaces-and-add-human-tasks) owns readiness and reviewer tasks. A [`direction-review` draft](../../../directions/staged-delivery.md#build-the-draft) never becomes ready: attach every relevant existing repository label for a direction review, such as one whose name or description marks a design proposal or an architectural direction awaiting review, through the [label selection](#discover-and-select-repository-labels) below, keep it draft on every create, update, and green-CI event, and close it only as [Close a peeled draft](#close-a-peeled-draft) directs. Zero residual diff alone decides that close; a caller's instruction to close or supersede the draft is a plan step, not a user decision, and never overrides it. A materially expanded surface returns to draft; notify reviewers when they need the changed context.

### Select the PR archetype

Select `feature-flag` only when the target project has implemented flag support and this change implements or modifies a flag. A template section or PR size does not establish project support or authorize adding it.

For each head, choose the `--archetype` value accepted by `scripts/scan-pr-message.ts` that best describes its implementation surface. This controls conditional body evidence and scanner behavior only; repository labels come only from the receiving repository's live inventory below.

Accept the delivery owner's companion review receipt as internal context, not a public option. It can satisfy source-analysis coverage after independent validation; it never waives publication, discussion, or CI checks.
</directions>

## Boundaries

<boundaries>
- Use `ACTION=create` to compose a PR title and body, publish a new saved change or ordered stack as draft PRs, and monitor every GitHub check through repair. `coding:commit --create-pr` reaches this action through its required handoff.
- Use `ACTION=update` to republish an existing draft PR or stack, refresh its title, body, and bases, and monitor every GitHub check through repair.
- Do not use for: saving work without publication (`coding:commit`), reviewing code, merging PRs (`coding:pr merge`), or creating a new stack solely by reshaping local history (`coding:commit --reorder`).
- Multi-template directories (`.github/PULL_REQUEST_TEMPLATE/*.md`) are intentionally ignored — selecting between them is a human choice and out of scope.
- Delegate noisy commands to one small read-only tester before publication and one small read-oriented poller after publication, following the repository delegation contract at `governance:standards/delegation/`.

<IMPORTANT>
- Ownership is singular: `coding:commit` owns direct history mutations; its `--reorder` workflow owns reshaping/reparenting when a root cause belongs in a lower PR outside the current PR; the core publication phase below owns batch push, restack, and PR-base mechanics. The parent alone dispatches the scoped fixer, accepts its edits, and performs commit, push, and restack mutations; the poller remains read-only.
- Before every push, apply the [non-code classification](../../../directions/validation.md#classify-non-code-changes); for mechanically applicable surfaces unless the caller explicitly supplied `--no-verify`, run the applicable `pull_request` test and lint tasks through read-only `jj run` at exact revision anchors. Run the selected tip first as a canary, then every selected PR surface bottom-up through the tip. Follow [verify.md](verify.md) for isolated tooling/dependency setup and CI environment supply. Attempt the exact command before treating an unavailable variable as a failure. Only captured failure evidence naming a missing CI-declared variable may open the per-surface exception: ask for an explicit source and rerun or approval of that exact revision and lexically sorted name list. Never infer approval from another flag or caller, invent an empty value, or push after any other unresolved local failure.
- `--no-verify` skips only this invocation's local revision-bound parity gate and must be recorded with every skipped bookmark and PR. It never skips hosted CI, review, publication checks, or authoring checks and is never implied by `--publish-only`, a commit-time flag, or missing secrets.
- `--no-review` skips only the AI PR review loop for `ACTION=create`. It does not skip local verification, hosted CI, PR authoring, or publication checks. Only the user's own words opt a PR out of review or readiness. Never offer draft or ready state, or skipping review, to the user as a publication choice: every PR except an incident-authorized hotfix opens draft and leaves it only through [step 6](#6-promote-verified-surfaces-and-add-human-tasks), after the review loop passes or on the user's own words asking for an unreviewed creation to be ready. Never infer `--no-review` or keep-draft from `--no-verify`, a reviewer's absence, an earlier independent review, which the loop reuses as evidence, a request to open “draft” PRs, which names the state every PR starts in, or a prior request. A brief, state file, or summary that records either opt-out quotes the user's words; an unquoted record is an inference and does not carry forward.
- Internal `--publish-only` returns after leased pushes, metadata updates, and head/base verification. Its verified review-loop or red-CI-repair parent retains CI convergence and either review convergence or the explicit unreviewed-create decision; it is never a direct-caller option.
- Fix root causes. MUST NOT weaken a correct test, alter a valid expectation, add ignores/suppressions, or delete checks merely to pass. Edit a test only when captured failure evidence proves the test itself is the root cause.
- Never report success while any PR in the resulting stack is pending or red.
</IMPORTANT>
</boundaries>

## Inputs

<inputs>
- **Required**: `ACTION=create|update`, supplied by the router. `create` defaults to the current saved change — the jj working-copy change (`@`), or `HEAD` on the git path — and includes ordered unmerged descendants when they form a stack. `update` requires an open PR number/URL, a ref whose head has an open PR, or an unambiguous current branch with an open PR. Bind a bare number's namespace through [resolve.md](resolve.md) before treating it as a PR; a `stack` resolution selects that stack's member PRs.
- **Optional**:

| Input | Effect |
|---|---|
| `<commit-ref>` | Publish a resolvable jj change ID/revset/bookmark or git branch/SHA and its selected stack. Any jj revset (`@`, `@-`, a change id) or git ref (`HEAD`, `HEAD~1`, a SHA) also selects the commit to author from; behavior is deterministic given the ref. |
| `--branch-prefix <name>` | Override the derived stack bookmark prefix. A prefix other than a resolved stream's `<type>/<work-id>` publishes a branch that will not resolve back to its work state — expected for a branch predating that convention, deliberate otherwise. |
| `--remote <name>` | Select the named push remote explicitly; remote names are treated as values even when they begin with `-`. |
| `--no-verify` | Explicitly skip the local revision-bound test/lint gate for this publication only. Record every skipped bookmark and PR; hosted CI and all other publication gates remain mandatory. |
| `--no-review` | For `ACTION=create` only, skip the automatic AI PR review loop only when the user's own words ask to create without AI review, under the [opt-out rule](#boundaries); a calling agent's flag alone does not qualify. Keep every resulting PR draft and omit reviewer tasks even after green CI. Reject it for `ACTION=update`; a later ordinary update runs the loop. |
| `--max-iteration <count>` | Set the maximum number of attempted independent review or targeted verification passes, counting the rounds the change already had. Reject before mutation unless `<count>` is an ASCII decimal integer greater than zero; the default is `3`. |
| `--dry-run` | Print the test, publication, and monitoring plan without agents or local/remote mutations. |

- **Internal continuation**: `--publish-only` is absent from public usage. Accept it only when the current invocation was issued by [review-loop.md](review-loop.md) or [repair.md](repair.md) and carries that parent's exact stack map, head/base OIDs, expected hosted checks, retained `MAX_ITERATION`/`REVIEW_ITERATION`, and the original creation review decision when the parent repairs a creation. A repair of an explicitly unreviewed creation may skip review; every other parent retains review convergence. Reject a direct invocation, an unknown owner, or missing/stale context before any mutation. The parent remains responsible for CI convergence.
- **Prerequisites**: for publication — a clean saved change or linear stack, authenticated `gh`, and remote push access. `jj` is preferred and drives publication whenever it is both installed on PATH and initialized for this repository; prove that functionally rather than by directory presence, since a `.jj` and a `.git` directory can exist without sharing a backing repository. A registered parallel workspace intentionally has no workspace-local `.git`; accept it when `jj git root` names a Git directory and the active `@-` object exists there. Use the same predicate as `sync-pr-stack.sh`:

  ```bash
  PUBLICATION_VCS=git PUBLICATION_GIT_DIR=
  if command -v jj >/dev/null 2>&1 &&
    CANDIDATE_GIT_DIR=$(jj git root 2>/dev/null) &&
    case "$CANDIDATE_GIT_DIR" in */.git) true ;; *) false ;; esac &&
    JJ_PARENT_OID=$(jj log -r @- --no-graph -T 'commit_id ++ "\n"' 2>/dev/null) &&
    git --git-dir="$CANDIDATE_GIT_DIR" cat-file -e "$JJ_PARENT_OID^{commit}" 2>/dev/null
  then PUBLICATION_VCS=jj
    PUBLICATION_GIT_DIR=$CANDIDATE_GIT_DIR
  else git rev-parse --git-dir >/dev/null || exit $?
  fi
  ```

  Anything else selects the fully supported Git path. Authoring PR text alone needs neither. For surfaces requiring mechanical validation unless `--no-verify` is explicit, local CI parity additionally requires jj 0.44 or newer and exact target resolution so every task can run through `jj run`; follow the shared jj guide and `coding:sync-tool` instead of substituting a Git runner.
</inputs>

## State gate

<state>
Before creating or materially rewriting a project artifact, read the absolute `state.md` path injected by Essential. If unavailable, stop artifact writes and report the missing contract. Publication-only runs may proceed without creating work artifacts. Before any red-CI repair, run the resolver normally, or with `--work-id` for an explicit user override or the identifier selected by Essential's work-stream lifecycle. Treat an existing match as a candidate and reuse it only when its charter owns the repair. On `work_id_required`, a main-agent run follows that lifecycle to select an identifier and reruns without asking the user to approve it; a delegated run returns the resolver payload unless it already received the resolved work ID and root. Use only the resolved work root. Give each fixer a mission capsule with only the relevant contract/evidence paths. Fixers never write main-agent-owned pointers or overview files.
</state>

## Workflow

<workflow>
### 1. Resolve and plan

#### Bind the push remote

Bind `REMOTE` before any publication helper. Use the caller-selected named remote when supplied. On Git, next use the current branch's configured push remote; jj has no workspace-local Git branch, so it must skip that lookup rather than inherit the backing worktree's unrelated HEAD. Then use `remote.pushDefault`. With none configured, accept only the sole remote whose push URL resolves through GitHub. Every Git remote lookup uses `--` before the name so a remote beginning with `-` remains data, not an option:

```bash
if [ "$PUBLICATION_VCS" = jj ]; then
  PRIOR_GIT_DIR=${GIT_DIR-} PRIOR_GIT_DIR_WAS_SET=${GIT_DIR+x}
  export GIT_DIR=$PUBLICATION_GIT_DIR
fi
source "${CODING_PR_SKILL_DIR}/scripts/resolve-push-remote.sh"
if [ "$PUBLICATION_VCS" = jj ]; then
  if [ -n "$PRIOR_GIT_DIR_WAS_SET" ]; then export GIT_DIR=$PRIOR_GIT_DIR; else unset GIT_DIR; fi
fi
```

`PUBLICATION_VCS=jj` is part of the sourced resolver contract: while `PUBLICATION_GIT_DIR` exposes the shared remote configuration, the resolver must not inspect its backing Git HEAD for branch-scoped settings.

Record `REMOTE`, receiving `HOST/$REPOSITORY`, and `PUSH_OWNER` in the publication plan. On zero or ambiguous GitHub candidates, preserve the candidate evidence and stop rather than selecting one. PR discovery is always scoped with `--repo "$HOST/$REPOSITORY"`, then filtered to exact `headRepositoryOwner.login == "$PUSH_OWNER"`; a branch name alone never identifies a PR.

Inspect only the selected publication surface. On jj, use `jj status`, `jj log -r '<destination>@<remote>..<selected-head>' --no-graph`, and `jj bookmark list '<owned-prefix>*'`; on Git, use `git status --short`, `git log --oneline '<remote>/<destination>..<selected-head>'`, and `git branch --list '<owned-prefix>*'`. Derive the prefix from the selected work/stack identity rather than listing every bookmark or branch. Query open PRs once per selected head with the bound repository and exact head owner/branch; do not print a repository-wide PR inventory. Apply [command output](../../../directions/output.md) when any selected range is still large.

Resolve `<commit-ref>` or the current saved change and list the selected changes, bookmarks, PR heads, and bases bottom-up. Resolve each selected head to zero or one open PR: publish a missing head and update an existing one in the same pass. This per-head choice makes retrying a partially published stack idempotent. `ACTION=update` must initially resolve its explicit PR/ref target to an open PR, but may include missing descendants introduced by an accepted stack rewrite. If work must be saved, split, or reordered, invoke `coding:commit`, then restart discovery. Reject an unknown ref, nonlinear chain, merged-history rewrite, missing authentication, multiple open PRs for one head, or remote ambiguity with evidence.

When the selected changes belong to a work stream, find its open [`direction-review` draft](../../../directions/staged-delivery.md#build-the-draft) with the same scoped head queries on `wip/<work-id>` and `<type>/<work-id>/00-draft`. A found draft whose approved content these changes carry joins the selection as its top head, and staged delivery's [peel-off](../../../directions/staged-delivery.md#peel-off-the-stack) and [drift check](../../../directions/staged-delivery.md#check-for-drift) govern the whole run. When the draft's bookmark shares a commit with a layer, no draft change is left on top: reject the selection and return it to `coding:commit`. The draft keeps its title and body, and a head that moves only by peeling or rebasing needs no further direction review.

Always load [stacked-prs.md](stacked-prs.md) and enforce its mandatory archetype splits. With no explicit shape, also calculate the size zone and suggest a stack when an over-green surface has independent domain-coherent slices. A declined optional suggestion or atomic change proceeds as one PR.

#### Resolve issue coverage

For each selected PR surface, collect issue numbers or URLs explicitly supplied by the user or already established in its PR/work context, including existing closing associations read through `directions/issues.md`. Bind each identity to its repository; a PR number, incidental example, or unrelated stack member's issue is not an issue identity for this surface. Preserve valid existing associations. Read a known issue directly to check whether the changes resolve it, partially address it, or merely relate to it; this identifier read is not a discovery search and still obeys any broader user restriction on GitHub access.

Invoke `coding:issue lookup` only when no issue identity is known for that surface **and** the user has not explicitly forbidden issue search. Pass the receiving repository and a description of that surface's actual changes, symptoms, and affected components. Do not search to supplement a known issue, substitute for an inaccessible known issue, or override an explicit search prohibition. An irrelevant or unavailable supplied issue is reported for correction, not silently replaced through discovery.

Use the lookup result's evidence to select relevant issues; a high search rank alone does not establish resolution. With no match, publish without creating an issue. With forbidden search and no known identity, publish without an issue association and report `search skipped: user restriction`. A lookup failure remains a failure, with its cause and incomplete coverage reported; publication may proceed without inventing coverage or treating the failure as no matches. Never invoke `coding:issue create` implicitly from PR publication.

Carry the selected identities and their resolving/partial/related disposition into publication and its final report. Keep issue content and metadata writes owned by `coding:issue`; this PR workflow owns PR references and associations. Text-only `author` never invokes lookup or other GitHub operations. On retries, reuse established identities and recheck their relevance if the selected change surface changed; do not repeat discovery simply because publication is retried.

With `--dry-run`, print the exact plan after this read-only coverage step, including issue identities, lookup/skip decisions, dispositions, proposed association changes, and unresolved coverage. Stop before any write, including link changes.

### 2. Classify local validation and verify applicable exact CI parity before publication

After stack discovery, resolve each selected head and its intended PR base to immutable revision IDs. Encode them in `SELECTED_STACK_JSON` as objects with `head` and `base` fields plus the discovered `bookmark` and PR identity, ordered bottom-up; a standalone target has one object. Derive the canary target from that map: the last selected head is the target revision and the first selected head's base is the target base revision. The tip's immediate PR base is not the selected canary base.

```bash
SELECTED_HEAD_COUNT=$(jq -er 'length | select(. > 0)' <<<"$SELECTED_STACK_JSON")
TARGET_SHA=$(jq -er '.[-1].head | select(type == "string" and length > 0)' \
  <<<"$SELECTED_STACK_JSON")
TARGET_BASE=$(jq -er '.[0].base | select(type == "string" and length > 0)' \
  <<<"$SELECTED_STACK_JSON")
case "$SELECTED_HEAD_COUNT" in
  1)
    TARGET_KIND=standalone
    ;;
  *)
    test "$SELECTED_HEAD_COUNT" -gt 1 || exit 2
    TARGET_KIND=stack-tip
    ;;
esac
printf 'TARGET_KIND=%s\nTARGET_SHA=%s\nTARGET_BASE=%s\n' \
  "$TARGET_KIND" "$TARGET_SHA" "$TARGET_BASE"
```

Classify every selected immutable head/base surface, including the integrated stack canary, under [non-code validation](../../../directions/validation.md#classify-non-code-changes) before mechanical setup. Retain a matching `not_applicable_non_code` record for each qualifying surface. Other surfaces require the parity action below unless explicitly waived; a mixed stack cannot borrow a non-code classification from one layer. Surfaces without code proceed without local tests, dependency installs, tester dispatches, or test worktrees.

With `--no-verify`, record `local_verification: skipped_by_user` with the exact ordered bookmark, PR, head, and base map, then continue to publication. Do not create a parity receipt, treat the skip as a missing-secret approval, or reuse the skip after this invocation.

For a canary requiring mechanical validation, invoke the public parity action with the three bound inputs:

```text
coding:pr verify --target "$TARGET_SHA" --base "$TARGET_BASE" --kind "$TARGET_KIND"
```

For a standalone surface, that successful canary is the complete local gate. For a stack, a successful canary proves the integrated tip first; next, rebind `TARGET_SHA` and `TARGET_BASE` to each object's `head` and immediate `base`, set `TARGET_KIND=standalone`, and classify each surface before invoking the same public action for surfaces requiring mechanical validation, bottom-up through the tip. The tip is deliberately run again against its immediate PR base so both the integrated stack and every independently publishable PR surface have exact evidence.

If the canary is red, do not push or repair it immediately. Run the same action bottom-up until the first red surface. The first failure is the earliest broken bookmark/PR even when a later commit masks that failure at the tip; retain its command output and the verifier's diagnosis. Stop the traversal there, fix the root cause in that owning change through `coding:commit` and the shared `jj edit` route when applicable, then restart stack discovery and the entire tip-first gate. If the canary is green but a bottom-up surface is red, apply the same earliest-surface rule. Never test higher surfaces after the first bottom-up failure because their inputs will be invalidated by the repair.

For every successful mechanical action, capture its complete `CI_PARITY_RECEIPT_JSON`, its canonical `CI_PARITY_EXPECTED_WORKFLOW_COMMAND_RESULTS_JSON`, and its canonical `CI_PARITY_EXPECTED_MISSING_SECRET_NAMES_JSON`; bind the receipt to the surface's bookmark and PR identity. Consume each receipt immediately and replay the same gate for the complete ordered receipt set before every entry or re-entry to publication:

```bash
source "${CODING_PR_SKILL_DIR}/../../scripts/validate-ci-parity-receipt.sh"
```

A rewrite, base-map change, bookmark/PR identity change, classification change, or command/result-set change invalidates the complete classification/receipt set and restarts discovery before this step.

### 3. Publish bottom-up

Before every entry or re-entry to this phase, either confirm the invocation's explicit `--no-verify` record still matches the complete selected stack or rerun the receipt gate above against every current mechanically applicable bound surface in the ordered receipt set, and recheck non-code classification records for every exempt surface. On a missing-secret exception path, each approval's `sha` equals that surface's exact `TARGET_SHA` and its `names` equal the verifier's exact lexically sorted missing-secret names. A SHA-only approval or any name/order mismatch, like a missing applicable parity receipt or non-code classification record, returns to step 2 before a remote mutation. For each rebound surface, its `sha` equals the exact `TARGET_SHA`; its sorted names and complete receipt remain inseparable from that target.

Require a saved, clean, linear chain to the selected `ROOT_BASE`/`DESTINATION` at authoritative `$REMOTE`, standalone green changes, conventional descriptions per [commit-message standard](../../../standards/commit/write.md), no selected change already merged at `$REMOTE`, and a derived or supplied branch prefix. If needed, invoke `coding:commit --reorder`; for merged history follow [merged.md](../../commit/directions/merged.md).

Bottom-up, preserve a change's existing bookmark when the caller selected that branch, it heads an open PR, or the stack already has explicit bookmarks: include that exact head in publication. A bare `<branch-prefix>` head blocks its own `NN-` children, so a stream growing into a stack renames it — local ref and forge alike, since either blocks the child — before pushing the rest, per Essential's naming contract. Only for an unbookmarked new change/stack: a lone change takes `BOOKMARK=<branch-prefix>`, a stack indexes `NN` from `01` to `99` into `BOOKMARK=<prefix>/NN-<scope>`, kebab-case scope ≤30 characters; `<branch-prefix>` is `--branch-prefix`, else the resolved stream's branch, else as derived; record the mode first.

If the immediate predecessor is selected, set `PR_BASE` to its bookmark and `AUTHOR_BASE_OID` to its change/commit OID. Otherwise preserve an existing PR's base; for a new PR resolve the immediate unmerged predecessor, using the repository default branch only when none exists, then resolve that exact base commit as `AUTHOR_BASE_OID`. New-stack bookmarks do not yet exist, so author each head against `AUTHOR_BASE_OID`, never `PR_BASE`.

#### Discover and select repository labels

Bind `HOST` and `REPOSITORY` to the receiving repository for this PR, using the existing PR URL on update or the intended PR target on create. Fetch its complete label inventory before publication:

```bash
REPOSITORY_LABELS=$(bash \
  "${CODING_PR_SKILL_DIR}/scripts/list-repository-labels.sh" \
  "$HOST" "$REPOSITORY")
```

<IMPORTANT>
The helper returns deterministic JSON containing every exact label `name` and `description` from every API page. Inspect both fields and choose zero or more suitable names only from that output. Never create, guess, substitute, or remove labels, and never select an auto-merge or manual-merge label here: [landing.md](landing.md#apply-the-landing-label) alone applies and removes those. Set `SELECTED_LABELS` to a JSON array of those exact choices, including `[]` when no label is suitable.
</IMPORTANT>

#### Validate selected repository labels

Validate every per-head selection before any ref or remote mutation:

```bash
jq -e --argjson repository_labels "$REPOSITORY_LABELS" '
  type == "array" and all(.[];
    type == "string" and
    (. as $selected | any($repository_labels[]; .name == $selected))
  )
' \
  >/dev/null <<<"$SELECTED_LABELS" || exit $?
```

Split each exact `title\n\nbody` into that head's `TITLE` and `BODY`; malformed output aborts the whole selection before any ref or remote mutation.

After every per-head `PR_BASE` is resolved, bind the batch root to the first selected affected head's exact base:

```bash
ROOT_BASE=$PR_BASE_01
ROOT_BASE_ROW=$(gh api --hostname "$HOST" \
  "repos/$REPOSITORY/git/ref/heads/$ROOT_BASE")
ROOT_BASE_OID=$(jq -er --arg ref "refs/heads/$ROOT_BASE" '
  select(.ref == $ref and .object.type == "commit") | .object.sha
' <<<"$ROOT_BASE_ROW")
printf 'ROOT_BASE=%s\nROOT_BASE_OID=%s\n' "$ROOT_BASE" "$ROOT_BASE_OID"
```

For a suffix restack, `PR_BASE_01` is the unselected predecessor, not the repository destination. The receiving repository's exact base ref is authoritative even when heads publish to a fork; never derive `ROOT_BASE_OID` from the selected push remote. During the same discovery snapshot, bind each remote head as `EXPECTED_REMOTE_OID_NN=<full-oid>` or `absent` when the remote ref does not exist. Record `ROOT_BASE`, `ROOT_BASE_OID`, repository, owner, remote, and these remote OIDs with the selected head/base map. Keep them unchanged for a retry only while that selection and map remain unchanged. Any discovery restart, remote/base identity change, or base-map change recomputes all of them before the next helper call.

On the jj path, all history edits and existing-bookmark movement belong to `coding:commit`; rely on jj's automatic descendant rebase and bookmark movement. Only during initial publication, establish the identity of an unbookmarked change before the batch push:

```bash
jj bookmark create "$BOOKMARK" --revision "$CHANGE_ID"
```

Never run that command for an update or to move an existing bookmark. Collect every affected unmerged bookmark and its exact expected local revision anchor for the single batch publication below.

On the git path, prepare the local branch; the helper owns its only push:

```bash
git branch --force "$BOOKMARK" "$CHANGE_ID"
```

The helper's Git push is leased with the caller-bound `--force-with-lease=refs/heads/<bookmark>:<expected-remote-oid>`; `absent` uses an empty expected value to protect missing-ref creation, and its refspec uses the bound full local OID rather than a mutable branch name. Its jj path observes each remote before and after fetch, binds one immutable post-fetch operation, then issues one explicit multi-bookmark push at that operation and relies on jj's post-fetch lease.

Before pushing an existing PR, reconcile selected existing closing links whose disposition becomes partial or related through `directions/issues.md`, against the saved current remote head/base pair and the intended diff. Remove and verify only proven stale manual links; unresolved intent or failed removal blocks that surface and its dependent publication before the push. Preserve other links.

Before creating or editing PRs, remove every landing label that [landing.md](landing.md#apply-the-landing-label) recorded on a PR whose head this call will push, then publish the complete affected selection through the helper in one call:

```bash
if SYNC_RECEIPT=$(bash "${CODING_PR_SKILL_DIR}/scripts/sync-pr-stack.sh" \
  --repo "$HOST/$REPOSITORY" --head-owner "$PUSH_OWNER" --remote "$REMOTE" \
  --base "$ROOT_BASE" --base-oid "$ROOT_BASE_OID" \
  --head "$BOOKMARK_01" "$EXPECTED_HEAD_OID_01" "$EXPECTED_REMOTE_OID_01" \
  --head "$BOOKMARK_02" "$EXPECTED_HEAD_OID_02" "$EXPECTED_REMOTE_OID_02")
then SYNC_STATUS=0
else SYNC_STATUS=$?
fi
jq -e '(.vcs == "git" or .vcs == "jj") and (.items|type == "array") and (.errors|type == "array") and (.stack.status|type == "string")' >/dev/null <<<"$SYNC_RECEIPT" || exit 1
[ "$SYNC_STATUS" -eq 0 ] || { jq '{items, errors}' <<<"$SYNC_RECEIPT" >&2; exit "$SYNC_STATUS"; }
```

On jj this produces one `jj git push --remote "$REMOTE"` with repeated explicit `--bookmark` selectors for all and only affected unmerged heads; it never uses `--all`. On plain Git the helper publishes bottom-up with the exact leases above. Do not follow a jj batch with gh-stack rebase, sync, push, or submit. Preserve stderr and parse `SYNC_RECEIPT.items`, including each `head_status`, `base_status`, `observed_remote_oid`, numeric `pr_number`, and exact head/base read-back, plus its structured `errors`. Every live head must be `verified` before the helper starts any base edit. A missing PR reports `base_status: deferred`; creation remains here.

Interpret every status literally:

- `head_status`: `pending` was not attempted; `planned` is dry-run only; `verified` matches the bound local OID on the remote; `skipped_merged` is an exact merged PR omitted from publication; `failed` requires fresh discovery.
- `base_status`: `pending` was not attempted; `planned` is dry-run only; `verified` passed numeric PR identity and exact base read-back; `deferred` requires PR creation and its separate verification below; `not_applicable` belongs only to a merged PR; `failed` requires fresh discovery.

A successful non-dry run has no errors, every live head is `verified`, and every existing open PR base is `verified`; `deferred` and `skipped_merged` are terminal only through their actions above. A handled nonzero still carries the complete partial receipt: parse it before stopping, preserve verified prefix work, and restart discovery through the matching recovery row. Dry-run success contains only `planned`, `deferred`, or `not_applicable` mutation statuses and authorizes no push, edit, or creation. When the head has no open PR, create a draft:

```bash
PR=$(bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-create.ts" --repo "$HOST/$REPOSITORY" --draft --title "$TITLE" --body-file - \
  --base "$PR_BASE" --head "$PUSH_OWNER:$BOOKMARK" <<<"$BODY")
```

After creation, read back that numeric PR with `--repo "$HOST/$REPOSITORY"` and verify its number, `headRepositoryOwner.login`, `headRefOid`, `baseRefName`, and `baseRefOid` against the bound owner, head, base name, and base OID; require `state: OPEN` and `isDraft: true`. Creation is not complete until this deferred base and draft state become verified. Immediately register the created PR under [monitor.md](monitor.md), before publishing another stack member or beginning review; if readback fails, retain its returned PR identity for monitor reconciliation and report the verification blocker.

When the head has one open PR, reread its body and closing associations at the verified published head/base pair. Make the Related section reference every issue whose disposition is resolving, partial, or related, and remove any closing keyword an earlier body carried. Reconcile concurrent body edits before submitting the revised text. Once this gate passes, edit the PR and retain draft state:

```bash
bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-edit.ts" "$PR" --title "$TITLE" --body-file - --base "$PR_BASE" <<<"$BODY"
bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-ready.ts" "$PR" --undo
```

Read back the same metadata after an update and require the bound head/base pair, `state: OPEN`, and `isDraft: true`. A successful mutation command alone does not establish publication or draft state.

#### Group a stack on GitHub

After a successful non-dry run with two or more live heads, the helper groups their PRs on GitHub by number as [Create, extend, and publish](../references/github-stacks.md#create-extend-and-publish) describes, then verifies the grouping in the [List and land](../references/github-stacks.md#list-and-land) inventory. Read the receipt's `stack.status`; `stack.number` names the stack it found, linked, or conflicted with, and `stack.detail` carries the conflict or the link's error output, each `null` otherwise:

- `not_applicable`: a dry run, fewer than two live heads, or a failure before grouping; nothing was linked.
- `deferred`: a live head has no open PR yet. Once every created PR verifies below, rerun the helper with the same heads, each bound to its now-published remote OID, so it links them.
- `already_linked`: an open stack already holds the selection bottom to top as a contiguous run; nothing was linked.
- `linked`: the helper created or extended stack `stack.number` and verified it.
- `unavailable`: `gh stack link` cannot run here, because the gh-stack extension is missing or GraphQL is blocked, and the reread inventory shows it changed nothing; publication still succeeded and exits zero. Report `stack.detail`. No stack holds the selection as one run, and a stack it would have extended keeps only its earlier members. Selected PRs that no open stack lists land as a conventional linear stack through [merge.md](merge.md); members of an open stack still land only through `gh stack merge`. Rerun the helper with the same heads where gh-stack runs to link them.
- `failed`: grouping did not verify or conflicts with an existing stack; recover through the matching row below.

[Land a stack](landing.md#land-a-stack) merges a grouped stack only through `gh stack merge`.

#### Verify issue Development links

For every selected issue disposition under [Resolve issue coverage](#resolve-issue-coverage), load `directions/issues.md` from `CODING_PR_SKILL_DIR` after the numeric PR and its head/base pair are verified. Add missing resolving links, preserve valid links, and verify that partial or merely related work has no selected stale closing association. An unresolved stale link or conversion blocks readiness. Read back each resulting relationship, and retain partial failures in the publication report. A link failure does not erase a successfully published PR; report each resolving issue left unlinked so a maintainer can link it in the PR's Development sidebar.

#### Attach selected repository labels

After either path binds `PR`, add nonempty selections as JSON so commas remain inside exact names. This endpoint adds to existing labels; it does not remove them.

```bash
if jq -e 'length > 0' >/dev/null <<<"$SELECTED_LABELS"; then
  PR_NUMBER=$(bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-view.ts" "$PR" --repo "$HOST/$REPOSITORY" \
    --json number --jq .number)
  jq -ce '{labels: .}' <<<"$SELECTED_LABELS" |
    gh api --method POST --hostname "$HOST" \
      "repos/$REPOSITORY/issues/$PR_NUMBER/labels" --input - >/dev/null
fi
```

Publish a genuinely necessary self-contained black-zone unit as a draft with specific `## ⚠️ Risk`, `## 🧭 Test Plan`, and `## 📐 Why This Size` evidence. The authoring body contains no reviewer or authorization tasks while draft. A ready PR gains an unchecked exact-revision black-zone verification task in its managed Verification block. No comment authorizes or gates AI review.

Capture each PR number, URL, head, base, bookmark, and change ID. After the batch push, record `expected_head_oid` from each pushed bookmark and verify it against `bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-view.ts" "$PR" --json headRefOid --jq .headRefOid`; a mismatch is not the published result and must be resolved before monitoring. After any accepted repair/history rewrite with downstream bookmarks, synchronize the affected stack before monitoring again. Reuse `ROOT_BASE` only when the selected heads and their base map are unchanged; otherwise restart discovery and recompute it first:

```bash
if SYNC_RECEIPT=$(bash "${CODING_PR_SKILL_DIR}/scripts/sync-pr-stack.sh" \
  --repo "$HOST/$REPOSITORY" --head-owner "$PUSH_OWNER" --remote "$REMOTE" \
  --base "$ROOT_BASE" --base-oid "$ROOT_BASE_OID" \
  --head "$BOOKMARK_01" "$EXPECTED_HEAD_OID_01" "$EXPECTED_REMOTE_OID_01" \
  --head "$BOOKMARK_02" "$EXPECTED_HEAD_OID_02" "$EXPECTED_REMOTE_OID_02")
then SYNC_STATUS=0
else SYNC_STATUS=$?
fi
jq -e '(.vcs == "git" or .vcs == "jj") and (.items|type == "array") and (.errors|type == "array") and (.stack.status|type == "string")' >/dev/null <<<"$SYNC_RECEIPT" || exit 1
[ "$SYNC_STATUS" -eq 0 ] || { jq '{items, errors}' <<<"$SYNC_RECEIPT" >&2; exit "$SYNC_STATUS"; }
```

Supply every selected bookmark explicitly in bottom-up order with the exact local git commit SHA expected after the rewrite, and pass the first head's exact intended base as `--base`; for a suffix restack this is its unselected predecessor, not the repository default. Never rediscover either from a prefix. The script preflights the set, uses leased pushes, verifies every remote SHA, and updates open PR bases by retained numeric PR ID; it never reshapes history. Forge operations are not transactional: recover from each item's `head_status` and `base_status`, never infer success from process progress. `verified` heads may coexist with `failed`, `pending`, or `deferred` bases. Restart discovery whenever any bound remote or base identity changed. Verify the PR base chain and every `headRefOid`, then reauthor changed heads against verified bases and discard managed reviewer tasks when the head or base OID changes; generate them again only after AI review and CI pass for the new surface.

| Publication error | Recovery action |
|---|---|
| `missing_repo` | Supply receiving `[host/]owner/repository`, then rerun discovery. |
| `invalid_repo` | Correct the receiving repository syntax; do not guess a target. |
| `missing_head_owner` | Resolve the selected push remote's repository owner and pass it explicitly. |
| `invalid_head_owner` | Correct the exact GitHub owner login, then restart discovery. |
| `missing_remote` | Run the push-remote gate and pass its selected remote. |
| `missing_base` | Resolve and pass the first selected head's exact base branch. |
| `invalid_base` | Correct the base with `git check-ref-format --branch`, then restart discovery. |
| `missing_base_oid` | Observe and pass the full remote OID for `ROOT_BASE`. |
| `invalid_base_oid` | Replace an abbreviated or malformed base OID with its full object ID. |
| `missing_head` | Supply at least one bottom-up `--head` triple. |
| `incomplete_head` | Supply bookmark, full local OID, and remote OID or `absent`. |
| `invalid_head` | Correct the bookmark with Git's native ref-format check. |
| `invalid_local_oid` | Resolve and pass the bookmark's full local object ID. |
| `invalid_remote_oid` | Pass the full caller-observed remote object ID or literal `absent`. |
| `duplicate_head` | Remove the repeated bookmark and preserve one bottom-up entry. |
| `unknown_argument` | Remove the unsupported argument or use the documented interface. |
| `head_equals_base` | Remove the root base from the selected head list. |
| `unsupported_object_format` | Use a repository with Git SHA-1 or SHA-256 object format. |
| `remote_lookup_failed` | Repair the selected remote configuration, then rerun the remote gate. |
| `remote_observation_failed` | Restore remote access and restart discovery; retain no prior snapshot. |
| `base_advanced` | Fetch, re-evaluate topology through `coding:commit`, and bind a new root base snapshot. |
| `remote_advanced` | Preserve the remote commit; run `jj git fetch --remote "$REMOTE"` or `git fetch -- "$REMOTE"`, reconcile through `coding:commit`, and restart discovery. |
| `fetch_failed` | Repair authentication/network access, fetch the named remote, and restart discovery. |
| `local_mismatch` | Resolve the local bookmark again; save or reshape only through `coding:commit`. |
| `pr_discovery_failed` | Repair `gh` access and rerun repository-scoped discovery. |
| `pr_ambiguous` | Resolve the duplicate open PRs externally; do not select one by order. |
| `pr_closed` | Choose a new head or explicitly reopen/replace the closed PR outside the helper. |
| `nonlinear_stack` | Repair the supplied bottom-up ancestry through `coding:commit`, then rediscover. |
| `push_failed` | Inspect item statuses, preserve verified heads, fetch, reconcile, and restart discovery. |
| `remote_verification_failed` | Restore remote read access and verify every head before any retry. |
| `remote_head_mismatch` | Preserve the observed remote OID, fetch, reconcile, and restart discovery. |
| `pr_edit_failed` | Preserve verified heads/bases, repair forge access, and retry from fresh discovery. |
| `pr_readback_failed` | Treat the edit as unknown; fetch the numeric PR before any retry. |
| `pr_identity_mismatch` | Stop and resolve the repository, PR number, state, or owner mismatch. |
| `pr_head_mismatch` | Preserve the observed PR head, reconcile it with the remote, and restart discovery. |
| `pr_base_name_mismatch` | Read the numeric PR, resolve its actual base, and restart discovery. |
| `pr_base_oid_mismatch` | Preserve the advanced base, re-evaluate topology, and bind a new snapshot. |
| `stack_inventory_failed` | Restore read access to the Stacks REST inventory, then rerun the helper with the same heads; heads and bases are already verified. |
| `stack_conflict` | `stack.detail` names the open stacks the selection collides with. When the selection belongs in one of them, rerun with heads that continue that stack's order bottom to top from its top member; when the existing grouping is wrong, remove it through [Restructure or remove grouping](../references/github-stacks.md#restructure-or-remove-grouping), verify the unstack, and rerun. |
| `stack_link_failed` | `gh stack link` failed for another reason, such as a transient API error, or changed the inventory before failing; `stack.detail` carries its error output. Reread the Stacks REST inventory to see what it linked, repair access, and rerun the helper with the same heads; never merge the layers one by one while the grouping is unknown. |
| `stack_verification_failed` | Reread the Stacks REST inventory; never retry the link blind, because membership is additive. |
| PR creation authentication failure | Run `gh api user --jq .login`; report a user/external blocker. |
| Bookmark or branch conflict | Confirm the intended change, then rerun the selected action against that exact head. |
| Conventional title invalid | Reword through `coding:commit`, then restart that iteration. |

Refresh the existing [monitor](monitor.md) with every verified updated head/base and newly created PR. With an accepted internal `--publish-only`, run [Explain proposed ADRs](#explain-proposed-adrs), then return the verified stack map plus refreshed expected hosted checks and their workflow/ruleset/config inputs. Do not enter review or hosted-CI convergence; the verified invoking review or red-CI parent owns the next step.

#### Explain proposed ADRs

Once publication is verified, collect the ADRs the published diff adds, edits, or archives under `docs/architecture/decisions/`, measured from the merge base of the stack's bottom base and its top head; an ADR the change only cites is not in the set. When that set is non-empty and an interactive user is present, hand one board for the whole stack to an owner that meets `essential:discover`'s requirements, as the ineligibility handoff in `essential:hooks/ALLAGENT.md` routes it, to run `essential:discover decisions --range=<merge-base-oid>..<top-head-oid>`, attributing each record to the PR that changes it. Record each shown record's path and head blob ID with the [monitor](monitor.md)'s persisted state, adding those `essential:directions/adr-authoring.md#explain-every-change-on-a-board` recorded as shown and removing from its record those still pending, which this board now covers; on every publication, a review-driven one included, show the board again only when a recorded blob changed or a new record appeared. With no interactive user, persist the board there as pending and continue; the next update or resume with a user present hands it off, and [landing.md](landing.md#check-the-merge-trigger) does the same on a monitor wake, so the board reaches a user at the first chance. The board informs: it never blocks review, readiness, or landing, and [landing.md](landing.md#zone-policy) owns how an ADR change lands.

### 4. Converge review comments

For a top-level create or update, the owning main agent retains `MAX_ITERATION` from `--max-iteration` or its default and starts `REVIEW_ITERATION` in its working context at the number of independent rounds the change already had under `essential:directions/orchestration.md#review-responsibility`; direction-review rounds keep their own count, and a scope cut or redesign the user chooses there starts a new one. It keeps both values across nested publish-only and CI-repair calls without putting them on another CLI; only [review-loop.md](review-loop.md) increments the current iteration. At invocation, resolve an explicit `--no-review` or equivalent instruction for `ACTION=create` under the [opt-out rule](#boundaries) and retain that decision in the parent's invocation context across internal continuations. Do not encode it in an environment variable or infer it from another flag.

After every selected PR is published or updated and its open draft state and exact head/base pair are verified, enter [review-loop.md](review-loop.md) unless creation explicitly opted out. For an opted-out creation, record review as skipped for each PR and proceed directly to step 5; do not post an AI review, invoke the independent PR reviewer, or enter step 6. A review-driven fix republishes the affected stack, resets the expected head OIDs, and resumes the loop with retained evidence and an impact-bounded independent recheck while the existing monitor remains active. If the loop returns `action: repair_ci_then_review`, enter step 5 without marking review convergence complete or repeating the review against unchanged CI. After the poller reports red CI, the parent updates that red surface's pending or not-run review body and uses the updater's returned `ci_state` for the next action: confirmed red enters the serialized repair path under step 5 before loading [repair.md](repair.md), while green returns to step 4 for an independent recheck of changed CI evidence. The updater may report pending when CI reruns; retain the monitor and wait for another CI wake. An unchanged red-CI result never triggers another review. Unchanged valid source evidence is reused.


If the loop returns `action: review_exhausted`, record the unresolved findings and enter step 5. Converge hosted CI normally; once it is green or [not run](#poll-contract), report the CI state and missing passing AI review, and ask the user the question that `essential:directions/orchestration.md#review-responsibility` sets instead of dispatching another review. When the user chooses to ship, keep the PR draft and leave marking it ready and merging it to the user, because step 6 promotes only a passing review.

### 5. Consume monitored CI

[monitor.md](monitor.md) owns the watcher from PR creation through landing, its pause for user decisions, comment batching, persistence, and stopping. Keep the same watched set across review, repair, green CI, and readiness. Each CI wake dispatches one read-only poller for the affected publication set, with the stack, exact head/base map, discovered expected checks, and posted reviews' receipt paths/IDs. The poller follows the contract below and returns bounded evidence; the publication parent performs guarded pending-review updates and any authorized repair. A monitoring capability blocker does not erase publication or current-check evidence; report it separately and never claim future coverage.

#### Poll contract

The one poller queries every PR bottom-up, reading every current check without filtering by name or source:

```bash
bun run "${CODING_PR_SKILL_DIR}/scripts/review-publication.ts" checks \
  --host "$HOST" --owner "${REPOSITORY%%/*}" --repo "${REPOSITORY#*/}" \
  --head "$EXPECTED_HEAD_OID"
```

It lists the head's check runs and commit statuses over REST, so it works where GraphQL is unavailable. It keeps only the newest run of each check, the way `gh pr checks` does: runs are grouped by app and check name and, for GitHub Actions, by workflow path and triggering event, and the newest run in each group replaces the older ones. A rerun, or a newer run that replaced one cancelled by concurrency, therefore decides CI, while a `push` run and a `pull_request` run of the same job stay separate. Runs that cannot be ordered are all kept. Commit statuses are GitHub's latest status for each context. The publisher reads the same runs, so steps 5 and 6 and the posted review agree.

Before consuming checks, query the current PR `headRefOid` and require it to equal the parent's recorded `expected_head_oid`. Treat a mismatch as pending with explicit stale-head evidence; never accept checks from an older or unexpected revision.

It is read-only: it may inspect with `gh` but MUST NOT dispatch a fixer, edit, commit, rebase, restack, or push. It returns under 1000 tokens:

<report>

```yaml
stack:
  - pr: <number-or-url>
    head: <bookmark>
    head_oid: <current remote PR head SHA>
    expected_head_oid: <SHA recorded immediately after the latest push>
    base: <base branch>
    config_ref: <workflow/ruleset ref confirmed for this head/base>
    state: green | pending | not_run | red
    expected_checks:
      - name: <workflow job or required status name>
        source: <workflow path/job or ruleset>
    inaccessible_expected_sources: [<source and access error>]
    observed_checks:
      - name: <name>
        bucket: <bucket>
        state: <state>
        link: <url>
        started_at: <timestamp>
        completed_at: <timestamp or null>
        wall_time_s: <completedAt-startedAt or null>
blocker: <configuration/provider blocker or null>
unresolved: [<remaining blocker>]
action: terminal_green | terminal_red | not_run | wait | blocked
```

</report>

Classify every returned check from both `bucket` and `state`, with precedence red, pending, not run, green:

- **Red**: any check has a fail/cancel bucket or failure, cancelled, or timed-out state. Report the earliest red PR and return `action: terminal_red` without canceling the monitor or dispatching a fixer.
- **Pending**: none are red and any check is pending, queued, expected, waiting, in progress, lacks `completedAt`, belongs to a mismatched head SHA, or is an expected check not yet observed. Match matrix jobs using the documented stable job-name prefix captured during discovery; otherwise require an exact name match. Zero observed with a confirmed nonempty expected list is pending. Keep watching, make no edits, dispatch no fixer, and return `action: wait` for the next wake.
- **Not run**: none are red or pending, and either every returned run of some expected check for `expected_head_oid` is skipped, as a job gated on `!github.event.pull_request.draft` is on a draft, or the expected list is proven empty and no observed check passed: zero observed, as when every workflow path-ignores the changed files, or only skipped checks. A returned run is already the newest of its group under the rule above, so an older run it replaced never decides any state here. A skip is a check that did not run, never a pass. When the PR's newest `ready_for_review` or `convert_to_draft` event in `repos/{owner}/{repo}/issues/{number}/events` is `ready_for_review` and a skip completed before it, the check is pending instead, because leaving draft starts the run that supersedes it; that run starts only when the workflow's `pull_request` trigger lists `ready_for_review`, so for a workflow that omits it, push or dispatch to start CI. When the user asks for CI on a draft whose workflow accepts `workflow_dispatch` and runs that job on it, dispatch it on the PR's head branch with `gh workflow run <workflow> --ref <head-branch>`; a run dispatched from another ref records its check on that ref's commit, so the head never sees it. Keep watching and return `action: not_run`. A ready PR that is not run with an expected list proven empty, after refreshing the remote PR head and confirming current workflow/base required-status/ruleset configuration, has **no hosted checks by design**: leaving draft already turned any earlier skip pending, so no later wake turns it green. Treat it as terminal for step 6's reviewer-task apply and the landing handoff, exactly as green, and retain expected/observed evidence; its review stays not run.
- **Green**: every expected check has a matched successful observation for `expected_head_oid`, including a manually dispatched run, every other observed check is pass/success or skipping/skipped, and no observed check is red or pending. A neutral result remains pending because the review receipt has no neutral-acceptance evidence. With an expected list proven empty, green also needs at least one observed check that passed; zero observed, or only skipped checks, is not run. When every PR is green, return `action: terminal_green` without canceling the monitor.

When CI changes for a conversation review or a native review posted pending or not run, the parent updates that review through [review-publishing.md](review-publishing.md), so a not-run review shows CI running once the run starts and the final verdict once it finishes. An explicitly unreviewed creation has no approval receipt or review ID: skip review publication and update for that surface, use the poller's terminal CI state directly, and keep it draft on green. On a red poll, handle the first red surface without waiting for unrelated pending PRs; update its conversation review or pending native review if one exists, then use the updater's returned state or the unreviewed surface's polled state. If the updater returns pending because CI reran, keep watching and wait. On confirmed red, keep the watcher and serialize CI repair before loading [repair.md](repair.md); only an owning `coding:pr create` or `coding:pr update` parent then dispatches one scoped fixer. Standalone `coding:pr review` reports red without repair.

Retain [active approval receipts](review.md#locate-or-create-the-review-tree) on the same monitor. After repair republishes, invalidate reviews only on changed head/base surfaces and clean up their receipts under [the review artifact lifecycle](review.md#locate-or-create-the-review-tree). If every PR is green, update all changed conversation reviews and pending or not-run native reviews after each guarded updater confirms a green or red result; an explicitly unreviewed creation needs no updater confirmation. A newly red updater result follows the red path. A stale review or changed head/base blocks that review update and requires reconciliation; never rewrite a review for a different revision. CI access failures block CI actions while the watcher keeps reporting comments, reviews, and lifecycle changes. The publisher itself checks live CI before its initial review submission, so a check that completed early is reflected in the first review body. Green CI ends CI convergence, not the lifecycle monitor.

For zero observed checks with inaccessible/unconfirmed expected sources, keep the PR pending and return top-level `action: blocked` with head/config/source/access evidence. Never use an arbitrary timeout to infer a state. Monitor persistence and session-resume limits are owned by [monitor.md](monitor.md).

### 6. Promote verified surfaces and add human tasks

Skip this step for an explicitly unreviewed creation, a `direction-review` draft, or a PR the user explicitly requested to keep draft under the [opt-out rule](#boundaries); leave it draft without reviewer tasks, even if hosted CI is green. A `direction-review` draft whose zone is yellow, red, or black instead carries only the direction approval task: run the same generator with `--direction-zone "$ZONE" --direction-approver "$APPROVER" --apply`, naming the approver resolved under [staged delivery](../../../directions/staged-delivery.md#approve-the-direction); a green draft gets no task because its gate record approves. Once an approve gate record exists, stop rendering the direction task; heads that change only by peeling need none. Otherwise, an authorized create/update workflow MUST return each open PR ready for review before handing work back once substantive independent review records `PASS` and hosted CI is green or not run for the same current head/base OIDs. No additional readiness approval is required. “Do not merge,” missing merge approval, and unchecked human review or approval tasks do not imply keep-draft. Refresh and classify the check rollup against step 5's discovered expected checks immediately before readiness; pending or red CI stops promotion and resumes convergence, while a changed head/base requires refreshed review and CI evidence. Promoting a not-run PR starts its draft-gated checks; keep consuming step 5 on the same monitor. A head with [no hosted checks by design](#poll-contract) starts none. A green PR that lands automatically under [landing.md](landing.md#zone-policy) needs no human reviewer and skips the generator, including its later `--apply`. For every other PR, preflight `bun run "${CODING_PR_SKILL_DIR}/scripts/generate-reviewer-tasks.ts" "$REPOSITORY#$PR_NUMBER" --hostname "$HOST" --head "$HEAD_OID" --base "$BASE_OID"` with `--black-zone` for a black PR. The draft preflight resolves assigned reviewers, GitHub-mapped code authors, and the PR creator; an organization owner fallback is provisional until readiness lets GitHub request CODEOWNERS. After readiness, use assigned users and teams. If none are assigned, include the personal owner or every visible organization owner. If GitHub returns an empty owner list, continue with the GitHub-mapped code authors without requesting another reviewer. Always include every mapped code author and a separate PR-creator approval task, even when the same account fills both roles. Leave `@account reviews <seven-character-head>` and `@creator approves <seven-character-head>` unchecked. These checklist items are independent of [GitHub review publication](review-publishing.md#publish). A failed lookup, malformed response, or unresolved required account blocks attachment.

```bash
[ "$SUBSTANTIVE_VERDICT" = PASS ] && { [ "$CI_STATE" = green ] || [ "$CI_STATE" = not_run ]; } &&
  [ "$REVIEWED_HEAD_OID" = "$EXPECTED_HEAD_OID" ] &&
  [ "$REVIEWED_BASE_REF" = "$EXPECTED_BASE_REF" ] &&
  [ "$REVIEWED_BASE_OID" = "$EXPECTED_BASE_OID" ] || exit 1
PR_CHECKS=$(bun run "${CODING_PR_SKILL_DIR}/scripts/review-publication.ts" checks \
  --host "$HOST" --owner "${REPOSITORY%%/*}" --repo "${REPOSITORY#*/}" \
  --head "$EXPECTED_HEAD_OID") || exit 1
jq -e 'type == "array" and all(.[]; (.bucket == "pass" or .bucket == "skipping") and .completedAt != null)' \
  >/dev/null <<<"$PR_CHECKS" || exit 1
PR_METADATA=$(bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-view.ts" "$PR_URL" --repo "$HOST/$REPOSITORY" \
  --json state,headRefOid,baseRefName,baseRefOid,isDraft) || exit 1
jq -e --arg head "$EXPECTED_HEAD_OID" --arg base "$EXPECTED_BASE_REF" \
  --arg base_oid "$EXPECTED_BASE_OID" '
  .state == "OPEN" and (.isDraft | type) == "boolean" and
  .headRefOid == $head and .baseRefName == $base and .baseRefOid == $base_oid
' >/dev/null <<<"$PR_METADATA" || exit 1
```

Classify the fresh `PR_CHECKS` with the step 5 expected-check and source evidence for `EXPECTED_HEAD_OID`; require green or not run. The following metadata read pins the head and base after the check fetch. If the check rollup is pending, red, incomplete, or inaccessible, return to CI convergence instead of marking the PR ready.

A layer whose stack carries an open `direction-review` draft also needs its [drift record](../../../directions/staged-delivery.md#check-for-drift): the newest [drift check comment](../templates/drift-check.md) on the draft from the publishing account must name the approving gate record's commit as `DIRECTION_OID`, the draft PR's current `headRefOid` as `DRAFT_HEAD_OID`, and a clean result. When it is missing or names another head, run the drift check first; a `new-direction` result keeps the layer draft and returns that delta to direction review. A user's request to mark such a layer ready runs this gate first, even after an unreviewed creation.

```bash
PUBLISHER_LOGIN=$(gh api --hostname "$HOST" user --jq .login) || exit 1
gh api --hostname "$HOST" --paginate --slurp "repos/$REPOSITORY/issues/$DRAFT_NUMBER/comments" |
  jq -e --arg login "$PUBLISHER_LOGIN" --arg direction "$DIRECTION_OID" --arg head "$DRAFT_HEAD_OID" '
    [add[] | select(.user.login == $login) | .body
      | capture("<!-- coding:drift-check direction=(?<direction>[0-9a-f]{40}) head=(?<head>[0-9a-f]{40}) result=(?<result>[a-z-]+) -->")]
    | last | .direction == $direction and .head == $head and .result == "clean"
  ' >/dev/null || exit 1
```

If the pinned PR metadata reports `isDraft: true`, run `bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-ready.ts" "$PR_NUMBER" --repo "$HOST/$REPOSITORY" --approval "$REVIEW_APPROVAL" --review-id "$REVIEW_ID"`, naming the approval receipt and [publication ID](review-publishing.md#publish) of the passing review for the pinned head and base; the drop-in refuses a receipt that did not pass; a posted body that is not its green or not-run variant; a missing or ambiguous conversation review; a native review that is not submitted, is dismissed, or is superseded by the publisher's later review of the same head; a moved head or base; red CI on the head, read as the newest run of each check under the [poll contract](#poll-contract); and CI still running after a review that saw it green or absent, while a review that saw it not run may leave draft with checks pending, since leaving draft starts them. For a review trust cap the user explicitly accepted, add `--accept-trust-cap <cap> --user-words "<their words>"` per cap; `ci-red` is repaired, never accepted. A user's request to mark an unreviewed creation ready uses `--unreviewed --user-words "<their words>"` instead of the review evidence. The drop-in prints the quoted words on stderr; record them in the monitor beside the ready observation. Raw `gh pr ready` and MCP ready transitions are refused. If it is already ready, skip that transition and continue task attachment. Then, unless the generator was skipped or CI has not run, call it with `--apply`; a not-run PR takes this apply and the landing handoff below on the step 5 wake that reports green, except a PR with [no hosted checks by design](#poll-contract), which no wake turns green, so it takes them now. GitHub may assign CODEOWNERS during the ready transition, so the apply invocation resolves reviewers again and its returned block is authoritative. It rereads the live PR, refuses a draft or changed head/base, and replaces one managed task block under Verification. Read back the exact body and ready state, record the verified ready observation in the monitor, and require the managed block to equal the apply invocation's returned block and the entire body to equal its returned `body` on the pinned revision. If attachment or readback fails, reread the pinned PR body before changing draft state. Undo readiness with `bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-ready.ts" "$PR_NUMBER" --repo "$HOST/$REPOSITORY" --undo` only when the managed block is confirmed absent; then verify the draft body still has no reviewer tasks. If the block is present or body state cannot be read, keep the PR ready, report the partial outcome, and reconcile the body before any later draft transition. If readiness, task attachment, or verification fails, report the concrete blocker and actual PR state; do not claim the workflow complete. No reviewer tasks are published in a draft. This step never waits for a human task, review, or authorization comment. Once readiness and any task attachment are verified, hand the PR to [landing.md](landing.md), which applies the zone's landing label, merges a green PR whose gates already hold, and reads later human approval on monitor wakes. The direction approval task of a `direction-review` draft is judged only by the evidence rule in [staged delivery](../../../directions/staged-delivery.md#approve-the-direction), and the agent never checks any task.

#### Present the sign-off board

Once every selected open layer is verified ready and handed to landing, hand one board for the whole selection to an eligible owner to run `essential:discover readiness` from the merge base of the stack's bottom base and its top head, handing it off and holding it pending exactly as [Explain proposed ADRs](#explain-proposed-adrs) does; a finished change takes its change walkthrough direction. Pass each layer's PR, zone, review verdict, CI state, and [landing status](landing.md#landing-status) from the landing handoff just made, the steps [landing.md](landing.md) leaves to a person before and after each merge, and the ADR paths Explain proposed ADRs recorded, so the board points to them rather than repeating them. Show it once per promotion; [landing.md](landing.md#landing-status) reports later status changes. No landing waits for it.

#### Close a peeled draft

Once every layer of its stack is ready and the draft's residual diff against the newest layer is zero, close the `direction-review` draft with a comment linking every layer. The close hook reads the command before the shell expands it, so spell the draft number and repository literally:

```bash
bun "${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-close.ts" <draft-number> --repo <host>/<owner>/<repo> \
  --comment "$LAYER_LINKS"
```

Never pass `--force` for a draft. The coding plugin's close hook refuses a pull request that still has changed files; for a draft, that refusal means the peel is unfinished, so resume [Peel off the stack](../../../directions/staged-delivery.md#peel-off-the-stack) instead.

### Author the PR text

Compose deterministic `title\n\nbody` for a commit, an optional base, and an optional head branch. Step 3 passes its base and `BOOKMARK`; text-only callers default to the first parent and pass a head only with `--head`. Never invoke `gh`.

1. Resolve the commit ref, defaulting to `@` after the functional jj check and to `HEAD` otherwise. Resolve an optional base, defaulting to the first parent or, for a root commit, the empty tree from `git hash-object -t tree /dev/null`. Try `jj log -r <ref> --no-graph -T 'description'`, then `git log -1 --format=%B <ref>`. Unknown refs exit 2; neither tool exits 3. Record the resolved head/base OIDs for step 4.
2. Extract the subject (first non-empty line) and body (everything after the first blank line). Recognize reference, breaking-change, and verification trailers for routing in step 6. When historical input contains issue-closing directives, carry the issue identities into Related as plain references without copying the directives or rewriting the historical commit. Extracting an identity does not establish that the current PR resolves it; only a resolving disposition earns a Development link.
3. Validate the subject against the canonical regex and type allowlist in the [commit-message standard](../../../standards/commit/write.md), which owns both. Read it at this step rather than restating it here. On mismatch, exit 2 with the failing token, the regex read from the standard, and the offending subject. The validated subject is the title unless the head branch starts with `wip/`, which takes the draft title the pull-request directions name.
4. For every non-root commit, resolve the review surface from the merge base: use `jj log --no-graph -T 'commit_id' -r "heads(::<head-oid> & ::<base-oid>)"` on the jj path or `git merge-base <base-oid> <head-oid>` on the git path. Use the empty tree only for the root-commit fallback. Calculate the active size zone from that exact surface under `GIT-PR-SIZE-*`. Run the classifier only after binding the exact base and head OIDs; it derives the zone for this authoring step and is not a policy authority:

   ```bash
   SIZE_JSON=$(bun run "${CODING_PR_SKILL_DIR}/scripts/classify-pr-size.ts" \
     --repo "$REPO_ROOT" --base "$BASE_OID" --head "$HEAD_OID")
   ```

   Pass the change inventory's declared unit count and risk class as `--units` and `--risk`; author the inventory first under `GIT-PR-SIZE-01` and stop when it is missing. Read `zone`, `tier`, and `authored_lines` from `SIZE_JSON`; renames, generated, vendored, snapshot, test, and formatting-only lines are already excluded. An independent recount that raises units or risk class reruns the classifier and replaces the zone; a recount never lowers it. The canonical thresholds are fixed. Record the required sections for that zone. A black-zone change remains black and requires specific `## ⚠️ Risk`, `## 🧭 Test Plan`, and `## 📐 Why This Size` evidence. Author them for the exact draft head/base pair. The draft may be pushed and tested without a human authorization comment.
5. Resolve the template — first hit wins, paths relative to the repo root:

   1. `.github/PULL_REQUEST_TEMPLATE.md`
   2. `.github/pull_request_template.md`
   3. `docs/PULL_REQUEST_TEMPLATE.md`
   4. `docs/pull_request_template.md`
   5. `PULL_REQUEST_TEMPLATE.md`
   6. `pull_request_template.md`

   <IMPORTANT>A repo-local template is emitted verbatim — never fill placeholders in or otherwise mutate a foreign template; skip placeholder filling in step 6.</IMPORTANT> Before emission, apply step 6's evidence predicates to the content—every predicate, including always-required, zone-required, archetype-required, and diff-required. Stop when a required section is missing, empty, placeholder-only, generic, or lacks its named evidence. This validation never inserts category, label, title, or body metadata. In particular:
   - every body contains a non-empty Summary, `## 🎯 Goal`, `## ✅ Requirements`, `## 🧵 Context`, `## 🧪 Verification`, and `## 📋 Additional Notes`; Additional Notes preserves the separate-review instruction in the bundled template; Goal states the intended outcome, while Requirements lists observable, testable behavior rather than generic gates such as tests passing, standards compliance, or green CI;
   - every `##` section heading starts with an emoji, and every section the template permits authors to omit ends with the exact `[ Optional ]` suffix; the suffix describes template conditionality and does not waive a zone, archetype, or diff requirement;
   - a red- or black-zone `## 📐 Why This Size` contains specific indivisibility prose, except that a red PR set only by the R3 floor names its risk trigger under `GIT-PR-SIZE-03` and a `direction-review` draft names its planned peel-off layers, and a black-zone body also contains specific Risk and Test plan evidence;
   - a `migration`, `feature-flag`, or `ui` PR supplies the corresponding Rollback, Feature Flag, or Screenshots evidence from step 6; and
   - whenever the review diff contains generated files, the body contains the exact `## 🏭 Generated Files` heading with at least one generated path or path pattern and its source or generator. A heading alone, `N/A`, "generated files present", or another path-free summary is generic and blocks emission.

   A heading's presence alone never passes. When no repo-local template exists, fall back to the bundled default at [message.md](../templates/message.md) and continue. When the bundled default is also missing: exit 4, print the path that failed to resolve.
6. Fill the bundled default's placeholders and author its Screenshots section from the commit body, diff, and recorded verification evidence. Never hard-wrap any content. Before matching a Markdown section name, strip its leading emoji token and trailing `[ Optional ]` suffix so the canonical template headings and their plain aliases resolve identically:
   - `{{summary_paragraph}}` — first body paragraph (≤3 sentences); fall back to the subject text after `: ` when the body is empty.
   - `{{goal_body}}` — exact content under `## Goal` / `Goal:` / `Intent:` / `Purpose:`; otherwise the first body paragraph, then the subject text after `: `. It states the outcome and why it matters, not the implementation.
   - `{{requirements_body}}` — bullets under `## Requirements` / `Requirements:` / `Acceptance Criteria:` / `Behavior:`. Each item names observable, testable behavior. Stop when none exist or when every item is a generic process gate such as passing tests, following standards, or keeping CI green; never infer requirements from implementation details.
   - `{{context_body}}` — the work's source reference in the form [message.md](../templates/message.md) gives, taken from the user's request, the work's `goal.mdcx`, or a resolving issue, then content under `## Context` / `Why:` / `Background:`. Stop when absent rather than duplicating Summary or inventing background from the diff.
   - `{{if_not_merged_body}}` — the current behavior this PR replaces, authored from the base revision under [message.md](../templates/message.md)'s behavior-example contract. Run or trace the snippet against the base; never show a failure the base does not produce.
   - `{{specification_body}}` — content under `## Spec` / `Spec:` / `Specification:`; a canonical committed-doc path or external page such as Notion, then the ADR and design-document links in the form [message.md](../templates/message.md) gives: every ADR the diff adds or changes under `docs/architecture/decisions/` or the change cites, and every design document the work's `goal.mdcx` or its specification names. Stop when no specification exists rather than inventing a link. Before rendering, read the active work's `goal` document with `state_read` (`essential:references/state-tools.md`). When source kind is `external`, require its canonical specification to be one HTTP(S) link and use only that URL in the PR. Reject a body that cites the state root, `spec/`, a transport mirror, an absolute local path, or `file://` for the specification. Do not substitute the readable copy or receipt. For local or inline authority, ordinary committed-document links remain allowed.
   - `{{implementation_body}}` — content under `## Implementation` / `What:` / `How:`, if present.
   - `{{breaking_changes_body}}` — `BREAKING CHANGE:` footers; "None." when absent.
   - `{{rollback_body}}` — exact rollback steps or explicit forward-only mitigation. Required for the `migration` archetype.
   - `{{feature_flag_body}}` — flag name, default state, removal target, rollout plan, and cleanup change. Required for the `feature-flag` archetype.
   - Screenshots — follow the inline guidance in [message.md](../templates/message.md).
   - `{{generated_files_body}}` — every generated path and its source or generator. Required whenever the diff contains generated files; only package lockfiles may remain in the head under `GIT-PR-TYPE-05`, and removed artifacts are identified as deleted.
   - `{{risk_body}}` — exact content under `## Risk` / `Risk:`. Required for yellow/red/black; stop when absent rather than inventing it from the diff.
   - `{{test_plan_body}}` — exact content under `## Test plan` / `Test-Plan:`. Required for yellow/red/black; stop when absent.
   - `{{change_inventory_body}}` — exact content under `## Change Inventory` / `Inventory:`: one bullet per logical change unit and one `Risk class: R<n>` line with its trigger. Required for every PR even though the section is template-optional, because the classifier cannot size a PR without it; a repository-local template without this section carries the same lines in its closest implementation or context section. Stop when absent rather than inferring units from the diff. For a behavior change, append the new-behavior diagram and usage snippet under [message.md](../templates/message.md)'s behavior-example contract, authored from the head revision with the same public names the diff exports.
   - `{{why_this_size_body}}` — exact content under `## Why this size`. Required for red and black. Require specific prose explaining why the surface is indivisible, or for a red PR set only by the R3 floor, naming its risk trigger and confirming the risky surface is isolated (`GIT-PR-SIZE-03`); stop when it is absent or generic. A `direction-review` draft is exempt from indivisibility evidence because it never merges as published; its Why This Size names the planned peel-off layers instead. Do not render size counts, zone metadata, or reviewer-time estimates.
   - `{{related_body}}` — plain issue references from `Refs:` trailers or normalized historical issue identities, plus external documents outside the specification from the commit body's `Refs:` trailers and the work's `goal.mdcx`; "None." when absent. Publication may additionally supply its resolved issue-coverage context; text-only authoring never searches.
   - `{{verification_body}}` — `Testing:` / `Manual-Test:` trailers, rendered as a checklist of the checks that must pass before sign-off, specific to this change and ticked as each one is confirmed. Keep each check with its result and revision-bound evidence. Display seven-character SHAs in Verification while binding evidence to the exact full head/base OIDs through its linked review, CI result, or managed task metadata. Name every applicable standard selected through `essential:directions/standards.md`, its green scan/review result, and the command or semantic evidence supporting it. Resolve every standards violation before submission. Change-specific checks remain mandatory. When Additional Notes records deviations from the specification or original request, append `- [ ] Specification deviations approved: <what changed and why>`. The draft contains no reviewer tasks, except a `direction-review` draft's direction approval task under step 6; `generate-reviewer-tasks.ts` adds them only after the PR becomes ready.
   - `{{boundary_body}}` — bullets naming related work the instruction placed outside this change, so its edges are not read as gaps. It records the scope it was given, not the author's own judgment calls. "None." when absent.
   - `{{additional_notes_body}}` — deviations from the specification or original request (what changed and why), known limitations, and follow-ups; empty when absent. Preserve the template's visible separate-review instruction even when this placeholder is empty.

   Drop an optional section that resolves to "None." rather than leaving a stub. Never publish a generic or missing always-, zone-, archetype-, or diff-required section; stop and report the missing evidence when it cannot be derived specifically. Strip every author-facing guidance comment and `[ Optional ]` heading marker from the rendered body; keep Summary, Goal, Requirements, Context, Verification, and Additional Notes always.
7. After rendering and before emission or publication, inspect the entire title/body for issue-closing directives, including inflected keywords with qualified references or URLs. Replace every directive with a plain reference. A repository template that places directives anywhere conflicts with this contract: report the conflict rather than silently changing the template or publishing its directives. Scan the body against its selected template and active standard conditions. Build repeated `--generated-file` arguments from every generated path in `SIZE_JSON`, then run:

   ```bash
   if ! MESSAGE_SCAN=$(bun run "${CODING_PR_SKILL_DIR}/scripts/scan-pr-message.ts" \
     --body-file - --template "$TEMPLATE" --zone "$ZONE" \
     --archetype "$ARCHETYPE" --head-oid "$HEAD_OID" \
     --base-oid "$BASE_OID" \
     "${GENERATED_ARGS[@]}" <<<"$BODY"); then
     printf '%s\n' "$MESSAGE_SCAN" >&2
     exit 5
   fi
   ```

   Exit 5 with the scanner's JSON when it reports a violation. Do not publish or reinterpret the failure as advice; fix the owning standard rule and rerender. The scanner establishes structural conformance while semantic review establishes whether the evidence is specific and true. The scanner checks structural conformance without evaluating human approval.
8. Emit the title line, a single blank line, then the Markdown body to stdout. Exit codes: `0` success, `2` unknown ref or non-conventional subject, `3` no commit source available, `4` bundled default template missing, `5` rendered message violates `coding:standards/git/`.
</workflow>

## Verification and Completion

<closeout>
- For each surface, report known issue identities, whether search ran or was skipped and why, lookup failures or coverage limits, selected issue dispositions, and added/preserved/removed/failed Development links with read-back evidence. No issue was created implicitly; lookup ran only when identity was unknown and search was permitted. A published PR with unverified required links is partial completion, never a fully successful association.
- The title matches the Conventional Commits regex, or is a [`direction-review` draft](../../../directions/staged-delivery.md#build-the-draft)'s `wip` title derived from a subject that does, and the rendered body passes [scan-pr-message.ts](../scripts/scan-pr-message.ts). Every emitted body has behavioral Goal and Requirements sections and emoji-prefixed headings with no `[ Optional ]` authoring markers; a repo template is verbatim, or the bundled default has no placeholder or dropped-section stub. The same head OID, head branch, base/empty-tree OID, template, thresholds, and placeholder map yield byte-identical `title\n\nbody` without timestamps or random IDs.
- Every non-code surface has a current classification record and no local mechanical run. For other surfaces unless `--no-verify` was explicitly recorded, the applicable `pull_request` test and lint tasks passed through read-only `jj run` first at the exact selected tip and then at every selected PR head bottom-up, with revision-bound sources and results. The missing-variable per-surface exception records the user's explicit approval for that exact revision and the verifier's exact lexically sorted missing-secret names. A `--no-verify` run instead reports every skipped bookmark, PR, head, and base; hosted CI remains mandatory.
- Every head was pushed under a lease — one explicit affected-bookmark `jj git push` on the jj path, `git push --force-with-lease` on the git path; each new PR started as a draft, uses the authored title/body, and has the intended stack base. The default review loop verifies passing surfaces are ready for review; an explicitly unreviewed creation remains draft without reviewer tasks.
- By default, review convergence produced a substantive `PASS` on each final head, including required replies and repair heads; or the configured review maximum was exhausted, the CI state and missing passing AI review are reported, and the user was asked how to proceed. With `--no-review`, report the explicit opt-out and no review verdict for each PR; never describe green CI alone as a passing AI review.

- Report success only after the final poll observes every PR green. Include the stack map, resolved commit refs, the template used per change (repo path or bundled default), local results, review passes, replies, repair commits, push/restack actions, per-PR check states, CI wall times, and any blocker (with its authoring exit code where relevant). Return every local project path created or materially rewritten during repair as `generated_files`. Keep any state-root work Markdown within `essential:references/output-manifest.md`.
</closeout>
