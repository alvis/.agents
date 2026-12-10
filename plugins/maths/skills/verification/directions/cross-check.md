# Blind cross-check

<purpose>
This experimental tactic prevents a result from being confirmed by a check that shares its errors.
</purpose>

## When to use

<trigger>
A derived formula or computed value will be relied on: another claim depends on it, it enters a report, or a decision rests on it. The check runs in a context that has seen neither the original reasoning nor the answer; the author's own re-check is a self-check and does not count.
</trigger>

## Procedure

<procedure>
1. **List the primary families.** From the ledger, collect the `method_family` of every current `analytic`, `numerical` and `statistical` record on the claim.
2. **Choose a check family that differs from all of them in kind**, meaning the check shares no step that could carry the suspected error. Typical pairings:

   | Primary family | Checks that differ in kind |
   | --- | --- |
   | `generator-equation` | `pathwise` from an explicit solution; `transform`; `monte-carlo` |
   | `pathwise` | `generator-equation`; `transform` |
   | `monte-carlo` | `deterministic-numerics` by quadrature or a PDE solver; `transform-inversion`; any analytic family |
   | `series-asymptotic` | `deterministic-numerics` along a sequence of parameter values approaching the limit, checking that the error shrinks at the claimed order, as step 5 of [limits and anchors](../../../directions/limits.md) does; `interval` |
   | `combinatorial` | `enumeration` of small cases; `algebraic` through generating functions |
   | `symbolic` | `algebraic` by hand; `interval` |

   New notation is not a new family: a Fokker–Planck derivation rewritten in operator notation is still `generator-equation`.
3. **Write the blind brief** for a fresh context: the statement, its domain and hypotheses, the family to use, and what to return, namely the result and the chain of intermediate quantities evaluated at one stated test point inside the domain. Leave out the original derivation, the answer, every intermediate value, and the `observed` fields of existing records. Pass files by path and keep the brief under the 4,096-character dispatch ceiling that `essential:directions/delegate.md` sets.
4. **Compare the results.** Decide whether two closed forms are equal with [identity checking](../../../directions/identities.md). Compare two numbers only when each side's own error, sampling and discretisation or truncation together, is below half the smallest discrepancy that would change the conclusion, which the payload states; that is the bound [the workflow](../../../directions/WORKFLOW.md#hand-offs) sets for numerical checks, so that neither result can sit equally close to both candidates. Then a difference below that discrepancy counts as agreement for the purpose at hand. When either side's error is larger, the comparison cannot decide: write no record, and report the check `inconclusive` with the precision it would need.
5. **Accept agreement only at a generic point.** Agreement in a limit or at a special value where a disputed term vanishes proves nothing; confirm it at an interior point where every term of the result matters, as [limits and anchors](../../../directions/limits.md) requires.
6. **On disagreement, find the first diverging step.** Evaluate both chains of intermediate quantities at the test point, step by step, and stop at the first step whose values differ. Settle that step alone, with a third, local check such as an exact computation of just that step. Never settle it by majority, by which result came last, or by which looks more plausible.
7. **Record and return.** Write the `independent` record in state `agrees` or `disagrees`, with its `check_family`. On disagreement, add a `disagreements` entry naming the step and relabel a labelled claim `undetermined`, as R24 in [the ledger format](../../../templates/claims.md#rules) requires; when step 6 could not settle the step, the claim's `open` line says what would. Return the first diverging step and its local verdict to the sender, which makes any repair.

Experimental element: when no family that differs in kind is available, a blind re-derivation in the same family may still catch slips, but it cannot be recorded as `independent`, and how much weight it deserves is unmeasured. Report it as a same-family re-derivation, never as independent.
</procedure>

## Failure modes

<failure-modes>
- **A shared representation.** Two simulations with the same time-stepping scheme agree on the scheme's error. Step 2 rejects any check that shares the suspect step.
- **New notation counted as a new method.** The rewritten derivation repeats every step. Step 2's family rule catches it, and the validator rejects a matching family.
- **Agreement only in a limit.** Two results that differ by a term vanishing as a parameter goes to 0 agree perfectly there. Step 5 moves the comparison to a generic point.
- **An anchored checker.** The brief leaked the answer or an intermediate value, so the check confirms instead of deriving. Read the brief before dispatch and keep it as evidence.
- **Adjudication by vote or recency.** The disagreement is "settled" without locating a step. Step 6 requires the step and its local check.
- **An imprecise check that agrees by luck.** A side whose own error exceeds half the deciding discrepancy can land within it either way. Step 4 reports such a comparison `inconclusive` instead of recording `agrees`.
- **A tolerance looser than the decision.** Two numbers "agree" within a tolerance wider than the discrepancy that would change the conclusion.
</failure-modes>

## Worked example

<example>
The claim: the stationary variance of dX = −κX dt + σ dW with κ = 2 and σ = 1 is 1/3. The author's record is an Euler–Maruyama simulation at step Δ = 0.25 with 20,000 paths, which gives 0.3293 with standard error 0.0033. A second, independently written Euler simulation gives 0.334. Both agree with 1/3 because both inherit the stationary variance of the Euler chain, σ²/(κ(2 − κΔ)) = 1/(2 × 1.5) = 1/3.

The blind check uses the `pathwise` family. From the explicit solution, X_{t+Δ} = e^{−κΔ} X_t + σ √((1 − e^{−2κΔ})/(2κ)) Z, whose stationary variance is σ²/(2κ) = 0.25 for every Δ. The results disagree by 33%.

Both chains are evaluated at the brief's test point, one step of Δ = 0.25 from variance 1, a generic value where every term of the transition counts:

| Step | Primary: Euler | Check: exact solution |
| --- | --- | --- |
| Coefficient on X_t | 1 − κΔ = 0.5 | e^{−κΔ} = 0.6065 |
| Noise variance per step | σ²Δ = 0.25 | σ²(1 − e^{−2κΔ})/(2κ) = 0.1580 |
| Variance after one step from 1 | 0.5 | 0.5259 |

The first diverging step is the one-step transition. The local check: by the explicit solution, X_{t+Δ} given X_t is exactly normal with mean e^{−κΔ} X_t and variance 0.1580, and the Euler step is its first-order approximation. The verdict returned to the sender: 1/3 is the stationary variance of the Euler chain at Δ = 0.25, not of the process; the error shrinks with the step, and at Δ = 0.01 the Euler chain gives 0.2525. Comparing the two transitions as Δ → 0, where 1 − κΔ and e^{−κΔ} agree to first order, would have matched them and hidden the divergence, the trap step 5 guards against.

[The full cross-check](../examples/cross-check.md) shows the brief that was dispatched and the ledger after the check.
</example>

## Verify

<verify>
The claim carries an `independent` record whose `check_family` differs from every current primary family, which the validator enforces, and whose evidence includes the brief, showing it carried no answer. On disagreement, the claim lists the step in `disagreements` and is labelled `undetermined`.
</verify>
