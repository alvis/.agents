# Escalation and stuck handling

<purpose>
This experimental tactic prevents retrying a failed approach unchanged, and a weaker result quietly taking the place of the target.
</purpose>

## When to use

<trigger>
An attempt has failed or stalled, and you are deciding what to try next: a derivation loops, a series will not close, a solver will not converge, a search finds nothing, or an estimator will not fit. Before the first attempt, use only step 1 and step 2.
</trigger>

## Procedure

<procedure>
1. **State the stop rule before starting**: the budget in time, runs or attempts, and the label the target must reach. Write it into the plan or into the claim's `open` line, so that stopping is a rule, not a mood.
2. **Start with the cheapest loop that has a sharp external check**: small cases computed exactly, an identity checked by a computer algebra system, a simulation at a parameter where the answer is known. A loop whose failure you can see beats a deeper one whose failure you cannot.
3. **Write the stuck signature after each failed attempt**: the specific object where it stopped, such as the term that will not close, the step that has no justification, or the parameter where the solver diverges, together with what the attempt tried. "It did not work" is not a signature.
4. **Retry only after an input changes**: a different representation, a new lemma, a weaker target, more precision, or a different method family. An attempt with no changed input reruns a known failure.
5. **Diversify before adding structure.** Try the other representations of the problem before building machinery on one of them. For a stochastic quantity, these are the moment equations, the stationary or transition density, the transform, a pathwise or coupling argument, and a change of measure.
6. **Escalate a signature that survives a change of representation.** When the same signature returns from two different representations, the obstacle is likely in the problem rather than in a method, because two routes that share no steps have met the same wall. Send it to `maths:investigation` with the signature for reframing, or ask the user.
7. **Salvage weaker results as separate claims.** A bound or special case proved along the way becomes its own claim with its own label in [the claim ledger](claims.md); the target keeps its own label and stays open.
8. **Scale rigour to the stakes.** A claim others will build on goes through full verification; an exploratory guess can stay `undetermined` at low cost.
9. **Stop by the rule and abstain.** When the stop rule fires, leave the target `undetermined`, make `open` name the stuck signature and what would get past it, and record the stopped line as a negative result.

Experimental element: between attempts, write a short lessons note recording what the attempt revealed beyond its signature, and have the next attempt read it before starting.
</procedure>

## Failure modes

<failure-modes>
- **The same approach, retried unchanged.** Two consecutive attempts share a signature and nothing changed between them. Step 4 forbids the second.
- **A weaker result in the target's place.** The report states a bound where the target was an equality, or a special case where it was general. Compare the reported claim's statement with the target's word for word.
- **A vague signature.** "Algebra got messy" cannot be compared across attempts, so repeats go unnoticed.
- **A stop rule set after the fact.** The line stops when it becomes tedious, or never. Step 1 fixes the rule before the work.
- **Abandonment without a record.** The obstruction is lost and the next person hits it again. Step 9 records it.
</failure-modes>

## Worked example

<example>
The target is E X² under the stationary law of dX = −X³ dt + dW.

**Attempt 1, moment equations.** Itô's formula gives dE X² = (1 − 2 E X⁴) dt, so stationarity gives E X⁴ = 1/2 but not E X². In general n(n − 1)/2 · E X^{n−2} = n · E X^{n+2}, so E X⁶ = (3/2) E X², and every equation that contains E X² also contains a higher moment. Signature: "E X² appears only beside E X⁶; the hierarchy never pins it."

**Attempt 2, a changed input in the same representation.** Assuming Gaussian closure, E X⁴ = 3 (E X²)², gives E X² = 1/√6 ≈ 0.408. This is an assumption, not a result, and the same signature returns: the hierarchy closes only by fiat. Two attempts in one representation met one signature, so step 5 says to try another representation before anything else.

**Attempt 3, the stationary density.** For dX = b dt + dW the stationary density is proportional to exp(2∫b), here e^{−x⁴/2}. Then

E X² = ∫ x² e^{−x⁴/2} dx / ∫ e^{−x⁴/2} dx = √2 Γ(3/4)/Γ(1/4) ≈ 0.47799,

and quadrature agrees to 10⁻¹⁵. The closure value from attempt 2 was 15% too low; reporting it would have passed an assumption off as an answer.

**Salvage.** E X⁴ = 1/2 is exact and becomes its own claim, as does the bound E X² ≤ √(E X⁴) = 1/√2 ≈ 0.707 from the Cauchy–Schwarz inequality. Each keeps its own label, and neither replaces the target.
</example>

## Verify

<verify>
Each attempt is logged with its stuck signature and the input that changed before the next one. Salvaged results appear in the ledger as separate claims with their own labels, the target's label is unchanged by them, and every stopped line is recorded as `undetermined` with an `open` line naming its obstruction.
</verify>
