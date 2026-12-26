# Reference boards (design targets, not suite members)

Two user-approved boards demonstrating the marriage of the discover shell with the free-form lessons. They are **design references**: open them in a browser to see the target look and interaction, and read `directions/presentation/components.md` for the fields that draw the same devices. They are intentionally *not* part of the example suite — they are hand-written HTML with their own capture wiring, whereas every suite board is JSON rendered by `scripts/render-page/cli.ts`.

- `readiness-verdict-board.html` — verdict dashboard: board-theme accent from the shell's olive family, `--ui-verdict-*` ramp, ruled stat strip with colour rails, filter chips, data-driven verdict cards with per-card accept + note, critical-path strip, sign-off, live generated reply. (Artifact `0d374551`.)
- `decision-browser.html` — one-decision-at-a-time browser: `--ui-k-*` category ramp, pip index, ←/→ + `A` keyboard nav, ruled one-per-row option sets in authored order with reasons and a badged recommendation (selection = the decision), accept toggle for single-recommendation cards, per-card notes, live generated reply. (Artifact `367d0714`.)

The devices these boards demonstrate are generalized into the renderer's own block vocabulary — option sets with reasons, accept/override pairs, per-card capture, semantic-ramp edges, sequence strips, board sign-off — so ANY action can compose them from data. These two boards are illustrations, not the only shapes.

Copy from these the per-card response capture that feeds one generated reply. Their colours and page frame are their own: a generated board follows the [theme contract](../../directions/presentation.md#shared-theme-contract) and the floor in `references/features.md`.
