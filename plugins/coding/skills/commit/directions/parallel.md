# Auto-detected parallel workspace

<purpose>
Use this route when proposed work is independent of the current working-copy change. Apply the initialization, linked-Git-worktree guard, workspace procedure, integration choices, and teardown in `coding:directions/jj.md`; do not restate or vary those operators here.
</purpose>

## Commit-skill gates

<gates>
- Confirm the tasks share no files or semantic dependency. Otherwise keep the work in the current change and use [split.md](split.md) if the result contains multiple concerns.
- Reuse the selected work ID and its repository-approved workspace location.
- Record the default change, parallel change, workspace name, and rollback operation before integration.
- Run the normal save and verification route inside the parallel workspace.
- After the shared guide's selected integration disposition, verify the final graph under [VCS-specific verification](../SKILL.md#verification).
- Return any affected bookmark or PR map to `coding:pr create|update`; this reference never publishes it.

An unresolved base, divergent change, registered workspace that still owns work, or failed integrity proof blocks teardown and publication.
</gates>
