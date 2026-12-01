# GitHub mechanics

<purpose>
Every recipe here is a REST call or one of the coding plugin's `gh-issue-<subcommand>.ts` drop-ins, such as [`gh-issue-comment.ts`](../../../scripts/gh-issue-comment.ts), which keep `gh issue <subcommand>`'s interface and reroute over REST where GraphQL is blocked.
</purpose>

## Read and bind

<read>
Bind `HOST`, `REPOSITORY`, and numeric `NUMBER` from the target; reject a PR masquerading as an issue. Use direct reads:

```bash
gh api --hostname "$HOST" "repos/$REPOSITORY/issues/$NUMBER"
gh api --hostname "$HOST" --method GET "repos/$REPOSITORY/issues/$NUMBER/comments" -F per_page=100 -F page="$PAGE"
```

An issue response containing `pull_request` is not an issue. Save the numeric `id`, title, body, state, labels, assignees, milestone, type, timestamps, and comment IDs/content for comparison. Page comments from 1 while a next page exists and detail budget remains; each request consumes a detail read. Do not infer thread completeness from a truncated response. Record the latest substantive human evidence separately from generic update timestamps.

For create and authorized title/body updates, discover effective issue templates and contributing instructions through `directions/templates.md`. Discover existing metadata:

```bash
gh api --hostname "$HOST" --paginate "repos/$REPOSITORY/labels?per_page=100"
gh api --hostname "$HOST" --paginate "repos/$REPOSITORY/milestones?state=open&per_page=100"
gh api --hostname "$HOST" "repos/$REPOSITORY/issue-types"
```

The repository endpoint serves user- and organization-owned repositories alike; only entries with `is_enabled: true` are assignable. A 404 means the host offers no issue types; a permission error leaves the field unresolved, not silently absent. Type names and milestone numbers are distinct from labels and issue numbers.
</read>

## Issue type

<type>
Classify against documented intended behavior: broken intended behavior is `Bug`; a new observable capability is `Feature`, including an intentional behavior change such as a changed default or retired interaction, even when it also restructures code; behavior-preserving refactors and other non-behavior work are `Task`. A fallback title type in `directions/templates.md` must agree: `bug` is Bug; `feat` is Feature; `enhancement` is Feature when it changes behavior, otherwise Task; `refactor`, `perf`, `docs`, `test`, `build`, `ci`, and `deps` are Task; `security` and `question` take the class their content establishes. Match the class to an enabled discovered type by case-insensitive name. Set it with `PATCH repos/OWNER/REPO/issues/NUMBER` using JSON `{"type": "TYPE_NAME"}` and read back `type.name`.
</type>

## Bodies, comments, and retries

<bodies>
Write multiline text through a file or JSON input, never interpolate report text into shell code. Post a triage comment, edit your last comment on the issue, or delete it with:

```bash
bun "${ISSUE_SKILL_DIR}/../../scripts/gh-issue-comment.ts" "$NUMBER" --repo "$HOST/$REPOSITORY" --body-file "$BODY_FILE"
bun "${ISSUE_SKILL_DIR}/../../scripts/gh-issue-comment.ts" "$NUMBER" --repo "$HOST/$REPOSITORY" --edit-last --body-file "$BODY_FILE"
bun "${ISSUE_SKILL_DIR}/../../scripts/gh-issue-comment.ts" "$NUMBER" --repo "$HOST/$REPOSITORY" --delete-last --yes
```

On a developer machine these pass through to `gh issue comment`; over REST they `POST issues/{n}/comments`, or `PATCH` / `DELETE issues/comments/{id}` on your most recent comment. `--body-file` cannot be combined with `--delete-last`. The wrapper does not check whether the number names an issue or a pull request; see [guarded routes and limits](../../pr/directions/review-publishing.md#guarded-routes-and-limits) for what that permits and what the review-publication guard still refuses.

After every mutation, fetch the changed resource and compare intended values. For comments, bind the returned comment URL/ID and verify its body. On a timeout/unknown write result, reread before retrying; reuse an existing equivalent comment or issue instead of duplicating it. On permission/validation failure, stop that operation and report its explicit cause. Honor rate-limit reset/retry headers. At most two targeted retries limits duplicate-write risk; unresolved outcomes remain reported. Read-back cannot eliminate the API's race window: detect conflicts and do not overwrite newly observed human edits.
</bodies>

## Metadata writes

<metadata>
Use exact discovered values. Apply independent fields separately so partial success is visible. Add labels without replacing unrelated ones using a JSON array `SELECTED_LABELS`:

```bash
jq -n --argjson labels "$SELECTED_LABELS" '{labels:$labels}' | \
  gh api --hostname "$HOST" --method POST \
    "repos/$REPOSITORY/issues/$NUMBER/labels" --input -
```

Remove only obsolete labels selected by the outcome, using `DELETE repos/OWNER/REPO/issues/NUMBER/labels/URL_ENCODED_NAME`; encode the entire label path segment, including slashes. Read current labels again before removal. Set a milestone by its discovered numeric identifier with `PATCH repos/OWNER/REPO/issues/NUMBER`, using JSON `{"milestone": NUMBER}`; explicit removal uses null. Set the issue type as [Issue type](#issue-type) directs.

Assign the authenticated user bound during setup without replacing other assignees, then read back `assignees[].login`. GitHub silently drops an assignee lacking repository access, so absence after a successful call is a failed assignment, not a success:

```bash
jq -n --arg login "$LOGIN" '{assignees:[$login]}' | \
  gh api --hostname "$HOST" --method POST \
    "repos/$REPOSITORY/issues/$NUMBER/assignees" --input -
```

For a proven parent/sub-issue relationship, inspect the child's current parent (`GET repos/OWNER/REPO/issues/CHILD/parent`) and the parent's `sub_issues` first, then attach the child by its numeric `id`, not its number:

```bash
jq -n --argjson child "$CHILD_ID" '{sub_issue_id:$child}' | \
  gh api --hostname "$HOST" --method POST \
    "repos/$REPOSITORY/issues/$PARENT_NUMBER/sub_issues" --input -
```

For a proven dependency, inspect `GET repos/OWNER/REPO/issues/NUMBER/dependencies/blocked_by` first and add the blocker by its numeric `id`:

```bash
jq -n --argjson blocker "$BLOCKER_ID" '{issue_id:$blocker}' | \
  gh api --hostname "$HOST" --method POST \
    "repos/$REPOSITORY/issues/$NUMBER/dependencies/blocked_by" --input -
```

Read each relationship back through the same list endpoints with `--paginate`. Never replace a parent, remove dependencies, or reverse dependency direction by inference. Ordinary related issues receive plain references, not invented native relationships. PR Development linking belongs to `coding:pr`.
</metadata>
