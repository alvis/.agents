# Branch continuity in a stochastic-variance transform

A full worked case for [branch-continuous transforms](../directions/transforms.md): the same characteristic function written two algebraically equivalent ways gives 0.0786 and 0.3449 for one probability, and the procedure finds which is right. Every number below was computed by the scripts the ledger entry cites.

## The model and the question

Let X_T = log(S_T/S_0), where

- dS_t = S_t √v_t dW_t,
- dv_t = κ(θ − v_t) dt + ξ √v_t dB_t,
- d⟨W, B⟩_t = ρ dt,

with T = 10, κ = 0.5, θ = 0.04, ξ = 1, ρ = −0.9 and v₀ = 0.04. The question is P(X_T < 0). The ratio 2κθ/ξ² = 0.04 is far below 1, so the variance spends long stretches near zero, and the horizon is long: both favour branch trouble.

## Two closed forms of one transform

Write b = κ − ρξiu and d = √(b² + ξ²(iu + u²)), taking the principal square root, so Re d ≥ 0. The characteristic function is φ(u) = E[e^{iuX_T}] = exp(C + D v₀).

**Original form.** With g = (b + d)/(b − d),

- C = (κθ/ξ²)[(b + d)T − 2 log((1 − g e^{dT})/(1 − g))],
- D = ((b + d)/ξ²)(1 − e^{dT})/(1 − g e^{dT}).

**Rearranged form.** With g̃ = (b − d)/(b + d) = 1/g,

- C = (κθ/ξ²)[(b − d)T − 2 log((1 − g̃ e^{−dT})/(1 − g̃))],
- D = ((b − d)/ξ²)(1 − e^{−dT})/(1 − g̃ e^{−dT}).

The two are equal as analytic functions. They differ in floating point because the logarithm is evaluated on its principal branch. In the original form, the argument of (1 − g e^{dT})/(1 − g) winds around the origin as u grows, so the principal logarithm jumps by 2πi. In the rearranged form e^{−dT} decays, and for these parameters the argument never crosses the cut, as its agreement with the Riccati route confirms.

**Riccati route.** φ(u) = exp(A(T) + B(T)v₀), where A(0) = B(0) = 0 and

- B′ = −(iu + u²)/2 + (ρξiu − κ)B + ξ²B²/2,
- A′ = κθB.

These follow from substituting exp(iux + A(τ) + B(τ)v) into the backward equation and matching the terms in v and the constant terms. No logarithm appears, so no branch can be crossed.

## Inversion

By the Gil-Pelaez formula, P(X_T < 0) = 1/2 − (1/π) ∫₀^∞ Im φ(u)/u du. The integral is computed by composite Gauss–Legendre: 20 nodes on panels of width 0.5 over [0, U].

## Results

| Route | P(X_T < 0) | Note |
| --- | --- | --- |
| Original form, principal branch | 0.0786 | first jump near u = 0.20 |
| Original form, argument unwrapped on a grid of step 10⁻⁴ | matches the rearranged form | largest gap on [0, 30] is 4.0 × 10⁻¹⁶ |
| Rearranged form | 0.344911 | see the sweep below |
| Riccati ODE at u = 0.5, 1, 3, 10 | matches the rearranged form | largest gap 7.4 × 10⁻¹⁵ |
| Monte Carlo, 200 steps | 0.3452 ± 0.0027 | 99% interval, 2 × 10⁵ paths |
| Monte Carlo, 400 steps | 0.3445 ± 0.0027 | 99% interval, 2 × 10⁵ paths |

The original form has a second, separate defect: it returns non-finite values for u above about 161.6 at this horizon, where the product (b + d)(1 − e^{dT}) in D passes the largest double: |b + d| is about 164 there and |e^{dT}| passes 1.1 × 10³⁰⁶. Dividing (1 − e^{dT}) by (1 − g e^{dT}) first stays finite until e^{dT} itself overflows, near 162.8. Those nodes contribute nothing, which matters little here, since |φ| has fallen to 5.1 × 10⁻⁸ by then, but an overflow that is set to zero silently is a defect of the same kind as a branch jump.

**Quadrature sweep for the rearranged form.**

| U | Panel width | Nodes per panel | P(X_T < 0) |
| --- | --- | --- | --- |
| 100 | 0.5 | 20 | 0.344910656 |
| 200 | 0.5 | 20 | 0.344910709 |
| 100 | 0.25 | 20 | 0.344910656 |
| 100 | 0.5 | 40 | 0.344910656 |
| 200 | 0.25 | 40 | 0.344910709 |

The only movement, 5.3 × 10⁻⁸, comes from U. The omitted tail is at most (1/π)∫_U^∞ |φ(u)|/u du. Over [100, 300], log |φ| falls linearly at a fitted rate λ = 0.105 per unit of u, and if that envelope holds beyond the computed range the tail is at most |φ(U)|/(πλU): 9.6 × 10⁻⁷ at U = 100 and 1.4 × 10⁻¹¹ at U = 200. Direct quadrature of the tail integral out to u = 2000 gives 8.9 × 10⁻⁷ and 1.3 × 10⁻¹¹, inside those values.

**Property checks.** φ(0) = 1 to 2 × 10⁻¹³, the largest |φ(u)| on [0, 30] is 1 to rounding, φ(−2) equals the conjugate of φ(2) exactly, and a central difference of φ at 0 gives the mean −0.19999998 against the exact −(1/2)[θT + (v₀ − θ)(1 − e^{−κT})/κ] = −0.2.

**Anchor.** As ξ → 0 the variance becomes deterministic, X_T is Gaussian with variance V = θT + (v₀ − θ)(1 − e^{−κT})/κ = 0.4 and mean −V/2, and P(X_T < 0) = Φ(√V/2) = 0.62408518. The inversion gives differences of −4.76 × 10⁻⁴, −4.76 × 10⁻⁵ and −4.76 × 10⁻⁶ at ξ = 10⁻³, 10⁻⁴ and 10⁻⁵: it approaches the anchor linearly in ξ, as the leading correction, a skew proportional to ρξ, predicts.

**Monte Carlo construction.** The variance is drawn from its exact transition, v_{t+Δ} = c χ′²_δ(λ), a scaled non-central chi-square with c = ξ²(1 − e^{−κΔ})/(4κ), δ = 4κθ/ξ² and λ = v_t e^{−κΔ}/c. The integrated variance I is accumulated by the trapezoid rule. Given the variance path, X_T = −I/2 + (ρ/ξ)(v_T − v₀ − κθT + κI) + √((1 − ρ²)I) Z with Z standard normal, because ∫√v dB = (v_T − v₀ − κθT + κI)/ξ. The only discretisation is the trapezoid rule for I, and halving its step moved the estimate by 0.0007, inside the interval.

## Ledger entry

The `numerical` and `statistical` records come from different families, and the claim stays `undetermined`, because neither floating-point inversion nor simulation is proof grade. The validator prints nothing and exits 0 with the two scripts in place under `maths/checks/`.

```yaml
# Stochastic-variance log-price below zero at a long horizon.
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: definition
    statement: "X_T = log(S_T/S_0), where dS_t = S_t sqrt(v_t) dW_t, dv_t = kappa (theta - v_t) dt + xi sqrt(v_t) dB_t, and d<W, B>_t = rho dt."
    domain: {kappa: "kappa > 0", theta: "theta > 0", xi: "xi > 0", rho: "-1 < rho < 1", v_0: "v_0 > 0"}

  - id: C-0002
    revision: 1
    kind: numerical_result
    statement: "For C-0001 with T = 10, kappa = 0.5, theta = 0.04, xi = 1, rho = -0.9 and v_0 = 0.04, P(X_T < 0) = 0.3449 to four decimal places."
    depends_on: ["C-0001@1"]
    label: undetermined
    verification:
      numerical:
        state: supported
        at_revision: 1
        method: "Gil-Pelaez inversion of the branch-continuous characteristic function by composite Gauss-Legendre on [0, U]"
        method_family: transform-inversion
        config: {U: [100, 200], panel_width: [0.25, 0.5], nodes_per_panel: [20, 40]}
        versions: {python: "3.13.6", numpy: "2.5.5", scipy: "1.18.1"}
        tolerance: "all five settings agree to 1e-7, and the transform matches its Riccati ODE to 1e-14 at u = 0.5, 1, 3 and 10"
        observed: "0.344910656 at U = 100 and 0.344910709 at U = 200; Riccati gap at most 7.4e-15"
        certified: false
        evidence: [inversion]
      statistical:
        state: supported
        at_revision: 1
        method: "exact CIR transitions on a uniform grid, trapezoid integrated variance, log-price drawn from its conditional Gaussian law"
        method_family: monte-carlo
        config: {paths: 200000, steps: [200, 400]}
        seeds: [20261209]
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "0.3449 lies inside the 99% interval at both grids"
        observed: "0.3452 +- 0.0027 at 200 steps, 0.3445 +- 0.0027 at 400 steps"
        uncertainty:
          sampling: "normal-approximation 99% half-width from the binomial standard error 0.00106"
          bias: "not bounded; the 200- and 400-step estimates differ by 0.0007, inside their sampling error"
        evidence: [mc]
    evidence:
      - {key: inversion, path: "checks/heston_inversion.py"}
      - {key: mc, path: "checks/heston_mc.py"}
    open:
      - "Floating-point inversion and simulation are not proof grade; an interval enclosure of the inversion integral with a bound on the tail beyond U, meeting route d of the ledger rules, would decide the claim."
```

A wrong answer from the original form never enters the ledger as a result. Had it been recorded first, as a `numerical_result` claiming 0.0786, it would be relabelled `false` only through a refutation the [ledger format](../../../templates/claims.md#rules) accepts, and the corrected value would be a new claim that names it in `repairs`.
