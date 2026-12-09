# Proof audit

<purpose>
This experimental tactic prevents a proof with a gap from being recorded as audited, and an auditor's silent repair from passing as the author's proof.
</purpose>

## When to use

<trigger>
A proof is to be upgraded to `audited`, a user supplies a proof to be checked, or a program is offered as proof: an `exhausted` counterexample search or a certified numerical result that is to support a `true` label. It needs a write-up without the author's reasoning trace and an auditor who has not seen that trace; a proof still being written is the author's to finish first.
</trigger>

## Procedure

<procedure>
1. **Fix the round cap and the claim before round 1.** Take the cap from the payload or the skill's stop rule, and pin the claim ref the audit is for.
2. **Check the statement first.** Run [statement fidelity](../../../directions/fidelity.md) on the write-up's statement against the ledger's. If the write-up proves a different statement, that is the first finding, and the audit stops there.
3. **Show the hypotheses can hold together.** Exhibit or cite one instance that satisfies every hypothesis of the statement at once. A proof from contradictory hypotheses can be valid at every step and still say nothing about the objects the claim is about, so a blind step-by-step check alone would pass it. When no such instance can be found, that is the first finding, returned to the sender.
4. **Number the steps as written.** An unnumbered proof gets one number per sentence that asserts something.
5. **Check each step in order:**
   1. Rewrite every vague phrase with explicit quantifiers: "clearly", "similarly", "for large n", "small enough", "it follows", "without loss of generality", "by a standard argument".
   2. Name the step's justification: an earlier step, a hypothesis, a claim in `depends_on` labelled `true`, or a named theorem whose hypotheses you check against the step one by one.
   3. List what each constant depends on. A constant claimed independent of n, x or ε must be traced through every step that touches it.
   4. Name the theorem that justifies every interchange of limit and integral, sum and expectation, or derivative and integral: dominated or monotone convergence, Fubini–Tonelli, uniform integrability, or uniform convergence.
   5. Try the step on a sibling statement it would prove equally well. A step that also proves a false statement is invalid.
6. **Stop at the first invalid step** and record it: its number, its text quoted, its quantified rewrite, why it fails, and a witness where one exists. Then check the remaining steps that do not depend on it and list their failures as secondary findings, so that the next round is not spent rediscovering them.
7. **Map hypothesis use.** Build the use map from statement fidelity, and run the drop-one-hypothesis sweep from [refutation first](../../../directions/refutation.md) on any hypothesis with no use site.
8. **Check for circularity.** No step may use the claim itself, or a lemma whose own proof uses it.
9. **Write the audit report as its own file**, never inside the proof; [a complete report](../examples/audit-report.md) shows the layout.
10. **Record the outcome.** When no invalid step is found, write an `analytic` record in state `audited` with `of: statement`, the `method_family` of the proof's argument, `blind: true` only when the auditing context saw nothing but the statement and the write-up, `report` naming the report's evidence key, and the proof's key in `evidence`, each entry with its `sha256`. When a step is invalid, write no record; the sender receives the report, demotes its own record, and rewrites the proof.

**A program offered as proof** is audited the same way, with the program as the write-up. Check, in order: that the predicate it tests is the claim's statement, by statement fidelity; that the range it enumerates or the value it computes covers the claim's whole domain, endpoints and types included; that its arithmetic is exact or validated; that the run named in the record's `control` came from the same program and found its planted counterexample or reproduced its known value; and that the saved output of the run of record came from the hashed program and covers every element: rerunning that program on the recorded arguments reproduces the output, the output states the range it covered, and the program has no early exit, skipped case or swallowed error. When all five hold, set `alignment_reviewed: true` on the record and write the alignment note as its own file, separate from the program, its runs and its control: it names the program and the claim with its revision, gives the outcome of each check, and for a search states that the search space equals the claim's domain. Cite the note through `alignment`, the control through `control`, and the program and the output of its run of record in `evidence`, each entry with its `sha256`. Otherwise write neither and return the first check that failed to the sender.

**The record binds to the bytes audited.** Once any file it cites changes, whether proof, report, program, output, control or note, [the ledger's R28](../../../templates/claims.md#rules) stops the record counting. Restore the file or audit again; never record a new hash without a new audit, because the hash would then vouch for bytes nobody checked.

Never repair, even an easy gap: a filled gap is the auditor's proof, not the author's, and passing it would record an audit of an argument nobody wrote down. Experimental element: the benefit of auditing the write-up apart from the reasoning trace is unmeasured.
</procedure>

## Failure modes

<failure-modes>
- **A silent repair.** The auditor supplies the missing argument mentally and passes the proof. Notice it when the report justifies a step with reasoning that appears nowhere in the write-up.
- **A leaked trace.** The auditor saw the author's reasoning, which makes the gaps feel filled. Such an audit is recorded with `blind: false` and does not support a `true` label.
- **A constant that secretly depends on n or x.** "For large n" and "small enough" hide it most often. Step 5's quantified rewrite exposes it.
- **Vacuous hypotheses.** No object satisfies them all, so every step is valid and the claim is empty. Step 3 catches it.
- **An audit of a different statement.** The proof is sound for something other than the ledger's claim. Step 2 runs first for this reason.
- **"Looks fine".** A pass with no step-by-step justification list in the report is not an audit.
- **Rounds without end.** Each repair triggers a new round. The cap from step 1 ends them, and reaching it is reported as abstention, not as a pass.
</failure-modes>

## Worked example

<example>
The claim: the integral of n xⁿ (1 − x) over [0, 1] tends to 0 as n → ∞. The write-up:

1. For each x in [0, 1), n xⁿ → 0, since xⁿ decays geometrically.
2. Hence, for large n, n xⁿ (1 − x) < ε on [0, 1).
3. So the integral is at most ε for large n, and its limit is 0.

Step 1 is valid as a pointwise statement. Step 2, rewritten with quantifiers, says: for every ε > 0 there is N such that for every n ≥ N and every x in [0, 1), n xⁿ (1 − x) < ε. That is uniform, and step 1 supplies only an N that depends on x: already for xⁿ < 0.01 at x = 0.999, n must be at least 4603. The witness: the supremum of n xⁿ (1 − x) over [0, 1] is (n/(n + 1))^{n+1}, attained at x = n/(n + 1), which is 0.25 at n = 1, 0.351 at n = 10 and 0.366 at n = 100, rising to 1/e ≈ 0.368. For ε = 0.1 no N exists, so step 2 is the first invalid step.

The sibling test confirms it. The same step applied to n xⁿ would prove that the integral of n xⁿ over [0, 1] tends to 0, yet that integral is n/(n + 1), which tends to 1.

The audit does not say whether the claim is true, and it is: the sender's rewritten proof computes the integral as n/((n + 1)(n + 2)) ≤ 1/n, and the second round finds no invalid step. An invalid proof is not a false claim, and an auditor who had "fixed" step 2 would have hidden that the first proof never worked. [The complete report](../examples/audit-report.md) gives both rounds and the ledger after each.
</example>

## Verify

<verify>
The audit report exists as its own file, separate from the proof, which the validator checks, and it names the first invalid step or states that none was found, listing each step with its justification. An `analytic` record in state `audited`, carrying `blind` and `report`, exists only when no invalid step was found. For a program, `alignment_reviewed: true` appears on its record only after all five program checks passed, with the alignment note a separate hashed file cited through `alignment`. Every `sha256` on an audited record was recorded by an audit of those bytes.
</verify>
