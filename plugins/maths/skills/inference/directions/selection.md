# Search accounting and selection

<purpose>
This experimental tactic prevents the best of many tried specifications from being judged as if it had been the only one tried, and a result from being confirmed on data that shaped it.
</purpose>

## When to use

<trigger>
More than one model, feature set, window, threshold, subset, outlier rule, break specification or test is tried on the same data, or results are looked at more than once while data accumulate. Every empirical finding that will be reported passes through this tactic; for one model fixed in advance the trial count is 1 and steps 3 to 5 have nothing to adjust, but steps 1, 2 and 6 still apply.
</trigger>

## Procedure

<procedure>
1. Before the first trial, split off a held-out segment, the most recent block for data ordered in time, because a random split leaks dependence across the boundary. Make it large enough that the confirmation test has at least 80% power at the smallest effect that would matter, computed in advance, so a real effect of that size is missed at most one time in five. Hash the segment file with SHA-256, record it as an evidence entry in the [claim ledger](../../../directions/claims.md), and do not open it during the search.
2. Log every trial as it happens: each specification fitted, each rung of the [baseline ladder](baselines.md), each break search from [regimes](regimes.md), each choice made after seeing the data, and each look at a running result. The count of this log is `config.trials`.
3. Judge the best of m candidates against the distribution of the best under the null, not of one. With m independent candidates, some nominal 5% test rejects with probability 1 − 0.95^m, which is 64% at m = 20. Control the family-wise error with Holm's step-down procedure when any single false discovery is costly; control the false discovery rate with the Benjamini–Hochberg procedure when many findings are reported and a known fraction of false ones is acceptable, and with the Benjamini–Yekutieli variant when the dependence among the tests is unknown and may be negative.
4. When the candidates are correlated, as overlapping windows or nested models are, Holm and Bonferroni become conservative and cost power. Calibrate the best statistic instead by rerunning the whole search, every candidate and every choice, on data with the effect removed by construction: permuted or sign-flipped where the dependence allows, otherwise simulated from the null fit with the dependence kept. The 95% point of the best statistic over those reruns is the critical value.
5. For data that arrive over time, fix the number of looks and the error spent at each look before the first one, or look once at the end. Each unplanned look is a trial.
6. Freeze the pipeline, meaning the code, the cleaning, the chosen specification and the success criterion, and send it to `maths:verification` through the any skill → verification payload in [the workflow](../../../directions/WORKFLOW.md#hand-offs): the write-up without its reasoning trace, the ledger, the frozen pipeline, the number of specifications tried, the success criterion and the hashed segment. Verification runs the single confirmation on the held-out segment and writes the sealed record.
</procedure>

## Failure modes

<failure-modes>
- Trials left out of the count because they "did not work"; those are exactly the trials that make the best one look good.
- A held-out segment consulted once "just to check", which turns it into development data; a hash recorded after the search began cannot show otherwise, so record it first.
- A search-on-null rerun in step 4 that fixes some choice the real search made after seeing the data, which understates the search and the critical value with it.
- Dependence between the held-out segment and the development data through overlapping windows or a shared normalisation; leave a gap at least as long as the longest window.
</failure-modes>

## Worked example

<example>
**Twenty independent candidates.** Under the null, the largest of 20 independent standard normal statistics has mean 1.87, exceeds 2 with probability 37%, and exceeds the one-sided 5% point 1.645 with probability 64%. Its exact 95% point is 2.799, close to the Bonferroni point 2.807 for 20 one-sided tests at 5%; a simulation of 4000 replications (NumPy `default_rng(SeedSequence([20261209, 14]))`) gives 2.766, consistent with its Monte Carlo error of about 0.02.

**Correlated candidates.** Give the 20 statistics a common factor, with pairwise correlation 0.8, in the same simulation. The best now has mean 0.82 and 95% point 2.38, and exceeds the Bonferroni point 2.807 in only 1.65% of null replications, so Bonferroni spends about a third of the 5% allowed. Step 4's search-on-null calibration gives 2.38 directly.

**A real search on noise.** Choose among 20 trading rules, each going long or short by the sign of a moving average of the past w returns, w = 2 to 21, on 500 pure-noise returns, keeping the rule with the best t-statistic (seed sequence `[20261209, 1414]`, 2000 replications). The rules' t-statistics have pairwise correlations from 0.05 to 0.89, median 0.51.

1. The best t-statistic exceeds 2, the usual informal bar, in 15.5% of pure-noise series, and exceeds 1.645 in 28.6%.
2. Step 4's rerun puts the 95% point of the best at 2.53, between the single-test 1.645 and the Bonferroni 2.807: a best t of 2.6 passes, a best t of 2.2 does not.

**Interim looks.** Looking five times, at equal steps up to 500 observations, at a two-sided 5% test of a zero mean gives a false positive in 14.1% of 20 000 null replications (seed sequence `[20261209, 14141]`), against 5.0% for one look at the end.
</example>

## Verify

<verify>
- The held-out segment's evidence entry carries its `sha256`, and the work's version history shows that entry before the first development record.
- Every development `statistical` record has `config.trials` equal to the step 2 count, no `sealed` field, and `uncertainty.sampling` naming the multiplicity adjustment or the search-on-null calibration with its seeds.
- The finding stays `undetermined` with `open` naming the sealed confirmation still to run; only `maths:verification` writes the `sealed: true` record, citing the segment through `segment`.
</verify>
