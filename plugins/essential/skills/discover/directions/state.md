# State mode

<purpose>
Use this mode when the unknown is where work already in flight actually stands. The local typed state tree is the honest source when one holds the work; otherwise the source is labelled evidence.

1. Take the path from `/discover state <path>`, else the target repository's state root. The path may be a state root, a `works/<id>` or `archive/<id>` directory, or one `.mdcx` state document.
2. Render the dashboard in one pass, from the skill directory:

   ```bash
   bun --install=force run ../../scripts/render-state-dashboard.ts <path> [--output <file>]
   ```

   It decodes every state document of the scope and whatever those link to (for a state root, its own documents and every live stream; for a stream directory, every document in it; else the named document), checks graph safety and the cross-document invariants, and writes a self-contained HTML dashboard. It prints `{"status":"rendered","output":<file>}`; without `--output` the file lands in a fresh temporary directory.
3. Present the rendered file as [presentation](presentation.md#present-the-board) orders. This board is not authored as JSON: the state renderer owns every byte, so the work in this mode is choosing the entry and reporting what the tree said.
4. On exit 1 (`invalid`) or 6 (`migration_required`, per the [state exit policy](../../../references/state.md)), nothing is rendered and stderr carries `{status, issues}`. Report each issue's code, path, and ref as found. `migration_required` names a legacy Markdown state document that layer-3 migration must convert first; route it there rather than reading the legacy file by hand. Any other code is a defect in the tree; route it to `essential:doctor` with the issue list. Exit 2 means the path names no state root, work directory, or state document; say so rather than rendering an empty board.

When no state tree holds the work, author a [project state](presentation/actions/project-state.md) board from the evidence actually read — version control, pull requests, CI — and tag every claim with its source. Order it blockers first, then one lane per branch or pull request, carry no reply, and say which sources were not read.

Complete with the rendered dashboard path, or with the refused issues and their route.
</purpose>
