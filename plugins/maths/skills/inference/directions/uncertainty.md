# Uncertainty under dependence

<purpose>
This experimental tactic prevents intervals, standard errors and tests that assume more independent information than the data hold, or a shape the estimator's sampling distribution does not have.
</purpose>

## When to use

<trigger>
Before any interval, standard error or test leaves this skill, and whenever the observations are serially correlated, clustered or few. Point estimates are never reported without one.
</trigger>

## Procedure

<procedure>
1. Name the independent unit, such as a subject, a path or a block of time, and count the units. That count, not the number of rows, sets the precision.
2. Choose the method by how the estimator behaves:
   - a correctly specified likelihood, a large sample and an interior estimate: Wald or profile-likelihood intervals, compared as in [information](information.md);
   - a quasi-likelihood or a possibly misspecified model: sandwich standard errors;
   - a mean-type statistic of dependent observations: a heteroskedasticity-and-autocorrelation-consistent (HAC) variance or a block bootstrap. For the Bartlett kernel and the block bootstrap, the bandwidth or block length should grow like n^{1/3}, the rate that minimises the mean-squared error of the long-run variance, but its constant grows with persistence; kernels that fall away quadratically rather than linearly from the origin, such as the Parzen or quadratic-spectral kernel, grow like n^{1/5} instead. Take it from a plug-in fitted to the data: from a fitted AR(1) coefficient ρ̂, the Bartlett-kernel lag is 1.1447(α̂n)^{1/3} with α̂ = 4ρ̂²/((1 − ρ̂)²(1 + ρ̂)²), and the circular block bootstrap's block length is (6ρ̂²/(1 − ρ̂²)²)^{1/3} n^{1/3};
   - a small sample or a skewed estimator, such as a rate near zero, a ratio or a logarithm: a parametric bootstrap from the fitted model. Compare the basic interval [2θ̂ − q₉₇.₅, 2θ̂ − q₂.₅] with the percentile interval [q₂.₅, q₉₇.₅] under synthetic truth; when the estimator is biased the percentile interval inherits the bias, as in the example.
3. Propagate uncertainty to a derived quantity g(θ) by the delta method only where g is near-linear across the interval, meaning |g″| SE²/2 is small beside |g′| SE; otherwise push simulated or bootstrap draws of θ through g.
4. Never resample single observations of a time series; an independent bootstrap destroys the dependence that sets the variance.
5. For a planned study, report a sensitivity curve of power or interval width against effect size. Never report observed power, which is a monotone function of the p-value and adds nothing to it.
6. Measure the chosen method's coverage at the real design under [synthetic truth](../../../directions/synthetic-truth.md) and report it beside the interval.
</procedure>

## Failure modes

<failure-modes>
- Serially correlated observations treated as independent.
- An independent bootstrap applied to a time series.
- The n^{1/3} rate taken as the bandwidth itself, which undercovers badly for persistent series, as in [the dependent-mean example](../examples/dependent-mean.md).
- Profile likelihood assumed to cure small-sample bias; it fixes curvature, not bias, as the example shows.
- Wald intervals that include impossible values, such as negative rates.
</failure-modes>

## Worked example

<example>
An Ornstein–Uhlenbeck process with unknown long-run mean, k = 0.5 and s = 1, is sampled monthly for 10 years (n = 120), 40 000 replications (NumPy `default_rng(SeedSequence([20261209, 9]))`). The estimator is k̂ = −ln(b)/Δ, with b the lag-one least-squares slope fitted with an intercept; in 0.08% of replications b ≥ 1, and those count as k̂ = 0 rather than being dropped.

1. **Shape.** k̂ has mean 0.971, median 0.855 and standard deviation 0.553; 39.1% of estimates exceed 1, twice the truth. The bias, +0.47 (Monte Carlo SE 0.003), is nearly the size of k.
2. **Wald** (delta method): 95% intervals cover 90.2% (Monte Carlo SE 0.15%); 8.9% lie entirely above the truth and 0.9% entirely below, and 47% have a negative lower end.
3. **Profile likelihood**, with the mean and s profiled out: coverage 88.3%, 1.9 points below Wald (Monte Carlo SE of the paired difference 0.09 points). It is no better, because the problem is bias, not curvature.
4. **Parametric bootstrap** from each of the first 1000 replications' own fits, with 999 resamples each (`SeedSequence([20261209, 999])`): the basic interval covers 95.2% and the percentile interval 57.3% (Monte Carlo SE 0.7% and 1.6%). On a single dataset with k̂ = 0.364 (`SeedSequence([20261209, 99])`, 2000 resamples), the bootstrap reproduces the skew, with mean 0.851 against median 0.744, and its bias estimate, 0.487, is close to the true bias of 0.471.

The basic interval reflects the bootstrap distribution about k̂ and so subtracts the bias; the percentile interval is centred near k̂ plus the bias, which counts the bias twice. [The dependent-mean example](../examples/dependent-mean.md) works the HAC and block-bootstrap branch of step 2.
</example>

## Verify

<verify>
- Every fitted claim's `statistical` record states in `uncertainty.sampling` the method, the independent unit and its count, and any bandwidth or block length with how it was chosen, and in `uncertainty.bias` the discretisation or truncation bound of the likelihood used, or `not bounded`.
- The coverage of that method at the real design is a `statistical` record with `method_family: monte-carlo`, its seeds, and the coverage with its Monte Carlo error in `observed`. It sits on the `estimator` claim for the interval method, which the reported fit lists in `depends_on`.
</verify>
