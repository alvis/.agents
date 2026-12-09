# Sealed confirmation

<purpose>
This experimental tactic prevents an empirical finding selected from many tries on the same data from being reported as confirmed.
</purpose>

## When to use

<trigger>
An empirical finding, such as a fitted effect, a trading rule or a model ranking, was chosen after trying several specifications on data, and a data segment was split off and hashed before the first try and never used since. Without such a segment, a sealed confirmation is impossible: report that and say what fresh data would decide the claim. A result derived without searching over data belongs to the other tactics.
</trigger>

## Procedure

<procedure>
1. **Receive the frozen run.** The payload names the pipeline with pinned versions and seeds, the count and list of the specifications tried, the segment's path and hash, the smallest effect that would matter, and the criterion stated before the run: what result counts as supported, what as contradicted, and what as inconclusive. Return `blocked` when any is missing, because each one set after the run lets the result choose it.
2. **Check the seal.** The segment's sha256 must match the ledger's entry, and the entry must predate the first trial, which the ledger's version history or the trial log shows. The validator confirms the hash; only this step confirms the timing.
3. **Audit for leakage.** Look for any route by which the segment shaped the frozen pipeline: scaling or standardisation fitted on the whole series, feature or label windows that straddle the split, and labels whose horizon reaches into the segment, which need an embargo of that horizon's length at the boundary. A leak spends the segment without a run; report it.
4. **Check power before the run.** When the effect is as large as in development, the expected sealed t-statistic is the development t-statistic times √(sealed size / development size). Selection inflates the development estimate, so this usually overstates the real power. When it gives power below one half, a real effect is more likely missed than confirmed; report that to the sender, with the segment size that would give the power it wants, before spending the segment.
5. **Run the frozen pipeline once** on the segment. A run that crashes before producing any result may be repeated after a fix outside the pipeline's logic; any change to the logic spends the segment.
6. **Judge by the stated criterion alone,** as `supported`, `contradicted` or `inconclusive`. A criterion revised after the result is a new development trial, not a confirmation.
7. **Record.** Write a `statistical` record with `sealed: true`, `segment` naming the segment's evidence key, `config.trials` set to the number of specifications tried, the criterion as `tolerance`, and the result in `observed` and `uncertainty`. The label stays `undetermined`, because statistical evidence never makes a claim `true` under the ledger's rules; the `open` line says what remains.
8. **Mark the segment spent.** Say in the `open` line that the segment has been used. Any later run on it is development, however it is labelled.
</procedure>

## Failure modes

<failure-modes>
- **A seal set after looking.** The segment was hashed after some trials had seen it. Step 2's timing check catches it; a matching hash alone does not.
- **A second run.** The first result disappointed, the pipeline changed, and the segment ran again. Steps 5 and 8 forbid it, and the trial log shows it.
- **Leakage through preprocessing.** A scaler fitted on the full series carries the segment's mean and variance into development. Step 3 catches it.
- **An underpowered "not confirmed" read as a refutation.** A small segment misses a real effect. Step 4 warns before the run, and a criterion stated with the smallest effect that matters separates `contradicted` from `inconclusive`.
- **An undercounted search.** Only the final family of specifications is counted, not the ones abandoned earlier. The trial log, not memory, sets `config.trials`.
</failure-modes>

## Worked example

<example>
Twenty trading rules are tried on 4,000 development observations of a return series that has, unknown to the analyst, no predictability. The best rule's development t-statistic is 2.9, a one-sided p-value of 0.0019 as a single test. But the twenty rules' t-statistics are close to independent under the null, and the largest of twenty exceeds 2.9 with probability 0.037 and exceeds 1.645 with probability 1 − 0.95²⁰ = 0.64. A threshold of 1.645, the one-sided 5% point meant to pass a null rule one time in twenty, passes the best of twenty null rules about two times in three when applied to development results.

The sender's criterion uses the same 1.645, and the frozen best rule run once on a sealed segment of 1,000 observations clears it with probability 0.05 under the null, whatever the development search did. Step 4 first checks power: if the rule's effect were as large as development suggests, the expected sealed t-statistic is 2.9 × √(1,000/4,000) = 1.45, giving power 0.42. That is below one half, so step 4 reports before the run that a real effect would more likely be missed than confirmed, and that about 2,941 sealed observations would give the 80% power the sender asked for.

[A complete sealed run](../examples/sealed-run.md) shows the simulated search, the seal, the single run, an `inconclusive` judgement and the ledger record.
</example>

## Verify

<verify>
The claim carries a `statistical` record with `sealed: true`, a `segment` key whose evidence entry has a `sha256` the validator matches against the file, `config.trials` of at least 1, and a `tolerance` stating the criterion. The claim's label is `undetermined`, and its `open` line says the segment is spent.
</verify>
