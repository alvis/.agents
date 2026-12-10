# Moments

<purpose>
This experimental tactic stops a derivation from using a moment that does not exist, or a moment closure that is not exact, as though it were exact.
</purpose>

## When to use

<trigger>
A step derives moment ODEs or recursions, truncates a moment hierarchy, or uses E[Xⁿ] or E e^{uX} in a later step, including as a variance, a normalising constant or a payload for inference.
</trigger>

## Procedure

<procedure>
1. **Test closure.** Apply the generator to xⁿ. If L maps every polynomial of degree at most n to a polynomial of degree at most n, the hierarchy closes and the moment equations up to order n are exact. If L xⁿ has degree above n, the hierarchy does not close, and every closure, Gaussian or otherwise, is an approximation: record the result as kind `approximation` and name the relation imposed.
2. **Prove existence before use.** A moment equation obtained by applying Dynkin's formula to xⁿ assumes E|X|ⁿ < ∞ and a licence for the localisation, as [interchange](interchange.md) describes. Prove finiteness first, from a Lyapunov bound, from linear growth of the coefficients on a finite horizon, or from the tail of the stationary density.
3. **Read existence from the tail index.** If the stationary density decays like |x|^{−α}, then E|X|ⁿ < ∞ exactly when n < α − 1. Take α from the density, never from the moment equations.
4. **Check that a fixed point is a moment.** A stationary solution of the moment equations is the stationary moment only if that moment exists. When it does not, a closed hierarchy can still have a finite fixed point, even a negative one for an even moment; the sign of the growth rate in the equation for that order tells which case holds.
5. **Find explosion times.** For exponential moments, find T*(u) = sup{t : E e^{uX_t} < ∞}; in an affine model the Riccati blow-up of [affine structure](affine.md) gives it. Record the orders n for which E|X_t|ⁿ is finite, because inference needs them.
6. **Hand off** a moment that needs a simulated check to `maths:computation`, stating the discrepancy between the candidate values the check must separate. Computation keeps its half-width below half of it, so the result cannot sit equally close to both.
</procedure>

## Failure modes

<failure-modes>
- Disguised non-closure: a closure relation imposed silently, so an approximation passes as exact.
- A fixed point of the moment equations taken as a moment that is infinite.
- A moment equation derived by Dynkin's formula without localisation, which can produce finite equations for infinite moments.
- Existence judged from a simulation, whose sample moments are always finite.
</failure-modes>

## Worked example

<example>
**A hierarchy that does not close.** For dX = −X³dt + dW:

1. L x² = 1 − 2x⁴ and L x⁴ = 6x² − 4x⁶, so each equation brings in a higher moment.
2. Stationarity of the first gives E X⁴ = 1/2 exactly, but E X² stays undetermined.
3. Gaussian closure imposes E X⁴ = 3(E X²)² and gives E X² = 1/√6 = 0.4082.
4. The stationary density is proportional to e^{−x⁴/2}, so the exact value is E X² = √2 Γ(3/4)/Γ(1/4) = 0.4780.

The closure is off by 0.070. A simulated check that separates the two candidates needs a half-width below 0.035.

**A hierarchy that closes around a missing moment.** For dX = −θX dt + σ√(1 + X²) dW:

1. L x² = σ² + (σ² − 2θ)x² and L x⁴ = 6σ²x² + (6σ² − 4θ)x⁴, so the hierarchy closes.
2. With θ = σ = 1, the fixed point is E X² = 1 and E X⁴ = −3, which is impossible for a fourth moment.
3. The stationary density is proportional to (1 + x²)^{−2}, so α = 4 and E|X|ⁿ is finite only for n < 3: E X² = 1 is right, and E X⁴ = ∞.
4. From X₀ = 0 the fourth-moment equation has growth rate 6σ² − 4θ = 2 > 0, and m₄(5) ≈ 2.2 × 10⁴: finite at each time, unbounded as time grows.

With θ = 2 instead, α = 6, the growth rate is −2, and the fixed point E X² = 1/3 and E X⁴ = 1 matches the density.
</example>

## Verify

<verify>
- Each moment's existence is its own claim in `depends_on`, citing the tail index or Lyapunov bound that proves it.
- A `special_cases` record lists a parameter value on each side of every existence threshold.
- A closure is recorded as kind `approximation`, naming the relation imposed.
- A simulated comparison from `maths:computation` states the discrepancy it was sized to resolve.
</verify>
