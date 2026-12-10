# Square-root diffusion by quasi-likelihood

A worked instance of [diffusion likelihoods](../directions/diffusion-likelihood.md) for the square-root diffusion dX = k(θ − X) dt + σ√X dW: the Euler likelihood against a quasi-likelihood built from the exact conditional mean and variance, with inverse-Hessian and sandwich standard errors, and the exact likelihood as the reference.

## Setup

The exact transition is a scaled noncentral χ²: X_{t+Δ}/c given X_t has 4kθ/σ² degrees of freedom and noncentrality X_t e^{−kΔ}/c, where c = σ²(1 − e^{−kΔ})/(4k). Paths are simulated from it, started from the stationary gamma law, so no discretisation error enters the data.

The quasi-likelihood is Gaussian with the exact conditional moments:

- mean θ + (X_t − θ)e^{−kΔ};
- variance X_t (σ²/k)(e^{−kΔ} − e^{−2kΔ}) + θ(σ²/(2k))(1 − e^{−kΔ})².

Every fit works in (log k, log θ, log σ), starts from k = 1 and moment-based values of θ and σ, and runs Nelder–Mead followed by BFGS; the exact fit starts from the quasi-likelihood estimate. Restarting replications 0 to 39 of the main setting from k = 0.3 and k = 3 moves no estimate by more than 2 × 10⁻⁷. With A the negative Hessian of the quasi-log-likelihood and B the sum of outer products of the per-step scores, both by central differences at step 10⁻⁴, the naive standard errors are the square roots of the diagonal of A⁻¹ and the sandwich ones of A⁻¹BA⁻¹. Intervals are ± 1.96 standard errors on the log scale.

## Main setting

k = 1, θ = 0.5, σ = 1, Δ = 1, n = 2000 steps, 4000 replications, replication i drawn by NumPy `default_rng` from child i of `SeedSequence([20261209, 4]).spawn(2)[0].spawn(4000)`. Here 2kθ = σ², the edge of the region where the process never reaches zero: the stationary law is exponential, with its mode at zero, and the transition is far from Gaussian. The Euler drift estimate tends to (1 − e^{−kΔ})/Δ = 0.632.

| Likelihood | Mean k̂ (SD) | Mean θ̂ (SD) | Mean σ̂ (SD) |
| --- | --- | --- | --- |
| Euler | 0.635 (0.216) | 0.500 (0.018) | 1.386 (0.381) |
| Exact-moment quasi-likelihood | 1.007 (0.096) | 0.501 (0.017) | 1.001 (0.037) |
| Exact | 1.005 (0.066) | 0.501 (0.016) | 1.001 (0.028) |

Coverage of nominal 95% intervals for (log k, log θ, log σ), Monte Carlo standard error about 0.0034:

| Standard errors | log k | log θ | log σ |
| --- | --- | --- | --- |
| Quasi-likelihood, inverse Hessian | 0.775 | 0.947 | 0.839 |
| Quasi-likelihood, sandwich | 0.948 | 0.949 | 0.948 |
| Exact likelihood, inverse Hessian | 0.949 | 0.949 | 0.949 |

## How much the sandwich matters

The ratio of sandwich to naive standard errors, computed at the true parameters on one path of 200 000 steps per setting (seed sequence `[20261209, 41]`), tracks the fourth moment of the standardised one-step residual, which is 3 for a Gaussian transition. The fourth moment is exact: the noncentral χ² cumulants give it given X_t, and it is averaged over the stationary gamma law:

| k | θ | σ | Δ | 2kθ/σ² | Ratio for log k | Ratio for log θ | Ratio for log σ | Fourth moment, exact |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | 1 | 1 | 0.25 | 4 | 1.111 | 1.001 | 1.081 | 3.71 |
| 1 | 0.5 | 1 | 1 | 1 | 1.599 | 1.000 | 1.403 | 7.57 |
| 0.5 | 1 | 1 | 1 | 1 | 1.387 | 0.997 | 1.254 | 6.36 |
| 1 | 0.5 | 1 | 0.1 | 1 | 1.163 | 0.998 | 1.117 | 4.34 |

In the gentle first setting, with n = 2000 and 2000 replications, replication i from child i of `SeedSequence([20261209, 4]).spawn(2)[1].spawn(2000)`, the naive intervals cover 0.911, 0.954 and 0.927 against 0.943, 0.955 and 0.946 for the sandwich (Monte Carlo standard error about 0.005): the correction is smaller than at the main setting but still needed for the rate and the volatility. The Euler bias is the larger problem there: mean k̂ 1.581 against the true 2, at its limit 1.574.

## What it shows

1. The Euler likelihood is wrong in both drift and volatility once kΔ is not small, and more data only tighten it around the wrong values.
2. Matching the exact first two conditional moments removes the bias, but the Gaussian quasi-likelihood's inverse Hessian assumes Gaussian fourth moments; near the boundary 2kθ = σ² that assumption fails, and the sandwich is needed to restore coverage. The ratio for θ stays at 1 in every setting, so only the rate and the volatility need the correction here.
3. The exact likelihood costs a noncentral χ² density per step and gives the smallest spread: the variance of k̂ is 0.48 of that of quasi-likelihood at the main setting and 0.82 of it at the gentle setting. Use quasi-likelihood with sandwich errors when the exact density is unavailable, and report the efficiency loss when it is.
