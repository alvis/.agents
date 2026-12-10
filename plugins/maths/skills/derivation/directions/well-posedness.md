# Well-posedness

<purpose>
This experimental tactic stops a derivation from using a solution, a stationary law or a boundary behaviour before existence, uniqueness and attainability have each been shown.
</purpose>

## When to use

<trigger>
Before a step uses a solution of an SDE, a stationary or invariant law, an ergodic average, a rate of convergence to stationarity, or the behaviour of a process at a boundary of its state space. Coefficients that are not globally Lipschitz make the check essential rather than routine.
</trigger>

## Procedure

<procedure>
1. **Separate the questions.** Existence of a solution, its uniqueness (pathwise or in law), non-explosion, existence of an invariant law, uniqueness of that law, and the rate of convergence to it are separate claims, each with its own argument.
2. **Get a local solution.** Locally Lipschitz coefficients give a unique solution up to an explosion time. In one dimension, a Lipschitz drift together with a diffusion coefficient that is Hölder continuous of order ½, such as √x, still gives pathwise uniqueness (Yamada–Watanabe); with weak existence, this gives a unique strong solution.
3. **Rule out explosion and find an invariant law.** Find a Lyapunov function V ≥ 0 with V → ∞ at infinity and LV ≤ C − cV for constants C, c > 0. After localising, E V(X_t) ≤ V(x₀)e^{−ct} + C/c, so the solution does not explode, and by tightness at least one invariant law exists.
4. **Classify boundaries with Feller's test.** In one dimension, take the scale density s(x) = exp(−∫2μ/σ²), its integral S, and the speed density m(x) = 1/(σ²(x)s(x)). A boundary l is attainable exactly when ∫ₗ (S(x) − S(l)) m(x) dx is finite, which needs S(l) finite. An unattainable boundary needs no boundary condition; an attainable one needs a stated behaviour, absorbing or reflecting.
5. **Prove uniqueness of the invariant law separately,** usually by irreducibility: from every starting point the process reaches every open set, together with a minorisation on a sublevel set of V. A Lyapunov function never proves uniqueness on its own.
6. **State the rate.** A drift condition together with a minorisation on a sublevel set of V gives a geometric rate. State it with its constants, or say that no rate is claimed.
7. **Hand off** the dynamics to `maths:computation` for simulation from several initial points, including one in each region the boundary classification separated.
</procedure>

## Failure modes

<failure-modes>
- A Lyapunov function taken as a proof that the invariant law is unique.
- An invariant density found by solving the stationary Fokker–Planck equation without checking that it is normalisable, or that the process reaches it from the given start.
- A boundary condition imposed at an unattainable boundary, or omitted at an attainable one.
- Existence or uniqueness assumed from a formula when the drift is not Lipschitz; the drop-one-hypothesis sweep in [refutation](../../../directions/refutation.md) finds such cases.
- A convergence rate quoted without the minorisation it needs.
</failure-modes>

## Worked example

<example>
Take dX = (X − X³)dt + X dW.

1. **Lyapunov bound.** V = x² gives LV = 3x² − 2x⁴ ≤ 2 − V, because 4x² − 2x⁴ ≤ 2. So there is no explosion, and at least one invariant law exists.
2. **The boundary at 0.** Both coefficients vanish at 0, so from X₀ = 0 the solution stays at 0, and δ₀ is invariant. From x₀ > 0 the scale density is s(x) = e^{x²}/x², whose integral diverges at 0, so 0 is not attainable and X stays positive.
3. **An invariant law on each side.** On (0, ∞) the speed density is m(x) = e^{−x²}, which is integrable, so the half-normal law with density 2e^{−x²}/√π is invariant, with mean 1/√π = 0.5642 and second moment 1/2; its stationary Fokker–Planck residual is 0. Its mirror image is invariant on (−∞, 0).
4. **Uniqueness fails.** There are three ergodic invariant laws, δ₀ and the two half-normal laws, and every mixture of them is invariant. Irreducibility fails because no path crosses 0.

A simulation from x₀ = 0.5 settles at mean 0.563 and second moment 0.500, and from x₀ = −0.5 at mean −0.562. A claim of a unique stationary law justified by the Lyapunov bound alone is false here.

**Feller's test at a square-root boundary.** For dv = κ(θ − v)dt + ξ√v dB, the scale density near 0 behaves like v^{−2κθ/ξ²}, so 0 is attainable exactly when 2κθ < ξ². With κ = 1.5, θ = 0.04 and ξ = 0.5, 2κθ = 0.12 < ξ² = 0.25, so the variance reaches 0, and any formula or scheme that needs v > 0 must say what happens there.
</example>

## Verify

<verify>
- The hypothesis use map of [statement fidelity](../../../directions/fidelity.md) shows a use site for irreducibility in every claim that an invariant law is unique, and for the Lyapunov bound in every non-explosion claim.
- Existence, uniqueness, the invariant law, its uniqueness and the rate are separate claims, or the statement says which it omits.
- A `symbolic` record holds the stationary Fokker–Planck residual, from [generator and transform consistency](../../../directions/consistency.md), and the boundary classification is written with the integral it evaluated.
- The simulation from several initial points comes back from `maths:computation` as its own record.
</verify>
