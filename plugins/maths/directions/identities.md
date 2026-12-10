# Identity checking

<purpose>
This experimental tactic prevents a false identity from passing because it was tested only where it happens to hold, and a true one from being rejected because a simplifier gave up.
</purpose>

## When to use

<trigger>
An algebraic, special-function or symbolic identity is claimed, or a residual should vanish identically: a generator residual, or the difference between two derivations of the same quantity. A comparison of two numbers computed to finite precision is a numerical check with an error budget, not an identity check.
</trigger>

## Procedure

<procedure>
1. **Declare the domain and assumptions**: real or complex variables, signs, integrality, and which branch of each multivalued function.
2. **Simplify the difference.** Ask a computer algebra system to simplify left side minus right side under exactly the declared assumptions, and read the result three ways:
   - 0: the check passed; record the tool and the assumptions;
   - a non-zero closed form: evaluate it at one point to confirm it is not zero in disguise;
   - unchanged or unsimplified: inconclusive, which is never evidence that the identity is false.
3. **Evaluate at chosen points.** Use exact rational arithmetic for polynomial and rational identities, and multiprecision arithmetic for transcendental ones. Spread the points over the domain, and add points near every boundary and singularity and on both sides of every branch cut. Integers and other special values alone prove little: sin(πx) · g(x) = 0 holds at every integer for any g, and fails at x = 1/2 whenever g(1/2) ≠ 0.
4. **Bound the miss probability for polynomials.** A non-zero polynomial of total degree d vanishes at a uniformly random point of Sⁿ with probability at most d/|S|, by the Schwartz–Zippel lemma. With d = 10 and |S| = 10⁶, one point misses a false identity with probability at most 10⁻⁵, and k independent points at most 10^{−5k}. The bound holds only for polynomials.
5. **Set tolerances from the working precision.** In double precision, accept a residual up to n · u · Σ|terms|, with u = 2⁻⁵³ ≈ 1.1 × 10⁻¹⁶ and n the number of terms summed, because that is the worst-case rounding error of such a sum, plus each term's own evaluation error, because a true identity whose terms are computed inexactly leaves that error in the residual: for a library function documented to k units in the last place, k · 2u · |term|, and for a term computed by series, quadrature or iteration, its truncation bound. In p-digit arithmetic, accept up to 10^{−(p−g)} times the largest term, where g guard digits absorb the rounding accumulated while evaluating each side. A habitual tolerance such as 10⁻⁶ hides errors smaller than itself, and one far below the rounding bound reports rounding as failure.
6. **Prove what evaluation only supports.** Points passing while simplification stays inconclusive is evidence, not proof. Prove the identity another way: a derivative that vanishes on a connected domain together with one value there, or both sides satisfying the same differential equation or recurrence with the same initial data.
</procedure>

## Failure modes

<failure-modes>
- **Special points only.** Integers, zeros of a factor, or points with one coordinate 0 satisfy many false identities. Step 3's spread of points catches them.
- **A branch cut seen from one side.** Every test point lies on the same side of a cut, so a jump across it goes unseen. Step 3 requires both sides.
- **Undeclared assumptions.** The simplifier silently assumed positivity, or refused to simplify without it. Step 1 makes the assumptions part of the record.
- **"Undecided" read as false.** An unsimplified result is a limit of the tool, not a counterexample.
- **A tolerance from habit.** Step 5 sets it from the precision instead.
</failure-modes>

## Worked example

<example>
**A domain error that a one-sided test misses.** The claim is arctan(x) + arctan(1/x) = π/2 for every real x ≠ 0.

1. SymPy 1.14's `simplify` returns the sum unchanged, both with no assumptions and with x declared positive: inconclusive.
2. At x = 3/7, 5/2 and 1/1000, evaluated to 20 digits, the residual is 0 to working precision. Every point is positive.
3. At x = −1/1000 and x = −5/2 the residual is −π. The points ±1/1000 straddle the singularity at 0, where the sum jumps by π.
4. Proof: the derivative of the sum is 1/(1 + x²) − 1/(1 + x²) = 0 on each of (0, ∞) and (−∞, 0), so the sum is constant on each; at x = 1 it is π/2 and at x = −1 it is −π/2.

The identity holds exactly on x > 0 and fails by π for every x < 0, so the claim as stated is false and its repair restricts the domain to x > 0.

**A false polynomial identity that vanishes on special points.** (a² + b²)(c² + d²) = (ac − bd)² + (ad + bc)² is true. Its variant with (ad − bc)² in place of (ad + bc)² is false: the difference between the two sides is 4abcd, which vanishes whenever any variable is 0, so test points with a zero coordinate pass the false variant. Three random points from {0, …, 10⁶ − 1}⁴ all reject it, and since the difference has degree 4, a single random point misses it with probability at most 4 × 10⁻⁶.
</example>

## Verify

<verify>
A `symbolic` record names the `tool` and lists the declared `assumptions`, in state `passed`, `failed` or `inconclusive`. The script that evaluated the points, with their coordinates and the tolerance it used, is cited as evidence.
</verify>
