# Guessing

<purpose>
This experimental tactic prevents a formula from being accepted because it matches the very cases it was fitted to, or cases where every competing formula matches too.
</purpose>

## When to use

<trigger>
Use it when the answer is a sequence, constant or closed form and small cases can be computed exactly, or to digits whose accuracy `maths:computation` has stated: counts for small n, coefficients of an expansion, a constant to be identified, or a parameter dependence at exact points. When no case can be computed with known accuracy, ask `maths:computation` for that first.
</trigger>

## Procedure

<procedure>
1. **Compute small cases by a method independent of any guess:** exact integer or rational arithmetic, enumeration or brute force, never evaluation of a candidate formula. Script it under [reproducibility](../../../directions/reproducibility.md), and check the script on a case known by hand, under [controls](../../../directions/controls.md).
2. **Bound the growth from the problem's structure** before fitting anything. A crude upper or lower bound can rule out a whole class of guesses, and tells how far the computation must go to separate them.
3. **Fit on the first terms only.** A hypothesis with p free parameters is fitted on p terms, and every further computed term is held out. Draw hypotheses from polynomials, rational functions, linear recurrences with constant coefficients and linear recurrences with polynomial coefficients, and try them in increasing order of parameters, because fewer parameters leave more terms to test against.
4. **Test where rivals disagree.** A held-out term supports a guess only where some rival that matches every earlier term predicts a different value, because where both predict the same value the term cannot tell them apart. Before accepting a guess, fit a rival from another class to all the computed terms, such as the lowest-degree polynomial through them, and compute the next terms, where the two part. Repeat with each new rival until the guess has correctly predicted terms that a rival got wrong; if the guess and a rival never part within reach, record both as open conjectures.
5. **For a constant, look for an integer relation** between its digits and a basis of candidate constants. A search on D digits accepts a relation whose residual is at most 10^{−(D−1)} times the size of its coefficients, the error rounding to D digits can cause; accept it as a guess only if it keeps the same small coefficients as the digits increase. With m numbers known to D digits, chance alone is expected to produce a relation with coefficients of about 10^{D/m}, often a few times smaller, so coefficients near that size are noise. [The integer-relation example](../examples/integer-relations.md) shows a real relation and a spurious one.
6. **Check the survivor's special cases** with [limits](../../../directions/limits.md): the smallest cases, symmetries and any value known independently.
7. **Record and hand off.** Write the survivor as a `conjecture` labelled `undetermined`, with a `numerical` record naming the fitted terms, the held-out terms and the method. Write each refuting case as a `counterexample` claim with a certified `numerical` record and a `control`, a run in which the same program reproduces values known by hand, and send it to `maths:verification` for the alignment note the label rule requires; when the note returns, label the witness `true` and the refuted guess `false`. Every certified record gives each file it cites a `sha256`, as the ledger format requires. Hand the survivor to `maths:derivation` with the label it must reach.
</procedure>

## Failure modes

<failure-modes>
- **No terms held out:** a hypothesis fitted on every computed term, such as an interpolating polynomial, matches by construction and has been tested on nothing.
- **Held-out terms where rivals agree:** a guess and its rival both match, so the match is not evidence for either.
- **Circular data:** a case computed by evaluating the guess, or by a method that assumes it.
- **Noise taken for a relation:** an integer relation that appears at one precision and changes or grows its coefficients at the next.
- **A drifting statement:** cases computed for configurations the statement does not cover, mixed with cases it does. [Fidelity](../../../directions/fidelity.md) fixes the statement before the first case is computed.
</failure-modes>

## Worked example

<example>
**Question.** Into how many regions do the chords joining n points on a circle cut the disk?

**Fix the statement first.** Six points with three of their chords passing through the centre, such as (±1, 0), (0, ±1) and ±(3/5, 4/5), give 30 regions, while six points with no three chords through one interior point give 31. The count depends on the configuration unless the statement excludes three concurrent chords, so the conjecture is stated for points with no three chords through one interior point.

**Compute independently of any guess.** Points ((1 − s²)/(1 + s²), 2s/(1 + s²)) with rational s lie exactly on the unit circle. Every pair of chords is intersected in exact rational arithmetic, the configuration is checked to have every crossing on exactly two chords, and Euler's formula gives the regions inside the disk as E − V + 1, counting the circle's arcs and the chord pieces as edges. One random configuration for each n from 1 to 10 gives

| n | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Regions | 1 | 2 | 4 | 8 | 16 | 31 | 57 | 99 | 163 | 256 |
| 2^{n−1} | 1 | 2 | 4 | 8 | 16 | 32 | 64 | 128 | 256 | 512 |

**The tempting guess.** The first five counts double each time, so 2^{n−1}, fitted on n = 1 and 2, "passes" n = 3, 4 and 5. Stopping there reports a false formula.

**Bound the growth.** A new chord that crosses k earlier chords adds at most k + 1 regions, so the count is at most 1 + C(n, 2) + C(C(n, 2), 2), a polynomial of degree 4 in n. At n = 13 that bound is 3082 while 2^{12} = 4096, so the exponential guess must fail by n = 13 at the latest, before any count is computed.

**Test where a rival disagrees.** The quartic fitted on n = 1 to 5 is n⁴/24 − n³/4 + 23n²/24 − 3n/4 + 1, which equals C(n, 4) + C(n, 2) + 1. It matches 2^{n−1} at n = 1 to 5 as well, so those five terms cannot separate the two guesses. They first differ at n = 6, where the quartic predicts 31 and the exponential 32; the count is 31. The exponential is refuted, with the six points s = −3, −1/2, 0, 1/3, 1, 4 as its witness, and the quartic matches every held-out term, 31, 57, 99, 163 and 256. A cubic fitted on n = 1 to 4, n³/6 − n²/2 + 4n/3, predicts 15 at n = 5 against the count 16, so it fails even earlier.

**Hand off.** C(n, 4) + C(n, 2) + 1 goes to `maths:derivation` as a conjecture that must reach `true`, with the hint the growth bound already suggests: each interior crossing is fixed by four of the points, and each chord and each crossing adds one region. [The full ledger](../examples/circle-regions.md) records the definition, the refuted guess with its counterexample, and the surviving conjecture.
</example>

## Verify

<verify>
- The script that produced the cases reproduces them, and it was checked on a case known by hand.
- The guess's `numerical` record names disjoint fitted and held-out terms, the exact method with `method_family: enumeration` or another exact family, and `certified: true` only when the arithmetic was exact.
- At least one held-out term separates the guess from each rival that matched every term before it, and the guess was right there.
- Each refuted guess has a `counterexample_search` record in state `found` whose `witness` names a `counterexample` claim, and is labelled `false` only once that witness is `true`, with a `control` and the alignment note from `maths:verification`.
- The survivor stays a `conjecture` labelled `undetermined` until its proof returns, and the ledger validator passes.
</verify>
