# Tactic index

Every tactic the `inference` skill runs, in the order a fit usually meets them, with what it does. Each shelf's When to use section, and nothing here, says when it applies. Every tactic here is experimental: none has yet passed the evaluation described in [the plugin README](../../../README.md#evaluating-a-tactic).

## Inference tactics

| Tactic | What it does |
| --- | --- |
| [Observation audit](../directions/observations.md) | Writes the observation model apart from the process model, finds noise, aggregation, rounding and censoring by their signatures, and puts each into the likelihood |
| [Structural identifiability](../directions/identifiability.md) | Decides whether the exact law of the observations determines the parameters, by preimage, Jacobian rank and reparameterisation |
| [Information spectrum, profiles and design](../directions/information.md) | Reads the information eigenvalues, replaces Wald intervals with profiles where they disagree, and chooses spacing and span by information |
| [Baseline ladder](../directions/baselines.md) | Climbs from constant and naive estimators to the proposed one, crediting a rung only for a gain beyond Monte Carlo error |
| [Diffusion likelihoods](../directions/diffusion-likelihood.md) | Uses exact, expanded or simulated transition densities, or exact-moment quasi-likelihood with sandwich errors, instead of an Euler likelihood whose bias never shrinks |
| [Moment, transform and simulation estimators](../directions/moment-estimators.md) | Uses only moments that exist and transform points above the noise, and adds simulation noise to the standard errors |
| [Marginalise exactly and choose the filter](../directions/filtering.md) | Discretises the transition exactly, integrates out what can be integrated exactly, and rejects Gaussian filters whose innovations show they ignore the data |
| [Particle likelihoods and particle MCMC](../directions/particle.md) | Validates the particle filter against an exact case, tunes particles to log-likelihood variance near 1, and keeps particle MCMC exact |
| [Bayesian computation and hierarchical models](../directions/bayesian.md) | Runs dispersed chains with rank-normalised convergence diagnostics and simulation-based calibration that tests whether the sampler used the data |
| [Uncertainty under dependence](../directions/uncertainty.md) | Counts independent units, picks Wald, profile, sandwich, HAC, block or parametric bootstrap by the estimator's behaviour, and measures coverage at the design |
| [Fit failure triage](../directions/failure-triage.md) | Classifies the end point, multistarts from space-filling points, and calibrates boundary tests by simulation from the null fit |
| [Predictive evaluation, leakage and misspecification](../directions/predictive.md) | Evaluates rolling-origin forecasts built only from past data with proper scores and calibration tests on the transforms and their squares |
| [Regimes and parameter stability](../directions/regimes.md) | Tests breaks at unknown dates against the distribution of the maximum, then refits within regimes |
| [Search accounting and selection](../directions/selection.md) | Seals a held-out segment before the first trial, counts every trial, calibrates the best of many, and hands the frozen pipeline to verification |

## Shared tactics

These live at plugin level because other skills run them too; the inference shelves name them at the step where they apply.

| Tactic | Inference uses it to |
| --- | --- |
| [Claim ledger](../../../directions/claims.md) | Record every estimate, assumption and method property with its evidence |
| [Synthetic truth](../../../directions/synthetic-truth.md) | Show an estimator, sampler or test recovers a known truth at the real design before it touches real data |
| [Reproducible computation](../../../directions/reproducibility.md) | Make every simulation and fit rerunnable from its seeds, versions and settings |
| [Controls for checkers](../../../directions/controls.md) | Show a diagnostic or test can fail before trusting its pass |
| [Refutation first](../../../directions/refutation.md) | Look for a counterexample to an identifiability or consistency claim before trying to prove it |
| [Escalation and stuck handling](../../../directions/escalation.md) | Change an input before refitting a failed estimator, and stop by a rule set in advance |
| [Limits, special cases and anchors](../../../directions/limits.md) | Check a fitted formula or estimator against cases where its answer is known |
| [Statement fidelity and hypothesis use](../../../directions/fidelity.md) | Keep the estimand and the question actually asked the same |
| [Identity checking](../../../directions/identities.md) | Check a closed-form moment or covariance used by an estimator |
| [Generator and transform consistency](../../../directions/consistency.md) | Check a density, moment or transform received from derivation before fitting with it |
