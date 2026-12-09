# Conditional Gaussian reduction

<purpose>
This experimental tactic reduces a model to Gaussian computations given one driver's path, and stops the reduction from being used where feedback, a dropped correlation or a non-Gaussian integrand breaks it.
</purpose>

## When to use

<trigger>
Given the whole path of one driver, such as a variance, an intensity or a regime, the remaining state solves a linear SDE with Gaussian noise, and the driver's own dynamics do not depend on that state. Stochastic-volatility prices, linear-Gaussian states with random coefficients and hierarchical models with a latent path are the usual cases. If the driver depends on the state, the tactic does not apply.
</trigger>

## Procedure

<procedure>
1. **Check for feedback.** Write the driver's SDE in full. If any of its coefficients depends on the conditioned state, stop: the conditional law is not Gaussian.
2. **Split the noise.** Write each noise correlated with the driver as ρB + √(1 − ρ²)B⊥, where B drives the driver and B⊥ is a Brownian motion independent of B. Conditioning on the driver's whole path conditions on all of B. That is legitimate because B⊥ stays a Brownian motion independent of the conditioning, so the conditioned state still has Gaussian noise.
3. **Express the correlated part through the path.** Solve the driver's SDE for its noise to turn ∫(·)dB into a functional of the driver's path. For dv = κ(θ − v)dt + ξ√v dB, ∫₀ᵀ√v dB = (v_T − v₀ − κθT + κI)/ξ, where I = ∫₀ᵀ v dt.
4. **Write the conditional law.** Write the conditional mean and variance as path functionals. The conditional variance comes only from the B⊥ part, so it carries the factor 1 − ρ².
5. **Check Gaussianity of each integral.** ∫H dB⊥ is conditionally Gaussian only when H is fixed by the conditioning path. An integrand that depends on the noise it integrates against is not: ∫₀¹W dW = (W₁² − 1)/2 is at least −1/2 and so is not Gaussian.
6. **Use the full path only at the horizon.** The reduction gives expectations of quantities fixed at the horizon. A filter or decision rule acting at an earlier time may use only the path up to that time.
7. **Hand off** the conditional law to `maths:computation` as a conditional Monte Carlo estimator, with the plain estimator as its control.
</procedure>

## Failure modes

<failure-modes>
- Feedback from the conditioned state into the driver, which breaks the reduction without any visible sign in the formula.
- The correlated component dropped from the conditional mean, which leaves a plausible formula with a large bias.
- Gaussianity assumed because the noise is Gaussian, when an integrand depends on the noise it integrates against.
- A conditional law that uses the driver's future path inside a filter or a rule that acts before the horizon.
</failure-modes>

## Worked example

<example>
Take dS/S = √v dW and dv = κ(θ − v)dt + ξ√v dB with d⟨W, B⟩ = ρ dt and zero interest.

1. There is no feedback: v does not depend on S.
2. Split W = ρB + √(1 − ρ²)B⊥.
3. Step 3 gives ∫√v dB = (v_T − v₀ − κθT + κI)/ξ.
4. Given the variance path, log S_T is Gaussian with mean log S₀ − I/2 + (ρ/ξ)(v_T − v₀ − κθT + κI) and variance (1 − ρ²)I. A call price is the average over variance paths of a Black–Scholes price with that mean and variance.

With ρ = −0.7, κ = 1.5, v₀ = θ = 0.04, ξ = 0.5, T = 1 and an at-the-money strike, the transform price is 0.07024. The conditional estimator gives 0.07035 ± 0.00012, with about a sixth of the plain estimator's variance. Dropping the ρ term from the conditional mean, and using total variance I, gives 0.07323 ± 0.00010 on the same paths, which estimates the ρ = 0 price 0.07339 and sits 24 standard errors from the conditional estimate. [The full example](../examples/stochastic-volatility.md) works every step, including the variance sampling.
</example>

## Verify

<verify>
- The plain and conditional estimators agree within their error bars, and the conditional one has the smaller variance; `maths:computation` returns both as `statistical` records.
- A `special_cases` record lists ρ = 0, where the correlated mean term vanishes, and ρ = ±1, where the conditional variance vanishes and the price is a function of the path alone.
- The write-up states the feedback check and names the enlarged filtration that includes the driver's path.
</verify>
