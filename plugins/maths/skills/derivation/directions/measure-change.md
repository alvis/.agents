# Measure change

<purpose>
This experimental tactic stops a derivation from treating a local martingale as a true martingale, or from changing measure where the new measure is not equivalent to the old one.
</purpose>

## When to use

<trigger>
A step assumes E Z_T = 1 for a positive local martingale Z, uses a stochastic exponential as a density, applies Girsanov's theorem, computes under a changed measure, or takes the expectation of a local martingale at a future time.
</trigger>

## Procedure

<procedure>
1. **Try path-growth criteria first.** For Z = exp(∫θ dW − ½∫θ² dt), Z is a true martingale on every finite horizon when θ is bounded, or when θ grows at most linearly in the path, |θ_t| ≤ K(1 + sup_{s≤t}|W_s|) (Beneš' condition).
2. **Then try integrability criteria.** Novikov's condition E exp(½∫₀ᵀθ² dt) < ∞ suffices, and so does Kazamaki's, that exp(½∫θ dW) is a uniformly integrable submartingale. Both are sufficient, not necessary.
3. **Otherwise compute E Z_T.** When θ² is affine in an affine state, E Z_T is an exponential-affine transform, solvable by the Riccati system of [affine structure](affine.md). When θ is affine in a Gaussian state, first remove ∫θ dW with Itô's formula for X², as the example does; θ² is then quadratic, and the exponential-quadratic ansatz exp(α + γx + βx²) turns the backward equation into a Riccati equation for β, a linear equation for γ, and a quadrature for α.
4. **Change measure on a finite horizon only.** Define the new measure on the information up to a finite T. On an infinite horizon, measures that are equivalent on every finite horizon are typically mutually singular: under a constant drift change θ, W_t/t → θ instead of 0, an event of probability 1 under one measure and 0 under the other.
5. **Change the drift, never the volatility.** Girsanov's theorem changes the drift and leaves quadratic variation unchanged, because quadratic variation is a pathwise limit. Two diffusions with different volatilities give mutually singular laws on every interval, and no density relates them.
6. **Hand off** Z_T to `maths:computation` for a simulated mean, stating the smallest deviation from 1 that matters and the horizon below which E Z_T² is finite. Beyond that horizon the sample standard error is not a valid error bar.
</procedure>

## Failure modes

<failure-modes>
- A strict local martingale treated as a martingale, which gives expectations that are too large and "densities" with total mass below 1.
- A failed Novikov condition read as proof that Z is not a martingale.
- A measure change on an infinite horizon, or one that alters the volatility.
- A simulated mean near 1 taken as evidence when E Z_T² is infinite, so the reported error bar means nothing.
</failure-modes>

## Worked example

<example>
**A strict local martingale.** For three-dimensional Brownian motion B started at distance 1 from the origin, 1/|B_t| is a positive local martingale with E 1/|B_t| = 2Φ(1/√t) − 1, which is 0.5205 at t = 2, not 1. A simulation of 4,000,000 points gives 0.5202 ± 0.0002. Used as a density, it would lose 48% of the mass.

**Novikov is only sufficient.** Let θ_t = W_t, so Z_T = exp(∫₀ᵀW dW − ½∫₀ᵀW² dt).

1. Novikov's quantity solves a Riccati equation: E exp(½∫₀ᵀW² dt) = (cos T)^{−1/2}, finite only for T < π/2 = 1.5708.
2. Yet θ grows linearly in the path, so Beneš' condition makes Z a true martingale on every finite horizon.
3. A direct computation confirms it: log Z_T = (W_T² − T)/2 − ½∫₀ᵀW² dt, and the Riccati equation for E exp(½W_T² − ½∫W²) has the constant solution ½, so E Z_T = e^{T/2}e^{−T/2} = 1 for every T.

**A simulated check past its validity.** For the same Z, E Z_T² = e^{−T}E exp(W_T² − ∫₀ᵀW² dt), whose Riccati solution explodes at T = ln(1 + √2)/√2 = 0.6232. At T = 1, three runs of 200,000 paths gave means 0.981, 1.060 and 0.995 with reported standard errors 0.006, 0.044 and 0.008. The reported errors differ by a factor of 7, and the first run sits more than three of its own standard errors below the true value 1. Below T = 0.6232 a simulated check of E Z_T = 1 is meaningful; beyond it, the payload must say the variance is infinite.
</example>

## Verify

<verify>
- E Z_T = 1 is its own claim in `depends_on`, proved by a named criterion or a direct computation, with its horizon in `domain`.
- Any check that a candidate density has mean 1 was shown, as [controls for checkers](../../../directions/controls.md) describes, to reject 1/|B_t| at t = 2, whose mean is 0.5205.
- The write-up defines the new measure on a finite horizon and shows the volatility unchanged.
</verify>
