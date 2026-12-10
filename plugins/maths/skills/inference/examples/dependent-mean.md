# Interval for the mean of a persistent series

A worked instance of the dependent-data branch of [uncertainty](../directions/uncertainty.md): the standard error of a sample mean when the observations are autocorrelated, comparing an independent-data formula, fixed bandwidths, and the plug-in bandwidths the shelf gives.

## Setup

The series is a first-order autoregression e_t = 0.9e_{t−1} + z_t with standard normal z_t, started from its stationary law, n = 1000, and true mean 0. Its long-run variance is (1 + 0.9)/(1 − 0.9) = 19 times its marginal variance, so the independent-data standard error is about √19 ≈ 4.4 times too small. Each of 2000 replications is drawn from NumPy `default_rng(SeedSequence([20261209, 909]))`, one stream for the series and the bootstrap resamples, in that order.

Each method gives a standard error for the sample mean, and the nominal 95% interval is the mean ± 1.96 standard errors:

- **independent**: the sample standard deviation over √n;
- **HAC**: the Bartlett-kernel long-run variance with lag L, weights 1 − l/(L + 1), divided by n;
- **circular block bootstrap**: the standard deviation of 400 resampled means, each built from blocks of length b drawn with wrap-around.

The plug-in rows fit ρ̂, the lag-one autocorrelation of the demeaned series, and set L = ⌈1.1447(α̂n)^{1/3}⌉ with α̂ = 4ρ̂²/((1 − ρ̂)²(1 + ρ̂)²), and b = ⌈(6ρ̂²/(1 − ρ̂²)²)^{1/3} n^{1/3}⌉. At ρ̂ = 0.9 both are 52; the fitted ρ̂ runs a little below 0.9, which is why the medians below are 51.

## Result

Coverage of the nominal 95% interval over 2000 replications; Monte Carlo standard errors are 0.007 to 0.011.

| Method | Bandwidth or block length | Coverage |
| --- | --- | --- |
| Independent | none | 0.342 |
| HAC | L = 10 = n^{1/3} | 0.791 |
| HAC | L = 50 | 0.907 |
| HAC | plug-in, median 51 (interquartile range 48 to 54) | 0.908 |
| Block bootstrap | b = 10 = n^{1/3} | 0.775 |
| Block bootstrap | b = 50 | 0.904 |
| Block bootstrap | plug-in, median 51 | 0.904 |

## What it shows

1. The independent formula covers the mean a third of the time; any report that counts rows as units is this wrong at this persistence.
2. Taking the n^{1/3} rate as the bandwidth itself, L = b = 10, still undercovers by 16 to 18 points, because the constant in front of the rate grows with persistence: about 5 at ρ = 0.9.
3. The plug-in recovers the right constant from the data and matches the best fixed choice. The remaining shortfall to 95%, 4 to 5 points, comes from estimating the long-run variance from only about 1000/51 ≈ 20 blocks' worth of independent information, which biases it downward and adds noise that a normal critical value ignores. Report the coverage measured at the real design beside the interval, as step 6 of the shelf requires, rather than claiming the nominal 95%.
