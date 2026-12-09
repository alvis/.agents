# Itô calculus

<purpose>
This experimental tactic stops Itô, generator and jump computations from dropping a covariation, a Stratonovich correction, a local-time term or part of a jump, or from confusing a random hazard with its mean.
</purpose>

## When to use

<trigger>
A step applies Itô's formula or the product rule, writes a generator, converts a Stratonovich integral, applies a function that is not twice differentiable to a semimartingale, or works with jumps, intensities, hazards or Cox processes.
</trigger>

## Procedure

<procedure>
1. Check that every integrand is adapted to the filtration the derivation named. An integrand that uses a later value, such as a quantity fixed at the end of the period, is not an Itô integrand.
2. Write the full covariation matrix of the driving noise, d⟨Wⁱ, Wʲ⟩ = ρᵢⱼ dt, and the second-order term of Itô's formula as ½ Σᵢⱼ ∂ᵢ∂ⱼf d⟨Xⁱ, Xʲ⟩. Write every cross term, even one you expect to vanish.
3. Convert a Stratonovich equation to Itô form before taking expectations: dX = b dt + σ(X)∘dW has Itô drift b + ½σσ'. The expectation of a Stratonovich integral is not zero in general.
4. For f that is not C², such as |x| or (x − K)⁺, use the Tanaka–Meyer formula, f(X_t) = f(X₀) + ∫f'₋(X)dX + ½∫L_t^a f''(da), where L^a is the local time at a. Its local-time term is exactly what the naive formula drops.
5. For jumps with intensity measure ν(dz), write the jump part of the generator as the full difference ∫(f(x + z) − f(x))ν(dz). When the process is driven by the compensated jump measure, subtract f'(x)z inside the integral, matching the compensator in the drift. A Taylor expansion of the difference is an approximation and must say so.
6. For hazards and Cox processes, keep the expectation outside the exponential: survival is E exp(−∫λ_s ds), which differs from exp(−∫E λ_s ds) whenever λ is random. A Cox count with integrated intensity Λ has Var N = E Λ + Var Λ, so it is over-dispersed whenever Λ is random.
7. Check the result as [generator and transform consistency](../../../directions/consistency.md) describes: substitute it into its backward or forward equation and evaluate the residual at points where it cannot vanish trivially, with a nonzero correlation and, where jumps occur, a test function that is not a polynomial of degree at most 2, because a second-order truncation of the jump term is exact for those.
</procedure>

## Failure modes

<failure-modes>
- A dropped ρσ₁σ₂ cross term, which every check misses when the test case has ρ = 0.
- Itô's formula applied to |x| or (x − K)⁺ as if f'' = 0, which drops the local time.
- A jump term written as f'(x)z + ½f''(x)z², which is exact only for polynomials of degree at most 2.
- The hazard Jensen trap: E exp(−∫λ) replaced by exp(−∫E λ).
- A Cox count treated as Poisson, which understates its variance and every interval built on it.
- A non-adapted integrand, which makes the "Itô integral" anticipate its own noise.
</failure-modes>

## Worked example

<example>
**A cross term.** Let dX = σ₁X dW¹ and dY = σ₂Y dW² with d⟨W¹, W²⟩ = ρ dt.

1. The product rule with the covariation term gives d(XY) = X dY + Y dX + ρσ₁σ₂XY dt, so E[X_tY_t] = x₀y₀e^{ρσ₁σ₂t}.
2. With ρ = 0.5, σ₁ = 0.2, σ₂ = 0.3 and t = 1 this is 1.030455 x₀y₀; a simulation of 2,000,000 paths gives 1.03050 ± 0.00033.
3. Dropping the cross term gives exactly x₀y₀. The generator residual of u(t, x, y) = xy e^{ρσ₁σ₂(T−t)} is 0 with the cross term and −ρσ₁σ₂u without it, so the residual check of step 7 catches the error at any nonzero ρ.

**Local time.** For Brownian motion from 0, E|W_t| = √(2t/π), which is 0.7979 at t = 1. Itô's formula with f'' = 0 away from the origin predicts E|W_t| = 0. Tanaka's formula |W_t| = ∫sign(W)dW + L_t⁰ restores the missing mass: E L_t⁰ = √(2t/π).

**Stratonovich.** ∫₀¹ W∘dW = W₁²/2 has mean 1/2, while ∫₀¹ W dW = (W₁² − 1)/2 has mean 0. The difference is ½⟨W⟩₁, the correction of step 3.

**The full jump difference.** Let X be compound Poisson with rate λ = 2 and N(0, 1) jumps, X₀ = 0, and f(x) = x⁴.

1. The full difference gives E[(x + Z)⁴ − x⁴] = 6x² + 3, so d/dt E X_t⁴ = λ(6E X_t² + 3) with E X_t² = λt. Hence E X_t⁴ = 3(λt + (λt)²), which is 0.72 at t = 0.1.
2. The second-order truncation keeps only 6x², drops E Z⁴ = 3, and predicts 3(λt)² = 0.12, six times too small.

**A random hazard.** Let the intensity be 0 or 2 with probability ½ each, constant over [0, 1]. Survival to time 1 is E e^{−λ} = (1 + e^{−2})/2 = 0.5677, not e^{−E λ} = e^{−1} = 0.3679. The count N, Poisson(λ) given λ, has E N = 1 but Var N = E λ + Var λ = 2.
</example>

## Verify

<verify>
- A `symbolic` record holds the generator residual with its evaluation points and the assumptions declared to the tool, from [generator and transform consistency](../../../directions/consistency.md).
- The residual check was shown, as [controls for checkers](../../../directions/controls.md) describes, to flag a planted removal of the cross term or of the Itô correction.
- A `special_cases` record includes a nonzero correlation, the kink of any non-smooth function, and, where jumps occur, a test function that is not a polynomial of degree at most 2.
</verify>
