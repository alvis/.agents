# Asymptotics

<purpose>
This experimental tactic stops an approximation from being wrong at leading order or from being used outside the region where its remainder is small.
</purpose>

## When to use

<trigger>
A step expands, linearises, truncates or drops a term because a parameter is small or large: perturbation and small-noise expansions, small- or long-time behaviour, Laplace's method, saddle points, or a cumulant expansion. An exact rearrangement has no remainder and belongs to the [domain ledger](domain-ledger.md) instead.
</trigger>

## Procedure

<procedure>
1. Nondimensionalise. Rescale every variable by its natural unit so that the small parameter ε is a pure number, and say what it compares, such as the ratio of two timescales. A dimensional parameter is neither small nor large until it is compared with something in the same units. Check the units as [limits and special cases](../../../directions/limits.md) describes.
2. Write the expansion to the order kept, with an explicit remainder, f = f₀ + εf₁ + O(ε²), and bound the constant in the remainder where you can. Say whether the series converges or is only asymptotic.
3. State the validity region: the range of every other variable over which the remainder stays uniformly small. Look for:
   - secular terms, whose coefficients grow with time, so that a regular expansion holds only while t ≪ 1/ε;
   - boundary or interior layers, where a derivative grows large enough that the dropped term is no longer small;
   - non-uniformity near a singular point of the leading term.
4. For Laplace's method on ∫g(t)e^{λh(t)}dt as λ → ∞, check that the maximiser t₀ of h is interior, that h''(t₀) < 0, and that g(t₀) ≠ 0. If g(t₀) = 0, expand g to its first nonzero term. If t₀ is an endpoint, use the endpoint form, whose leading term is half the interior one when h'(t₀) = 0 and of a different order when h'(t₀) ≠ 0. If h''(t₀) = 0, expand h to its first nonzero even-order term.
5. For a divergent asymptotic series, truncate near the smallest term. Terms past it make the approximation worse.
6. Where an exact or reliable value exists at a few parameter values, check that the remainder divided by ε raised to the predicted order settles to a constant as ε shrinks.
7. Hand off the expansion to `maths:computation` for a refinement study across the edge of the validity region, stating as the discrepancy to resolve the remainder size the expansion predicts there.
</procedure>

## Failure modes

<failure-modes>
- A regular expansion carried to times of order 1/ε, where a secular term dominates.
- A leading term that is zero or wrong because the amplitude vanishes at the maximiser, or because the maximiser lies on the boundary.
- An asymptotic series summed to many terms as though it converged.
- An expansion checked at one parameter value, where an erroneous term happens to be small. Check the remainder's scaling across several values.
- The result recorded as an `identity` or `theorem` instead of an `approximation`.
</failure-modes>

## Worked example

<example>
**A vanishing amplitude.** Take I(λ) = ∫t²e^{−λt²}dt over ℝ. The exponent −t² has its interior, non-degenerate maximiser at 0, but the amplitude g(t) = t² vanishes there, so the naive leading term g(0)√(π/λ) is 0. Step 4 expands g to its first nonzero term, which here is g itself, and gives I(λ) = √π/(2λ^{3/2}), 8.862 × 10⁻⁴ at λ = 100. Quadrature agrees to 10 digits.

**A remainder order.** Laplace's method on Γ(λ + 1) = ∫₀^∞ t^λ e^{−t} dt gives √(2πλ)(λ/e)^λ with relative remainder 1/(12λ) + O(λ⁻²). Step 6 measures the remainder times λ: 0.08392, 0.08365, 0.08350 and 0.08342 at λ = 5, 10, 20 and 40, settling to 1/12 = 0.08333. Order and constant are confirmed.

**A secular term.** For dX = −εX dt, E X_t = x₀e^{−εt}. The first-order expansion x₀(1 − εt) has relative error below 1% only while εt < 0.135, and at εt = 1 it predicts 0, a relative error of 100%. The validity region is t ≪ 1/ε, not merely ε ≪ 1.

**A divergent series.** E(ε) = ∫₀^∞ e^{−t}/(1 + εt) dt has the asymptotic series Σ(−1)ⁿn!εⁿ. At ε = 0.1 the integral is 0.915633. The smallest terms are those for n = 9 and 10, each 3.6 × 10⁻⁴; truncating after n = 9 leaves an error of 1.8 × 10⁻⁴. Truncating after n = 20 leaves 0.016, and after n = 30 the partial sum is 200.
</example>

## Verify

<verify>
- The claim is kind `approximation`, with the remainder's order in `statement` and the validity region in `domain`.
- A `special_cases` record, written as [limits and special cases](../../../directions/limits.md) describes, lists the limits checked, including one approached along a path into the edge of the validity region.
- The remainder-scaling check of step 6 is cited as evidence, and the refinement study comes back from `maths:computation` as its own record.
</verify>
