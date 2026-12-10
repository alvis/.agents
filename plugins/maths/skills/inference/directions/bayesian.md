# Bayesian computation and hierarchical models

<purpose>
This experimental tactic prevents MCMC output from being reported as a posterior when the chains have not explored it or the sampler has not used the data.
</purpose>

## When to use

<trigger>
A model is fitted by MCMC, including particle MCMC from [particle methods](particle.md), or any posterior summary is about to be reported, or a hierarchical model with group-level parameters is fitted.
</trigger>

## Procedure

<procedure>
1. Check the prior predictively before fitting: simulate data from the prior and confirm that its range covers the observed summaries and excludes values the problem rules out.
2. Run at least four chains from starts dispersed over the prior's range, or over the distinct optima that [failure triage](failure-triage.md) found. A chain stuck in one mode is exposed only by a chain started in another, and four chains give a usable between-chain variance.
3. Compute the rank-normalised split R̂, taking the larger of its bulk and folded versions, and the bulk and tail effective sample sizes. Require R̂ < 1.01: R̂² − 1 is roughly the excess of the pooled variance over the within-chain variance, about 2% at 1.01 but 21% at 1.1, which hides visibly different chain means. Require bulk and tail effective sample sizes of at least 400, about 100 per chain, so the Monte Carlo error of a posterior mean is at most a twentieth of the posterior standard deviation and the diagnostics themselves are stable.
4. With Hamiltonian Monte Carlo, require zero divergent transitions; any divergence means a region the sampler cannot enter. For weakly informed hierarchies (few groups, small groups or a small group-level scale τ), reparameterise non-centrally, θ_j = μ + τz_j with z_j ~ N(0, 1).
5. Report, for every parameter, the contraction 1 − Var_posterior/Var_prior beside its posterior summary. Contraction near 0 means the data said nothing about that parameter, a question for [information](information.md) and [identifiability](identifiability.md).
6. Calibrate the sampler by simulation-based calibration under [synthetic truth](../../../directions/synthetic-truth.md), with a test quantity that depends on the data, such as the log-likelihood log p(y | θ), not only the parameter itself.
7. Never report a variational approximation as a posterior: one fitted by minimising KL(q ‖ p) tends to be under-dispersed. Use it only to initialise chains.
8. When chains settle in different modes, report the modes separately with how they were found; pooling them reports a mean that may lie where the posterior has no mass.
</procedure>

## Failure modes

<failure-modes>
- Divergences ignored as warnings.
- A single chain, or several chains started together, which cannot reveal a mode none of them visited; R̂ is blind to it.
- Simulation-based calibration on the parameter alone, which a sampler that ignores the data passes.
- Posterior means of a multimodal posterior reported as estimates.
</failure-modes>

## Worked example

<example>
**Diagnostics that pass on a wrong answer.** The target is ½N(−6, 1) + ½N(6, 1). Random-walk Metropolis with step 1 runs four chains of 4000 iterations, discarding the first 1000 (NumPy `default_rng(SeedSequence([20261209, 8]))`).

1. Starts in one basin, at −7, −6.5, −5.5 and −5: R̂ = 1.0031, bulk effective sample size 1302, tail 1874. Every threshold of step 3 passes, and the pooled mean is −5.98, while the true mean is 0.
2. Starts dispersed over the range, at −10, −3, 3 and 10: chain means −6.05, −6.06, 6.01 and 5.94, R̂ = 1.736 and bulk effective sample size 6. The diagnostics now fail, and step 8 reports two modes at about ±6. The pooled mean −0.04 is close to 0 only because two chains landed in each mode; no chain crossed, so the chains say nothing about the modes' relative weight.

**Calibration that passes on a sampler that ignores the data.** Take θ ~ N(0, 1) and y_1, …, y_10 | θ ~ N(θ, 1), so the posterior is N(Σy/11, 1/11) with contraction 10/11 = 0.909. Run 1000 calibration replications with 99 posterior draws each and 10 rank bins (`SeedSequence([20261209, 88])`):

| Sampler | χ² p-value, rank of θ | χ² test, rank of the log-likelihood | Mean contraction |
| --- | --- | --- | --- |
| Exact posterior | 0.514 | p = 0.716 | 0.909 |
| Prior draws, ignoring y | 0.708 | χ² = 2364.7 on 9 degrees of freedom, p below floating-point range | 0.000 |

The prior-only sampler passes on θ, because its draws and the true θ are exchangeable. The data-dependent quantity puts 48.5% of its ranks in the top bin, and the contraction of 0 tells the same story without any test.
</example>

## Verify

<verify>
- The fitted claim's `statistical` record, with `method_family: monte-carlo`, holds the number of chains, iterations, warm-up and starting rule in `config`, its seeds, and R̂, bulk and tail effective sample sizes, divergences and contraction in `observed`.
- Simulation-based calibration is a separate `statistical` record that names its test quantities in `method`.
- A multimodal result is recorded as such in the claim's statement, never as a single pooled summary.
</verify>
