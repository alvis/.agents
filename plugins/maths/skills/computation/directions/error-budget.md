# Error budget

<purpose>
This experimental tactic prevents a number from being reported, or declared to agree with a claim, before its total error has been sized against the decision the number feeds.
</purpose>

## When to use

<trigger>
Use it before producing any number that a claim, a decision or another skill will rely on, and whenever another skill sends a numerical-check request through the [workflow's hand-offs](../../../directions/WORKFLOW.md#hand-offs). It does not apply to throwaway exploration whose numbers never reach the ledger or the reply; once a number is quoted, it applies.
</trigger>

## Procedure

<procedure>
1. Write down the decision and the smallest discrepancy δ that would change it. Take δ from the request; when the request gives none, derive it from the candidate answers on the table, or ask the sender. Set the total error budget below δ/2, because a result whose error reaches δ/2 can sit equally close to both candidates.
2. When inference asks for simulated quantities, its request states the largest simulation noise as a fraction of its sampling standard error; that fraction times the standard error is the budget.
3. List every error source that applies: discretisation (step, grid, mesh), truncation (domain, series, integration range, tail), sampling (Monte Carlo), rounding and conditioning, and error in inputs that are themselves estimates. Give each a share of the budget.
4. Measure each term by moving its knob alone while the others sit at their finest affordable setting. Discretisation and truncation go through [refinement](refinement.md), rounding through [conditioning](conditioning.md), and sampling through the sample variance. A term without a measured number is not negligible; it is unmeasured.
5. Report every Monte Carlo number as estimate ± half-width at a stated confidence level, together with the standard error, the sample size, the seeds and the approximation behind the interval (normal, binomial, bootstrap). Accumulate means and variances in one stable pass, such as Welford's update, never as E[X²] − E[X]².
6. Spend the next unit of effort on the largest term. When discretisation bias exceeds the sampling half-width, more paths cannot help: refine, extrapolate at a confirmed order, or remove the bias by construction. When sampling dominates, add paths or use [variance reduction](variance-reduction.md).
7. Declare agreement with a claimed value only when both hold: the value lies inside the interval at the finest level, and the bias across h, h/2 and h/4 shrinks at the expected order. Either alone can be an accident, such as a bias that happens to cancel the noise at one level.
8. Report zero observed events as an upper bound, never as probability zero. With n independent trials and none observed, the one-sided 95% upper bound is 1 − 0.05^{1/n}, close to 3/n, because (1 − p)ⁿ = 0.05 is the largest p still giving a 5% chance of seeing nothing.
9. Re-measure the budget in the production configuration: the parameters, horizon, precision and code path that produce the reported number.
</procedure>

## Failure modes

<failure-modes>
- **Heavy tails.** When the summand has infinite variance, the sample standard error is finite but meaningless and the interval under-covers. For the mean of a Pareto law with tail index 1.5 (mean 3, infinite variance) and 1000 draws, nominal 95% intervals covered the mean in 75.8% ± 0.8% of 10,000 replications. Notice it by checking which moments of the summand exist before trusting a standard error, and by a standard error that jumps when one large draw arrives.
- **Cancellation in the variance.** The four values 10⁹ + 4, 10⁹ + 7, 10⁹ + 13 and 10⁹ + 16 have population variance 22.5; E[X²] − E[X]² in double precision returns −128, while Welford's update returns 22.5.
- **An unmeasured term assumed small.** Rounding and truncation are the usual ones; each needs a number at the production setting.
- **A budget measured off production.** A term measured at a coarse horizon or a convenient parameter says nothing about the reported run.
- **Agreement by overlap alone.** An interval that contains the claim while the level-to-level bias trend is inconsistent is not agreement.
</failure-modes>

## Worked example

<example>
Derivation claims that a standard Brownian motion reaches level 1 before time 1 with probability 2(1 − Φ(1)) = 0.31731, by the reflection principle, and says a discrepancy of 0.01 would matter. The budget is therefore 0.005.

1. **Plan.** Simulate 10⁵ paths on a grid of step h = 1/52 and count paths whose grid maximum reaches 1.
2. **Sampling term.** The standard error is 0.0014, a 99% half-width of 0.0037, inside the budget.
3. **Discretisation term.** Drive the same paths at h, h/2 and h/4 by summing the finest increments. The estimates are 0.28306, 0.29294 and 0.30001. The level differences, 0.00988 and 0.00707, have ratio 1.40, close to √2, which is the signature of a bias of order h^{1/2}, the rate at which a grid misses crossings between its points. Under that order the bias left at h/4 is 0.00707/(√2 − 1) = 0.0171, estimated without using the claimed value.
4. **Diagnosis.** The finest 99% interval is [0.2963, 0.3037] and excludes the claim, but the bias of 0.017 is 3.4 times the whole budget and 4.6 times the half-width. More paths would shrink the interval around the wrong number. The run neither supports nor refutes the claim yet.
5. **Remove the bias by construction.** Between grid points the path is a Brownian bridge. For step i, from a to c over length h, set pᵢ = 1 when either end is at or above b, and otherwise pᵢ = exp(−2(b − a)(b − c)/h), the bridge's probability of crossing b. Averaging 1 − ∏(1 − pᵢ) over paths is unbiased for the continuous-time probability at any h. Without the guard the formula is applied outside its domain: on 2 × 10⁴ test paths it returned per-path values from −1.7 × 10³ to 6.9 × 10⁴ and a mean of 7.26 for a probability. On the same paths at h = 1/52 it gives 0.3189 ± 0.0037 at 99%, which contains 0.31731.
6. **Close the budget.** Sampling 0.0037; discretisation zero by construction; rounding below 10⁻¹⁰ by the bound n·u for a sum of n = 10⁵ terms at unit roundoff u = 1.1 × 10⁻¹⁶. The total is under 0.005, and agreement is declared at this configuration.

As a cross-check, Richardson extrapolation at the confirmed order 1/2, P(h/4) + (P(h/4) − P(h/2))/(√2 − 1), gives 0.31708 ± 0.00427, also consistent, but it rests on the bias expansion having no larger next term.
</example>

## Verify

<verify>
The claim gains a `statistical` record, `method_family: monte-carlo`, whose `config` lists every knob with its value, including paths and the levels run, whose `tolerance` states the agreement rule of step 7, and whose `observed` gives the finest estimate, its half-width and the bias trend. A deterministic computation gets a `numerical` record instead, with the budget terms in `observed`. The evidence file holds the budget table: one row per term, its measured size and the knob setting it was measured at. Simulation never makes a claim `true`; [the ledger format](../../../templates/claims.md#rules) says which records can.
</verify>
