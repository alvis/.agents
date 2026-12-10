---
name: investigation
description: "Plan and steer open mathematical research: find what is already known, break a target into a ladder of lemmas, guess formulas from small cases, search for explicit constructions, reframe a stuck problem, and choose the next claim or decide to stop. Use when the route to a result is unclear, before proving or computing anything."
requirements:
  model: expert
  effort: deliberate
---

# Investigation

<purpose>
Own the research plan around a mathematical question: what is already known, the ladder of lemmas that leads to the target, the conjectures guessed from computed cases, the explicit objects found by search, the reframing of a stuck line, and the choice of what to pursue next or whether to stop. This skill proposes and routes. Proofs, trustworthy numbers, fits to data and independent checks come from the sibling skills it hands work to, and every outcome lands in the claim ledger. This skill is experimental, like every tactic it runs, so a plan is worth exactly what its ledger evidence shows.
</purpose>

## Boundaries

<boundaries>
- **Owns:** planning an open problem; locating a known result and its exact hypotheses; deciding whether a result is new; guessing a sequence, constant or closed form from computed cases; searching for an explicit object that meets an exactly checkable property; getting a stuck line moving; choosing the next open claim; deciding to stop.
- **Runs itself:** exact computation, meaning integer or rational arithmetic and exhaustive enumeration, because it has no error to budget. Any floating-point number that a conclusion rests on goes to `maths:computation`.
- **Hands off:** one lemma at a time to `maths:derivation`; an experiment whose number must be trusted to `maths:computation`; an empirical question about data to `maths:inference`; finished work to `maths:verification`. Each hand-off sends the payload in [the workflow's hand-off table](../../directions/WORKFLOW.md#hand-offs) and names its claim pinned to a revision, such as `C-0012@1`.
- **Never:** proves a rung by assertion, audits its own conjectures, or writes a record that asserts independence from the author.
- **Not for:** statistics or numerics as ordinary software, such as a function that computes a variance; that belongs to the coding workflow.
</boundaries>

## Inputs

<inputs>
- **Required:** the question in the user's words.
- **Optional:** the user's statement of the target, notes, references, data, and budget in time or attempts.
- **Ledger:** `claims.yaml` in the `maths` folder of the user's work unless the user names another path; start or extend it through [the claim ledger tactic](../../directions/claims.md).
</inputs>

## Workflow

<workflow>
1. **Fix the statement.** Run [fidelity](../../directions/fidelity.md) on the question. Record each definition as a `definition` claim, each hypothesis as an `assumption` claim, and the target with the kind it asserts, labelled `undetermined`, with `open` saying what would decide it.
2. **Try to break it.** Run [refutation](../../directions/refutation.md) on the target and on every universal claim before any effort goes into proving it.
3. **Choose an approach**, using Choosing a tactic below when you are not confident how to start.
4. **Write the plan** from [the plan template](templates/plan.md) once the first tactic has produced claims to work on; [a worked plan](examples/plan.md) shows one with its ledger. The plan cites ledger IDs and never copies statements, so the two cannot drift apart.
5. **Hand off** each ready task with its payload. When a result returns, record it in the ledger before deciding anything else.
6. **Choose the next step** with [frontier](directions/frontier.md).
7. **Stop** by the rule in Stopping, then run the verification below and report.
</workflow>

## Choosing a tactic

<selection>
Each tactic's trigger is stated once, in the When to use section of its shelf; [the tactic catalog](references/tactics.md) gives a one-line summary of each and links its shelf. When you are not confident how to approach the problem or its next step, follow the shelf whose trigger fires, as [using a skill](../../directions/WORKFLOW.md#using-a-skill) directs. When several fire, take them in this order:

1. [Literature first](directions/literature.md) before [decomposition](directions/decomposition.md), because a located theorem can remove rungs or whole ladders.
2. [Guessing](directions/guessing.md) or [construction search](directions/construction-search.md) before decomposition while the target's exact form is unknown, because a ladder needs a statement to lead to.
3. [Frontier](directions/frontier.md) between any two tasks; [reframe](directions/reframe.md) has no place in this order and runs only when its own trigger fires.

Every tactic also runs shared tactics as steps; [the catalog](references/tactics.md#shared-tactics-run-as-steps) says where each one runs.
</selection>

## Claim ledger

<ledger>
[The ledger format](../../templates/claims.md) owns every field, label and rule; the shelves show records for their own cases. This skill writes:

| Situation | What to write |
| --- | --- |
| The statement is fixed | `definition` and `assumption` claims, and the target labelled `undetermined` with `open` |
| A ladder is drawn | Each rung as a claim labelled `undetermined`, with pinned `depends_on`; the target lists every rung in `depends_on` |
| A located result applies | A `literature` record with a locator for each source and an `analytic` `derived` record of the hypothesis check; the label waits for the blind audit from `maths:verification` |
| A located result does not apply | No `literature` record; an `open` line naming the hypothesis that fails |
| A guess survives its held-out terms | A `conjecture` labelled `undetermined`, with a `numerical` record of the exact cases, the fitted terms and the held-out terms |
| A guess or claim is refuted | A `counterexample` claim and a `counterexample_search` record in state `found` on the refuted claim; the labels `true` on the witness and `false` on the refuted claim wait for the proof-grade record the label rule requires |
| An object is found | A `numerical_result` with a `numerical` record, `certified: true`, from the exact re-check, with a `control` and a `sha256` on every file it cites; the label waits for the alignment note from `maths:verification` |
| A finite space is searched completely | A `counterexample_search` record in state `exhausted`, whose `space` equals the claim's `domain`, with a `control` and a `sha256` on every file it cites; the label waits for the alignment note from `maths:verification` |
| A search finds nothing | A `counterexample_search` record in state `none_found`, naming its `space` |
| A line of work stops | The claim stays `undetermined`, and an `open` line starting `Stopped:` names the obstruction and what would reopen it |
| A result is called new | A separate `conjecture` that it is new, labelled `undetermined`, with a `counterexample_search` record listing the sources and phrasings searched |

<IMPORTANT>
- Never write an `analytic` `audited`, `independent` or `formal` record, `alignment_reviewed: true`, an `alignment` note or `sealed: true`: each asserts independence from the author, and only `maths:verification` writes them.
- Never upgrade a label without new evidence, and never write a correction into a refuted claim; the correction is a new claim that names the old one in `repairs`.
</IMPORTANT>
</ledger>

## Stopping

<stop>
State the stop rule in the plan before the first hand-off, because a rule written after the results arrive bends to them. Stop the investigation when the first of these holds:

- The target has the label its objective requires, such as `true`, or `false` together with a repaired claim.
- No ready claim on the frontier is worth its cost, and every stalled line has met [escalation](../../directions/escalation.md)'s stop rule.
- The budget in the plan is spent.

Record every stopped line before reporting. A weaker result never replaces the target in silence: it is a separate claim, and the report says the target is still open.
</stop>

## Verification

<verification>
- The ledger validator exits 0, or 2 with only staleness warnings you have reviewed, as [the claim ledger tactic](../../directions/claims.md) describes.
- Every task in the plan names a ledger claim pinned to its current revision, and every open claim the plan depends on appears in its task list or its unresolved questions.
- Every stopped line has an `open` entry starting `Stopped:`.
- Every guess was tested on held-out terms where a rival fit predicted a different value, every search ran with a control, and every citation has a locator and a hypothesis-by-hypothesis check.
</verification>

## Completion

<completion>
Report the target claim with its label, the plan and ledger paths, the validator's exit code, each open claim with what would decide it, each hand-off sent and its result, and each stopped line with its obstruction.
</completion>
