# Moment, transform and simulation estimators

<purpose>
This experimental tactic prevents moment-type and simulation-based estimators from using moments that do not exist, transform values buried in sampling noise, or simulation noise left out of the standard errors.
</purpose>

## When to use

<trigger>
The likelihood is intractable or unavailable, but the model supplies moments, a characteristic function or a simulator: generalised or simulated method of moments, characteristic-function matching, or approximate Bayesian computation. When an exact or controlled likelihood exists, [diffusion likelihoods](diffusion-likelihood.md) or [filtering](filtering.md) comes first.
</trigger>

## Procedure

<procedure>
1. Establish existence before estimation. For every moment E|X|^p used, confirm from the model, not the data, that it is finite over the whole parameter range; a sample moment always exists and cannot reveal that its population counterpart does not. For every transform argument, confirm that it lies where the transform is finite and analytic. The derivation → inference payload in [the workflow](../../../directions/WORKFLOW.md#hand-offs) carries both facts; request them from `maths:derivation` when missing.
2. For the generalised method of moments, choose moment functions g(x; θ) with E g = 0 at the true θ, and use the two-step efficient weight Ŝ⁻¹, where Ŝ estimates the long-run covariance of g; estimate it robustly to serial dependence, as in [uncertainty](uncertainty.md), when observations are dependent. With q moments for p parameters and q > p, report J = n ḡᵀŜ⁻¹ḡ against χ²_{q−p} as a misspecification check.
3. For characteristic-function matching on Markov data, match the conditional characteristic function E[e^{iuX_{t+Δ}} | X_t], because the marginal one discards the dynamics; [identifiability](identifiability.md) shows a marginal that identifies only s²/(2k). Use only frequencies where |φ̂(u)| > 3/√n: the empirical characteristic function's root-mean-square error is at most 1/√n, so a value three such errors above zero is known to within about a third of itself.
4. For the simulated method of moments, simulate S paths per observed path with common random numbers held fixed across θ, so the objective is smooth in θ. Multiply the asymptotic variance by 1 + 1/S, because the simulated moment carries its own sampling noise; S ≥ 10 keeps that inflation at or below 10%. Request the simulator from `maths:computation` with that noise budget through the inference → computation payload.
5. With only a simulator, use approximate Bayesian computation. First check that the observed summaries lie inside the range of summaries simulated from the prior; otherwise the model cannot produce the data and the output is an artefact of the prior's edge. Check that the summaries separate the parameters by the Jacobian-rank test of [identifiability](identifiability.md) applied to the summary map. Then audit interval coverage on held-out simulations from known parameters under [synthetic truth](../../../directions/synthetic-truth.md).
6. Refit with a second valid moment set or frequency grid. Estimates that differ by more than twice their combined standard error flag weak moments or misspecification.
</procedure>

## Failure modes

<failure-modes>
- Weak moments: E g barely changes with θ, so the estimate swings across moment sets and starts. Notice a near-singular Jacobian of ḡ with respect to θ.
- Simulation noise ignored in the standard errors, which understates them by up to a factor √(1 + 1/S).
- Fresh random numbers at each θ, which make the objective jump and stall the optimiser.
- Summaries too poor to separate the parameters; the approximate posterior then barely contracts from the prior, which [Bayesian computation](bayesian.md) measures.
- Frequencies in the noise floor, where the empirical characteristic function can even turn negative and its logarithm is undefined.
</failure-modes>

## Worked example

<example>
Draw n = 4000 values from the symmetric stable law with index α = 1.5 and scale 1, whose characteristic function is φ(u) = exp(−|u|^α) (Chambers–Mallows–Stuck sampler, NumPy `default_rng(SeedSequence([20261209, 5]))`). E|X|^p is finite only for p < 1.5, so the variance is infinite.

1. **Existence.** The sample variance is 12.62. Fresh samples of 10³, 10⁴, 10⁵ and 10⁶ values give 16.17, 28.91, 37.42 and 121.57: it never settles, and any estimator built on it returns an arbitrary number. Step 1 rules the variance out from the model before any data are touched.
2. **Usable frequencies.** Since log(−log φ(u)) = α log u, regress log(−log φ̂(u)) on log u. On ten equally spaced u in [0.1, 1], where |φ| runs from 0.37 to 0.97, α̂ = 1.462; over 500 replications the mean is 1.502 with standard deviation 0.031.
3. **Noise floor.** Here 1/√n = 0.0158, and |φ(u)| falls below 3/√n for u > 2.10, below 1/√n for u > 2.58 and below 10⁻³ for u > 3.63. On ten points in [2, 6] one empirical value is negative, so only nine can be used, and they give α̂ = 0.329. On [3, 6], over 500 replications, α̂ has mean 0.251, standard deviation 1.08 and range −12.3 to 4.8.
4. **The rule of step 3.** From 60 points on [0.1, 6], keeping only u with |φ̂(u)| > 3/√n keeps u ≤ 2.00 and gives α̂ = 1.465.

The replications use seed sequence `[20261209, 55]`, and the four fresh samples of step 1 use `[20261209, 530]`, `[20261209, 509]`, `[20261209, 590]` and `[20261209, 527]`.
</example>

## Verify

<verify>
- The estimator claim lists, in `depends_on`, the pinned claims that establish each moment's existence and each transform's domain.
- Recovery and interval coverage are `statistical` records with `method_family: monte-carlo`, the moment set or frequency grid and S in `config`, and the 1 + 1/S inflation stated in `uncertainty.sampling`.
- The stability check of step 6 and, when q > p, the J statistic with its degrees of freedom appear in the fitted claim's `observed`.
- For approximate Bayesian computation, the prior-predictive range check and the coverage audit are separate `statistical` records.
</verify>
