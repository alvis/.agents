# GitHub Projects

<purpose>
Read before listing, creating, linking, or changing a GitHub Project (Projects v2) or its items. `coding:triage` and `coding:advance` use these recipes; `coding:issue` owns issue content, labels, assignees, and issue relationships, and `coding:pr` owns pull-request Development links. A project belongs to a user or organization, not a repository, and may hold issues from many repositories.
</purpose>

## Preflight

<preflight>
A run that may add, create, link, or set Status needs a token with the `project` scope; only a run that writes nothing to any project, such as a preview, may proceed on `read:project`. Check before the first call, because a read-only token would otherwise let a run post issue comments and labels and then fail at its first project write:

```bash
gh auth status --hostname "$HOST" 2>&1 | grep -E "Token scopes:.*'project'"            # writing run
gh auth status --hostname "$HOST" 2>&1 | grep -E "Token scopes:.*'(read:)?project'"     # read-only run
```

When the required scope is missing, stop before any project read or write and tell the user to run `gh auth refresh --hostname "$HOST" -s project` themselves, because it opens an interactive login. Never broaden scopes or switch accounts silently.
</preflight>

## Read

<read>
Set `KIND` to `users` for a user owner or `orgs` for an organization (`gh api "users/$OWNER" --jq .type` returns `User` or `Organization`). These REST routes work where GraphQL is blocked:

```bash
gh api --hostname "$HOST" --paginate "$KIND/$OWNER/projectsV2?per_page=100" \
  --jq '.[] | select(.state == "open") | {number, title, short_description}'
gh api --hostname "$HOST" --paginate "$KIND/$OWNER/projectsV2/$NUMBER/items?per_page=100"
gh api --hostname "$HOST" --paginate "$KIND/$OWNER/projectsV2/$NUMBER/fields?per_page=100"
```

The items routes return only the Title field unless the request names others, so pass `fields=<id>,<id>` with the field IDs you need, such as Status, on any items read. An item's `content_type` is `Issue`, `PullRequest`, or `DraftIssue`; an issue item's `content` carries the issue's `html_url`, `number`, and repository, and the item's own numeric `id` is what field updates target. To decide whether an issue belongs to any project, collect the issue URLs from every open project of the issue's repository owner and of each other owner in scope. Projects of owners outside the scope are invisible here; report membership as checked against the listed owners only.
</read>

## Add an issue

<add>
First check the membership set so the issue is not added twice. Then add it by repository and number:

```bash
jq -n --arg owner "$REPO_OWNER" --arg repo "$REPO_NAME" --argjson number "$ISSUE" \
  '{type: "Issue", owner: $owner, repo: $repo, number: $number}' | \
  gh api --hostname "$HOST" --method POST "$KIND/$OWNER/projectsV2/$NUMBER/items" --input -
```

Read the project's items back and confirm the issue's URL is present.
</add>

## Set Status

<status>
Find the single-select field named `Status` in the fields list. Pick the option whose name means the target state, compared case-insensitively after trimming: in progress matches `In progress`, `In Progress`, `Doing`, `WIP`, or `Active`. When no field or no single option matches, report "status not set" with the option names seen; never create a field or option, because the project's owner designed its workflow. Update the item with the option's `id`:

```bash
jq -n --argjson field "$FIELD_ID" --arg option "$OPTION_ID" \
  '{fields: [{id: $field, value: $option}]}' | \
  gh api --hostname "$HOST" --method PATCH "$KIND/$OWNER/projectsV2/$NUMBER/items/$ITEM_ID" --input -
```

Read the item back with `items/$ITEM_ID?fields=$FIELD_ID` and confirm its Status. An issue not yet in the project is added first.
</status>

## Create and link

<create>
Creating a project and linking it to a repository need GraphQL, which `gh project` uses; where GraphQL is blocked, report the blocker and leave the proposal for the user. Create under the repository's owner so it appears on that repository's Projects tab:

```bash
gh project create --owner "$OWNER" --title "$TITLE" --format json --jq .number
gh project edit "$NUMBER" --owner "$OWNER" --description "$SHORT_DESCRIPTION"
gh project link "$NUMBER" --owner "$OWNER" --repo "$REPO_NAME"
```

Before creating, list the owner's projects again and reuse one with the same title instead of creating a duplicate. Confirm the title, short description, and link by listing the projects afterward. On a timeout or unknown result, list before retrying; at most two retries, because a retried create can leave a duplicate project.
</create>
