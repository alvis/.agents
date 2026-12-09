# Exit problems

<purpose>
This experimental tactic stops a hitting probability, exit time or exit law from being computed from a boundary-value problem whose boundary is unattainable or whose use of Dynkin's formula is unlicensed.
</purpose>

## When to use

<trigger>
A step needs the probability of reaching one boundary before another, an expected exit or hitting time, the Laplace transform of an exit time, the law of the exit position, or a first-passage distribution.
</trigger>

## Procedure

<procedure>
1. **Classify the boundaries first,** as [well-posedness](well-posedness.md) describes. Every boundary the problem names must be attainable, or the problem must say what happens when it is not.
2. **Exit probabilities from the scale function.** In one dimension, with scale function S, P_x(reach b before a) = (S(x) − S(a))/(S(b) − S(a)).
3. **Expected exit times from a boundary-value problem.** Solve Lu = −1 on (a, b) with u(a) = u(b) = 0. For the Laplace transform E e^{−qτ}, solve Lu = qu with u = 1 on the boundary. Then justify the representation: apply Dynkin's formula at τ ∧ n and pass n → ∞ under a licence from [interchange](interchange.md), which needs E τ < ∞ or a bound on u.
4. **Time-change an Ornstein–Uhlenbeck process.** For dX = −kX dt + s dW, X_t = e^{−kt}(x₀ + W̃(c(t))) with c(t) = s²(e^{2kt} − 1)/(2k), where W̃ is a Brownian motion. First passage of X to its mean 0 is first passage of W̃ to 0 at time c(t). Any other level becomes a moving boundary for W̃.
5. **Check the answer** with [generator and transform consistency](../../../directions/consistency.md), for the ODE residual and both boundary values, and with [limits and special cases](../../../directions/limits.md), for the driftless limit and the limits as the interval shrinks or grows.
6. **Hand off** to `maths:computation` for simulated exit times, naming a discrete-monitoring correction in the payload: a per-step Brownian-bridge crossing test, or a barrier moved inward by 0.5826σ√Δ, where 0.5826 = −ζ(1/2)/√(2π) is the mean overshoot constant of a Gaussian random walk. Without a correction, a path that crosses and returns within one step is missed, which biases exit probabilities and times by order √Δ.
</procedure>

## Failure modes

<failure-modes>
- The ODE solved with a boundary condition at an unattainable boundary, which gives a finite answer to a problem whose true answer is infinite.
- Dynkin's formula used at τ without the integrability it needs.
- The Ornstein–Uhlenbeck time change used for a level other than the mean, where the boundary moves.
- Simulated exit times compared without a monitoring correction, so the discrepancy measures the scheme's bias rather than an error in the derivation.
</failure-modes>

## Worked example

<example>
**Drifted Brownian motion.** Let X = x + 0.5t + W, started at 0, leave (−2, 3).

1. Both boundaries are attainable: they are finite and X is a Brownian motion with drift.
2. The scale density is s(x) = e^{−2μx/σ²} = e^{−x}, so S(x) = −e^{−x} and P(up) = (e² − 1)/(e² − e^{−3}) = 0.870530.
3. Solving ½u'' + 0.5u' = −1 with u(−2) = u(3) = 0 gives u(0) = 4.705303. This equals (3 × 0.870530 − 2 × 0.129470)/0.5, which optional stopping applied to X_t − 0.5t gives, and the ODE residual is 0.
4. As the drift tends to 0, P(up) → 2/5 and E τ → 6, the driftless values.
5. A simulation with step 0.01 and 100,000 paths and no correction gives P(up) = 0.8773 ± 0.0010 and E τ = 4.876 ± 0.011, 16 standard errors high. With the barrier shift it gives 0.8704 ± 0.0011 and 4.705 ± 0.010.

[The worked ledger](../examples/exit-ledger.md) records this result.

**First passage of an Ornstein–Uhlenbeck process to its mean.** With k = s = 1 and x₀ = 1, P(τ₀ ≤ t) = 2Φ(−x₀/√c(t)), which is 0.2806, 0.5758 and 0.8468 at t = 0.5, 1 and 2. A bridge-corrected simulation gives 0.2815, 0.5765 and 0.8476.

**An unattainable boundary.** Driftless geometric Brownian motion X = exp(W_t − t/2) from 1, on (0, 2). The boundary 0 is not attainable and X → 0, so X reaches 2 with probability 1/2, P(τ = ∞) = 1/2, and E τ = ∞. Solving ½x²u'' = −1 with u = 0 at ε and at 2 gives u(1) = 6.2, 13.1 and 20.0 for ε = 10⁻³, 10⁻⁶ and 10⁻⁹, growing like log(1/ε) without limit. No solution 2 ln x + Ax + B of the ODE satisfies u(0) = 0, yet a central-difference solver on a uniform grid that imposes it returns a finite, grid-dependent value: u(1) = 4.8, 7.1 and 9.4 with 100, 1,000 and 10,000 grid cells on (0, 2), an expected exit time that does not exist.
</example>

## Verify

<verify>
- A `special_cases` record lists the driftless limit and both boundary values.
- A `symbolic` record holds the ODE residual, from [generator and transform consistency](../../../directions/consistency.md).
- The write-up names the attainability result for each boundary and the licence for Dynkin's formula.
- A simulated comparison from `maths:computation` names the monitoring correction it used.
</verify>
