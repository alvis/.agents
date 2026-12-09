# Observation audit

<purpose>
This experimental tactic prevents fitting a model of the latent process to data that measure something else: values with measurement noise, time averages, rounded or censored values, or values recorded at times other than those assumed.
</purpose>

## When to use

<trigger>
Real data are about to be fitted for the first time, or a fit's estimates move when the sampling interval, the data source or the cleaning changes. Data simulated from the model under study need no audit; data simulated to stand in for real data need the same audit as the real data.
</trigger>

## Procedure

<procedure>
1. Write the observation model separately from the process model: what each recorded value measures, at which time stamp, with what error, resolution and units, and whether it is a point value or an average or sum over an interval. List every cleaning, filtering, censoring, truncation or survivorship rule applied before the data arrived, and the rule that decides which values are missing.
2. Look for the signature of each departure in the data. Additive noise on a Markov state lowers the lag-one autocorrelation of the levels but leaves the decay from lag one onwards unchanged, so for a state that is first-order autoregressive on the sampling grid, compare ρ̂(1) with ρ̂(2)/ρ̂(1), which agree without noise. For a quantity summed over increments, plot the sum against the sampling interval: under noise it grows as the interval shrinks. Interval averages create dependence of their own: differences of averages of a random walk have lag-one autocorrelation 1/4, not 0. Ties and heaped values reveal rounding; a pile at a limit reveals censoring.
3. Put each departure found into the likelihood rather than cleaning it away: measurement noise as a state-space model with the noise variance as a parameter, handled by [filtering](filtering.md); interval averages by integrating the state over the interval in the transition; rounding and censoring by interval probabilities in place of densities.
4. Test whether a departure is present by fitting the model with and without it. A noise variance or a censoring fraction of zero sits on the boundary of its parameter space, so the test follows [fit failure triage](failure-triage.md).
5. When the departure cannot be modelled, change the data so that it is negligible, and show that it is: for noise in summed squared increments, sample sparsely enough that the noise term is small against the quantity measured, and report the remaining bias next to the estimate.
6. Run [synthetic truth](../../../directions/synthetic-truth.md) with the observation model in the simulator, so the recovery check sees the data the estimator will see.
</procedure>

## Failure modes

<failure-modes>
- Noise or aggregation hidden by a smoothing or interpolation step upstream, which the step 1 list misses; ask for the raw values and the pipeline.
- A noise-blind fit that looks precise: its standard error is small around the wrong value, and more data shrink the error without moving the estimate.
- Different noise levels in different periods, which a single noise variance absorbs into spurious changes in the process parameters; [regimes](regimes.md) checks for this.
- Sparse sampling that removes the bias but discards so much data that the variance dominates; report both.
</failure-modes>

## Worked example

<example>
**Noise on a mean-reverting state.** Simulate the Ornstein–Uhlenbeck process dX = −2X dt + dW at spacing 0.25 for 4000 steps, and record X plus independent normal noise with variance 0.25, equal to the stationary variance of X (NumPy `default_rng(SeedSequence([20261209, 12]))`).

1. The noise halves the lag-one autocorrelation of the levels, from e^{−0.5} = 0.6065 to 0.3033, so the noise-blind estimate k̂ = −log ρ̂(1)/0.25 tends to 4.77 instead of 2. Over 50 replications it averages 4.72 with standard deviation 0.23: wrong by more than ten of its own standard deviations.
2. Step 2 sees it in the first replication: ρ̂(1) = 0.267 while ρ̂(2)/ρ̂(1) = 0.602. In the noise-free series the same two numbers are 0.603 and 0.604.
3. Step 3's state-space fit, with the noise variance as a third parameter, averages k̂ = 2.04 (SD 0.28), ŝ = 1.02 (SD 0.10) and noise variance 0.245 (SD 0.020) over 20 replications.

**Noise in summed squared increments.** Simulate a random walk with total variance 10⁻⁴ over 23 400 steps and add independent noise with standard deviation 5 × 10⁻⁴ to each recorded value (seed sequence `[20261209, 1212]`, 200 replications). The noise adds 2 × 23 400 × (5 × 10⁻⁴)² = 0.0117 to the sum of squared increments, 117 times the quantity sought.

1. The noise-free sums average 9.99 × 10⁻⁵ and the noisy ones 0.011806, a difference of 0.011706.
2. Step 5 keeps every 300th value, 78 increments, which predicts 10⁻⁴ + 2 × 78 × (5 × 10⁻⁴)² = 1.390 × 10⁻⁴. The simulated mean is 1.403 × 10⁻⁴ with standard deviation 2.4 × 10⁻⁵: the bias falls from 117 times the target to 39% of it, and the report must say so.
</example>

## Verify

<verify>
- The step 1 observation model is an `assumption` claim in the ledger, listed in `assumes` by every fitted claim on these data, with the diagnostics of step 2 as its evidence.
- Each departure test of step 4 is a `statistical` record with `method_family: empirical` on the real data, and the synthetic recovery of step 6 is a `statistical` record with `method_family: monte-carlo` whose `config` includes the observation model.
- A remaining bias, as in step 5, appears in the estimate's `observed` beside its standard error.
</verify>
