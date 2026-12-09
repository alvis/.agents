# SDE simulation

<purpose>
This experimental tactic prevents a simulated path law that looks realistic from carrying discretisation bias, boundary artefacts or exploding moments into a reported number.
</purpose>

## When to use

<trigger>
Use it when simulating paths or terminal laws of a stochastic differential equation, with or without jumps, and before handing a simulator to `maths:inference`. Expectations computed from a transform or a PDE instead belong to [transforms](transforms.md) and [solver choice](solver-choice.md).
</trigger>

## Procedure

<procedure>
1. Look for an exact transition first: Gaussian for the Ornstein–Uhlenbeck process, lognormal for geometric Brownian motion, a scaled non-central chi-square for the square-root (CIR) process, and Brownian bridges between grid points. An exact transition has no step-size bias at any step.
2. Otherwise choose the scheme by the order the [error budget](error-budget.md) needs. Path functionals and multilevel coupling need strong order; expectations of smooth functionals need weak order. Euler–Maruyama has strong order 1/2 and weak order 1; Milstein has strong order 1 for scalar noise or commutative noise.
3. When a coefficient grows faster than linearly, such as the drift −x³, use a tamed or truncated scheme. For such coefficients Euler's moments at a fixed time diverge as the step shrinks, even though almost every path converges, and the paths that carry the divergence are too rare to show up in a typical run.
4. Respect the state space by construction: an exact transition, an implicit scheme, or full truncation inside the coefficients. Reflecting or absorbing the state after a step biases the law at the boundary, as the example below measures, and clipping it falls under the out-of-range rule of [conditioning](conditioning.md). Compare the fraction of paths at or near the boundary with the exact law where one exists.
5. Build correlated Brownian increments from the Cholesky factor of the correlation matrix, after checking it is positive definite. Simulate jump times exactly, by exponential waiting times, or by thinning for a state-dependent intensity, rather than a coin flip per step, whose bias must otherwise enter the budget.
6. Confirm the scheme's order with [refinement](refinement.md) at the step that will be used. For a simulator handed to inference, use the sampling interval of the data, and send the scheme, the measured order, the seed policy and the cost per path, as the [workflow's hand-offs](../../../directions/WORKFLOW.md#hand-offs) specify.
7. Before reporting a simulated moment, check that the moment exists for the model: heavy tails, explosion and strict local martingales make sample moments finite but meaningless.
</procedure>

## Failure modes

<failure-modes>
- **Euler's stationary law is not the model's.** The discretised chain has its own invariant law, biased at every finite step.
- **Instability at a large step.** For a linear drift −κx, Euler multiplies by 1 − κΔ each step and diverges once κΔ > 2.
- **Negative values of a square-root process,** and the bias that clipping, reflection or absorption then adds at the boundary.
- **Rare explosions.** With superlinear coefficients a small step hides the divergence instead of removing it.
- **Taming taken for accuracy.** A tamed scheme is stable, not unbiased; it still needs refinement.
</failure-modes>

## Worked example

<example>
**Ornstein–Uhlenbeck.** For dX = −2X dt + dW and step Δ = 0.25, Euler's recursion X_{n+1} = (1 − κΔ)X_n + σ√Δ Z has stationary variance σ²/(κ(2 − κΔ)) = 1/3, not the model's σ²/(2κ) = 1/4. Simulating 2 × 10⁵ paths to T = 50 gives 0.3336 ± 0.0027 for Euler and 0.2503 ± 0.0020 for the exact Gaussian transition, both at 99%. At κΔ = 2.2 the noise-free recursion multiplies by −1.2 each step and reaches 9100 after 50 steps from 1.

**Square-root process.** For dv = 0.5(0.04 − v)dt + √v dW from v₀ = 0.04, where 2κθ/ξ² = 0.04 is far below 1, plain Euler at Δ = 0.02 drives 91.2% of 10⁵ paths negative within 50 steps. At T = 1, where the exact mean is 0.04, with 10⁵ paths and 99% intervals:

| Scheme | E v_T | P(v_T < 10⁻⁴) |
| --- | --- | --- |
| Euler, absorbed at 0 | 0.0714 ± 0.0015 | 0.179 |
| Euler, reflected at 0 | 0.1192 ± 0.0017 | 0.004 |
| Euler, full truncation in the coefficients | 0.0423 ± 0.0013 | 0.702 |
| Exact non-central chi-square transition | 0.0402 ± 0.0013 | 0.688 |

Absorption and reflection both bias the mean, and they move the mass near zero in opposite directions. Full truncation is close, but the exact mean 0.04 lies just outside its interval at this step, a bias that refinement would expose.

**Cubic drift.** For dX = −X³ dt + dW from 0, the stationary second moment is √2 Γ(3/4)/Γ(1/4) = 0.47799. Without noise, Euler at Δ = 0.25 from x = 3, beyond the threshold √(2/Δ) ≈ 2.83 where |1 − Δx²| exceeds 1, runs 3, −3.75, 9.43, −200, 2.0 × 10⁶. With noise, to T = 10 with 10⁶ paths, 184,868 Euler paths explode, ending above 10⁶ or non-finite, at Δ = 0.5, and 246 at Δ = 0.25. At Δ = 0.1 and below none explode in 2 × 10⁵ paths, and Euler's estimate looks right, 0.4835 ± 0.0032, although the theory says its moments diverge as Δ → 0: the run cannot show what the theorem guarantees. The tamed scheme X_{n+1} = X_n + Δb(X_n)/(1 + Δ|b(X_n)|) + ΔW_n never explodes, and its estimates 0.5287, 0.5026, 0.4897 and 0.4814 at Δ = 0.1, 0.05, 0.025 and 0.0125, each ± 0.0036 or less, approach 0.478 at about first order: taming fixed the stability, and refinement still had to fix the bias.
</example>

## Verify

<verify>
The claim gains a `statistical` record, `method_family: monte-carlo`, whose `method` names the scheme and how it treats the boundary, whose `config` lists the step, horizon, paths and refinement levels, whose `seeds` are recorded, and whose `observed` includes the comparison with the exact transition or law where one exists. A simulator handed to inference carries the same record on the `algorithm` claim that describes it.
</verify>
