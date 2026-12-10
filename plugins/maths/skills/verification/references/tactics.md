# Verification tactics

Every tactic `maths:verification` runs, with the shelf that holds its trigger and procedure. Every tactic is experimental: none has yet been shown, by the evaluation the plugin README describes, to prevent the failure it targets.

## Own tactics

Each shelf's When to use section holds the tactic's trigger; this table only points to it.

| Tactic | Summary | Trigger and procedure |
| --- | --- | --- |
| Blind cross-check | Re-derive a result in a fresh context by a method family that shares no suspect step, and settle any disagreement at the first diverging step | [cross-check](../directions/cross-check.md#when-to-use) |
| Proof audit | Check a write-up, or a program offered as proof, step by step from the statement alone, stop at the first invalid step with a witness, and never repair | [proof-audit](../directions/proof-audit.md#when-to-use) |
| Formal proof | State a claim formally, review the statement's alignment apart from the proof, prove it, and audit the axioms | [formal](../directions/formal.md#when-to-use) |
| Sealed confirmation | Check the seal, leakage and power, run a frozen pipeline once on a held-out segment, and judge by the criterion stated before the run | [sealed](../directions/sealed.md#when-to-use) |

## Shared tactics

[The workflow's shared-tactic table](../../../directions/WORKFLOW.md#shared-tactics) owns when each of these applies; this table says where verification runs it.

| Shared tactic | Where verification runs it |
| --- | --- |
| [Claim ledger](../../../directions/claims.md) | Reading the pinned claim, writing each record, and running the validator before returning |
| [Statement fidelity](../../../directions/fidelity.md) | Step 2 of the proof audit; the alignment review in a formal proof |
| [Refutation first](../../../directions/refutation.md) | Before auditing or formalising a universal claim; the drop-one sweep in the audit's use map |
| [Limits and anchors](../../../directions/limits.md) | Choosing a generic comparison point in a cross-check, and checking a claimed order along a sequence approaching the limit |
| [Identity checking](../../../directions/identities.md) | Deciding whether two closed forms from a cross-check agree |
| [Reproducible computation](../../../directions/reproducibility.md) | Every numerical check verification runs itself, including a sealed run |
| [Controls for checkers](../../../directions/controls.md) | Before trusting a checker's "pass", such as a symbolic simplifier or a search that found nothing |
