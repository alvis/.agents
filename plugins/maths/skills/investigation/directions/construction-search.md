# Construction search

<purpose>
This experimental tactic prevents a search from reporting an object that scores well only because its scorer has a loophole.
Every step of it is unsettled and may change or be removed; only the exact re-check in step 6 is trusted.
</purpose>

## When to use

<trigger>
Use it when the goal is an explicit object, such as a set, graph, sequence, matrix or counterexample witness, whose defining property or score can be checked exactly, and the space of candidates is too large to enumerate within the budget. When the space can be enumerated, enumerate it instead, because a complete enumeration settles the question and a search never does.
</trigger>

## Procedure

<procedure>
1. **Estimate the space** before searching: count the candidates and the cost of checking one. If enumeration fits the budget, enumerate and record the result as an exhausted search.
2. **Write the scorer first, as an exact checker.** Check validity separately from the score, in integer or rational arithmetic, over the whole property rather than a sample of it, such as every common difference or every triple of vertices. Reject invalid objects explicitly, such as repeated elements, elements out of range and scores that overflow, and either reject a trivial object such as the empty one or score it below every real candidate.
3. **Harden it with [controls](../../../directions/controls.md) before the search starts.** Plant loophole objects, each violating the property in a way only a partial check would miss, and confirm the checker rejects every one; feed known valid objects, including the enumerated optimum of a small instance, and confirm it accepts them. Fix the controls before the search, because controls chosen after it are tuned to pass.
4. **Calibrate on a small instance:** run the search where enumeration is cheap, and confirm it reaches the enumerated optimum and never exceeds it. A search that beats an exhaustive optimum has found a scorer loophole.
5. **Search generator programs, not objects, within a budget fixed in advance.** A generator is a short program that outputs an object, such as a greedy rule with an ordering, a modular or digit rule, or a product of smaller constructions. Vary and recombine programs, score their outputs, and keep the best few. Programs are shorter than the objects they produce, carry over to larger sizes, and expose structure. Record the seeds and versions under [reproducibility](../../../directions/reproducibility.md), and stop when the budget is spent.
6. **Re-check and minimise outside the loop.** Score the best object again with a second checker written separately from the first. For a counterexample, remove every element the property does not need, then re-check the minimised witness.
7. **Record.** The object becomes a `numerical_result` with a `numerical` record, `certified: true`, from the exact re-check, and a `control`: a run in which the same re-check rejects a planted defect and accepts a known valid object. Optimality over a finite space needs a `counterexample_search` record in state `exhausted`, whose `space` equals the claim's `domain`, with a `control` in which the same enumeration finds objects on an instance where they are known to exist. Give every file either record cites a `sha256`, as the ledger format requires. Both claims stay `undetermined` until `maths:verification` returns its alignment note, which the label rule requires. A search that found nothing writes state `none_found` with its `space` and budget, never a claim that no object exists. A witness that refutes a claim becomes a `counterexample` claim.
</procedure>

## Failure modes

<failure-modes>
- **A loophole rewarded:** the scorer checks part of the property, ranks a trivial object such as the empty one above a real candidate, or lets a score overflow. Step 4 shows it as a result better than the known optimum.
- **Floating-point scoring of an exact property,** such as distances compared for equality, which accepts or rejects objects by rounding.
- **Controls tuned to the checker,** chosen after the search so that they pass.
- **The in-loop score reported** instead of the re-checked one.
- **"None found" reported as a bound,** when the search covered only the part of the space it happened to reach.
</failure-modes>

## Worked example

<example>
**Goal.** A large subset of {1, …, N} containing no three-term arithmetic progression a, a + d, a + 2d, here calibrated at N = 20.

**Calibration by enumeration.** At N = 20 there are 2²⁰ = 1 048 576 subsets, few enough to enumerate with pruning. The largest progression-free subsets have 9 elements, and there are exactly two: {1, 2, 6, 7, 9, 14, 15, 18, 20} and its mirror image {1, 3, 6, 7, 12, 14, 15, 19, 20}. All C(20, 10) = 184 756 ten-element subsets contain a progression.

**A flawed scorer.** A checker that tests only common differences 1, 2 and 3, a window chosen for speed, accepts six 11-element subsets of {1, …, 20}, among them {1, 2, 4, 5, 9, 10, 12, 13, 17, 18, 20}. That set contains six progressions, all with differences 4 or 8: 1, 5, 9; 1, 9, 17; 2, 10, 18; 4, 12, 20; 5, 9, 13; and 9, 13, 17. A search driven by this scorer would report 11 and beat the true optimum by two.

**The controls catch it before the search.** The planted loophole {1, 5, 9}, a progression with difference 4, is accepted by the flawed checker, so the checker fails its control. The calibration catches it too: at N = 20 the search reports 11 where enumeration proved 9.

**Programs, not objects.** The greedy program that scans 1, 2, …, 20 and keeps each number that forms no progression with those already kept returns {1, 2, 4, 5, 10, 11, 13, 14}, only 8 elements. Varying the scan order to increasing (a·x + c) mod p, over p in {23, 29, 31, 37, 41}, 1 ≤ a < p and 0 ≤ c < p, gives 5220 programs; 68 of them reach 9, for instance a = 3, c = 5, p = 23, which returns {1, 2, 6, 7, 9, 14, 15, 18, 20}. The same programs run unchanged at larger N, where enumeration is no longer affordable.

**Re-check.** A second checker that tests every pair a < c for its midpoint (a + c)/2 in the set confirms that none of the 36 pairs of the 9-element set has its midpoint in the set. [The full ledger](../examples/progression-free.md) records the object and the exhaustive bound.
</example>

## Verify

<verify>
- The controls, both the planted loopholes and the known valid objects, were fixed before the search and are recorded beside it, with the checker rejecting every loophole and accepting every valid object.
- The calibration instance's search result does not exceed its enumerated optimum.
- The reported object has a `numerical_result` claim with a `numerical` record in state `supported`, `certified: true`, whose evidence is the separately written re-check, and whose `control` names that re-check's control run.
- Any optimality claim has a `counterexample_search` record in state `exhausted` whose `space` equals the claim's `domain` and whose `control` names the enumeration's control run; any other search reports `none_found` with its `space`.
- Every file either record cites has a `sha256`, and neither claim is labelled `true` before `maths:verification` has added `alignment_reviewed: true` and its `alignment` note.
- The ledger validator passes.
</verify>
