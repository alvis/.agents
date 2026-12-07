# Project state direction

<purpose>
Use this direction when the question is where work already in flight stands. With a typed state tree, the [state](../../state.md) mode renders the state dashboard and nothing here is authored; this direction governs the board authored when no state tree holds the work, and the Kanban the [status](../../status.md) mode generates. Whatever the evidence does not say, the board cannot show, and the honest response to a gap is to draw it rather than to fill it in.
</purpose>

## Entry conditions

<entry>
Reached from the [state](../../state.md) mode without a state tree, or from the [status](../../status.md) mode. Build it against real evidence; a board rendered from a fixture tells the reader about the fixture.
</entry>

## Suggested composition

<composition>
1. Put blockers first, each one naming its lane, what is stuck, the owner, and the action that unblocks it. When nothing is blocked, say so plainly — an empty section reads as a missing section.
2. Give each lane — a branch, a pull request, or a stream — a group holding only its open work, and let each item open for every fact the evidence recorded against it. A lane with no open work says so instead of showing an empty group.
3. Show how far each lane has got and who owns it. A lane with no countable work has no meaningful proportion and is left out of the reading rather than shown at zero.
4. Order recent activity by when each lane last changed, so the top of the rail is where work is actually happening.
5. Close with the sources read, the sources not read, and a note for each thing that was hard to read.
</composition>

## Structural fidelity

<structure>
- The masthead carries the lane count, open items, blocked count, and the time the evidence was read. A state board without its read time is undated evidence.
- Every claim carries its source. Reading problems are drawn on the board, never raised as refusals; a board that refuses to open because one source was awkward is useless exactly when it is needed.
- An item whose evidence disagrees with itself counts as blocked. The cheaper mistake is showing an item that turns out to be fine.
</structure>

## Interaction instructions

<interaction>
- This board asks nothing and carries no reply. It is a report, and its drawer shows no unanswered count and no copy control — the reader's next move is in the work, not in a generated prompt.
- Every section stays annotatable, so a reader can still mark a row that looks wrong; the annotation is feedback on the reading, not an answer.
- Keep it readable without JavaScript. Groups and rows open through native `details`, which print open and are already disclosures to a screen reader.
</interaction>
