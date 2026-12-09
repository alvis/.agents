# Domain ledger

<purpose>
This experimental tactic stops a derivation from gaining spurious solutions or losing real ones when it divides, squares, takes logarithms or roots, inverts a formula or changes variables.
</purpose>

## When to use

<trigger>
A step divides or cancels a factor, squares or raises to an even power, takes a logarithm, root, modulus or inverse function, changes variables, or substitutes one parameter for another. A step that only adds, multiplies by a nonzero constant or expands a product is equivalent everywhere and needs no domain line.
</trigger>

## Procedure

<procedure>
1. Write the starting domain: every variable and parameter with its constraint, including the constraints the expressions impose themselves. A square root's argument is non-negative, a logarithm's argument is positive, a denominator is nonzero.
2. Give every step a domain line and its relation to the line before: equivalent on the stated domain, implied only (so every candidate must be re-checked at the end), or equivalent only on a named subdomain.
3. At each division or cancellation, record the excluded set where the factor vanishes, and solve the problem on that set separately.
4. At each square, even power or modulus, mark the step implied only and record the sign condition it dropped. At each logarithm or root, record the positivity it needs. On signed quantities use log|x|, √(x²) = |x| and a case split, never log(xy) = log x + log y, which needs x > 0 and y > 0.
5. Record multiplicity: a factor cancelled or squared changes the multiplicity of a root or a singularity, which matters for later expansions and residues.
6. Carry every parameter constraint through every substitution, and rewrite it in the new variables. A parameter recovered by inverting a formula inherits the inverse function's domain.
7. At the end, substitute every candidate into the original statement, not into a transformed line, and write the final domain line into the claim's `domain`.
</procedure>

## Failure modes

<failure-modes>
- Squaring introduces a root that the original rejects. It stays invisible until candidates are substituted into the original rather than into the squared equation.
- Dividing by an expression that can vanish loses the solutions where it does: x² = x divided by x leaves x = 1 and drops x = 0.
- A logarithm rule applied to signed quantities loses solutions: log(x²) = 2 has solutions x = ±e, but rewriting it as 2 log x = 2 keeps only e.
- A cancellation hides an excluded point: (x² − 1)/(x − 1) = 2 simplifies to x + 1 = 2, whose solution x = 1 is excluded, so the equation has no solution at all.
- A parameter inversion applied outside its range returns a number with no meaning instead of an error, as in the worked example.
- The claim's `domain` records the domain of the last convenient formula rather than the domain on which the statement was proved.
</failure-modes>

## Worked example

<example>
**A spurious root.** Solve √(x + 2) = x.

1. Domain line: x + 2 ≥ 0, and the right side equals a square root, so x ≥ 0. Together, x ≥ 0.
2. Square both sides: x + 2 = x². This step is implied only, because squaring dropped the condition x ≥ 0.
3. Solve: x² − x − 2 = (x − 2)(x + 1) = 0, with candidates 2 and −1.
4. Substitute into the original: √4 = 2 holds; √1 = 1 ≠ −1 fails, and −1 also violates the domain line.

The solution set is {2}. Skipping step 4 reports {−1, 2}.

**A parameter inversion.** An Ornstein–Uhlenbeck process sampled at spacing Δ has lag-one autocorrelation ρ = e^{−kΔ} and stationary variance V = s²/(2k), so k = −(log ρ)/Δ and s = √(2kV).

1. Domain line of the inversion: 0 < ρ < 1 and V > 0, which gives k > 0 and s > 0.
2. With Δ = 0.25, ρ = 0.6 and V = 0.25, it gives k = 2.0433 and s = 1.0108; substituting back recovers ρ = 0.6 and V = 0.25.
3. An estimate ρ = −0.3 lies outside the domain, since no k > 0 gives a negative autocorrelation, yet a formula coded as −(log|ρ|)/Δ returns k = 4.8159 without complaint.
4. An estimate ρ = 1.02 gives k = −0.0792, and then s = √(2kV) is not real.

Each out-of-domain case means the model or the estimate is wrong, and the derivation says so instead of returning a number.
</example>

## Verify

<verify>
- Every candidate was substituted into the original statement, and each rejection is written with its reason.
- The claim's `domain` equals the final domain line, parameter constraints included, and every excluded set is either solved separately or stated as excluded.
- A `special_cases` record lists the excluded points and boundary values checked. A computer-algebra solve of the original statement goes in a `symbolic` record, run as [identity checking](../../../directions/identities.md) describes, with the assumptions declared to the tool.
</verify>
