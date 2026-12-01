# Change walkthrough direction

<purpose>
Use this direction when a change is finished but must be genuinely understood before it merges. The change may be one pull request or a stack of them. The deliverable is not the diff and not a summary of it — it is the reviewer's verified grasp of what the change actually does, what they must confirm before signing it off, how each part lands, plus one merge verdict. Turn the diff into an oriented tour with a comprehension gate, so "I skimmed it" becomes "I can explain it," rather than a wall of hunks the user scrolls past and approves.

This is reached from the `readiness` discovery mode when the verdict is "the change is ready for a merge review," from a publishing workflow once its review passes, or by direct request ("walk me through this change," "quiz me before I merge," "help me actually understand this diff"). It adds no new discovery mode.
</purpose>

## When it fits

<fit>
The change exists, compiles, and is basically done; what is unresolved is whether the reviewer understands the non-obvious behaviors well enough to own them in production. A change earns this direction when a plain diff would hide the parts that matter — a subtle collapse rule, a deliberately withheld side effect, a partial index — behind the parts that do not. If instead the change does not exist yet, or competing whole approaches are still open, use plan review or ranked options first. If reality has already diverged from the plan during the build, use the build journal. Change walkthrough assumes the code is settled and only the reviewer's comprehension and sign-off are open.
</fit>

## Information architecture

<layout>
1. Lead with a change frame: what the change does in one honest sentence, a version-control header (repo, branch → target, +/− stats, author; one row per layer, bottom-up, for a stack), and a short read-this-first summary that names the non-obvious behaviors up front. The user should know where to spend attention before opening a file.
2. Tell the change story as a small keyboard-navigable deck — a few slides that move from the problem, to the mechanism, to the edge that bites — so the reader carries a mental model into the diff. The deck must read as a plain scrolled list without JavaScript and under reduced motion.
3. Tour the files in a curated **risk order**, highest-risk first, with a jump map that keeps each file's risk visible. The jump map is the status inventory: a `tree` whose entries carry `status` and link to the section explaining them through `section` ([fields](../components.md#tree)), so the reader sees what was added, changed, removed and moved before choosing where to read. Each file card carries a real `rich-diff` excerpt, and the files that decide behavior carry severity-labelled reviewer comments anchored to specific rows — the notes a diff skim would never surface. A stack's cards name the layer that changes them.
4. List what to confirm before sign-off as a [checklist](../components.md#checklist): each item one logic detail the reviewer must check with their own eyes — a boundary, a fallback, an ordering, a claim the tests do not prove — naming the file card that shows it. A tick records the reviewer's own check.
5. When the caller supplies landing evidence, show how the change lands. Draw a merge map: one row per layer, bottom-up, with its landing status exactly as the caller reports it, emoji and words together, and what the reader must do for it. Name every layer the reader must merge by hand in one [callout](../components.md#callout), so none hides in a long table, or state there that none needs one. Then list, as [steps](../components.md#steps), what the reader does before merging and after each merge, drawn from the caller's landing rules.
6. Gate comprehension with two or more questions, each about a decision the user would have to make correctly during an incident or while landing the change, each with an explanation revealed on answer and anchored back to a file and line or to the landing section. The gate feeds the reply as understanding evidence; it is not a lock on the merge.
7. Capture exactly one merge verdict: approve as-is, approve with the follow-ups noted, or request changes — with room to say specifically what must change. Every comprehension answer and saved note rides into the one generated reply regardless of the verdict.

A realistic walkthrough usually needs three or more file cards and at least two genuine comprehension questions; a page with one card and a verdict is not a review. Reach for the version-control header, the story deck, the risk-ordered file tour, and diff comments according to the actual change — none is mandatory, and a purely mechanical file with no non-obvious behavior should be a low-risk card with a short diff rather than dressed up with comments it does not need.
</layout>

## Structural fidelity

<structure>
The checked-in example is directional, not a page schema. Executors may add, remove, combine, or redesign components for the clearest task-specific UX while preserving these semantic requirements:

- files are toured in a curated risk order, and every file card carries a visible risk level that never rests on colour alone;
- the board carries the sign-off checklist and the comprehension gate, and, when the caller supplies landing evidence, every layer's reported status and the before- and after-merge steps;
- every sign-off item names one checkable detail and where to check it;
- a landing status never rests on an emoji or colour alone, and every hand merge is named where the reader cannot miss it;
- the behavior-deciding rows carry severity-labelled comments anchored to a specific file and line, not generic praise;
- the comprehension gate asks real questions with explanations that trace back to the diff or to the landing section, and it informs rather than blocks the merge;
- the change story is fully readable as a scrolled list without JavaScript;
- fabricated figures — line counts, commit totals, volume metrics — are flagged as illustrative and never presented as a measured diff;
- the change resolves to exactly one merge verdict that stays unresolved until the user touches it; and
- the board informs only: no answer, tick, or verdict on it approves, merges, or labels anything; those stay with the reviewer and the caller's landing rules.

Do not copy source-site branding, copyright, prose, or ornamental framing. Reference examples are inspiration for depth and information architecture only.
</structure>

## Interaction instructions

<interaction>
- Make every user-facing section annotatable, including the change frame, the story deck, the file tour, the sign-off checklist, the landing section, the comprehension gate, the verdict, and the generated reply. The per-section note is where the reviewer records a concern a radio cannot capture.
- Treat the comprehension questions as understanding evidence: mark them as follow-up responses so an untouched question is never mistaken for an answer, and reveal each explanation through a native disclosure that works without JavaScript.
- Use radios for the singular merge verdict; treat a preselected recommendation as unresolved until the user interacts, and let the generated reply say so.
- The jump map is plain in-page anchors and the diff comments are static markup, so the whole tour navigates and reads with no JavaScript; the deck's key navigation and the annotation UI are progressive enhancement over that base.
- The page has exactly one live prompt and one **Copy prompt for LLM coder** control; it regenerates after every answer or saved note. Phrase it as the reviewer's verdict, the sign-off items they ticked, and what they verified — implementation feedback to the coder — not as a restatement of the diff.
</interaction>
