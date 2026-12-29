# Establish a work stream

<purpose>
Use this direction before planning, delegation, or implementation when work needs durable state. The workspace selection contract also applies to version-controlled work without a work stream.
</purpose>

## Select the work identity

<identity>
The main agent selects the identity from task context; the user is never asked merely to approve an identifier. Follow this order:

1. When the user explicitly supplies a Work ID, validate it against [naming.md](../references/naming.md), preserve it as the selected base, and skip resolver-driven candidate reuse. If that identity exists, reuse it only when its charter owns the requested outcome; otherwise treat it as a collision in step 6.
2. Otherwise run the resolver without `--work-id`. Treat any existing identity it returns, including `sole_existing`, as a candidate location rather than permission to continue that stream.
3. Read the candidate's `goal.mdcx` with `state_read` ([state-tools.md](../references/state-tools.md)). Reuse it only when its confirmed goal and behavioral requirements already own the requested outcome.
4. Inspect every other open stream charter, reading first the likeliest owners that a query of the `streams` collection under [local retrieval](../references/local-retrieval.md) returns for the outcome's terms, and reuse the one that already owns the outcome. Never broaden a charter to avoid creating an identity.
5. When no open charter owns the outcome, derive a type-free slug from a stable Task ID or the goal.
6. Check the selected base against live and archived state, workspace paths, local and remote branches or bookmarks, and surviving pull-request identities. If an unrelated identity occupies it, shorten the base when needed and append the next free ordinal.
7. Rerun the resolver with `--work-id <selected-id>`. Its filesystem gates remain authoritative.

On `work_id_required`, a main-agent caller performs these steps and reruns; a subagent returns the complete resolver payload to the main agent. Resolver candidates are discovery evidence, not format examples or charter authority.
</identity>

## Settle substantial work intent

<intent>
Before workspace bootstrap, settle three separately answerable items. Infer them from the request and repository context; ask only for an item whose meaning is genuinely ambiguous, never to reconfirm information the user already supplied.

1. **Goal.** State one verifiable outcome and the evidence that will confirm it.
2. **Behavioral requirements.** State only the observable behavior the work must demonstrate. Exclude universal delivery obligations such as passing tests, updating documentation, following standards, or routine review.
3. **Direction.** When material alternatives remain, present at least two viable approaches with their trade-offs, mark one `Recommended`, and ask which approach or adjustment should guide the work. A direction becomes a requirement only when the user explicitly promotes it. When research planned before discovery could change the choice, as in `essential:plan`, leave this item to that discovery round instead of asking now.

The questions may share one harness prompt, but each unsettled item needs its own answer. When an answer changes, revisit only the items it affects.
</intent>

## Select the workspace

<workspace>
Before version-controlled work, perform only the read-only repository, tool, and current-location discovery needed to select its workspace. Workspace selection does not require a durable work stream. Apply the first matching rule.

1. Honor the user's explicit location or version-control arrangement. Do not relocate the work or substitute another arrangement.
2. Continuing work may reuse its already selected isolated workspace.
3. When a cloud session such as Codex Cloud or Claude Code on the web provides a checkout dedicated to the task, work there without prompting. Use jj only if the checkout is already a working jj workspace. Otherwise use Git. Skip jj installation and initialization, `jj workspace add`, and `git worktree add`.
4. Otherwise default to a separate jj workspace, even for small changes. If jj is absent or the repository is not functionally initialized, ask the user to choose before dependent planning, editing, or history work.

   - Install or initialize jj and use a separate jj workspace — Recommended.
   - Use a Git worktree.
   - Work in the current checkout.

Never silently install or initialize jj, proceed with an unanswered required choice, or replace a selected Git worktree with a jj workspace. If the chosen arrangement cannot be used, report the concrete blocker and ask for a replacement choice.

For a new isolated workspace, verify the intended base and preserve the current workspace's change before creation. By default, new workspaces live at `~/.workspaces/<project-root-folder-name>/<work-id>` for lifecycle work; bounded work uses a task-derived name without creating state. Apply [naming collisions](../references/naming.md) before creation, then edit only the new workspace's own working-copy change. Keep operational state centralized under [state resolution](../references/state.md). Retain the workspace after publication unless cleanup is separately authorized.

When choosing a location, never select a provider-specific path such as `.claude/worktrees/`; honor an explicit user location.
</workspace>

## Bootstrap state

<bootstrap>
Run the resolver with the selected ID. After it returns `resolved`, call `state_stream` `open` with that ID before creating another work artifact; it takes the main-agent lease and bootstraps the stream. The approved plan writes the settled goal and behavioral requirements into the charter.

[state.md](../references/state.md) owns resolution and lifecycle semantics; [lease.md](./lease.md) owns the no-clobber mechanics and the initial content.
</bootstrap>
