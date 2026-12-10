# Limits, special cases and anchors

<purpose>
This experimental tactic prevents a formula with parameters from being trusted while it is wrong in a regime nobody evaluated.
</purpose>

## When to use

<trigger>
A formula, density, expectation, rate or algorithm output depends on parameters and is about to be relied on or handed off. A single number with no free parameter is checked by [identity checking](identities.md) or by an error budget instead.
</trigger>

## Procedure

<procedure>
1. **List the cases.** For each parameter, write down its limits (towards 0, towards infinity, the edges of the domain), the special values where the answer is known independently (zero noise, zero drift, a symmetric configuration, one dimension, n = 1), the symmetries the answer must respect (reflection, scaling, exchange of variables), and its units.
2. **Check dimensions.** Give each parameter units. Every term must carry the units of the answer, and every argument of exp, log or a trigonometric function must be dimensionless.
3. **Anchor each case independently.** Take the formula's limit symbolically and compare it with an anchor obtained another way: a known closed form, or the simpler problem solved directly. A value obtained by substituting into the formula under test is not an anchor.
4. **Make every term visible.** For each term of the formula, name a case where that term changes the answer. An erroneous term that vanishes in every case you chose cannot be seen; add a case for it.
5. **Approach the limit along a path.** Evaluate at a sequence such as ε = 10⁻¹, 10⁻², 10⁻³ and check that the gap to the limit shrinks at the order the expansion predicts. A plateau, a jump or growth signals non-uniform convergence or a floating-point breakdown in the implementation.
6. **Take double limits in both orders.** If the orders disagree, the claim must state which order, or which joint regime, it means.
7. **Hand on a breakdown in evaluation.** When the formula is right but its evaluation breaks down near a limit, stable evaluation belongs to `maths:computation`. Unless you are already working there, hand it over with the parameter range and the discrepancy that matters, using your skill's hand-off in [the workflow](WORKFLOW.md#hand-offs).
</procedure>

## Failure modes

<failure-modes>
- **An error invisible to every chosen case.** A wrong formula that is the right answer to a neighbouring problem passes every check that does not distinguish the two problems; step 4 forces a case that does.
- **Limits that do not commute.** For an Ornstein–Uhlenbeck mean, E X_t = x₀ e^{−kt}: letting t → ∞ and then k → 0 gives 0, while letting k → 0 and then t → ∞ gives x₀. Step 6 exposes it.
- **An implementation singular at the limit.** The formula is right but cancels catastrophically near the limit, so a check at the limit itself passes on paper and fails in code; step 5 shows it.
- **An anchor derived from the formula under test.** It agrees by construction and checks nothing.
</failure-modes>

## Worked example

<example>
**A dropped factor of 2.** For dX = μ dt + σ dW started at x in (0, a), the claimed mean exit time is

T(x) = [a (1 − e^{−2μx/σ²}) / (1 − e^{−2μa/σ²}) − x] / μ.

A mutant drops the 2 from both exponents. Both versions face the same checks:

| Check | Correct | Mutant |
| --- | --- | --- |
| Boundaries: T(0) = T(a) = 0 | pass | pass |
| Units: μx/σ² is dimensionless and x/μ is a time | pass | pass |
| Symmetry: T(x; μ) = T(a − x; −μ) | pass | pass |
| Strong drift: μ T(x) → a − x as μ → ∞ | pass | pass |
| Driftless anchor: x(a − x)/σ², from solving σ²T″/2 = −1 with T(0) = T(a) = 0 directly | x(a − x)/σ² | x(a − x)/(2σ²) |

At a = 1, σ = 1 and x = 1/2, the anchor is 0.25 and the mutant gives 0.125. The mutant passes four checks because it is the exact exit time of a process with diffusion coefficient 2σ², so every check that does not pin the noise level passes it. Step 4 asks which case makes σ² matter, and the driftless anchor is that case.

**A path towards the limit.** The variance of the integral of an Ornstein–Uhlenbeck process started at 0 is

V(κ, t) = (σ²/κ²) [t − 2(1 − e^{−κt})/κ + (1 − e^{−2κt})/(2κ)] = σ²t³/3 − κσ²t⁴/4 + O(κ²),

and the leading term σ²t³/3 matches the anchor, the variance of the integral of Brownian motion. In double precision at t = 1 and σ = 1, the formula gives:

| κ | Computed | Exact | Relative error |
| --- | --- | --- | --- |
| 10⁻² | 0.330845 | 0.330845 | 4 × 10⁻¹⁰ |
| 10⁻⁵ | 0.323067 | 0.333331 | 0.031 |
| 10⁻⁶ | 26.7555 | 0.333333 | 79 |

The formula is right and its limit is right, but the implementation fails before the limit, through cancellation between terms of size t. Step 7 hands it to `maths:computation`, which owns a stable evaluation near κ = 0.
</example>

## Verify

<verify>
A `special_cases` record lists each case with its anchor in `cases`, in state `passed` or `failed`, and cites the script that evaluated the limits and the path. Every term of the formula is visible in at least one listed case.
</verify>
