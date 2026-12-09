# A sealed run that ends inconclusive

The full run behind the worked example in [the sealed-confirmation tactic](../directions/sealed.md), on simulated data so that the truth is known: the returns have no predictability at all. The ledger format is owned by [`templates/claims.md`](../../../templates/claims.md).

## The data and the split

With NumPy 2.5.5, `draws = numpy.random.default_rng(numpy.random.SeedSequence(20261209).spawn(2)[0]).standard_normal(5020)` gives 5,020 independent standard normal returns. The first 20 are pre-sample returns that the rules look back to; the other 5,000, `draws[20:]`, are the series. Before any rule was tried, the last 1,000 of the series were written to `data/sealed.csv`, one value per line formatted as `f"{v:.12f}"`, each line ending in a newline, and hashed:

```text
sha256 6b3efcb510145a2b60bd0387d0ffb8893f2172dfc810d28ee910cb5cb40092ed
```

The first 4,000 returns are the development data.

## The development search

Twenty rules were tried: rule j goes long when the return j periods earlier was positive and short otherwise, for j from 1 to 20. Their development t-statistics for a positive mean return, in order of j:

```text
0.43, -0.85, -1.66, -2.33, -2.04, 0.04, 1.16, 1.83, -0.84, -1.26,
-0.68, 0.81, -0.22, 1.35, 0.85, 1.01, -1.78, 0.70, 0.58, -0.68
```

The best is the lag-8 rule, with t = 1.831, a mean return of 0.029 and a standard error of 0.0158. One of the twenty clears 1.645, as expected of twenty rules with no edge, since 20 × 0.05 = 1. The lag-8 rule is frozen as claim C-0001.

## The payload

The sender sends the frozen rule, the trial count of 20 with the trial log, the segment's path and hash, the smallest mean return that would matter to it, 0.02, and the criterion, stated before the run: supported when the sealed t-statistic exceeds 1.645, the one-sided 5% point; contradicted when the one-sided 95% upper bound on the sealed mean falls below 0.02; inconclusive otherwise.

## The checks before the run

- **Seal.** The file's sha256 matches the ledger's entry, and the hash was written before the first trial.
- **Leakage.** Nothing was fitted to the data, so no scaling can carry the segment into development. The first eight sealed signals use development returns, which is information flowing forward in time, as it would in use. The label is the next return, so the last development label lies inside development and no embargo is needed.
- **Power.** If the lag-8 effect were as large as development suggests, the expected sealed t-statistic is 1.831 × √(1,000/4,000) = 0.916, giving power 0.233. That is below one half, so verification reported, before the run, that a real effect of this size would be missed more than three times in four, and that 80% power needs about 7,377 sealed observations. The sender had no more data and asked for the run.

## The run and the judgement

The frozen rule ran once on the sealed segment: mean return 0.0441, standard error 0.0322, t = 1.369, one-sided 95% upper bound 0.0971. The t-statistic is below 1.645, so the result is not supported; the upper bound is above 0.02, so it is not contradicted. The criterion gives `inconclusive`.

The sealed mean is larger than the development mean on a series with no edge at all, which is what noise at this sample size looks like. A criterion chosen after seeing 0.0441, or a second run with a tweaked rule, would have turned that noise into a finding.

## The ledger afterwards

The label stays `undetermined`, because statistical evidence never makes a claim `true`, and the `open` line marks the segment spent. The validator prints nothing and exits 0:

```yaml
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: empirical_finding
    statement: "Going long after a positive return eight periods earlier, and short otherwise, earns a positive mean return on this series."
    label: undetermined
    verification:
      statistical:
        state: inconclusive
        at_revision: 1
        sealed: true
        segment: holdout
        method: "frozen lag-8 sign rule, the best of 20 lag rules on the first 4000 observations, run once on the sealed last 1000"
        method_family: empirical
        config: {trials: 20, development: 4000, sealed: 1000}
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "stated before the run: supported when t > 1.645; contradicted when the one-sided 95% upper bound falls below 0.02, the smallest mean return the sender said would matter; inconclusive otherwise"
        observed: "t = 1.37; mean 0.0441, upper bound 0.0971"
        uncertainty:
          sampling: "standard error 0.0322 of the sealed mean, computed as for uncorrelated observations, which the rule's returns are by construction"
          bias: "none: a sample mean of observed returns involves no discretisation or truncation"
        evidence: []
    open:
      - "The sealed segment is spent. Confirmation needs data none of the 20 trials touched, sized for power: at the development effect, 1000 observations gave power 0.23, and 80% power needs about 7377."
    evidence:
      - {key: holdout, path: "data/sealed.csv", sha256: "6b3efcb510145a2b60bd0387d0ffb8893f2172dfc810d28ee910cb5cb40092ed"}
```

Changing one character of `data/sealed.csv` makes the validator exit 1 with:

```text
maths/claims.yaml: C-0001 R27 statistical segment holdout file data/sealed.csv does not match its sha256; a changed segment is no longer sealed, so seal a fresh one
```
