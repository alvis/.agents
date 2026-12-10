# Branch-continuous transforms and inversion

<purpose>
This experimental tactic prevents a number obtained from a transform from being silently wrong because a complex logarithm or power jumped branch, the truncation cut off mass, or a damping parameter left the strip where the transform exists.
</purpose>

## When to use

<trigger>
Use it when a result comes from a characteristic function, a moment-generating or Laplace transform, or a Fourier, cosine-series or Gil-Pelaez inversion. Apply it with extra care when the transform's formula contains a complex logarithm or a non-integer power, when the horizon is long, or when a volatility-of-volatility-like parameter is large, since those are where branch jumps appear. This shelf is the one home of branch continuity; other tactics refer to it.
</trigger>

## Procedure

<procedure>
1. Keep every complex logarithm and non-integer power continuous along the integration path in the transform variable u. Use one of three routes: track the argument by unwrapping it along a fine increasing grid of u; use an algebraically rearranged closed form whose principal branch stays continuous, typically one written with e^{−dT} and the root d chosen with non-negative real part; or integrate the Riccati ODE for the exponent's coefficients directly, which involves no branch at all.
2. Compare the closed form used against the Riccati ODE at a few values of u spread over the whole integration range, including large u, because a jump can begin well away from 0.
3. Run the transform's property checks from the [shared consistency tactic](../../../directions/consistency.md): φ(0) = 1, |φ(u)| ≤ 1, φ(−u) equal to the conjugate of φ(u), and φ′(0) equal to i times the mean.
4. Set truncations from the error budget. In the state variable, take the range c₁ ± L√c₂ from the first two cumulants and show the probability mass outside it is below its budget share. In u, choose the upper limit U so that a bound on the whole omitted tail is below its share, such as (1/π)∫_U^∞ |φ(u)|/u du for a distribution function by the Gil-Pelaez formula; a small value of |φ(U)| bounds nothing beyond U. Take the bound from an envelope of |φ| that `maths:derivation` supplies, or from a decay rate fitted to |φ| over the computed range, which is evidence rather than a certificate. Then show the result is stable when U doubles.
5. When a damping factor e^{αx} makes a payoff integrable, keep α inside the strip where E[e^{αX}] is finite, which moment explosion can make narrow at long horizons, and show the result does not move as α sweeps across the strip.
6. Anchor the inversion on a case with a closed form, such as a Gaussian or a degenerate parameter limit, and require agreement within the budget at the rate the limit predicts.
7. Confirm with a second route of different construction: another inversion method, or Monte Carlo with its interval.
8. Check the output: a recovered density is non-negative, and a distribution function is monotone and within [0, 1].
</procedure>

## Failure modes

<failure-modes>
- **A branch jump.** The result is discontinuous in u, the horizon or a parameter, with no error raised; the integral then converges to a wrong value.
- **Spot checks only near u = 0,** where no jump has happened yet.
- **Damping outside the strip,** which returns a finite, wrong number.
- **A truncation range too narrow.** The error stalls at the mass left out, whatever the number of series terms.
</failure-modes>

## Worked example

<example>
**Branch jump.** In a square-root stochastic-variance model with T = 10, mean-reversion speed 0.5, long-run variance 0.04, volatility of variance 1, correlation −0.9 and initial variance 0.04, the textbook closed form of the characteristic function, evaluated on the principal branch, first jumps near u = 0.20. Gil-Pelaez inversion with it gives P(X_T < 0) = 0.0786. The rearranged form, the unwrapped argument and the Riccati ODE agree with each other to 7.4 × 10⁻¹⁵ and give 0.344911, stable to 10⁻⁷ across five quadrature settings. Monte Carlo with exact variance transitions gives 0.3452 ± 0.0027 at 99% with 2 × 10⁵ paths. The principal-branch answer is wrong by a factor of more than four, and nothing in its own computation said so. The [full worked case](../examples/branch-continuity.md) gives the formulas, the anchor and the ledger entry.

**Truncation.** Recovering the standard normal density by a cosine series on [−10, 10], the largest error on the interval is 7.2 × 10⁻³, 4.0 × 10⁻⁷ and 2.5 × 10⁻¹⁶ with 16, 32 and 64 terms. On [−2, 2] it stays at 5.4 × 10⁻² for every series length from 16 to 256 terms, because 4.6% of the mass lies outside the range, a gap no number of terms can close.
</example>

## Verify

<verify>
The claim gains a `numerical` record, `method_family: transform-inversion`, whose `method` names the branch route, whose `config` lists U, the quadrature, the state range, the number of terms and any damping, whose `tolerance` covers stability under the sweep and agreement with the Riccati ODE and the anchor, and whose `observed` quotes them. A Monte Carlo confirmation adds a `statistical` record from a different family. The [full worked case](../examples/branch-continuity.md) shows the entry passing the validator.
</verify>
