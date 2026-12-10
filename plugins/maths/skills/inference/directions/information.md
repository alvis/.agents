# Information spectrum, profiles and design

<purpose>
This experimental tactic prevents a precise-looking estimate for a parameter the data barely constrain, and a sampling design that wastes the data it collects.
</purpose>

## When to use

<trigger>
A fit of a structurally identified model has converged but it is unclear which directions the data pin down; an interval is about to be reported for a parameter near a boundary or along a ridge; or the sampling spacing, span or number of units can still be chosen. Whether the parameters are identified at all from the exact law is settled first by [identifiability](identifiability.md).
</trigger>

## Procedure

<procedure>
1. Compute the observed information, the negative Hessian of the log-likelihood at the estimate, in log-parameters for positive quantities. On the log scale 1/√λ reads as a relative standard deviation, so directions in different units become comparable.
2. Eigen-decompose it and report, for each eigenvector, 1/√λ and the parameters it loads on. Treat a direction as weak when its log-scale standard deviation exceeds 0.5, because its 95% interval then spans a factor of more than e^{1.96} ≈ 7 from end to end.
3. Profile each weak parameter ψ: maximise over the others at each ψ on a grid, and take {ψ : 2(ℓ̂ − ℓ_p(ψ)) ≤ 3.84}, where 3.84 is the 95% point of χ²₁. Compare it with the Wald interval ψ̂ ± 1.96 SE. Where they differ, report the profile interval, which respects boundaries and curvature, and state when it reaches a boundary. The χ²₁ cut-off assumes ψ is interior; for values of ψ on or near a boundary of its range, such as a variance at zero, take the cut-off from the boundary mixture or from a simulation under the fit, as [fit failure triage](failure-triage.md) step 5 describes.
4. Do not trust either interval's coverage in a small sample; measure it under [synthetic truth](../../../directions/synthetic-truth.md), and switch to the methods in [uncertainty](uncertainty.md) when it falls short.
5. For design, write the expected information per observation as a function of the design variable, maximise it at a pilot estimate, and report how fast it falls away from the optimum. Because the optimum depends on the unknown parameter, prefer a design that stays near the optimum over the plausible parameter range.
6. Recompute the information at the alternative sampling frequencies and noise levels the [observation audit](observations.md) finds plausible, so the reported precision is not tied to one assumed record.
</procedure>

## Failure modes

<failure-modes>
- Wald intervals along a flat ridge or near a boundary contain impossible values, such as a negative rate; notice a lower end below zero.
- Eigenvalues compared in raw units make a parameter look weak or strong by the choice of units; use log-parameters or standardise.
- The asymptotic standard deviation is read off where the estimator often fails to exist; the spread of the successful fits then understates the real uncertainty, as in the example at u = 4. Count failures, following [failure triage](failure-triage.md).
- A design is chosen at a wrong guess of the parameter; check the information at the ends of the plausible range.
</failure-modes>

## Worked example

<example>
**Design.** An Ornstein–Uhlenbeck process dX = −kX dt + s dW is sampled n times at spacing Δ, with s unknown. The exact discretisation is X_{i+1} = ρX_i + ε_i with ρ = e^{−kΔ}. With s free, the innovation variance is a free nuisance parameter orthogonal to ρ, the information about ρ per observation is 1/(1 − ρ²), and dρ/dk = −Δρ. So the information about k per observation is Δ²ρ²/(1 − ρ²) = f(u)/k², with u = kΔ and f(u) = u²/(e^{2u} − 1).

1. Setting f′(u) = 0 gives 1 − e^{−2u} = u, solved by u* = 0.7968, where f(u*) = 0.1619.
2. Relative to the optimum, the information is 0.279 at u = 0.1, 0.806 at u = 0.4, 0.461 at u = 2 and 0.033 at u = 4.
3. Check by simulation with k = 2 and n = 1000, 2000 replications each (NumPy `default_rng(SeedSequence([20261209, 2]))`), using k̂ = −ln(b)/Δ with b the lag-one least-squares slope. At u = 0.1 the standard deviation of k̂ is 0.306 against the asymptotic k/√(n f(u)) = 0.298. At u* (Δ = 0.398) it is 0.158 against 0.157. At u = 4 the slope is at most 0 in 27.8% of replications, so k̂ does not exist there, and the standard deviation of the remaining fits, 0.513, understates the asymptotic 0.863.

**Spectrum and profile.** One series with k = 0.5 and s = 1, sampled monthly for 10 years (n = 120, `SeedSequence([20261209, 22])`), gives k̂ = 0.249 and ŝ = 1.015 by the exact conditional likelihood.

1. The observed information in (log k, log s) has eigenvalues 1.547 and 240.0, with eigenvectors within 0.01 of the axes. The standard deviation is 0.80 along log k and 0.065 along log s: s is pinned to about 6.5%, while k is a weak direction by step 2's rule.
2. The Wald interval for k is [−0.143, 0.642], which includes impossible negative rates; on the log scale it is [0.052, 1.20].
3. The profile interval, with s profiled out, is (0, 0.651]. It reaches the boundary: these data cannot exclude k = 0, a process with no mean reversion. That is the finding to report, not the point estimate.
</example>

## Verify

<verify>
- The fitted claim's `statistical` record names the interval method in `uncertainty.sampling`, for example "profile likelihood, s profiled out, χ²₁ 95% cut-off, lower end at the boundary k = 0", and lists the weak directions in `observed`.
- A design result such as u* is a `numerical_result` claim with a `numerical` record, `method_family: deterministic-numerics` and `certified: false` unless interval arithmetic produced it; its simulation check is a separate `statistical` record with `method_family: monte-carlo`, its seeds, and the failure rate in `observed`.
- Coverage of the reported interval method at the real design is a `statistical` record written under [synthetic truth](../../../directions/synthetic-truth.md).
</verify>
