# Guided interview direction

<purpose>
Use this direction when several coupled questions need shared context and the user holds material intent or preferences that are not yet explicit.
</purpose>

## Suggested composition

<composition>
1. Open with the decision boundary, the evidence already known, and a `map` of the system whose boxes and arrows name the questions that act on them, so the reader sees where each one lands before opening any.
2. Group the questions under [principles](../../presentation.md#questions-group-under-principles), ordered by the blast radius of their answers: architecture and data contracts before operational policy, user experience, or polish.
3. Give each question its own case, concrete options with a [picture](../../presentation.md#described-answers-are-compared-in-a-picture) comparing them, a recommendation with its reason, and what undoing the answer costs.
4. State a dependency as data. `onlyIf`, `unless`, and `after` show the reader which earlier answer a question rests on and set it aside once it stops mattering; a sentence in the ask does neither.
5. Close with what the board cannot settle: what is still to be measured, or decided elsewhere and by whom.
6. Stop when remaining questions cannot change architecture, scope, data contracts, user-visible behavior, or the next owner.

In [plan mode](../../plan.md) each round is one such page whose final section adds a readiness decision. The page supplements the conversation. It must not hide the highest-impact question inside a long form. The example's number of principles and questions, option count, and components are directional: add, remove, split, or combine them to fit the actual interview while preserving impact order.
</composition>

## Structural fidelity

<structure>
- Render questions as consequential decision surfaces, not short generic cards.
- Ask only the material questions the interview has; never pad to the example's count.
- When answers are coupled, show their joint effect once, as a section or the `map`, and leave the confirmed, changed, and open lists to the drawer and the reply, which already keep them.
- Use realistic domain evidence, failure consequences, and dependency cues so a user can recognize intent without already knowing the ideal terminology.
- Read the page with scripting off once: every case, option, and picture is still there.
</structure>

## Interaction instructions

<interaction>
- Support multiple independent decisions and free-form notes.
- Never treat a recommendation as an answer until the reader confirms it.
- Regenerate one reply prompt after every answer or saved note.
- Persist answers through the shared page-local state contract and keep every changed answer reflected in the single folded prompt.
</interaction>
