# Stable reformulation and conditioning

<purpose>
This experimental tactic prevents trusting digits that cancellation, overflow, an unstable recurrence or an ill-conditioned problem has already destroyed.
</purpose>

## When to use

<trigger>
Use it when a computation subtracts nearly equal quantities, overflows or underflows, solves a linear system or least-squares problem, runs a recurrence, or produces a value outside its valid range, such as a negative variance or a probability above one; and whenever a result changes when the working precision changes. A computation in exact arithmetic does not need it.
</trigger>

## Procedure

<procedure>
1. Escalate the precision as an oracle. Rerun the same inputs at 30 to 50 significant digits in an arbitrary-precision library, about two to three times the 16 digits of double precision, so every digit double precision could have lost is still resolved. Pass constants as exact strings or rationals so the inputs are not rounded to double first. A result that moves by more than its tolerance was wrong at the lower precision.
2. Reformulate each cancellation found: expm1 and log1p near zero, log-sum-exp for sums of exponentials, 1 − cos x = 2 sin²(x/2), the root of the quadratic formula that adds rather than subtracts, and Welford's update for variances.
3. Separate the problem from the algorithm. Estimate the condition number κ of the problem and the backward error of the computed answer, its residual relative to the data. The forward error can reach κ times the backward error, so a small residual certifies the algorithm, never the answer.
4. When κ times the unit roundoff is not well below the error budget, change the formulation, by scaling, an orthogonal basis instead of monomials, or a better-posed equivalent problem, or raise the working precision. Tuning the solver cannot fix a problem that is itself ill conditioned.
5. Run a recurrence in the direction in which the wanted solution dominates: backwards for a solution that decays as the index grows, starting from a crude value far enough out that its error is damped away.
6. Treat an out-of-range value as a symptom, never as noise. Find the cancellation or bug that produced it.

<IMPORTANT>
Never clip, floor, smooth or renormalise a value to force it into range. A negative variance clipped to zero, or a density renormalised to mass one, hides the defect that the value exposed.
</IMPORTANT>
</procedure>

## Failure modes

<failure-modes>
- **Trusting a small residual.** A backward-stable solver returns a tiny residual for an ill-conditioned problem whose answer has no correct digits.
- **Escalation that does not escalate.** A constant written as a double literal, such as 0.1, keeps its rounding error at any precision; pass it as a string or rational.
- **Forward recurrence for a decaying solution.** The rounding error rides the growing solution and swamps the wanted one.
- **A fix applied in one place only.** The same cancellation often appears in the derivative, the variance or a second code path; search for every occurrence.
</failure-modes>

## Worked example

<example>
**Cancellation.** At x = 10⁻⁸, 1 − cos x evaluates to 0 in double precision, because cos x rounds to 1. The reformulation 2 sin²(x/2) gives 5.0 × 10⁻¹⁷, which agrees with a 50-digit evaluation to a relative 7 × 10⁻¹⁷.

**Ill-conditioning.** For the order-12 Hilbert matrix H, solve Hx = b with b = H·(1, …, 1). In double precision the normwise backward error is 3.5 × 10⁻¹⁷, below the unit roundoff 1.1 × 10⁻¹⁶, so the solver did its job; yet the largest component error is 0.52 and the relative error in norm is 0.24. The condition number, 1.71 × 10¹⁶ at 60 digits, predicted this: κ times the unit roundoff is about 2, so no digit was safe. At 40 digits the same solve has error 6.5 × 10⁻²⁷.

**Recurrence direction.** The integrals Iₙ = ∫₀¹ xⁿ e^{x−1} dx satisfy Iₙ = 1 − n Iₙ₋₁ and lie in (0, 1/(n + 1)). Running forwards from I₀ = 1 − 1/e gives I₂₀ = −30.19, impossible, because the initial rounding is multiplied by 20!. Running backwards, Iₙ₋₁ = (1 − Iₙ)/n, from the crude guess I₄₀ = 0 gives I₂₀ = 0.0455448840758181, with relative error 3 × 10⁻¹⁷, because the guess's error is divided by 40 · 39 ⋯ 21.
</example>

## Verify

<verify>
The claim gains a `numerical` record, `method_family: deterministic-numerics`, with `certified: false`, whose `config` names both working precisions, whose `tolerance` is agreement between them within the error budget, and whose `observed` quotes both results and the estimated condition number. The evidence file holds the script that runs both precisions. Exact or validated-enclosure arithmetic belongs to [certified numerics](certified.md).
</verify>
