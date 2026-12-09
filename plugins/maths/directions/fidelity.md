# Statement fidelity and hypothesis use

<purpose>
This experimental tactic prevents proving a statement other than the one asked, and a proof that silently leans on, or never uses, one of its hypotheses.
</purpose>

## When to use

<trigger>
- You start on a problem, above all one stated in words or by someone else.
- An answer arrives surprisingly easily, which often means the trivial reading was proved.
- A proof is finished and is about to be relied on or audited.
- A rewritten or formal statement must be compared with the informal claim.

It does not apply again to a ledger statement you have already rewritten and back-translated, unless its revision has changed since.
</trigger>

## Procedure

<procedure>
1. **Rewrite with explicit quantifiers.** Spell out every quantifier in order, give every variable its type and range, and expand every defined term once. Quantifier order is where most misreadings hide: "for every x there is an N" is pointwise, "there is an N for every x" is uniform.
2. **List the alternative readings.** Give each ambiguous term (converges, stable, mean-reverting, typical, almost all, random) its candidate meanings. Flag any reading under which the claim is trivial or false. When readings give different answers, ask the user which is meant before proving anything.
3. **Test the lemmas on known values.** Before using a lemma, evaluate it on a case you can compute exactly. A lemma that gives the wrong value there is wrong or misread.
4. **Probe each definition three ways:** on its smallest example, on a non-example it must exclude, and on a borderline case. A definition that admits the non-example, rejects the smallest example, or splits on the borderline case without saying so is unfinished.
5. **Back-translate.** Render the rewritten or formal statement in plain words without looking at the original, then compare the two clause by clause. Every difference is either a correction you meant to make or an error.
6. **Map hypothesis use in a finished proof.** For each hypothesis, list the steps that need it, including implicit uses: integrability inside an interchange of limit and integral, positivity inside a logarithm or square root, independence inside the variance of a sum. A hypothesis with no use site is either redundant or marks a step that needs it without saying so; the drop-one-hypothesis sweep in [refutation first](refutation.md) tells the two apart.
7. **Write the result down.** Put the rewritten statement in the claim's `statement` and its region in `domain`, following [the claim ledger](claims.md), and attach the use map to the proof file.
</procedure>

## Failure modes

<failure-modes>
- **The trivial reading proved.** The proof is short and never touches the difficulty. Notice it when step 2 flagged a trivial reading and the proof's length matches it.
- **A definition the user did not mean.** The proof is right for a definition that differs from the user's. Step 4's probes, shown to the user, expose it.
- **A use map of mentions.** The map lists the steps that mention a hypothesis instead of the steps that need it, so implicit uses stay hidden. For each step, ask which hypothesis would break it if removed.
- **A back-translation copied from the original.** Done while looking at the original, it reproduces the original's wording, misreadings included. Write it first, then compare.
</failure-modes>

## Worked example

<example>
**Probing a definition.** A user calls X mean-reverting and asks for a proof. Three readings are live:

- (a) E X_t → μ as t → ∞ from every start;
- (b) X has a unique stationary law, with mean μ, and X_t converges to it in law from every start;
- (c) the drift points towards μ: (x − μ) b(x) < 0 for every x ≠ μ.

The non-example is Brownian motion from 0: E B_t = 0 for all t, so (a) admits it with μ = 0, although Var B_t = t → ∞ and B has no stationary law. Reading (a) is unfinished. The borderline case is dX = −X/(1 + X²) dt + dW. Its drift satisfies (c) with μ = 0, because x · b(x) = −x²/(1 + x²) < 0 for x ≠ 0. Its stationary density is proportional to exp(2∫₀ˣ b) = 1/(1 + x²), the Cauchy law, which has no mean, so (b) fails. Readings (b) and (c) disagree on a natural example, so the user must choose before any proof starts.

**Mapping hypothesis use.** The claim is that for dX = −kX dt + s dW with k > 0 and s > 0, the unique stationary law is N(0, s²/(2k)). The proof has four steps:

1. X_t = e^{−kt} X_0 + s ∫₀ᵗ e^{−k(t−u)} dW_u.
2. From X_0 = x, Var X_t = s²(1 − e^{−2kt})/(2k), by the Itô isometry.
3. As t → ∞, e^{−kt} x → 0 and e^{−2kt} → 0.
4. So X_t converges in law to N(0, s²/(2k)) from every start; started from that law, the variance stays e^{−2kt} v + s²(1 − e^{−2kt})/(2k) = v for v = s²/(2k), so it is stationary, and convergence from every start makes it unique.

| Hypothesis | Use sites | Probe |
| --- | --- | --- |
| k > 0 | Steps 3 and 4 | At k = −1 and s = 1 the formula gives −0.5, a negative variance, and from x = 0 the true variance at t = 1 is (e² − 1)/2 = 3.19, growing like e^{2t} |
| s > 0 | None | At s = 0 the stationary law is the point mass at 0, which is N(0, 0), and the formula gives 0 |

The hypothesis s > 0 has no use site, and the probe shows it is redundant for this statement as long as N(0, 0) is read as the point mass at 0; it matters only for the stronger claim that the stationary law has a density. Record the version with s ≥ 0 as a separate claim if it is wanted; do not drop the hypothesis silently.
</example>

## Verify

<verify>
This tactic writes no verification record of its own. Confirm that the claim's `statement` has explicit quantifiers and its `domain` is filled in, that the back-translation matches the user's statement, and that the proof file carries a use map in which every hypothesis has a use site or a recorded verdict of redundant or needed.
</verify>
