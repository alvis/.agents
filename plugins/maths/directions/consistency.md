# Generator and transform consistency

<purpose>
This experimental tactic prevents a derived density, expectation, transform or generator result from being used without checking it against the equation and the properties it must satisfy.
</purpose>

## When to use

<trigger>
A density, transition density, expectation, exit time, characteristic function, Laplace transform or generator calculation has been derived and is about to be used or handed off. A number with no governing equation is checked by [limits and anchors](limits.md) or an error budget instead.
</trigger>

## Procedure

<procedure>
1. **Write the governing equation** the result must satisfy, with its boundary conditions:
   - a stationary density p of dX = b dt + σ dW: 0 = −(b p)′ + ½ (σ² p)″;
   - u(t, x) = E_x f(X_t): the backward equation ∂_t u = L u with u(0, x) = f(x), where L is the generator;
   - a mean exit time T from an interval: L T = −1 with T = 0 at both ends;
   - an affine transform: its Riccati system for the exponent's coefficients.
2. **Simplify the residual.** Substitute the result into the equation and simplify the residual through [identity checking](identities.md). A residual that simplifies to 0 under the declared assumptions passes.
3. **Evaluate an unsimplified residual at generic points.** Choose several points away from the origin, symmetry points and boundaries, where a residual can vanish by accident, and check the boundary conditions separately.
4. **Check the transform's properties.** A characteristic function φ of a real random variable has φ(0) = 1, |φ(u)| ≤ 1 for real u, and φ(−u) equal to the complex conjugate of φ(u); its derivatives at 0 give the moments, −iφ′(0) = E X and −φ″(0) = E X², which must match moments known independently; and it is positive definite. A Laplace transform of a non-negative variable equals 1 at 0 and is completely monotone.
5. **Check the density.** It is non-negative everywhere on its domain, its mass is 1, and the moments it is claimed to have are finite.
6. **Report the residual and each property with the points used.**
</procedure>

## Failure modes

<failure-modes>
- **A residual checked where it vanishes by accident.** A wrong density can have a residual whose zeros sit at natural-looking test points. Step 3 picks generic points.
- **Mass 1 but negative somewhere.** Series expansions of densities often integrate to 1 and still dip below 0 in a tail. Step 5 checks both.
- **Properties checked only at u = 0.** φ(0) = 1 holds for almost any mutation of a transform. Step 4 checks the modulus away from 0 too.
- **Boundary conditions skipped.** A function can solve L T = −1 inside the interval and still miss T = 0 at an end.
</failure-modes>

## Worked example

<example>
**A mutated stationary density.** For dX = −k X dt + s dW, the stationary density is normal with variance s²/(2k). A mutant uses variance s²/k. Substituting the mutant p into the stationary equation leaves the residual

R(x) = p(x) · k (s² − k x²)/(2s²).

At k = 2 and s = 1 it is 1/√π ≈ 0.564 at x = 0, −0.208 at x = 1, and exactly 0 at x = ±s/√k ≈ ±0.707. A check placed only at ±0.707 passes the mutant; the correct variance gives a residual of 0 at every x.

**A mutated transform.** From x₀ = 1 at k = 2, s = 1 and t = 1/2, the transition is normal with mean e^{−1} and variance v = (1 − e^{−2})/4 ≈ 0.2162, so φ(u) = exp(i u e^{−1} − v u²/2). It has φ(0) = 1, mean e^{−1} and variance v. A sign error gives exp(i u e^{−1} + v u²/2): it still has φ(0) = 1 and the right mean, but −φ″(0) = e^{−2} − v ≈ −0.081 is a negative second moment, implying variance −v ≈ −0.216, and |φ(1)| = e^{v/2} ≈ 1.114 > 1. The moment check and the modulus check of step 4 each reject it: it is not a characteristic function at all.

**A density that integrates to 1 and goes negative.** The Gram–Charlier expansion φ(x) [1 + (γ/6)(x³ − 3x)], with φ the standard normal density and skewness γ = 1, integrates to 1, yet it is negative for every x < −2.355; at x = −3 it equals −0.0089.
</example>

## Verify

<verify>
A `symbolic` record for the residual names the tool and the declared assumptions. A `special_cases` record lists each property checked, with its evaluation points, in `cases`. Both cite the script that computed them.
</verify>
