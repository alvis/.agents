# Interchange

<purpose>
This experimental tactic stops a derivation from swapping limits, expectations, derivatives, sums or integrals, or from evaluating a martingale at a stopping time, where no theorem allows it.
</purpose>

## When to use

<trigger>
A step moves a limit, expectation, derivative, sum or integral past another; passes a limit inside an expectation; differentiates under an integral; applies Dynkin's formula; or evaluates a martingale identity at a random time. Every such step needs a licence, however obvious its result looks.
</trigger>

## Procedure

<procedure>
1. Mark every interchange in the write-up, including the implicit ones: E of a sum as the sum of E, the derivative of an expectation as the expectation of a derivative, E of a limit as the limit of E, a double integral in either order, and E M_τ = E M₀.
2. Name the licensing theorem and check its hypothesis at that step:

   | Interchange | Licence | Hypothesis to check |
   | --- | --- | --- |
   | Limit inside an expectation or integral | Dominated convergence | One integrable g with \|fₙ\| ≤ g for every n |
   | Same | Monotone convergence | 0 ≤ fₙ, increasing in n |
   | Same, with no dominating function | Vitali | fₙ → f in probability and {fₙ} uniformly integrable |
   | Order of a double integral or sum | Tonelli | The integrand is non-negative |
   | Same | Fubini | The absolute value is integrable on the product |
   | Derivative inside an integral | Differentiation under the integral | f(θ, x) absolutely continuous in θ for almost every x, and \|∂_θ f(θ, x)\| ≤ g(x) with g integrable, for θ in a neighbourhood |
   | Martingale at a stopping time | Optional stopping | τ bounded; or the stopped martingale uniformly integrable; or, in discrete time, E τ < ∞ with bounded increments |

3. Apply Dynkin's formula only at a localised time. With τₙ = τ ∧ n ∧ (first exit from the ball of radius n), E f(X_{τₙ}) = f(x) + E∫₀^{τₙ} Lf(X_s) ds holds for C² f. Then pass n → ∞ under a licence from the table.
4. Apply optional stopping at τ ∧ t first, which is bounded, then pass t → ∞ under dominated or monotone convergence. When neither applies, the identity at τ is unproven.
5. When a hypothesis fails, look for another route: differentiate the distribution instead of the payoff, weight by a likelihood ratio instead of differentiating the path, or find a localisation.
6. When no licence and no other route is found, the interchange is an open premise: the claim stays `undetermined` and the interchange is listed in `open`.
</procedure>

## Failure modes

<failure-modes>
- A pathwise derivative of a discontinuous payoff: ∂_K 1{S > K} = 0 almost surely, while ∂_K P(S > K) is minus the density of S at K.
- Optional stopping at an unbounded time without uniform integrability, which proves false identities, as in the worked example.
- A "dominating" function that depends on n or on the parameter being differentiated, which dominates nothing.
- Fubini cited for a double series or integral whose absolute value is not summable, where the two orders can give different answers.
- An integrability hypothesis used inside an interchange but never stated. The hypothesis use map of [statement fidelity](../../../directions/fidelity.md) exposes it, because the hypothesis then has a use site and no entry in `assumes`.
</failure-modes>

## Worked example

<example>
**Optional stopping without a licence.** Let W be a Brownian motion from 0 and τ its first hitting time of 1.

1. W is a martingale, so a naive optional stopping gives E W_τ = W₀ = 0.
2. But W_τ = 1 by definition and τ < ∞ almost surely, so E W_τ = 1.
3. The licence fails. τ is unbounded, with P(τ > t) = 2Φ(1/√t) − 1 ≈ √(2/(πt)) for large t (0.0797 at t = 100), so E τ = ∞; and W_{τ∧t} can be arbitrarily negative, so no integrable function dominates it.

What does hold is E W_{τ∧t} = 0 for every t, while W_{τ∧t} → 1 without convergence of expectations.

**The same argument, licensed.** Now let τ be the exit time of W from (−2, 3).

1. τ < ∞ almost surely, because Brownian motion leaves every bounded interval, so W_{τ∧t} → W_τ. With |W_{τ∧t}| ≤ 3, dominated convergence licenses E W_τ = 0, which gives P(W_τ = 3) = 2/5.
2. W² − t is a martingale, so E(τ ∧ t) = E W²_{τ∧t}. Monotone convergence on the left and dominated convergence on the right, since W²_{τ∧t} ≤ 9, give E τ = E W_τ² = 9 × 2/5 + 4 × 3/5 = 6.

**A derivative under the expectation.** Let S ~ N(0, 1) and C(K) = E(S − K)⁺.

1. The payoff is Lipschitz in K with constant 1, so differentiation under the expectation is licensed: C'(K) = −P(S > K), which is −0.5 at K = 0.
2. A second pathwise derivative differentiates −1{S > K}, which is 0 almost surely, and gives C''(0) = 0.
3. The licence fails at step 2, because 1{S > K} is not absolutely continuous in K. Differentiating the distribution instead, C'(K) = −(1 − Φ(K)) gives C''(0) = φ(0) = 0.3989, which a central second difference of C confirms.
</example>

## Verify

<verify>
- Every interchange in the write-up names its licence and the hypothesis checked, so `maths:verification` can audit each as a step.
- Each licence's integrability hypothesis appears in the claim's `assumes` or is proved by a claim in `depends_on`.
- Any interchange left unlicensed is listed in `open`, and the claim is `undetermined`.
</verify>
