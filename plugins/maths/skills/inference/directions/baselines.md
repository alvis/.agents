# Baseline ladder

<purpose>
This experimental tactic prevents crediting a complex estimator or model component with accuracy that a simpler rung already delivers, or missing that it does worse.
</purpose>

## When to use

<trigger>
Before reporting any estimator's accuracy or any model's predictive performance, before adding a model component, and before choosing an estimation method at all: no method, whether maximum likelihood, Bayesian or a neural network, is the default until it has climbed the ladder.
</trigger>

## Procedure

<procedure>
1. List the rungs in order of cost:
   1. a constant: the value a user would guess with no data, or for forecasts the unconditional mean or the last value;
   2. a cheap consistent estimator, such as moments or least squares on the exact discretisation;
   3. the exact or oracle estimator where one exists, such as the exact likelihood or the Kalman filter for a linear Gaussian model;
   4. the proposed method, with each added model component as its own rung above the previous one, so the ladder doubles as the ablation.
2. Run every rung on the same simulated datasets with the same seeds, following [reproducible computation](../../../directions/reproducibility.md), and score each against the known truth under [synthetic truth](../../../directions/synthetic-truth.md): bias, standard deviation and root-mean-square error for an estimator, or a strictly proper score for a forecast, as in [predictive evaluation](predictive.md).
3. Start every rung's optimiser from the same value computed from the data, never from the true parameter.
4. Credit a rung only when it beats the rung below by more than twice the Monte Carlo standard error of the paired difference across replications, because a smaller gap is within the noise of the comparison itself.
5. When the proposed method loses to the exact rung, look for a bug or a hidden approximation before tuning it: compare its value with the known limits of biased shortcuts, such as the Euler limit below.
</procedure>

## Failure modes

<failure-modes>
- Comparing only with the constant rung, which almost anything beats.
- Starting the candidate's optimiser at the true parameter in a synthetic test, which leaks the answer into the comparison.
- Running rungs on different datasets or seeds, so sampling noise is read as a gain.
- Choosing the winning rung on the data that also reports its performance; count every rung as a trial, following [search accounting](selection.md).
</failure-modes>

## Worked example

<example>
An Ornstein–Uhlenbeck process dX = −kX dt + dW with k = 2 is sampled at Δ = 0.25 for n = 4000 steps, 200 replications started from the stationary law (NumPy `default_rng(SeedSequence([20261209, 3]))`). With b the lag-one least-squares slope:

| Rung | Mean of k̂ | Standard deviation | Root-mean-square error |
| --- | --- | --- | --- |
| Constant guess k̂ = 1 | 1.0000 | 0 | 1.0000 |
| Euler regression (1 − b)/Δ | 1.5714 | 0.0501 | 0.4315 |
| Exact transition −ln(b)/Δ | 1.9968 | 0.0825 | 0.0824 |

The Euler rung converges to (1 − e^{−kΔ})/Δ = 1.5739, not to k. A candidate method that reports k̂ ≈ 1.6 with a small standard error has beaten the Euler rung by nothing and lost to the exact rung by 0.4, five times the exact rung's standard deviation. Its value sitting on the Euler limit points to a discretised likelihood inside it, which is the bug to look for before any tuning; [diffusion likelihoods](diffusion-likelihood.md) gives the remedy.
</example>

## Verify

<verify>
- Each rung's performance is a `statistical` record with `method_family: monte-carlo` on the `estimator` claim for that rung, all sharing one `config` (design, replications) and one seed list, with bias, standard deviation and root-mean-square error in `observed`.
- The proposed method's claim states the rung it beats and by how much, and its `tolerance` is the paired-difference criterion of step 4.
- The `config.trials` count of any reported fit includes every rung that was tried.
</verify>
