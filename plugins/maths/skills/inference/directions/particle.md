# Particle likelihoods and particle MCMC

<purpose>
This experimental tactic prevents decisions based on particle log-likelihood estimates whose noise and downward bias exceed the differences being judged, and particle MCMC chains that stick.
</purpose>

## When to use

<trigger>
A nonlinear or non-Gaussian state-space model needs a likelihood, for estimation or model comparison, and [filtering](filtering.md) has ruled out exact marginalisation and Gaussian approximate filters.
</trigger>

## Procedure

<procedure>
1. Build a bootstrap particle filter, which proposes from the state transition, or a guided filter whose proposal sampler comes from `maths:computation` through the computation → inference payload in [the workflow](../../../directions/WORKFLOW.md#hand-offs), with its scheme, order, seed policy and cost per path. Accumulate the log-likelihood as the log of the mean weight at each step, computed by log-sum-exp, and resample systematically.
2. Validate it on a linear Gaussian version of the model against the Kalman filter. Because the particle likelihood estimate L̂ is unbiased and its logarithm is roughly normal once its variance is moderate, log L̂ sits below the exact value by about half its variance σ²; check both the bias and that relation.
3. Tune the particle count N at a parameter near the posterior mode. Run at least 100 repeated evaluations, enough to estimate the variance to about 15%, and choose N so the variance of log L̂ is about 1: with more noise the chain sticks after a lucky high estimate, and with less the extra particles cost time without improving mixing. The variance scales roughly as T/N for T observations, so one pilot run at N₀ with variance σ₀² suggests N ≈ N₀σ₀².
4. Wrap the filter in particle marginal Metropolis–Hastings: propose θ′, run a fresh filter at θ′, accept with the ratio of estimated likelihoods times the prior and proposal ratio, and keep the current estimate until a proposal is accepted. Re-estimating the current state's likelihood breaks the exactness of the chain.
5. Never optimise, or compare models, on single log-likelihood estimates at small N: the bias −σ²/2 and standard deviation σ can exceed the differences being judged. Compare means of repeated evaluations with their standard errors, or raise N until the comparison is stable.
6. Diagnose the chain by its acceptance rate and its longest run of rejections, then apply [Bayesian computation](bayesian.md) for convergence checks.
</procedure>

## Failure modes

<failure-modes>
- Too few particles: the chain sticks for hundreds of iterations, and its spread understates the posterior.
- Resampling noise mistaken for posterior width, or the reverse.
- Re-estimating the current likelihood at every iteration, which samples a different, wrong target.
- Weight degeneracy after an informative observation: the effective sample size of the weights collapses to a handful. Track it at every step.
</failure-modes>

## Worked example

<example>
Take x_t = 0.9x_{t−1} + v_t and y_t = x_t + w_t with standard normal v and w, T = 200 (NumPy `default_rng(SeedSequence([20261209, 7]))`). The Kalman log-likelihood at the true value 0.9 is −388.3896. Repeating the bootstrap filter 400 times at each N:

| N | Mean error of log L̂ (SE) | Variance of log L̂ | −Variance/2 |
| --- | --- | --- | --- |
| 20 | −13.17 (0.33) | 44.0 | −22.0 |
| 100 | −2.37 (0.11) | 5.11 | −2.56 |
| 250 | −0.99 (0.07) | 1.81 | −0.91 |
| 450 | −0.47 (0.05) | 1.00 | −0.50 |
| 1000 | −0.24 (0.03) | 0.405 | −0.20 |

The −σ²/2 relation holds from N = 100 on and fails at N = 20, where log L̂ is far from normal. N times the variance stays between 400 and 520 from N = 100 on, so step 3 picks N = 450, which gives variance 1.00. The N = 450 rows here and below use seed sequence `[20261209, 71]`.

Particle MCMC on the autoregressive coefficient, with a flat prior on (−1, 1), random-walk step 0.03, 3000 iterations and the first 500 discarded:

| Likelihood | Acceptance | Longest run of rejections | Posterior mean | Posterior SD |
| --- | --- | --- | --- | --- |
| Exact (Kalman) | 0.697 | 7 | 0.9202 | 0.0284 |
| N = 20 | 0.002 | 1649 | 0.9300 | 0.0133 |
| N = 250 | 0.316 | 47 | 0.9190 | 0.0274 |
| N = 450 | 0.405 | 43 | 0.9217 | 0.0286 |

At N = 20 the chain sat on one value for 1649 iterations and reports less than half the posterior standard deviation; at N = 450 it matches the exact chain.
</example>

## Verify

<verify>
- The tuning run is a `statistical` record with `method_family: monte-carlo`, `config` holding N, T, the parameter value and the number of evaluations, its seeds, and the mean error and variance of log L̂ in `observed`.
- The linear Gaussian validation of step 2 is a separate `statistical` record on the filter's own claim.
- The chain's acceptance rate, longest rejection run and the convergence diagnostics of [Bayesian computation](bayesian.md) appear in the fitted claim's `observed`.
</verify>
