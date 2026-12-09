# Formal proof

<purpose>
This experimental tactic prevents a machine-checked proof of the wrong statement from being recorded as a proof of the claim.
</purpose>

## When to use

<trigger>
A proof assistant with a mathematics library is installed, and a claim is worth formalising: other claims rest on it, or an audit could not settle one of its steps. The claim has already survived [refutation first](../../../directions/refutation.md), and every notion it uses is already defined in the library. A claim that needs new definitions, such as a stochastic integral the library lacks, costs more to formalise than a check here can justify; report that and use the other tactics. When no assistant is installed, report it and ask before installing one, because an install changes the user's machine.
</trigger>

## Procedure

<procedure>
1. **Pin the toolchain.** Record the assistant's and the library's versions from the project's pin files, such as `lean-toolchain` and `lake-manifest.json` for Lean, because a proof that checks against one library revision may fail against another.
2. **Write the formal statement before any proof.** A statement written after the proof tends to say whatever the proof reached.
3. **Review alignment apart from the proof.** A context that has not written the proof translates the formal statement back into plain mathematics, reading every library function at every argument the quantifiers reach, including the value a total function takes outside its usual domain. In Lean's mathematics library:

   | Expression | Library value | Usual meaning |
   | --- | --- | --- |
   | `x / 0`, `x⁻¹` at 0 | 0 | undefined |
   | `a - b` in ℕ with a < b | 0, so 2 − 3 = 0 | a negative integer |
   | `a / b` in ℕ | rounded down, so 7 / 2 = 3 | a fraction |
   | `Real.sqrt x` for x < 0 | 0 | undefined |
   | `Real.log 0` | 0 | undefined |
   | `Real.log x` for x < 0 | log \|x\| | undefined over the reals |

   Compare the back-translation with the ledger's statement by [statement fidelity](../../../directions/fidelity.md). Every difference is a finding returned to the sender; never adjust either statement to make them match. Once they match, the reviewer writes the alignment note, a file of its own apart from the source: the formal statement, its back-translation, and the differences found, or none. A `formal` record in state `statement_only` may then be written with `alignment_reviewed: true` and the note cited through `alignment` with its `sha256`.
4. **Show the hypotheses can hold together.** Exhibit one instance that satisfies every hypothesis, checked in the assistant. Contradictory hypotheses make any conclusion provable: `∀ k : ℝ, 0 < k → k < 0 → P k` holds for every `P`.
5. **Prove the statement as reviewed.** When the proof needs a different statement, that statement goes back through step 3 first.
6. **Audit the axioms.** Run `#print axioms` on the theorem. For Lean with its mathematics library the standard axioms are `propext`, `Classical.choice` and `Quot.sound`. `sorryAx` means a placeholder proof remains, so the theorem is unproved. Report any other axiom, such as one a tactic adds to trust compiled code, instead of recording the proof, because the ledger's rules accept only the standard set. A proof in a system for which [the ledger format](../../../templates/claims.md#rules) lists no standard axioms cannot carry a label on its own, and an empty `axioms` list must never stand in for a missing axiom report; such a proof reaches a label only through [the proof audit](proof-audit.md).
7. **Record.** Write the `formal` record in state `proved` with `system`, `versions` from step 1, `axioms` as printed, `alignment_reviewed: true`, `of: statement`, the source file in `evidence` and the alignment note through `alignment`, each with its `sha256`. When either file changes, [R28](../../../templates/claims.md#rules) stops the record counting; restore the file or check the proof and its alignment again, and never record a new hash without that check.
</procedure>

## Failure modes

<failure-modes>
- **A weakened statement.** `∀ x : ℝ, x / x ≤ 1` is provable, since x/x is 1 or the library's 0, but it says less than "x/x = 1 for every nonzero x". The back-translation in step 3 shows the gap.
- **A total function read as partial.** The formal statement quantifies over arguments where the library's value is a convention, so it proves something the informal claim never said. Step 3's table catches it; the worked example shows the case.
- **A stalled proof that hides a missing hypothesis.** `a / b * b = a` fails at a = 5, b = 0, where the left side is 0, and `a - b + b = a` in ℕ fails at a = 2, b = 3, where the left side is 3. A proof that stalls on such a case usually means the informal claim needs the hypothesis too; return the finding instead of adding it silently.
- **Vacuous hypotheses.** The proof succeeds because nothing satisfies the hypotheses. Step 4 catches it.
- **A buried placeholder.** A `sorry` in a lemma makes the main theorem appear proved. Step 6 lists `sorryAx`.
- **Version drift.** The proof fails or changes meaning after a library update. Step 1's pins make the check reproducible.
</failure-modes>

## Worked example

<example>
The sender's claim: for every nonzero real x, log(x²) = 2 log x. The formal statement `∀ x : ℝ, x ≠ 0 → Real.log (x ^ 2) = 2 * Real.log x` is proved at once by the library's `Real.log_pow`, which holds for every real x with no hypothesis, and `#print axioms` lists only the three standard axioms.

Recording that proof would certify a claim that fails as usually read. At x = −1 the left side is log 1 = 0, while log(−1) is undefined over the reals and, as the principal complex logarithm, equals iπ, so the right side is 2πi ≈ 6.283i. Step 3 catches it: the table reads `Real.log x` at negative x as log |x|, so the back-translation is "log(x²) = 2 log |x| for every nonzero real x", which differs from the claim at every negative x. That difference is the finding, and verification returns it to the sender without recording a proof.

The sender restates the claim for x > 0 as revision 2. The new formal statement `∀ x : ℝ, 0 < x → Real.log (x ^ 2) = 2 * Real.log x` back-translates to the claim; x = 2 satisfies its hypothesis, where both sides equal 1.3863; `Real.log_pow` proves it; and the axioms are the standard three. Verification writes its review to `formal/alignment.md`, a file of its own: <!-- doc-path-gate: ignore -->

```text
Alignment review by maths:verification of formal/LogSq.lean, theorem log_sq_of_pos, for C-0001 at revision 2, done apart from the proof.
Formal statement: for x : ℝ with 0 < x, Real.log (x ^ 2) = 2 * Real.log x.
Back-translation: for every real x > 0, log(x^2) = 2 log x. The hypothesis keeps x and x^2 positive, so Real.log takes its usual values, and no division, square root or natural-number subtraction occurs.
Difference from the ledger statement "For every real x > 0, log(x^2) = 2 log x.": none.
Hypotheses hold together: x = 2 satisfies 0 < x, and both sides equal 1.3863.
```

The ledger then validates:

```yaml
ledger: 1
claims:
  - id: C-0001
    revision: 2
    kind: theorem
    statement: "For every real x > 0, log(x^2) = 2 log x."
    domain: {x: "real, x > 0"}
    label: true
    verification:
      formal:
        state: proved
        at_revision: 2
        system: lean4
        versions: {lean: "leanprover/lean4:v4.15.0", mathlib: "v4.15.0"}
        axioms: [propext, Classical.choice, Quot.sound]
        alignment_reviewed: true
        alignment: alignment
        of: statement
        evidence: [lean]
    evidence:
      - {key: lean, path: "formal/LogSq.lean", sha256: "3a96cedfec46c2e09dffc25176d8ef7dabcf3e3d4fc1340f57971319a2fb5f62"}
      - {key: alignment, path: "formal/alignment.md", sha256: "0e89bd26a0e8545ec1eb2171ad1558b97cb06cac562aecc078e57082151c1be1"}
```

The versions are copied out of the pin files, so the record still says what was checked after the files change; here they name a real release pair, Lean v4.15.0 with the Mathlib tag v4.15.0, at which `Real.log_pow` has the form used above. The note's `sha256` is the digest of the bytes shown above; the source is not shown, so its `sha256` stands in for the digest of the file as checked. With other bytes in either file, the validator reports R28 and the label loses its support.
</example>

## Verify

<verify>
The claim carries a `formal` record in state `proved` with `alignment_reviewed: true`, axioms exactly as `#print axioms` printed them and no `sorryAx`, the source file in `evidence`, and the alignment note, which gives the back-translation, as a separate file cited through `alignment`, both with `sha256`. Rerunning the assistant at the pinned versions checks the proof again.
</verify>
