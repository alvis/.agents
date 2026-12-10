# Literature first

<purpose>
This experimental tactic prevents a known theorem from being re-derived, quoted beyond its hypotheses, or reported as new.
</purpose>

## When to use

<trigger>
Use it before deriving a statement that looks standard, carries a name or resembles a known theorem; before a cited theorem carries a step; and before any result is called new. It does not apply to a step that only unfolds the problem's own definitions, because no source could state it more exactly than the definitions do.
</trigger>

## Procedure

<procedure>
1. **Search under several phrasings.** Start from the statement fixed by [fidelity](../../../directions/fidelity.md) and search with at least one phrasing from each family below, because a theorem is indexed under whichever of them its author chose:
   - the conclusion, in words and in symbols, such as "strong order 1/2" and "mean-square convergence";
   - the hypotheses that actually hold, by their names, such as "one-sided Lipschitz" or "monotone coefficients";
   - a special case or a named instance, such as dimension one, additive noise, or the specific drift;
   - another field's name for the same object, such as "Lyapunov condition" and "drift condition" for one generator inequality.

   Search whatever the session can reach, including the user's references, and write down which sources and phrasings were searched.
2. **Copy each candidate's hypotheses and conclusion verbatim, with a locator.** The locator is a theorem number, equation or page. Copy the source's own definition of every term the problem also uses, because "Lipschitz", "stationary" or "solution" can mean different things in two sources.
3. **Check the hypotheses one by one** in a table with four columns: the hypothesis as stated, its instance in the problem, whether it holds, and why. A hypothesis that probably holds is open, not held. When a check needs more than direct inspection, make it a rung under [decomposition](decomposition.md) and hand it to `maths:derivation` as a lemma.
4. **Check that the conclusion covers the claim:** the same mode of convergence, the same uniformity, constants depending only on what the claim lets them depend on, and the whole of the claim's `domain`.
5. **Record the outcome.**
   - Every hypothesis holds and the conclusion covers the claim: write a `literature` record and an `analytic` `derived` record whose evidence is the hypothesis table, and send the check to `maths:verification`. The claim stays `undetermined` until its blind audit of the hypothesis check returns, because a citation alone says nothing about this claim's hypotheses; with the audit the claim may be labelled `true`.
   - A hypothesis fails: the source supports nothing. Write no `literature` record, add an `open` line naming the failed hypothesis, and return to step 1 with phrasings built from the hypotheses that do hold.
   - The located result contradicts the claim: write both records with `of: negation`, label the claim `false` once the blind audit returns with `of: negation`, and put any correction in a new claim with `repairs`.
   - Nothing is located: the claim stays `undetermined`, with an `open` line naming what was searched. Never record it as known, standard or folklore.
6. **Keep novelty separate.** A result is new only by a claim of its own: a `conjecture` such as "no prior work states C-0012 or a result that implies it in one step", labelled `undetermined`, with a `counterexample_search` record in state `none_found` whose `space` lists the sources and phrasings searched. A located prior statement refutes it. A correct result may still be old, so correctness never settles novelty.
</procedure>

## Failure modes

<failure-modes>
- **Paraphrase drift:** a theorem cited with a stronger conclusion or weaker hypotheses than it has, usually because it was copied from a summary. Step 2's verbatim copy exposes it.
- **Folklore as located:** a result "everyone knows" recorded with no locator. The ledger rejects a `literature` reference without one, so the claim stays `undetermined`.
- **Rediscovery reported as new:** the search used only the problem's own notation. A novelty claim whose `space` lists one phrasing family shows it.
- **Same word, different definition:** a hypothesis checked against the problem's meaning of a term instead of the source's.
- **Wrong object checked:** a hypothesis about the equation's coefficients checked on the numerical scheme instead, or the reverse.
</failure-modes>

## Worked example

<example>
**Claim.** For dX = −X³ dt + dW with X₀ = 1, and the explicit Euler scheme Y_{n+1} = Y_n − h Y_n³ + (W_{(n+1)h} − W_{nh}) from Y₀ = 1, there is a constant c with E|X₁ − Y_N|² ≤ c h for every step h = 1/N.

**A quick citation.** A search for "strong order Euler scheme" locates the familiar theorem: strong order 1/2 for drift and diffusion that are globally Lipschitz and of linear growth. Quoting it would label the claim `true` with a citation, and the claim would be wrong to rest on it.

**The hypothesis table catches it.**

| Hypothesis as stated | Instance | Holds? | Why |
| --- | --- | --- | --- |
| Drift globally Lipschitz | b(x) = −x³ | No | (b(x) − b(y))/(x − y) = −(x² + xy + y²), whose largest absolute value on [−R, R]² is 3R², unbounded in R |
| Drift of linear growth | \|x³\| ≤ K(1 + \|x\|) | No | x³ outgrows every linear bound |
| Diffusion Lipschitz, linear growth | constant 1 | Yes | Constant coefficients satisfy both |
| Square-integrable start | X₀ = 1 | Yes | Deterministic |

**The failed hypothesis is load-bearing.** The scheme's drift step maps x to x − hx³, and |x − hx³| = |x| · |1 − hx²| exceeds |x| exactly when hx² > 2. With h = 0.1 and x = 10, beyond √(2/h) ≈ 4.47, the drift steps alone give −90, then 72 810, then about −3.86 × 10¹³, while the flow x′ = −x³ from 10 decays as 1/√(2t + 0.01), to 2.18 by t = 0.1. Each Gaussian increment lands beyond √(2/h) with positive probability, so the scheme's second moment depends on how rarely that happens, which a Lipschitz argument never controls.

**Search again under the hypothesis that holds.** (x − y)(b(x) − b(y)) = −(x − y)²(x² + xy + y²) ≤ 0, because x² + xy + y² = (x + y/2)² + 3y²/4, so the drift is one-sided Lipschitz with constant 0. Phrasings such as "one-sided Lipschitz drift", "superlinearly growing drift", "divergence of the explicit Euler scheme", and "tamed" or "implicit" Euler find the results stated for drifts like this one. They include results that the explicit scheme's moments diverge as the step shrinks; if one is located and its hypothesis table holds, it refutes the claim, which is labelled `false` once `maths:verification` has audited that table.

**Record after the first search:**

```yaml
  - id: C-0002
    revision: 1
    kind: conjecture
    statement: "For C-0001 there is a constant c such that E|X_1 - Y^h_N|^2 <= c h for every h = 1/N with N a positive integer."
    depends_on: ["C-0001@1"]
    label: undetermined
    open:
      - "The located strong-order theorem assumes a globally Lipschitz drift; -x^3 has Lipschitz constant 3R^2 on [-R, R], so that theorem does not apply."
      - "A located result for drifts that are only one-sided Lipschitz, as -x^3 is with constant 0, or a proof, would decide this claim."
```

C-0001 is the `definition` claim for the equation and the scheme.
</example>

## Verify

<verify>
- Each cited source has a verbatim hypothesis list, a locator and a hypothesis table, and every row marked as holding says why.
- A `literature` record, in state `cited`, appears only on a claim whose every hypothesis holds, beside an `analytic` `derived` record of the check, both with `of: statement`, or both with `of: negation` for a refutation, and the claim is labelled `true` or `false` only beside an `audited` `analytic` record from `maths:verification`.
- A claim whose cited hypothesis fails has an `open` line naming it and no `literature` record.
- Every result called new has a novelty claim with a `counterexample_search` record in state `none_found` whose `space` names phrasings from all four families.
- The ledger validator passes.
</verify>
