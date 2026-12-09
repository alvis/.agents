# Predictive evaluation, leakage and misspecification

<purpose>
This experimental tactic prevents in-sample fit or look-ahead leakage from being reported as predictive skill, and a misspecified model from passing as adequate.
</purpose>

## When to use

<trigger>
A fitted model will forecast, its adequacy is in question, or models are compared by how well they predict. Comparing estimators of a parameter against known truth belongs to the [baseline ladder](baselines.md); this tactic judges predictions of observable data.
</trigger>

## Procedure

<procedure>
1. Name the estimand under misspecification: the pseudo-true parameter, the value that brings the model closest to the data-generating law in Kullback–Leibler divergence. Interpret the estimates as that value, and use sandwich standard errors, as in [uncertainty](uncertainty.md).
2. Produce predictive distributions that integrate over parameter uncertainty, through posterior or bootstrap draws, and over latent-state uncertainty, through filtered, never smoothed, states.
3. Evaluate with rolling origins. At every origin t, compute everything from data before t: parameters, standardisation means and scales, thresholds, imputations and selected features. Audit this by listing every quantity computed from data with the index range it used.
4. Score with strictly proper scoring rules, such as the log score or the continuous ranked probability score, and the log or Brier score for event probabilities, because an improper score can rank a miscalibrated forecast above the true one.
5. Check calibration with the probability integral transform u_t = F_t(y_t). Test u for uniformity. Test z = Φ⁻¹(u) for autocorrelation with a heteroskedasticity-robust portmanteau test, which sums over the lags l the ratio (Σ_t z_t z_{t−l})² / Σ_t z_t² z_{t−l}², with z demeaned, and compares the sum with χ² on as many degrees of freedom as lags; the ordinary Ljung–Box test assumes constant variance and rejects for heteroskedasticity alone. Test z² with the Ljung–Box test, which catches volatility clustering that the model misses. For h-step forecasts, the transforms are autocorrelated up to lag h − 1 by construction, so test lags of h and beyond. Take every critical value from [synthetic truth](../../../directions/synthetic-truth.md) that re-estimates the parameters exactly as the pipeline does, because a parameter estimated once leaves its estimation error in every transform and pushes the tests above their nominal size.
6. Compare with the forecasts of the lower [baseline](baselines.md) rungs by the mean score difference, with a standard error that is robust to serial dependence, because score differences of overlapping forecasts are autocorrelated.
</procedure>

## Failure modes

<failure-modes>
- In-sample fit reported as predictive skill.
- Look-ahead through a full-sample normalisation, threshold or estimate.
- Reading a histogram of the probability integral transform while ignoring its dependence.
- An ordinary Ljung–Box test on z when the forecast errors are heteroskedastic, which then rejects too often for a reason other than the one it tests; in the example it rejects 19% of the time at nominal 5% even with the true parameters.
- Parameters estimated once and then held fixed, which inflates the size of every test on the transforms, uniformity included: in the example a correctly specified model's autocorrelation tests on z reject about 9% of the time at nominal 5%, and its uniformity test 7.3%; the simulated critical values of step 5 correct it.
- Standard errors that treat each prediction as independent when the unit is a path or an origin.
</failure-modes>

## Worked example

<example>
**Leakage through one constant.** Simulate 2000 Gaussian random walks of length 1000 (NumPy `default_rng(SeedSequence([20261209, 10]))`). The rule predicts a rise over the next 20 steps whenever the current value is below a reference mean.

1. With the full-sample mean as reference, the rule is right 56.16% of the time over 976 441 predictions, with a standard error of 0.17% computed with the walk as the independent unit.
2. With the mean of past values only, it is right 50.14% (standard error 0.18%), which is all a random walk allows.

The whole six-point gain is leakage through one standardisation constant, which step 3's audit finds. A standard error that treats each prediction as independent, 0.05%, is 3.4 times too small.

**Calibration.** An AR(1) model with Gaussian errors is fitted by least squares without an intercept to the first half of 2000 values, once, and one-step probability integral transforms are computed on the second half, either with those estimates or with the true coefficient 0.5 and scale 1. The tests are a χ² test of uniformity on 10 bins, and the Ljung–Box and robust portmanteau tests of step 5 at 10 lags, 2000 replications (`SeedSequence([20261209, 1010])`). Rejection rates at 5%, with Monte Carlo SE about 0.5%:

| Data | Parameters | Uniformity | z, Ljung–Box | z, robust | z², Ljung–Box |
| --- | --- | --- | --- | --- | --- |
| Gaussian AR(1) with coefficient 0.5, the fitted model | estimated once | 0.073 | 0.097 | 0.097 | 0.047 |
| The same | true | 0.052 | 0.056 | 0.056 | 0.045 |
| The same with GARCH(1,1) errors, ω = 0.05, α = 0.10, β = 0.85 | estimated once | 0.450 | 0.252 | 0.090 | 0.996 |
| The same with GARCH(1,1) errors | true | 0.342 | 0.192 | 0.054 | 0.996 |

1. With the true parameters the correct model passes every test at about the nominal rate.
2. Estimating the coefficient once pushes both tests on z to 9.7% for the correct model; two further runs of 10 000 replications, from a stationary and from a zero start (`SeedSequence([20261209, 1010]).spawn(2)`), put the Ljung–Box rate at 9.2% and 8.7%, against 5.4% and 5.1% with the true coefficient. Step 5's simulated critical values absorb this.
3. Under GARCH errors the Ljung–Box test on z rejects 19% of the time even with the true parameters, while the robust test holds 5.4%. The test on z² flags the misspecification almost every time, and uniformity less reliably.
</example>

## Verify

<verify>
- The out-of-sample comparison is an `empirical_finding` claim with a `statistical` record, `method_family: empirical`, whose `config` holds the origins, window, horizon and `trials`, and whose `uncertainty.sampling` names the dependence-robust standard error of the mean score difference.
- The calibration tests on real forecasts are a `statistical` record with `method_family: empirical`; their behaviour on synthetic data from the fitted model and from a richer model is a `statistical` record with `method_family: monte-carlo` under [synthetic truth](../../../directions/synthetic-truth.md).
- The step 3 audit list is an evidence file cited by the comparison's record.
</verify>
