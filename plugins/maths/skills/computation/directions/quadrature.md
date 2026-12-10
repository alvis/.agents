# Quadrature by structure

<purpose>
This experimental tactic prevents trusting a quadrature result, and its error estimate, when the rule's nodes never saw the part of the integrand that matters.
</purpose>

## When to use

<trigger>
Use it whenever an integral is computed numerically, including inside other tactics, such as the inversion integral of a transform or an expectation evaluated by quadrature. Sums of random samples belong to the [error budget](error-budget.md) and [variance reduction](variance-reduction.md).
</trigger>

## Procedure

<procedure>
1. Inspect the integrand before choosing a rule. Locate where its mass sits and on what scale, every endpoint or interior singularity, every kink or jump (a payoff max(·, 0), an absolute value, a piecewise definition), oscillation and its frequency relative to the interval, and infinite ranges with their tail decay.
2. Split the interval at every kink, jump and peak, and choose the integration window so the mass fills it rather than hides in it. A breakpoint helps only if every resulting piece still lets the rule see its mass.
3. Remove endpoint singularities by a substitution, such as x = u² for x^{−1/2}, or use a double-exponential (tanh–sinh) rule, which tolerates algebraic and logarithmic endpoint singularities. Map infinite ranges to finite ones, or truncate them with a computed bound on the tail left out.
4. For strong oscillation, integrate between consecutive zeros and accelerate the alternating series of pieces, or use a rule built for the oscillatory weight.
5. Check the rule's error estimate with a second rule of different construction, such as Gauss–Legendre against tanh–sinh, or an adaptive rule against a fixed composite one, and with closed-form anchors from the [shared limits tactic](../../../directions/limits.md). A rule's estimate measures disagreement among its own nodes, so it is blind to whatever they all missed.
6. Record the rule, the breakpoints, the window, the requested tolerance, the evaluation count and both rules' results.
</procedure>

## Failure modes

<failure-modes>
- **A narrow peak never sampled.** An adaptive rule returns 0 with a claimed error of 0, because every node agreed.
- **An error estimate across a discontinuity.** The rule converges slowly and its estimate is optimistic until the jump is a breakpoint.
- **A breakpoint that splits the peak but not the sampling problem.** One side is still too wide for the rule to find the mass.
- **Truncating an infinite range** without bounding the tail left out.
</failure-modes>

## Worked example

<example>
**A missed peak.** The integral of exp(−100(t − 70.3)²) over [0, 1000] is √(π/100) = 0.1772454. Adaptive Gauss–Kronrod returns 0.0 with an estimated error of 0.0. Given the peak's location as a breakpoint it returns 0.0886: the piece [0, 70.3] is right, but the piece [70.3, 1000] returns 1.5 × 10⁻⁴⁴, because that piece is still too wide for the first nodes to land on the half-peak. Over the window [60, 80], outside which the mass is below 10⁻⁴⁰⁰⁰, it returns 0.17724538509055, correct to about 10⁻¹⁵.

**A kink.** The integral of |x − 1| eˣ over [0, 2] is 2e − 2 = 3.4365637. Gauss–Legendre over the whole interval has errors 1.1 × 10⁻¹, 3.1 × 10⁻², 8.2 × 10⁻³, 2.1 × 10⁻³ and 5.4 × 10⁻⁴ with 4, 8, 16, 32 and 64 nodes, falling only like n⁻². Split at x = 1, the error is 1.5 × 10⁻⁸ with 4 nodes per piece and at rounding level from 8.

**An endpoint singularity.** The integral of log(x)/√x over [0, 1] is −4. Gauss–Legendre with 64 nodes is still off by 0.17. The substitution x = u² turns it into ∫ 4 log u du, whose remaining logarithmic singularity leaves an error of 6.1 × 10⁻⁴ at 64 nodes. A tanh–sinh rule reaches an error of 4.4 × 10⁻¹⁶ with 67 evaluations.
</example>

## Verify

<verify>
The claim gains a `numerical` record, `method_family: deterministic-numerics`, whose `method` names both rules, whose `config` lists the breakpoints, window, tolerances and evaluation counts, whose `tolerance` is agreement of the two rules within the error budget, and whose `observed` gives both results. A recorded check that is independent of the author goes through `maths:verification`, by the [workflow's hand-offs](../../../directions/WORKFLOW.md#hand-offs).
</verify>
