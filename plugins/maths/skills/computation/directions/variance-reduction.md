# Variance reduction by structure

<purpose>
This experimental tactic prevents spending paths on noise that the problem's structure could remove, and prevents a variance-reduction scheme from returning a biased or falsely precise estimate.
</purpose>

## When to use

<trigger>
Use it when the [error budget](error-budget.md) shows the Monte Carlo sampling term is the largest and more paths would cost too much. When discretisation bias dominates instead, variance reduction cannot help; go to [refinement](refinement.md).
</trigger>

## Procedure

<procedure>
1. Match the method to the structure of the integrand:
   - **Conditional Monte Carlo** when part of the randomness can be integrated out exactly, using a conditional law that `maths:derivation` supplies, such as a Gaussian given the variance path or a Brownian bridge between grid points.
   - **Control variates** when a correlated quantity has an exactly known mean.
   - **Antithetic variables** only when the integrand is monotone in the driving noise.
   - **Randomised quasi-Monte Carlo** when the integrand is smooth and its effective dimension is low.
   - **Importance sampling** for rare events.
   - **Multilevel Monte Carlo** for expectations of discretised SDEs, with coupled fine and coarse paths on each level.
2. Run a preliminary sample with both plain and reduced estimators to measure the variance ratio and the cost ratio. The gain is the variance ratio divided by the cost ratio, and only a gain above 1 justifies the scheme.
3. Check unbiasedness on that preliminary sample: the difference between the plain and reduced estimates must lie within three standard errors of the difference, computed from the per-path differences when both estimators use the same paths. Three, because an unbiased scheme then fails the check only 0.27% of the time, where a one-standard-error rule would reject it 32% of the time.
4. For importance sampling, check analytically that the weighted integrand has finite variance, that is, that ∫ f² p²/q is finite, with f the integrand, p the target density and q the proposal's. A sufficient condition is that q is at least a fixed multiple of |f| p in the tails, because the second moment is then bounded by a multiple of E|f|. Also monitor the largest weight and the effective sample size during the run.
5. For randomised quasi-Monte Carlo, use independent randomisations, for example scrambles, and take the error bar from the spread of their estimates. One unrandomised point set has no error estimate.
6. Fit a control-variate coefficient on a separate preliminary sample. Fitted on the same sample, it adds a bias of order 1/n that the reported error leaves out.
7. Report the variance ratio with its own interval, for example by resampling paths, because a ratio estimated from a heavy-tailed sample can be far off.
</procedure>

## Failure modes

<failure-modes>
- **Infinite-variance importance sampling.** The sample standard error looks reasonable, but the interval under-covers and most estimates fall on one side of the truth.
- **Unrandomised quasi-Monte Carlo,** which gives one number and no error bar.
- **A control-variate coefficient fitted on the same samples** with its effect left out of the error.
- **Antithetics on an even integrand,** which doubles the variance per pair.
- **Uncoupled multilevel corrections,** whose variance does not shrink with the level.
</failure-modes>

## Worked example

<example>
**Conditional Monte Carlo.** An at-the-money call, S₀ = K = 100, T = 1, zero rate, whose variance follows a square-root process with mean-reversion speed 2, long-run level 0.04, volatility 0.3 and v₀ = 0.04, independent of the price noise. Given the variance path, log S_T is Gaussian with variance I = ∫₀ᵀ v dt, so the call's conditional value is the Black–Scholes price at total variance I. With 10⁵ paths, plain Monte Carlo gives 7.8211 ± 0.1099 and the conditional estimator 7.7636 ± 0.0143, both at 99%. The variance ratio is 59.0, with bootstrap 95% interval [57.7, 60.4], and the difference of the two means, 0.057, is 1.4 standard errors of the per-path difference, inside the three-standard-error check, so no bias is detected.

**Antithetics.** For f(z) = z² the antithetic pair (f(Z) + f(−Z))/2 equals f(Z), with variance 2, while an independent pair has variance 1; measured over 5 × 10⁵ pairs, 2.012 against 1.002. For the monotone f(z) = eᶻ the antithetic pair has variance 1.512 against 2.350 for an independent pair.

**Rare event.** P(Z > 4) = 3.167 × 10⁻⁵. Plain sampling with 10⁵ draws sees 3 hits. Sampling from N(4, 1) with weight e^{−4y+8} gives 3.1773 × 10⁻⁵ ± 5.5 × 10⁻⁷ at 99%; the relative standard error per sample falls from 178 to 2.12.

**Infinite variance.** Estimate E[Z²] = 1 for standard normal Z by sampling from N(0, σ²). The weighted integrand has finite variance only when σ² > 1/2, because its second moment is ∫ x⁴ φ(x)²/q(x) dx, with φ the target density and q the proposal's, and that integrand grows like exp(x²(1/(2σ²) − 1)). Over 2000 replications of 10⁴ samples, nominal 99% intervals cover 1 in 99.3% of runs at σ = 1.2, 80.7% at σ = 0.6, and 36.9% at σ = 0.4, where 89% of the estimates fall below 1.

**Randomised quasi-Monte Carlo.** For the Black–Scholes call with S₀ = K = 100, σ = 0.2 and T = 1, worth 7.96557, 16 independently scrambled Sobol sets of 4096 points give 7.96524 with standard error 6.8 × 10⁻⁴; plain Monte Carlo with the same 16 × 4096 draws has standard error 5.1 × 10⁻², the payoff's standard deviation of 13.15 divided by √65,536. An unscrambled Sobol set gives one number and no error bar, and its first point, 0, maps to −∞ under the inverse normal distribution function.
</example>

## Verify

<verify>
The claim gains a `statistical` record, `method_family: monte-carlo`, whose `method` names the reduction, whose `config` lists paths, preliminary sample size and any fitted coefficient, whose `seeds` are recorded, and whose `observed` gives the estimate with its half-width, the variance ratio with its interval, and the unbiasedness check against plain sampling.
</verify>
