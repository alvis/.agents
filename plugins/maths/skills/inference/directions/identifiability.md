# Structural identifiability

<purpose>
This experimental tactic prevents estimation effort on parameters that no amount of data from the planned observation scheme can separate.
</purpose>

## When to use

<trigger>
Before fitting any parameterised model, and again whenever the model, the observation equation or the sampling scheme changes, because identifiability belongs to all three together. It asks whether the exact law of the observations determines the parameters; whether the data at hand pin them down is a separate question that [information](information.md) answers.
</trigger>

## Procedure

<procedure>
1. Write the observation map from the parameters θ to the law of the observed record. Include the latent dynamics, the observation equation with its noise, the sampling times, and anything the analysis discards, such as the time order when only a histogram is used.
2. Reduce that law to summaries that determine it: the transition density of a sampled Markov process, or the mean and autocovariances of a Gaussian stationary sequence. When a density or moment is not yet available, send the model to `maths:derivation` with its parameter range, using the inference → derivation payload in [the workflow](../../../directions/WORKFLOW.md#hand-offs).
3. Find the preimage of one law: solve map(θ) = map(θ₀). A single point means θ is identified at θ₀; a curve or surface names the combinations the data cannot separate.
4. When the map is too involved to invert by hand, compute the Jacobian of θ ↦ summaries at three or more random parameter points. Its generic rank is the number of locally identified combinations and its null vectors are the invisible directions. Use random points, because the rank at a special point (zero drift, a symmetric value) can fall below the generic rank.
5. Check discrete symmetries separately: a full-rank Jacobian still allows several isolated preimages, such as x and −x when only x² is observed, or relabelled mixture components.
6. Reparameterise to the identified combinations and fit those. Fix an unidentified direction, or give it an informative prior, only for a reason from outside the data, and record that reason as an `assumption` claim through [the claim ledger](../../../directions/claims.md).
7. Confirm the conclusion by recovery on simulated data, following [synthetic truth](../../../directions/synthetic-truth.md): two parameter sets with the same observation law must give the same likelihood, and two sets the map separates must not.
</procedure>

## Failure modes

<failure-modes>
- Fitting unidentified parameters anyway: the optimiser stops at a start-dependent point on a ridge. Notice it when estimates move with the start while the maximised likelihood stays equal to rounding.
- Adding model components or computation to repair a structural non-identifiability. Nothing inside the model repairs it; only a different observation scheme or information from outside the data does.
- Concluding identifiability from the rank at one special parameter value.
- Missing a discrete symmetry because the local rank is full; the posterior or likelihood then has mirror modes that [failure triage](failure-triage.md) finds only by multistart.
</failure-modes>

## Worked example

<example>
An Ornstein–Uhlenbeck process dX = −kX dt + s dW is observed only through its stationary marginal, as when time order is discarded or each value comes from a different unit.

1. The map is (k, s) ↦ N(0, s²/(2k)). The preimage of N(0, 0.5) is the curve s² = k, which contains (1, 1), (2, √2) and (4, 2); exact arithmetic gives s²/(2k) = 1/2 at each.
2. Simulate 1001 values of the stationary process with k = 1 and s = 1 at spacing 0.5 (NumPy `default_rng(SeedSequence([20261209, 1]))`). The marginal log-likelihood is −994.5325 at all three points. The transition log-likelihood, which uses the time order, is −823.70, −862.26 and −938.99: the sampled time series separates them.
3. The Jacobian of (k, s) ↦ s²/(2k) at (1, 1) is (−0.5, 1), of rank 1, with null direction (1, 0.5), tangent to s² = k; at three random points it also has rank 1. The Jacobian of (k, s) ↦ (γ₀, γ₁), the lag-zero and lag-one autocovariances s²/(2k) and e^{−0.5k} s²/(2k), has rank 2 at (1, 1) and at three further random points. Its smallest singular value is 0.0022 at (2.349, 0.265): the direction is identified but weakly, which is a question for [information](information.md), not this tactic.
4. Reparameterise to v = s²/(2k). The marginal profile log-likelihood over k, with s set to √(2kv̂), is −987.5706 at k = 0.25, 1, 4 and 16. Reporting any k̂ from the marginal alone reports the optimiser's start.

Skipping the tactic and fitting (k, s) by maximum marginal likelihood returns whichever point of the curve the optimiser's start leads to, with a Hessian that is singular along the curve's tangent, (1, 0.5) at (1, 1); step 3 catches this before any fitting.
</example>

## Verify

<verify>
- A non-identification result is a `counterexample` claim whose statement gives two parameter sets with the same observation law and whose `refutes` names the identifiability claim. Its `numerical` record is `supported` with `certified: true` when exact arithmetic produced the equality, as with s²/(2k) = 1/2 above, and cites as `control` a run of the same program that reproduces a known value. Both claims stay `undetermined` until `maths:verification` reviews that the program computes what the statement says and sets `alignment_reviewed: true`; the counterexample is then `true` and the identifiability claim `false`.
- An identification result is a `theorem` claim with an `analytic` record at `derived`; it stays `undetermined` until `maths:verification` audits it, with the audit named in `open`. The Jacobian ranks go in a `numerical` record with `method_family: deterministic-numerics`, the points in `config`, and `certified: false`.
- The recovery check is a `statistical` record with `method_family: monte-carlo`, its seeds, and the likelihoods at both parameter sets in `observed`.
- An adopted reparameterisation or fixed direction appears as an `assumption` claim that the fitted claims list in `assumes`.
</verify>
