# Refinement study

<purpose>
This experimental tactic prevents trusting a converged value or a convergence order that the computation never demonstrated.
</purpose>

## When to use

<trigger>
Use it when a result depends on a step size, grid, mesh, truncation level, series length or sample size; when an `algorithm` claim asserts an order; and before any Richardson extrapolation. A result with no such knob, such as an exact rational computation, does not need it.
</trigger>

## Procedure

<procedure>
1. Pick one knob and hold every other at its finest affordable setting.
2. Prove the knob reached the computation: log the value the code actually used, such as the number of steps taken or the mesh size read back from the solver. Adaptive solvers and configuration layers override requested values without saying so.
3. Couple the levels. Drive every level with the same randomness, for example by summing the finest Brownian increments in pairs to make each coarser path, and with the same initial and boundary data, so that differences between levels measure the method rather than the noise.
4. Run at least four levels with ratio 2. Strong orders of common schemes are spaced by 1/2, and a slope fitted to three levels rests on two differences, so its interval is usually too wide to exclude the neighbouring order.
5. Fit log error against log h. Report the local orders log₂(e(h)/e(h/2)) between consecutive levels as well as the fitted slope. Get the slope's confidence interval by resampling whole paths, which keeps the coupling, or from independent batches.
6. Accept the theoretical order p when the interval contains p and excludes the next lower order: p − 1/2 for a strong order and p − 1 for a weak order, so that Euler's strong order 1/2 must exclude zero. A fixed band such as ±0.1 is too loose when the interval is tight and too strict when it is wide. A deterministic study has no sampling interval; accept p there when none of the finest three local orders lies further from p than the one before it, and the finest lies within a quarter of the gap between p and the nearest competing order, usually p − 1. A quarter leaves the finest local order at least three times closer to p than to its competitor.
7. When the local orders drift towards p as h shrinks, the coarse levels are pre-asymptotic. Move the window to finer levels and refit; never fit one slope across a drifting sequence.
8. With no reference solution, use the [shared limits tactic](../../../directions/limits.md) for closed-form anchors, or manufacture one: choose a smooth u*, add the source term that makes u* exact, and run the unchanged solver on it. The [manufactured-solution example](../examples/manufactured-solution.md) shows the procedure catching a sign slip.
9. Finish in the production configuration: rerun the finest two levels at the parameters, horizon and precision that produce the reported number, and confirm the error there is inside its share of the [error budget](error-budget.md).
10. Once the order p is accepted, Richardson extrapolation (2ᵖA(h/2) − A(h))/(2ᵖ − 1) cancels the leading error term; report it beside the unextrapolated value, never instead of it.
</procedure>

## Failure modes

<failure-modes>
- **A knob that never reached the solver.** The errors stay flat, or follow the solver's own tolerance; the logged value in step 2 exposes it.
- **Uncoupled levels.** Fresh randomness per level, or a reference solution driven by a different path, measures the spread between two independent draws, which does not shrink.
- **A pre-asymptotic window.** Local orders still moving at the finest levels mean the fitted slope describes the transition, not the order.
- **A rounding floor.** Errors that stop falling at fine levels have reached the working precision; drop those levels from the fit and say so, or raise the precision.
- **Weak error buried in noise.** A weak bias smaller than the Monte Carlo half-width gives a slope of noise; the half-width at each level must be well below the bias it measures.
</failure-modes>

## Worked example

<example>
Strong error of Euler and Milstein schemes for geometric Brownian motion, dS = 0.05 S dt + 0.8 S dW, S₀ = 1, T = 1, against the exact solution on the same Brownian path, with 2 × 10⁴ paths and h from 1/8 to 1/4096.

**Uncoupled reference.** When the exact solution is driven by a different Brownian path, the "errors" at h = 1/8 to 1/256 are 0.907, 0.899, 0.896, 0.895, 0.894 and 0.893, with fitted slope 0.004. The study reports no convergence for a scheme that converges.

**Euler, coupled.** The errors fall from 0.132 at h = 1/8 to 0.00593 at h = 1/4096. Over h = 1/8 to 1/64 the slope is 0.501 with 95% interval [0.491, 0.510], and over 1/512 to 1/4096 it is 0.493 with [0.484, 0.502]. Both contain 1/2 and exclude 0, so strong order 1/2 is accepted.

**Milstein, coupled.** The local orders are 0.862, 0.928, 0.959, 0.946, 0.982, 0.977, 1.001, 1.000 and 1.019. Over 1/8 to 1/64 the slope is 0.918 with interval [0.907, 0.929], which excludes the theoretical order 1, so the rule refuses it; over 1/32 to 1/256 it is 0.961 with [0.950, 0.971], still refused. The rising local orders say why: the coarse levels are pre-asymptotic. Over 1/512 to 1/4096 the slope is 1.006 with [0.997, 1.016], which contains 1 and excludes 1/2, and the order is accepted there. Fitting one slope at the coarse levels would have reported "order 0.92" for a first-order scheme.
</example>

## Verify

<verify>
An `algorithm` claim that states the scheme, the parameters and the order gets a `statistical` record, `method_family: monte-carlo`, for a Monte Carlo study, or a `numerical` record, `method_family: deterministic-numerics`, for a deterministic one. Its `config` lists the levels, the paths and the window fitted; `tolerance` states the acceptance rule of step 6 that applies; `observed` gives the slope, its interval when there is one, and the local orders. The evidence file holds the table of levels, errors and logged knob values. A measured order stays `undetermined`, with an `open` line naming the proof that would decide it.
</verify>
