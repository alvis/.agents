# Sensitivities

<purpose>
This experimental tactic prevents reporting a derivative that is silently zero, biased, or dominated by noise or rounding.
</purpose>

## When to use

<trigger>
Use it when computing derivatives of an expectation, such as parameter gradients for calibration or price sensitivities, or derivatives of a numerical solution with respect to its inputs. A derivative available in closed form needs only the Taylor test of step 3.
</trigger>

## Procedure

<procedure>
1. Choose the estimator by the regularity of what is differentiated:
   - **Pathwise** differentiation for payoffs that are Lipschitz in the state, differentiating inside the expectation path by path.
   - **Likelihood ratio** (score) or a smoothing or conditioning step for discontinuous payoffs, moving the derivative onto the density.
   - **Automatic or adjoint differentiation** for solvers; differentiate the converged solution, not the iteration count or the adaptive step control.
   - **Finite differences** only with common random numbers and a step chosen from the error balance below.
2. Choose a finite-difference step by balancing truncation against rounding. Forward differences have truncation of order h and rounding of order ε|f|/h, so the best step is near √ε times the scale of x, about 1.5 × 10⁻⁸ in double precision; central differences have truncation of order h², so the best step is near ε^{1/3} times the scale, about 6 × 10⁻⁶. For a Monte Carlo difference, common random numbers make the variance grow like 1/h for a discontinuous payoff and like a constant for a smooth one; independent numbers make it grow like 1/h².
3. Test every gradient with a Taylor test. Pick a random direction v and evaluate r(h) = |f(x + hv) − f(x) − h ∇f(x)·v| over several decades of h. A correct gradient makes r fall like h², so dividing h by 4 divides r by 16; a fall like h means the gradient is wrong; a floor at small h is rounding and is left out of the judgement.
4. For a Monte Carlo gradient, cross-check against a central difference with common random numbers at two steps, and report both with their intervals.
</procedure>

## Failure modes

<failure-modes>
- **Pathwise differentiation of a discontinuous payoff,** which returns exactly zero.
- **A finite-difference step far below √ε times the scale,** where rounding dominates.
- **Different random numbers for the base and bumped runs,** which bury the difference in noise.
- **A Taylor test at a single h,** which cannot tell a slope of 2 from a slope of 1.
- **Differentiating the algorithm instead of the solution,** such as an adjoint through an adaptive solver's step-size control.
</failure-modes>

## Worked example

<example>
**A digital payoff.** For 1{S_T > K} under Black–Scholes with S₀ = K = 100, σ = 0.2, T = 1 and zero rate, the true sensitivity to S₀ is the density term φ(d₂)/(S₀σ√T) = 0.019848. With 10⁵ paths and 99% intervals:

| Estimator | Estimate |
| --- | --- |
| Pathwise | 0 exactly, since the indicator's derivative is 0 almost surely |
| Likelihood ratio, payoff × Z/(S₀σ√T) | 0.019975 ± 0.000240 |
| Central difference, h = 1, common numbers | 0.020090 ± 0.000800 |
| Central difference, h = 1, independent numbers | 0.019490 ± 0.002865 |
| Central difference, h = 0.1, common numbers | 0.019050 ± 0.002509 |
| Central difference, h = 0.1, independent numbers | 0.014600 ± 0.028676 |

The likelihood ratio is the right tool here. The finite differences pay for the discontinuity in variance, and without common numbers the half-width at h = 0.1 is eleven times larger again.

**Step size.** For the derivative of eˣ at x = 1, the forward-difference error is 1.4 × 10⁻¹, 1.4 × 10⁻⁷, 2.2 × 10⁻⁷, 3.3 × 10⁻⁵ and 0.39 at h = 10⁻¹, 10⁻⁷, 10⁻⁹, 10⁻¹¹ and 10⁻¹⁵. The central difference reaches 5.9 × 10⁻¹¹ at h = 10⁻⁵ and 10⁻⁷, then worsens as h shrinks.

**Taylor test.** For f(x) = ½ xᵀAx + Σ sin xᵢ with a non-symmetric 5 × 5 matrix A, the correct gradient ½(A + Aᵀ)x + cos x gives remainders that fall by factors 14.8, 15.7, 15.9 and then 16.0 each time h is divided by 4, from h = 1 to 6.1 × 10⁻⁵. The gradient Ax + cos x, a common transposition slip, gives factors 4.6, 4.2 and then 4.0: first order, so wrong. At h = 6.1 × 10⁻⁵ its remainder is 1.2 × 10⁻⁴, and nothing at that single h says whether that is small enough; the slope does.
</example>

## Verify

<verify>
The claim gains a `numerical` record, `method_family: deterministic-numerics`, for a solver gradient, or a `statistical` record, `method_family: monte-carlo`, for an expectation's sensitivity. Its `method` names the estimator, its `config` the steps or paths, and its `observed` the estimate together with the Taylor-test factors or the finite-difference cross-check. The evidence file holds the Taylor-test table over all decades of h.
</verify>
