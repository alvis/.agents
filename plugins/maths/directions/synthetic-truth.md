# Synthetic truth

<purpose>
This experimental tactic prevents an estimator, sampler, decision rule or test from being applied to real data without evidence that it recovers a known truth at the real design.
</purpose>

## When to use

<trigger>
An estimator, sampler, decision rule or test is about to be used on real data or relied on. It tests a procedure; a closed-form result is checked by [limits and anchors](limits.md) or [generator and transform consistency](consistency.md) instead.
</trigger>

## Procedure

<procedure>
1. **Fix the real design** before simulating anything: sample size, sampling interval, missingness pattern, dependence, and the parameter region the real data point to.
2. **Recover known parameters.** Simulate R datasets from known parameters at that design, using a simulator verified at the sampling interval in use, and run the full pipeline on each, failure handling included. Record bias, root-mean-square error, interval coverage and the failure rate. A fit that fails or does not converge counts as a failure; it is never dropped.
3. **Give every measure its Monte Carlo error.** A coverage p estimated from R replications has standard error √(p(1 − p)/R); a bias has the replications' standard deviation over √R. Choose R so that this error resolves the difference that matters: at R = 500 the standard error of a 95% coverage is 0.0097, which puts 95% and 92% 3.1 standard errors apart.
4. **Calibrate decision rules under the null.** Generate data under the null with the real data's nuisance structure (dependence, changing variance, the real sampling pattern) and push them through the real pipeline. Report the rejection rate with its Monte Carlo error. For a Monte Carlo test of an observed statistic, use p = (1 + k)/(1 + R), where k counts the replicates at least as extreme as the observed one: counting the observed statistic among the replicates keeps the test valid and p never 0.
5. **Calibrate Bayesian computation by simulation.** Draw a parameter from the prior, data from that parameter, and posterior draws from the data; the rank of the true value of a test quantity among the posterior draws must be uniform. Use a test quantity that depends on the data, such as the log-likelihood of the simulated data at the parameter, because ranks of the parameter alone stay uniform even for a sampler that ignores the data and returns the prior. The ranks are uniform only over roughly independent posterior draws, so thin an MCMC chain until the kept draws number about its effective sample size; ranks taken over autocorrelated draws make a correct sampler fail.
6. **Show the check can fail.** Run a [control](controls.md): a deliberately biased estimator or an anti-conservative test must show up as such.
7. **Report with the design.** Bias and coverage are properties of the procedure at a design; report them with the design they were measured at and with their Monte Carlo errors.
</procedure>

## Failure modes

<failure-modes>
- **A convenient design.** Recovery tested at a small sampling interval or a large sample says nothing about the real one. Step 1 fixes the design first.
- **Dropped failures.** Discarding replications that failed to converge flatters bias and coverage. Step 2 counts them.
- **Noise read as a finding.** Two coverages 0.5 standard errors apart are not different. Step 3 attaches the error.
- **A null without the nuisance structure.** Independent noise under the null hides what dependence does to the test. Step 4 keeps the real structure.
</failure-modes>

## Worked example

<example>
**A bias that only the real design shows.** For dX = −k X dt + s dW sampled at spacing Δ, the Euler-regression drift estimator (1 − b)/Δ, where b is the lag-one least-squares slope, converges to (1 − e^{−kΔ})/Δ instead of k. At k = 2:

| Spacing Δ | Limit of the estimator | Relative bias |
| --- | --- | --- |
| 0.01 | 1.9801 | −1.0% |
| 0.1 | 1.8127 | −9.4% |
| 0.25 | 1.5739 | −21.3% |

Recovery tested at the convenient spacing 0.01 passes. If the real data are sampled at 0.25, the estimator is 21% low, and only step 1's real design shows it.

**An anti-conservative test.** A two-sided t-test of zero mean at nominal level 5% is applied to 200 observations of an autoregression x_t = 0.5 x_{t−1} + e_t with zero mean. Across 4,000 null replications it rejects 27.0% of the time, with a Monte Carlo standard error of 0.7%: more than five times the nominal level. The variance-inflation factor of the sample mean, (1 + 0.5)/(1 − 0.5) = 3, predicts about 26%. With independent noise under the null, the same check would have reported a well-calibrated test.
</example>

## Verify

<verify>
`statistical` records with `method_family: monte-carlo` report bias, coverage, failure rate or rejection rate in `observed`, the design in `config`, the replication seeds in `seeds`, and the Monte Carlo error in `uncertainty`. The control showing the check can fail is recorded beside them.
</verify>
