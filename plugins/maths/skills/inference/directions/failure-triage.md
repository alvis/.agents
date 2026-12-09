# Fit failure triage

<purpose>
This experimental tactic prevents a local optimum, an estimate on a parameter boundary or a fit that never converged from being reported as the estimate, with tests whose reference distribution no longer applies.
</purpose>

## When to use

<trigger>
A numerical fit has run: the optimiser reports failure, an estimate sits on or near a boundary such as a zero variance, a unit correlation or a mixture weight of zero, the likelihood is known to be multimodal or oscillatory, or a rerun from another start gives another answer. A fit that has never been tried on [synthetic truth](../../../directions/synthetic-truth.md) gets that first.
</trigger>

## Procedure

<procedure>
1. Classify the end point from the optimiser's status, the gradient norm and the eigenvalues of the Hessian: interior optimum with a positive definite Hessian; boundary, where a constraint is active; flat, where an eigenvalue is near zero, which goes to [information](information.md) and [identifiability](identifiability.md); or not converged.
2. For a fit that did not converge, change an input before retrying, as [escalation](../../../directions/escalation.md) requires: map constrained parameters to unconstrained ones (log for positive, logit for bounded), rescale parameters to similar magnitudes, and check the gradient against finite differences. An analytic gradient or a reparametrisation that needs algebra goes to `maths:derivation` through the inference → derivation payload in [the workflow](../../../directions/WORKFLOW.md#hand-offs).
3. Start the search from at least 64 points spread over the plausible parameter box by a scrambled Sobol sequence, which covers the box more evenly than random points. A basin reached by a fraction p of starts is missed by all K starts with probability (1 − p)^K, so 64 starts miss a 5% basin with probability 3.8%. Record how many distinct optima appear and what share of starts reached the best; if only one start reached it, double the starts, because a basin hit once may have a sibling of similar size that none hit.
4. When the objective oscillates in a parameter, as a frequency or a phase does, the local optima sit about one oscillation apart, 2π/n for a frequency in n observations. Search a grid finer than a quarter of that spacing, so that some grid point falls within the central lobe of the global optimum, then refine locally.
5. When the null value of a test sits on the boundary of the parameter space, the likelihood ratio statistic is not χ² with the usual degrees of freedom. For one variance component tested at zero, with the other parameters interior, the large-sample reference is an equal mixture of a point mass at zero and χ²₁, whose 95% point is 2.71 rather than 3.84. Small samples can still miss that, so take the critical value or p-value from a parametric bootstrap of the statistic under the null fit, as [uncertainty](uncertainty.md) describes, and run it on [synthetic truth](../../../directions/synthetic-truth.md) at the real design.
6. Report a boundary estimate as on the boundary, with a one-sided interval; never replace it with an interior value or drop the parameter without saying so.
</procedure>

## Failure modes

<failure-modes>
- Every start inside one basin, because the box was too small or the starts clustered; the distinct-optima count then reads 1 while the objective has many.
- A tolerance loose enough that the optimiser stops on a plateau and reports convergence; the gradient norm at the end point catches it.
- The bootstrap for a boundary test generated from the full fit instead of the null fit, which tests nothing.
- A boundary estimate quietly treated as a model with the parameter removed, so the selection step is missing from the [trial count](selection.md).
</failure-modes>

## Worked example

<example>
**Boundary test.** Take a one-way random-effects model with 20 groups of 5 observations and test whether the group variance τ² is zero, by the likelihood ratio, in 10 000 samples simulated with τ² = 0 (NumPy `default_rng(SeedSequence([20261209, 11]))`).

1. The maximum-likelihood estimate of τ² is exactly zero in 58.25% of samples. The exact probability, that the F ratio of between- to within-group mean squares is at most 20/19 on 19 and 80 degrees of freedom, is 58.57%, inside one Monte Carlo standard error of 0.5%.
2. Against the χ²₁ critical value 3.84 the test rejects 1.59% of the time, against a nominal 5%, so it is badly conservative and loses power.
3. Against the mixture value 2.71 it rejects 3.38%, still conservative at this sample size; the simulated 95% point of the statistic is 2.07, which is what step 5's bootstrap supplies.

**Multistart.** Simulate y_t = cos(1.3t + 0.4) + ε_t with standard normal noise for t = 0, …, 99 (seed sequence `[20261209, 111]`), and fit the frequency ω by least squares, with amplitude and phase profiled out by linear regression.

1. One Nelder–Mead search from ω = 1.0 stops at ω̂ = 1.04695 with residual sum of squares 147.141 and reports success.
2. Step 3's 64 Sobol starts on (0, π) end at 24 distinct optima. The best, ω̂ = 1.30896 with residual sum of squares 129.239, was reached by 4 starts (6.2%); a grid at spacing 0.0008, far below step 4's bound of 0.0628/4, confirms it as the global minimum.

The single start returned a local optimum 0.26 below the best, about four oscillation spacings away, and nothing in its own output flagged it.
</example>

## Verify

<verify>
- The fitted claim's `statistical` record lists in `config` the number of starts, the box, the number of distinct optima and the share reaching the best, and its `observed` names the end-point classification of step 1.
- A boundary test is a `statistical` record with `method_family: monte-carlo`, whose `config` names the null fit the bootstrap drew from and the number of bootstrap samples, with its seeds.
- A fit abandoned after the [escalation](../../../directions/escalation.md) stop rule stays `undetermined`, with the stuck signature in `open`.
</verify>
