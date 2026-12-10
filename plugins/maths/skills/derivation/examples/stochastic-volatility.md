# Conditional Gaussian reduction of a stochastic-volatility price

A complete run of the [conditional Gaussian](../directions/conditional-gaussian.md) shelf on a call price, with the numbers a reader can reproduce.

## The model

Under the pricing measure, with zero interest:

- dS_t = S_t√v_t dW_t;
- dv_t = κ(θ − v_t)dt + ξ√v_t dB_t;
- d⟨W, B⟩_t = ρ dt.

Parameters: ρ = −0.7, κ = 1.5, v₀ = θ = 0.04, ξ = 0.5, T = 1, S₀ = K = 1. The target is C = E(S_T − K)⁺.

## Before the reduction

- **Well-posedness.** The drift κ(θ − v) is Lipschitz and the diffusion coefficient ξ√v is Hölder continuous of order ½, so v has a unique non-negative strong solution. Here 2κθ = 0.12 < ξ² = 0.25, so v reaches 0, as [well-posedness](../directions/well-posedness.md) shows. The reduction needs only I = ∫₀ᵀv dt ≥ 0, so touching 0 does no harm, but a simulation scheme that takes √v of a negative number would.
- **No feedback.** The equation for v does not involve S, so conditioning on the path of v leaves S driven by a linear equation in log S.

## The reduction

1. **Split the noise.** W = ρB + √(1 − ρ²)B⊥, with B⊥ independent of B.
2. **Itô for the logarithm.** d log S = −½v dt + √v dW, so log S_T = log S₀ − ½I + ρ∫√v dB + √(1 − ρ²)∫√v dB⊥.
3. **The correlated part through the path.** Integrating the variance equation, v_T − v₀ = κθT − κI + ξ∫√v dB, so ∫₀ᵀ√v dB = (v_T − v₀ − κθT + κI)/ξ. Call this M.
4. **Condition on the path of B.** M and I are fixed by it. The remaining integral ∫√v dB⊥ has an integrand fixed by the path and an independent driver, so it is Gaussian with mean 0 and variance I. Hence, given the path, log S_T ~ N(log S₀ − ½I + ρM, (1 − ρ²)I).
5. **The conditional price.** A log-normal S_T with that law has conditional mean S_eff = S₀exp(ρM − ½ρ²I). The call price given the path is therefore the Black–Scholes price BS(S_eff, K, total variance (1 − ρ²)I), and C = E BS(S_eff, K, (1 − ρ²)I).

Step 4 conditions on the whole future path of B, which is legitimate only because the price is an expectation at the horizon; see step 6 of the shelf.

## The numbers

| Quantity | Value |
| --- | --- |
| Transform price at ρ = −0.7 | 0.07024 |
| Transform price at ρ = 0 | 0.07339 |
| Black–Scholes price at constant variance θ | 0.07966 |
| Conditional estimator, 100,000 paths, 400 steps | 0.07035 ± 0.00012 |
| Plain estimator on the same paths | 0.07038 ± 0.00029 |
| Variance ratio, plain to conditional | 5.9 |
| Conditional estimator with ρM dropped and total variance I | 0.07323 ± 0.00010 |

The variance path was sampled exactly from its non-central chi-square transition at each step, and I by the trapezoidal rule; only that quadrature, whose error shrinks with the step, is discretised. At 100 steps the conditional estimate is 0.07016 ± 0.00012, so the step size moves the estimate by less than two standard errors at either setting.

## What the check catches

- **Dropping the correlated part.** With ρM removed and total variance I, the estimator averages BS(S₀, K, I), which is the price at ρ = 0 whatever ρ is. Its 0.07323 sits 24 standard errors from the conditional estimate: the formula looks plausible and is wrong by 4%.
- **Forgetting the factor 1 − ρ².** Keeping S_eff but using total variance I counts the correlated noise twice, once in the conditional mean and again in the variance. On the same paths it gives 0.08632 ± 0.00011, 23% too high.
- **Feedback.** If the variance equation depended on S, as in a model whose volatility depends on the price level, step 4 would fail: the path of v would carry information about the noise driving S.

## Ledger entries

- The price formula of step 5 is a `theorem` whose `domain` names the parameters, with an `analytic` `derived` record whose `method_family` is `pathwise`, and `special_cases` listing ρ = 0, where M drops out, and ρ = ±1, where the conditional variance vanishes.
- The two estimates come back from `maths:computation` as `statistical` records with their seeds, step counts and standard errors.
