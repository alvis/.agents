# Regimes and parameter stability

<purpose>
This experimental tactic prevents one set of parameters from being fitted across periods the process treated differently, which yields values that describe no period, and a break found by searching over dates from being tested as if its date had been fixed in advance.
</purpose>

## When to use

<trigger>
The data span a long period, cross a known event such as a policy, instrument or design change, or give estimates that drift between subsamples. A fit on a short window that nothing suggests changed needs only step 1.
</trigger>

## Procedure

<procedure>
1. Estimate the model on the two halves and on rolling windows, and compare the estimates with their standard errors from [uncertainty](uncertainty.md). Drift beyond those errors is the signal to continue.
2. Rule out a change in the observations before blaming the process: a new instrument, sampling interval or noise level moves the estimates just as a regime does, and [observation audit](observations.md) checks for it.
3. Test a break at a date fixed in advance, because of a known event, with the ordinary Wald or likelihood ratio test. For a date that is unknown, take the largest fixed-date statistic over all candidate dates in the trimmed range, and compare it with the distribution of that maximum, not with χ². Trim 15% at each end, so each segment keeps enough data for its estimate to have a standard error at most 1/√0.15 ≈ 2.6 times the full-sample one; for one tested parameter the large-sample 5% critical value is then 8.85. Prefer a critical value simulated from the null fit at the real sample size and dependence, by the parametric bootstrap of [uncertainty](uncertainty.md).
4. When a break is found, report its estimated date with an interval, refit within each regime, and say which regime the forecasts and conclusions use. When regimes recur, model them as a hidden discrete state, whose likelihood the forward recursion in [filtering](filtering.md) computes exactly.
5. Count every searched break specification, such as zero, one or two breaks, each window and each tested parameter, in the [trial count](selection.md).
6. Treat instability that follows the level of a variable rather than calendar time as a sign of a misspecified, possibly nonlinear, model, and refit the model instead of adding breaks.
</procedure>

## Failure modes

<failure-modes>
- Comparing the maximum over dates with χ²₁, which finds a break in pure noise most of the time.
- Too little trimming: the statistic at the edges rests on a handful of observations and dominates the maximum.
- Breaks in variance read as breaks in the mean or the dynamics, or the reverse; test the parameters separately or jointly as the question requires.
- A break placed at a date chosen after looking at a plot of the data, then tested as a fixed date; that is a search, and step 3's unknown-date test applies.
</failure-modes>

## Worked example

<example>
Simulate a first-order autoregression with standard normal innovations whose coefficient is 0.9 for 1000 steps and 0.5 for the next 1000 (NumPy `default_rng(SeedSequence([20261209, 13]))`, one stream for all three parts below, in order).

1. **Pooled fit.** Over 400 replications the pooled least-squares coefficient averages 0.816 (SD 0.020), near its limit 0.819, the average of the two coefficients weighted by each regime's stationary variance. Its half-life of 3.41 steps describes neither regime, whose half-lives are 6.58 and 1.00 steps.
2. **Calibration.** With a constant coefficient of 0.5 and 2000 steps, over 2000 replications, the largest fixed-date Wald statistic over the dates between 15% and 85% exceeds the χ²₁ value 3.84 in 40.4% of samples, so the naive test finds a break in 40% of break-free series. Against 8.85 it rejects 4.6% (Monte Carlo SE 0.5%), and the simulated 95% point is 8.65.
3. **Detection.** With the planted break, the test at 8.85 rejects in all 400 replications, and the estimated date has median 998 with interquartile range 989 to 1000, against the true 1000.
</example>

## Verify

<verify>
- The stability test is a `statistical` record with `method_family: empirical` on the real data, whose `config` gives the trimming, the candidate dates, the critical value and its source, and whose `trials` counts the break specifications of step 5.
- A simulated critical value is a `statistical` record with `method_family: monte-carlo`, its seeds and the null fit it drew from.
- An estimated break date is an `assumption` claim that each regime-specific estimate lists in `assumes`, so dropping the break shows which results fall with it.
</verify>
