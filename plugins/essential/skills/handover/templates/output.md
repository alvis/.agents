# Handover completion

<report>

Return:

```yaml
handover: complete
source_tree: <kind (git-worktree|jj-workspace) and label of the checkout this session ran in>
state_root: <absolute state root, ~/.agents/states/<host>/<path>>
workspace_root: <absolute <state-root>/works path>
overview_path: <absolute <state-root>/overview.mdcx path>
streams_indexed: <n>
streams_selected: <n>
streams:
  - work_id: <id>
    phase: <planned|working|reviewing|completed>
    blocked_on: <named blocker|unknown|->
    work_dir: <absolute <state-root>/works/<work-id> directory holding this stream>
    current_task_id: <currentTask from state.mdcx, or none>
    next_owner: <exact continuation owner or ->
    next_action: <exact continuation action or ->
    continuation_intent: <continuationIntent from state.mdcx, or none for index-only>
    files_classified:
      completed: <n>
      in_progress: <n>
      planned: <n>
      blocked: <n>
    decisions:
      finalized: <n>
      deferred: <n>
      researched: <n>
overviews_reconciled: [<relative paths>]
generated_files: [<absolute created/materially rewritten paths, including overview.mdcx>]
```

Every stream in `<state-root>/works/` appears once in `streams`. `work_dir` is present for `planned`, `working`, `reviewing`, and `completed` streams. Archived streams live under `<state-root>/archive/`, outside this report. `overview_path` is the global index beside the live work, updated with only the refreshed streams' rows. Then state the immediate next action per selected stream.

Reserve a top-level `handover: blocked` for a failure that prevents persistence itself — an unresolvable workspace, an unreadable contract, or an unwritable `overview.mdcx`.

</report>
