# Diffusion likelihoods

<purpose>
This experimental tactic prevents fitting a discretely observed diffusion with a discretised likelihood whose bias does not shrink as data accumulate, or with standard errors that assume a Gaussian transition it does not have.
</purpose>

## When to use

<trigger>
The parameters of a stochastic differential equation are estimated from values observed at discrete times without measurement error. When the values carry measurement noise or the diffusion is only partly observed, the model is a state-space model and [filtering](filtering.md) owns the likelihood.
</trigger>

## Procedure

<procedure>
1. Ask for the transition density first. When the model has one in closed form (Gaussian for Ornstein–Uhlenbeck, noncentral χ² for the square-root process, lognormal for geometric Brownian motion), use the exact likelihood. Request it from `maths:derivation` with the parameter range through the inference → derivation payload in [the workflow](../../../directions/WORKFLOW.md#hand-offs); the reply carries the domain where the density is valid.
2. Without a density, use exact conditional moments in a Gaussian quasi-likelihood: maximise Σ log φ(x_{i+1}; m(x_i, θ), v(x_i, θ)) with the exact conditional mean m and variance v. Report sandwich standard errors from A⁻¹BA⁻¹, where A is the negative Hessian and B the sum of outer products of the per-step scores. The inverse Hessian alone is valid only when the transition is Gaussian.
3. Without exact moments, use a controlled approximation, such as an expansion of the transition density or a simulated likelihood, and measure its error. Request simulated likelihoods from `maths:computation` through the inference → computation payload, stating the largest simulation noise allowed as a fraction of the sampling standard error.
4. Keep the Euler, or discretised Gaussian, likelihood as a [baseline](baselines.md) rung only. Its drift estimate for a mean-reverting model converges to (1 − e^{−kΔ})/Δ ≈ k(1 − kΔ/2), a relative bias of about kΔ/2 that no amount of data removes; it is acceptable only where that bias is below a tenth of the standard error, because a bias of 0.1 standard errors lowers a nominal 95% interval's coverage only to 94.9%.
5. Separate approximation bias from sampling error by recovery under [synthetic truth](../../../directions/synthetic-truth.md) at the real Δ, varying Δ and n separately: approximation bias moves with Δ and stays put as n grows, while sampling error shrinks with n and the span nΔ.
6. Respect the domain: optimise positive parameters on the log scale, keep the square-root process inside its state space, and check that every conditional variance stays positive at every step of the optimiser.
</procedure>

## Failure modes

<failure-modes>
- Euler regression at coarse spacing: consistent for the wrong value. Notice an estimate that sits on the Euler limit and does not move as n grows.
- Inverse-Hessian standard errors under quasi-likelihood: intervals undercover when the transition has heavier tails than a Gaussian.
- An expansion used outside its validity region, typically at large Δ.
- A conditional variance that turns negative or zero during the search, which makes the objective undefined; the optimiser then stops early or returns a boundary value.
</failure-modes>

## Worked example

<example>
**Euler at coarse spacing.** For an Ornstein–Uhlenbeck process with k = 2 sampled at Δ = 0.25, kΔ = 0.5, and Euler regression converges to (1 − e^{−0.5})/0.25 = 1.5739. Varying Δ and n separately, 100 replications per cell (NumPy `default_rng(SeedSequence([20261209, 3]))`):

| Δ | n | Euler mean (Monte Carlo SE) | Euler limit | Exact mean |
| --- | --- | --- | --- | --- |
| 0.25 | 1000 | 1.5853 (0.0100) | 1.5739 | 2.0223 |
| 0.25 | 16000 | 1.5706 (0.0027) | 1.5739 | 1.9948 |
| 0.05 | 1000 | 1.9180 (0.0303) | 1.9033 | 2.0191 |
| 0.05 | 16000 | 1.9110 (0.0074) | 1.9033 | 2.0087 |
| 0.01 | 1000 | 2.1462 (0.0653) | 1.9801 | 2.1717 |
| 0.01 | 16000 | 1.9798 (0.0169) | 1.9801 | 1.9998 |

The Euler bias at Δ = 0.25 does not move between n = 1000 and 16000, which marks it as approximation bias. At Δ = 0.01 and n = 1000 the span is only 10 time units, and both estimators sit high from small-sample error, which does shrink with n.

**Square-root process.** For dX = k(θ − X) dt + σ√X dW with k = 1, θ = 0.5, σ = 1 and Δ = 1, n = 2000 and 4000 replications, the Euler likelihood gives mean k̂ = 0.635 and mean σ̂ = 1.386. The exact-moment quasi-likelihood gives 1.007 and 1.001, but its inverse-Hessian intervals cover log k 77.5% and log σ 83.9% of the time at nominal 95%; sandwich intervals cover 94.8% and 94.8%. The exact likelihood is the most efficient, with a standard deviation of k̂ of 0.066 against 0.096 for quasi-likelihood. [The square-root example](../examples/cir-quasi-likelihood.md) gives the setup, the full table and a gentler setting where the sandwich matters less.
</example>

## Verify

<verify>
- The fitted claim lists, in `depends_on`, the pinned claim that supplies the density or moments, so a change to the derivation marks the fit stale.
- Recovery at the real Δ is a `statistical` record with `method_family: monte-carlo`, `config` holding Δ, n, replications and the starting rule, seeds, and bias and interval coverage with their Monte Carlo errors in `observed`.
- When an approximation is used, a second recovery record at a different Δ, or a different n, shows which part of the error is approximation bias.
- `uncertainty.sampling` names the covariance used, for example "sandwich A⁻¹BA⁻¹ from per-step scores", and `uncertainty.bias` gives the approximation bias that step 5 measured, `0` for an exact likelihood, or `not bounded` when it was not measured.
</verify>
