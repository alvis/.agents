# Refutation first

<purpose>
This experimental tactic prevents effort spent proving a false statement, and a search that found nothing being read as a proof.
</purpose>

## When to use

<trigger>
- Before trying to prove any universal claim: "for all", "every", "never", "always", an inequality, a rate, or an identity on a domain.
- After a proof, to test whether each hypothesis is needed.
- Whenever a search is about to report "none found".

For an existential claim, searching for a witness is the proof route, not a refutation; refuting it means proving the universal negation.
</trigger>

## Procedure

<procedure>
1. **Write the exact negation.** Classify the claim's shape and negate it quantifier by quantifier: the negation of "for every ε > 0 there is N such that for all n ≥ N, P" is "there is ε > 0 such that for every N some n ≥ N fails P". The negation says exactly what a counterexample must exhibit.
2. **Hunt cheapest first**, in this order:
   - degenerate cases: 0, 1, the empty set, equal parameters, zero noise, the boundary of the domain;
   - structured cases the statement suggests, such as a value that makes every term share a factor;
   - pathological families: non-smooth, non-Lipschitz, heavy-tailed, oscillating, or discontinuous at one point;
   - extremal or solver search over a parametrised space.
3. **Size a space before enumerating it.** Count it and compare with the budget. Labelled graphs on n vertices number 2^{n(n−1)/2}: 1,024 at n = 5, but about 3.5 × 10¹³ at n = 10. When the space does not fit, restrict it to a named subspace and say so.
4. **Evaluate exactly.** Use integer or rational arithmetic where the objects allow it, and validated or multiprecision arithmetic otherwise. A floating-point violation is only a candidate until an exact re-check confirms it.
5. **Sweep the hypotheses after a proof.** For each hypothesis, seek an instance that satisfies all the others and violates the conclusion. A witness shows the hypothesis is needed. With no witness, look up its use sites in the use map from [statement fidelity](fidelity.md); a hypothesis with neither is reported as possibly redundant, never dropped silently.
6. **Minimise and re-check any witness.** Shrink it to the smallest or simplest instance, re-check it exactly, and confirm that it satisfies every hypothesis and violates the conclusion rather than a hypothesis.
7. **Report the outcome.** A witness becomes a `counterexample` claim in [the claim ledger](claims.md). Otherwise report "none found in S", naming S, together with a [control](controls.md) showing the search reaches a planted counterexample in S. Only a finite space that was enumerated completely and covers the whole domain may be reported as exhausted; such a search can support a `true` label only with its control named in the record's `control` and an alignment note from `maths:verification`, cited through `alignment`, stating that the program searches what the statement says over a space equal to the claim's domain.
</procedure>

## Failure modes

<failure-modes>
- **A floating-point artefact.** In double precision, sin²x + cos²x evaluates to 0.9999999999999999 at x = 1.3, a "counterexample" to a true identity. Step 4's exact re-check removes it.
- **A space too small to hold a counterexample.** n² + n + 41 is prime for every n from 0 to 39, so a search there reports "none found", yet n = 40 gives 1681 = 41². A planted control cannot expose this, because it only tests whether the search detects a counterexample inside its space. Step 7 limits the damage: the report names the space, "none found for 0 ≤ n ≤ 39", and is never `exhausted`, because that space does not cover the domain. The structured cases of step 2 find the counterexample: at n = 41 every term is divisible by 41.
- **A witness that breaks a hypothesis.** The instance violates the conclusion only because it also violates an assumption. Step 6's hypothesis check catches it.
- **A search that cannot reach the counterexample.** A grid too coarse, or a solver started where the violation cannot be seen. The planted control shows it.
- **A negation with the quantifiers in the wrong order.** The search then hunts for the wrong object. Write the negation out in full before searching.
</failure-modes>

## Worked example

<example>
The theorem: if b is globally Lipschitz, |b(x) − b(y)| ≤ L|x − y| (H1), and of linear growth, |b(x)| ≤ K(1 + |x|) (H2), then x′ = b(x) with x(0) = x₀ has a unique solution on [0, ∞). The proof is done; the sweep tests each hypothesis.

**Drop H1, keep H2.** Take b(x) = 3|x|^{2/3}. It satisfies H2 with K = 3, because |x|^{2/3} ≤ 1 + |x| for every x, and it is not Lipschitz at 0, where its slope 2|x|^{−1/3} is unbounded. From x₀ = 0 both x(t) = 0 and x(t) = t³ solve the equation, since d(t³)/dt = 3t² = 3(t³)^{2/3}. Uniqueness fails, so H1 is needed.

**Drop H2, keep H1.** No search finds a witness, and none can exist: H1 gives |b(x)| ≤ |b(0)| + L|x| ≤ K(1 + |x|) with K = max(|b(0)|, L). H2 has no witness, and its use site in the proof, ruling out blow-up, already follows from H1. The sweep reports H2 as implied by H1, so the theorem can be stated without it. H2 earns a witness only when H1 is weakened to a local Lipschitz condition: b(x) = x² is locally Lipschitz, and from x₀ = 1 the solution 1/(1 − t) blows up at t = 1.

Without the sweep, the theorem would have been recorded with a redundant hypothesis, and anyone weakening H1 to a local condition would not know that H2 then becomes essential.
</example>

## Verify

<verify>
Each search writes a `counterexample_search` record whose `space` names S and whose state is `found`, `none_found` or `exhausted`; a `found` record names its witness, which is a `counterexample` claim that refutes the claim searched. The control that shows the search can find a planted counterexample is recorded beside it, as the evidence entry named in `control` when the search is `exhausted`, and the per-hypothesis outcomes of the sweep are written into the proof file's use map.
</verify>
