# Certified numerics

<purpose>
This experimental tactic prevents a floating-point estimate from being reported as a guarantee of a count, an existence, a uniqueness, a sign or a bound.
</purpose>

## When to use

<trigger>
Use it when a claim needs a guaranteed number of roots in a region, the existence or uniqueness of a solution in a box, the sign of a quantity, or a rigorous bound; and when a `numerical_result` or `counterexample` claim should reach the label `true` through computation. An estimate that only has to meet an error budget belongs to the other tactics.
</trigger>

## Procedure

<procedure>
1. Represent the input exactly, as rationals or as intervals that contain the true data. A decimal constant parsed into double precision has already changed the problem.
2. Count before locating. Use a counting invariant that is exact in exact arithmetic: a Sturm sequence for the real roots of a polynomial in an interval, Descartes' rule of signs for a bound, or the argument principle with a rigorously enclosed winding number for analytic functions.
3. Enclose each root. Bisect with exact sign evaluation, or use interval Newton: for a box X with midpoint m and an enclosure F′(X) of the derivative that excludes 0, N(X) = m − f(m)/F′(X). If N(X) lies inside X, X holds exactly one root; if N(X) misses X, it holds none; otherwise intersect and repeat. For systems use the Krawczyk operator in the same way.
4. Round outward: every interval operation rounds its lower end down and its upper end up, through an interval library or exact rationals. Any step evaluated in plain floating point, such as an exp called from the standard library, breaks the chain unless that call returns a validated enclosure.
5. Report three things separately: existence (each box holds a root), uniqueness (each holds exactly one) and completeness (the count from step 2 equals the number of boxes).
</procedure>

## Failure modes

<failure-modes>
- **"Found all roots" from a solver that finds some.** Multistart and companion-matrix solvers give no completeness guarantee; only a count does.
- **Outward rounding switched off,** or one library call in plain floating point inside an otherwise validated chain.
- **Input rounded before certification.** The certificate then holds for a different problem.
- **A derivative enclosure that contains zero,** near a multiple or clustered root. Interval Newton cannot conclude; subdivide, or settle the count first and separate the roots by exact sign evaluation.
</failure-modes>

## Worked example

<example>
The polynomial x² − 2x + 1 − 10⁻²⁰ has the two roots 1 ± 10⁻¹⁰.

**Floating point cannot pose the problem.** The constant 1 − 10⁻²⁰ rounds to exactly 1.0 in double precision, so the stored polynomial is (x − 1)², with a double root. A companion-matrix solver returns 1.00000001 and 0.99999999: each off by about 10⁻⁸, a hundred times the true distance of the roots from 1. Nothing in its output signals this.

**Count in exact rationals.** The Sturm sequence is p, p′ = 2x − 2, and the constant 10⁻²⁰. At x = 0 the signs are (+, −, +), two changes; at x = 1 they are (−, 0, +), one change; at x = 2 they are (+, +, +), none. So p has exactly two roots in (0, 2], one in (0, 1] and one in (1, 2].

**Enclose in exact rationals.** Interval Newton on X = [1 + 0.6 × 10⁻¹⁰, 1 + 1.5 × 10⁻¹⁰]: the derivative enclosure [1.2 × 10⁻¹⁰, 3 × 10⁻¹⁰] excludes 0, and N(X) lies inside X, so X holds exactly one root. Iterating shrinks the width to 5.1 × 10⁻¹², 5.1 × 10⁻¹⁴, 2.8 × 10⁻¹⁸ and 4.2 × 10⁻²⁷, each box still containing 1 + 10⁻¹⁰. Since p is symmetric about 1, the mirror box [1 − 1.5 × 10⁻¹⁰, 1 − 0.6 × 10⁻¹⁰], with derivative enclosure [−3 × 10⁻¹⁰, −1.2 × 10⁻¹⁰], is certified the same way, with the same widths, around 1 − 10⁻¹⁰. Each box holds a root and only one, and two boxes match the Sturm count of two, so existence, uniqueness and completeness are all certified.

**Control.** The same program, unchanged, counts no real root for x² − 2x + 1 + 10⁻²⁰, and for x² − 2x + 1 − 9 × 10⁻²⁰, with planted roots 1 ± 3 × 10⁻¹⁰, it counts two and encloses 1 + 3 × 10⁻¹⁰ in a box of width 1.3 × 10⁻²⁶ after four steps from [1 + 1.8 × 10⁻¹⁰, 1 + 4.5 × 10⁻¹⁰]. A program that miscounted or lost a root would fail one of these.
</example>

## Verify

<verify>
The claim gains a `numerical` record with `certified: true`, `method_family: interval` when validated enclosures produced it or `symbolic` when exact computer algebra did, `config` naming the region and arithmetic, and `observed` giving the count and the final boxes. Set `certified: true` only when every step of the chain was exact or validated. Supply a control, under the [shared controls tactic](../../../directions/controls.md): a run of the same program that reproduces a known count or encloses a planted root. The certified record alone does not make the claim `true`; route d of [the ledger rules](../../../templates/claims.md#rules) also needs an alignment review that only `maths:verification` writes. Until it records one, the claim stays `undetermined`, with an `open` line naming that review.
</verify>
