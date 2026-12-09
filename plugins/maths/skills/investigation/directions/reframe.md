# Reframe

<purpose>
This experimental tactic prevents a stuck line from being retried unchanged, and an answer from an easier variant from being carried back to the original problem without a check.
Every step of it is unsettled and may change or be removed; only a transfer proved as its own claim is trusted.
</purpose>

## When to use

<trigger>
Use it when [escalation](../../../directions/escalation.md) has recorded the same stuck signature twice on one claim, meaning two attempts that changed their input still stopped at the same obstruction. A first failure, or two failures with different signatures, goes back to escalation, because one obstruction met once does not show that the framing is at fault.
</trigger>

## Procedure

<procedure>
1. **Write the stuck signature** in one line: the step where every attempt stops and what is missing there.
2. **Generate variants** of the stuck claim, each as its own ledger claim:
   - a special case, by fixing a parameter, lowering the dimension or imposing a symmetry;
   - a generalisation, by adding a parameter that permits induction or differentiation;
   - a dual or complementary statement;
   - a discrete version of a continuous problem, or the reverse.
3. **Keep only variants that keep the difficulty.** For each, say whether the stuck signature still occurs in it. A variant that is easy because the obstruction has been removed teaches nothing about the obstruction.
4. **Solve the easiest variant that keeps the difficulty,** and name the technique that solved it, such as a martingale, a potential, an invariant, a coupling or a recurrence. The technique is what transfers; the answer is not.
5. **Or bring in an auxiliary object directly:** a potential or Lyapunov function, an invariant or monovariant, a coupling, or a martingale built from a function f with L f constant. Apply it mechanically to the stuck step until it yields nothing new.
6. **Transfer as a claim of its own.** State the technique's conclusion for the original problem as a new claim, together with the conditions it needs there, such as integrability or a bounded stopping time. The original claim adds it to `depends_on`, and the transfer is proved like any rung, by hand-off to `maths:derivation`.
7. **Check the transfer** with [limits](../../../directions/limits.md): the original answer must reduce to the variant's answer in the limit that connects them.
</procedure>

## Failure modes

<failure-modes>
- **A variant that drops the difficulty,** such as replacing a random process by its mean path; step 3 rejects it because the stuck signature no longer occurs.
- **The answer transferred instead of the technique,** so a number from the variant is quoted for a problem where it is false.
- **A transfer never checked:** the technique's conditions, such as optional stopping's need for a bounded or integrable stopping time, are assumed in the original setting instead of shown.
- **Reframing as avoidance:** reframing after a first failure, before escalation has shown the signature repeats.
</failure-modes>

## Worked example

<example>
**Stuck claim.** For standard Brownian motion W from 0 and τ the first time W leaves (−2, 3), E τ = 6. Two attempts that first find the law of τ stop at the same signature: the law is an infinite series, and neither attempt can sum the series for its mean.

**Variant that keeps the difficulty.** Simple random walk S from 0, stopped at N, the first time it hits −2 or 3. The difficulty, a random exit time from an interval, survives. Writing E_k for the expected number of steps from k, E_k = 1 + (E_{k−1} + E_{k+1})/2 with E_{−2} = E_3 = 0 has the solution E_k = (k + 2)(3 − k), so E₀ = 6; the values at k = −1, 0, 1, 2 are 4, 6, 6 and 4.

**Technique, not answer.** The variant is solved just as well by a martingale: S_n² − n has mean zero increments, because each step adds variance 1. Its Brownian analogue is W_t² − t.

**Transfer as a claim.** "τ is finite almost surely and E τ = E W_τ²" is a new claim the stuck claim depends on. Its proof stops W_t² − t at τ ∧ t, so E W²_{τ∧t} = E(τ ∧ t), then lets t grow: the right side converges by monotone convergence and the left by bounded convergence, since |W| ≤ 3 before τ. τ is finite because in each unit of time W moves more than 5, the width of the interval, with probability P(|Z| > 5) ≈ 5.7 × 10⁻⁷ independently of the past, so P(τ > n) ≤ (1 − 5.7 × 10⁻⁷)ⁿ. Optional stopping of W itself gives P(W_τ = 3) = 2/5, hence E τ = 9 × 2/5 + 4 × 3/5 = 6.

**Carrying the answer instead.** With drift, dX = dt + dW from 0 on the same interval, quoting the variant's 6 is wrong. The technique transfers: X_t − t and e^{−2X_t} are martingales, so P(X_τ = 3) = (1 − e⁴)/(e^{−6} − e⁴) ≈ 0.9817 and E τ = E X_τ = 3 × 0.9817 − 2 × 0.0183 ≈ 2.909. Solving u″/2 + u′ = −1 on (−2, 3) with zero boundary values gives the same value at 0, (3e^{10} − 5e^{6} + 2)/(e^{10} − 1) ≈ 2.909.

**Check the transfer.** For drift μ, the same solution is (3e^{10μ} − 5e^{6μ} + 2)/(μ(e^{10μ} − 1)), which tends to 6 as μ → 0, so the drifted answer reduces to the driftless one.
</example>

## Verify

<verify>
- The stuck signature is recorded twice in the attempt log before the reframe started.
- Each variant is its own ledger claim, with a line saying whether it keeps the stuck signature.
- The transfer is its own claim in the stuck claim's `depends_on`, labelled `undetermined` until its `analytic` record returns from `maths:derivation`.
- A `special_cases` record on the transferred result lists the limit that connects it to the variant.
- The ledger validator passes.
</verify>
