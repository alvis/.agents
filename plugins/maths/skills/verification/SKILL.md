---
name: verification
description: "Check finished mathematical work independently of its author: blind re-derivation by a different method, proof-gap and assumption audits, formal proof in a proof assistant, and one-shot sealed confirmation of selected empirical findings. Use when a proof, formula, computed value, or data-driven claim must be trusted before others build on it."
requirements:
  model: expert
  effort: deliberate
---

# Verification

<purpose>
Check finished mathematical work independently of its author, and record what the check established in the claim ledger. This skill is experimental: no evaluation has yet shown that its tactics prevent the failures they target. It returns findings, never repaired work.
</purpose>

## Ownership

<ownership>
This skill owns four tactics, listed in [the catalog](references/tactics.md): the blind cross-check, the proof audit, formal proof, and sealed confirmation. It is the only skill that writes the ledger records asserting independence from the author, as [the workflow's ledger table](../../directions/WORKFLOW.md#claim-ledger) assigns.

Everything it finds goes back to the skill that sent the work, through the `verification → sender` payload in [the hand-off table](../../directions/WORKFLOW.md#hand-offs): the first invalid step, a counterexample, a disagreement located at its first diverging step, or a verification record. The sender makes every repair: a proof is rewritten by `maths:derivation`, a number recomputed by `maths:computation`, a fit redone by `maths:inference`, and a plan changed by `maths:investigation`. Filling a gap here would turn a check of the author's argument into an unchecked argument of the verifier's.
</ownership>

## Inputs

<inputs>
Work from the `any skill → verification` payload in [the hand-off table](../../directions/WORKFLOW.md#hand-offs): the claim ref pinned to a revision, the ledger, and the write-up without its reasoning trace; for an empirical claim, also the frozen pipeline, the number of specifications tried, the success criterion, and the hashed held-out segment. A numerical comparison also needs the smallest discrepancy that would change the sender's conclusion.

Return `blocked` with what is missing when the payload is incomplete, or when the pinned revision is not the claim's current revision, because a check of an old statement verifies something nobody relies on. When a user supplies a proof directly, the user is the sender: open a ledger by [the claim-ledger tactic](../../directions/claims.md) if none exists, add the user's statement as a claim labelled `undetermined` with the proof as evidence, and audit that.
</inputs>

## Independence

<independence>
<IMPORTANT>
Run every check in a context that has seen neither the author's reasoning nor the answer: a fresh agent given a brief that passes files by path and stays under the dispatch ceiling in `essential:directions/delegate.md`. Keep the brief as evidence. When no fresh context is available, say so: an audit is then recorded with `blind: false`, which cannot support a `true` label, and no `independent` record is written.
</IMPORTANT>

A context that wrote or watched the work, including this one when the same session produced it, may prepare the brief and compare results but never performs the check itself.
</independence>

## Selecting a tactic

<selection>
Choose each check by what the claim needs. [The catalog](references/tactics.md) links a shelf for each; its When to use section is the reference when you are not confident which check applies or how to run it, as [using a skill](../../directions/WORKFLOW.md#using-a-skill) directs. When several apply to one claim, run them in this order:

1. **[Refutation first](../../directions/refutation.md)**, whenever its line in [the shared-tactic table](../../directions/WORKFLOW.md#shared-tactics) applies, because a counterexample settles a claim more cheaply than any audit and makes the other checks moot.
2. **The proof audit, the cross-check, or both,** as their triggers select. When both apply to a claim others will build on, run both, because they fail differently: an audit judges the argument and can pass a slip that looks justified, while a cross-check judges the result and can agree with an invalid argument whose answer happens to be right.
3. **Formal proof last,** only for a claim that has survived the earlier steps, because formalising a false or misread claim spends the most effort for the least return.

Sealed confirmation stands outside this order and replaces none of the others.
</selection>

## Ledger

<ledger>
[The ledger format](../../templates/claims.md) owns every field and rule. Each tactic writes one kind of record, and its shelf says exactly when:

| Tactic | Record |
| --- | --- |
| Blind cross-check | `independent`, in state `agrees` or `disagrees`, with its `check_family` |
| Proof audit | `analytic` in state `audited`, with `blind` and `report`, only when no invalid step was found; for a program offered as proof, `alignment_reviewed: true` and an `alignment` note on its `exhausted` search or certified `numerical` record |
| Formal proof | `formal`, in state `statement_only` after the alignment review and `proved` after the axiom audit, with `alignment_reviewed: true` and an `alignment` note |
| Sealed confirmation | `statistical` with `sealed: true`, `segment` and `config.trials` |

Every audit report and alignment note is a file of its own, separate from what it checked, cited through `report` or `alignment` with its `sha256`. When a file such a record cites changes, [R28](../../templates/claims.md#rules) stops the record counting; restore the file or audit again, and never record a new hash without a new audit.

Change a label only when a record this skill wrote forces it under the ledger's rules, as a disagreement forces `undetermined`. Every other label change, such as `true` after a passed audit or `false` after a counterexample, belongs to the sender, which owns the claim. Run the validator, by the command in [the ledger format](../../templates/claims.md#command-line), after every write and before returning.
</ledger>

## Stopping

<stop>
- **Audit rounds.** Audit one claim's proof at most 3 times, each round in a fresh context. Three rounds allow a first repair, a repair of the gap that repair exposes, and a confirming pass; a proof that still fails needs a new approach from its author, so report the cap as abstention, never as a pass.
- **Abstain, and say what would decide the claim,** when no fresh context is available for an independent check, when no method family differs in kind from the primary, when the trigger of the tactic the sender asked for is not met, or when the sender declines a sealed run that the power check found too weak.
- **Done** when every requested check has either its record in the ledger or its finding ready to return, and the validator exits 0, or 2 with each warning reported.
</stop>

## Completion

<completion>
Return one entry per claim ref checked:

<report>

```yaml
status: ok|blocked
checks:
  - claim: "C-0002@1"
    tactic: cross-check|proof-audit|formal|sealed
    outcome: agrees|disagrees|audited|invalid-step|misaligned|proved|supported|contradicted|inconclusive|abstained
    records: []          # dimensions this skill wrote for the claim
    labels_changed: []   # only changes a written record forced
    finding: "<first invalid step with its witness, first diverging step with its local verdict, or the alignment difference; empty when none>"
    evidence: []         # evidence keys added, the brief and any report included
    open: "<what would decide the claim; empty when nothing remains>"
validator_exit: 0
missing: []              # what a blocked payload lacks
```

</report>
</completion>
