# Controls for checkers

<purpose>
This experimental tactic prevents a checker that cannot fail, or cannot pass, from being trusted to say "pass" or "none found".
</purpose>

## When to use

<trigger>
A checker, test, search or calibration will be trusted to say "pass" or "none found", including every check the other shared tactics run. Run the controls once per checker and configuration, and again whenever the checker or its resolution changes.
</trigger>

## Procedure

<procedure>
1. **State the checker's resolution**: the smallest error it catches with probability at least 95% in its configuration, so that a "pass" rules out an error of that size except one time in twenty. A Monte Carlo comparison that flags differences beyond 3 standard errors catches an error of exactly 3 standard errors only half the time, and its resolution is about 3 + 1.645 ≈ 4.6 standard errors. For a grid, the resolution follows from its spacing; for a search, it is the space searched.
2. **Plant defects.** Write variants of the object under test that carry the errors you fear: a dropped factor, a flipped sign, a removed Itô term, a wrong branch, a removed hypothesis. Run the checker on each. A plant smaller than the resolution may slip through, which says the checker is coarse, not that the plant is harmless.
3. **Plant truths, counterintuitive ones included.** Run the checker on true statements that a careless checker would reject, and confirm it accepts them.
4. **Report the rates**: the catch rate (plants flagged over plants run), the false-alarm rate (truths flagged over truths run), and the resolution.
5. **Keep the controls honest.** Write the plants before seeing any result, and never report controls that were used to tune the checker; hold some back for the report.
6. **Repair a checker whose catch rate on plants above its resolution falls clearly below 95%** before using any of its "pass" results, because that shows the checker is broken, not merely coarse. Judge the rate, never a single miss: a checker that catches exactly 95% misses at least one of 20 plants 64% of the time, but misses 4 or more only 1.6% of the time, so 4 misses in 20 is clear evidence.
</procedure>

## Failure modes

<failure-modes>
- **A test that cannot fail.** It passes every plant, usually because it compares the result with itself or with a value derived from it.
- **A search that cannot reach a known counterexample.** Its "none found" is empty until a planted counterexample in its space is found.
- **Controls too easy, or used for tuning.** Gross plants pass trivially, and tuned ones flatter the catch rate. Step 5 holds controls back.
- **An unstated or overstated resolution.** Without it, a missed plant cannot be read as either coarseness or breakage; set at the flag threshold instead of the 95% catch size, it makes a "pass" look like a tighter bound than it is.
</failure-modes>

## Worked example

<example>
**A planted Itô term at two resolutions.** The checker compares the simulated mean of S_T = S₀ exp((μ − σ²/2)T + σ√T Z) with S₀e^{μT} and flags a difference beyond 3 standard errors. With S₀ = 1, μ = 0.05, σ = 0.2 and T = 1, the target is 1.05127. The plant removes the Itô correction, using μ in place of μ − σ²/2, which raises the mean by e^{σ²T/2} − 1 = 2.02%. Over 200,000 repetitions of the check, which hold each rate's Monte Carlo standard error, shown after ±, to 0.0003 or less:

| Paths | Standard error, % of mean | Resolution, % of mean | Plant's shift | Catch rate | False-alarm rate |
| --- | --- | --- | --- | --- | --- |
| 100 | 2.02% | 9.38% | 1.0 standard error | 0.0175 ± 0.0003 | 0.0038 ± 0.0001 |
| 10,000 | 0.20% | 0.94% | 10 standard errors | 1, every repetition | 0.0028 ± 0.0001 |

At 100 paths the plant lies far below the resolution, and the checker's "pass" says nothing about the Itô term; at 10,000 paths it lies above it, and the "pass" does.

**A planted factor of 2.** Replacing the Ornstein–Uhlenbeck stationary variance σ²/(2θ) with σ²/θ must be flagged by both checks that guard it: the stationary-equation residual from [generator and transform consistency](consistency.md), which is 0.564 at the origin when θ = 2 and σ = 1, and a Monte Carlo variance check, which sees 0.5 against 0.25 where 10,000 draws give a standard error of 0.0035 and a resolution of about 0.016.

**A counterintuitive truth.** For three-dimensional Brownian motion started at distance 1 from the origin, E[1/|B_t|] = 2Φ(1/√t) − 1, which strictly decreases: 0.9545, 0.6827, 0.3829 and 0.1974 at t = 0.25, 1, 4 and 16, and simulation with 400,000 paths agrees within 1.5 standard errors at each t. A checker that reasons "Itô's formula gives 1/|B_t| no drift, so its mean is constant" rejects this true claim, because 1/|B_t| is a local martingale that is not a martingale. The checker must accept it.
</example>

## Verify

<verify>
The control results are recorded beside the check they validate: the plants and truths run, the catch and false-alarm rates, and the resolution, either in the record's `observed` and `tolerance` or in the evidence script it cites. An `exhausted` search or a certified numerical result names its control run in the record's `control` field.
</verify>
