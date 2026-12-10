# Marginalise exactly and choose the filter

<purpose>
This experimental tactic prevents latent-state models from being fitted with a transition discretised by hand, or with a Gaussian filter that cannot represent the posterior and so ignores the data.
</purpose>

## When to use

<trigger>
The model has states that are never observed directly: a diffusion observed with noise, stochastic volatility, a hidden regime, or any observation that is a function of a latent state plus noise. When the filter must be nonlinear and Gaussian approximations fail the admissibility check below, [particle methods](particle.md) take over.
</trigger>

## Procedure

<procedure>
1. Write the state-space model in four separate parts: the latent dynamics, the observation equation, the noises with their laws and independence, and the timing of each observation, including gaps. The [observation audit](observations.md) supplies the last three for recorded data.
2. Marginalise analytically everything you can: integrate linear Gaussian sub-blocks with a Kalman filter, sum discrete states with the forward recursion, and integrate conjugate parameters. Every exact integration removes a source of Monte Carlo noise.
3. Discretise a linear stochastic differential equation dx = Ax dt + L dW exactly at each observation spacing Δ. With M = expm([[−A, LLᵀ], [0, Aᵀ]] Δ), the transition matrix is F = M₂₂ᵀ and the transition covariance is Q = F M₁₂ (Van Loan's method). Never use F ≈ I + AΔ and Q ≈ LLᵀΔ at the data spacing.
4. For a linear Gaussian model, compute the exact likelihood with the Kalman filter's prediction-error decomposition, and estimate parameters by numerical maximisation or by EM, whose E-step is the Rauch–Tung–Striebel smoother.
5. Before using an extended or unscented Kalman filter on a nonlinear model, check that it is admissible: the posterior must be close to a single Gaussian, the linearised observation must not have a vanishing gradient at the predicted mean, and the filtered state must stay inside its domain, such as a positive variance. If any check fails, use [particle methods](particle.md).
6. Check the standardised innovations z_t = e_t/√S_t, which under a correct filter are independent standard normal. Test the mean: reject when |z̄|√n > 2, about the two-sided 5% point of the standard normal. Test the variance: reject when Σ(z_t − z̄)² falls outside the central 95% interval of χ² on n − 1 degrees of freedom. Test autocorrelation as for forecasts in [predictive evaluation](predictive.md). Count the share beyond ±2, about 5% under a correct filter, only as a further check: a filter that ignores the data can make the innovations too small as well as too large, and then the count passes it.
</procedure>

## Failure modes

<failure-modes>
- An Euler-discretised transition covariance, which is wrong by a factor that does not shrink with more data.
- A filtered state that leaves its domain, such as a negative variance in a stochastic-volatility filter.
- A Gaussian filter whose gain is zero because the linearisation's gradient vanishes, so it never updates; the innovations show it at once.
- Smoothed states, which use future observations, fed into forecasts; [predictive evaluation](predictive.md) uses filtered states only.
</failure-modes>

## Worked example

<example>
**A Gaussian filter that ignores the data.** A static state x has prior N(0, 1) and is observed as y_t = x² + ε_t, ε_t ~ N(0, 0.1), with true x = 1.5, for 20 observations (NumPy `default_rng(SeedSequence([20261209, 6]))`; the observations average 2.269).

1. Extended Kalman filter: the gradient of x² at the prior mean 0 is 0, so the gain is 0. After 20 observations the filter still reports mean 0 and variance 1, the prior.
2. Unscented filter: its sigma points are symmetric about 0, so the cross-covariance between x and x² is 0, the gain is again 0, and it also reports mean 0 and variance 1. Unlike the extended filter, it predicts y with the prior mean of x², 1, and variance 2.1, the same under the standard weights (α = 1, β = 0, κ = 2) and the scaled ones (α = 10⁻³, β = 2, κ = 0).
3. Exact posterior on a grid: only x² is observed, so the sign of x is not identified, a discrete symmetry of the kind [identifiability](identifiability.md) checks. The posterior puts probability 0.5 on each sign, with x = 1.505 ± 0.024 given the sign, and has variance 2.266. Its mean 0 coincides with the filters' by symmetry; everything else differs.
4. Step 6 catches both, differently. The extended filter predicts y ~ N(0, 0.1), so its standardised innovations average 7.18, all 20 beyond ±2, and the mean test gives |z̄|√20 = 32.1, although Σ(z_t − z̄)² = 11.1 lies inside the χ²₁₉ interval [8.91, 32.85]. The unscented filter's innovations average 0.876 with variance 0.028 and none lies beyond ±2, so the count passes it; the mean test gives 3.92 > 2, and Σ(z_t − z̄)² = 0.53 lies far below that interval, so both tests reject it.

**Exact discretisation.** For dx = −2x dt + dW at Δ = 0.25, Van Loan's method gives F = 0.6065306597 and Q = 0.1580301397, matching e^{−kΔ} and s²(1 − e^{−2kΔ})/(2k) to every digit shown. Euler gives F = 0.5 and Q = 0.25, a covariance 58% too large. For the pair of x and its time integral, the Van Loan covariance agrees with the closed form (variance of x 0.15803, covariance 0.019352, variance of the integral 0.0036402) to within 7 × 10⁻¹⁸.
</example>

## Verify

<verify>
- The state-space model is written as `definition` and `assumption` claims, one per part of step 1; every fitted claim lists the definitions in `depends_on` and the assumptions in `assumes`.
- Any filter other than the exact Kalman filter is checked on a linear Gaussian test case, where its filtered and smoothed means must agree with the Kalman filter and the Rauch–Tung–Striebel smoother to rounding error; the agreement is a `numerical` record with `method_family: deterministic-numerics` and `certified: false`.
- Parameter recovery is a `statistical` record with `method_family: monte-carlo` under [synthetic truth](../../../directions/synthetic-truth.md); the innovation diagnostics of step 6 on the real data are a `statistical` record with `method_family: empirical`.
</verify>
