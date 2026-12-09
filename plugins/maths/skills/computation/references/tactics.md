# Tactic catalog

Every tactic `maths:computation` runs, with what it does and the shelf that holds it. Each shelf's "When to use" section is the only statement of its trigger; read it there to decide whether the tactic applies.

Every tactic here is experimental: none has yet been shown, by the controlled evaluation the [plugin README](../../../README.md#evaluating-a-tactic) describes, to prevent the failure it targets.

## Own tactics

| Tactic | What it does | Flag |
| --- | --- | --- |
| [Error budget](../directions/error-budget.md) | Sizes the total error against the decision the number feeds and measures every term | experimental |
| [Refinement study](../directions/refinement.md) | Measures a convergence order over coupled levels and judges it against the theoretical order | experimental |
| [Stable reformulation and conditioning](../directions/conditioning.md) | Reformulates cancellations, separates conditioning from backward error, and escalates precision as an oracle | experimental |
| [Certified numerics](../directions/certified.md) | Counts exactly and encloses with outward rounding, so the result is a guarantee | experimental |
| [Solver class by structure](../directions/solver-choice.md) | Matches stiffness, invariants and data smoothness to an ODE or PDE scheme, with stability analysis | experimental |
| [Quadrature by structure](../directions/quadrature.md) | Locates peaks, kinks and singularities, splits there, and confirms with a second rule | experimental |
| [Branch-continuous transforms and inversion](../directions/transforms.md) | Keeps branches continuous, bounds truncation, keeps damping in its strip, and anchors the inversion | experimental |
| [SDE simulation](../directions/sde-simulation.md) | Uses exact transitions first, then a scheme of the needed order that preserves the state space | experimental |
| [Variance reduction by structure](../directions/variance-reduction.md) | Matches conditioning, control variates, antithetics, randomised quasi-Monte Carlo, importance sampling or multilevel sampling to the integrand | experimental |
| [Sensitivities](../directions/sensitivities.md) | Picks a derivative estimator by regularity, balances finite-difference steps, and Taylor-tests every gradient | experimental |

## Shared tactics this skill runs

These live at plugin level; the skill's workflow says at which step each runs.

- [Claim ledger](../../../directions/claims.md)
- [Limits, special cases and anchors](../../../directions/limits.md)
- [Identity checking](../../../directions/identities.md)
- [Escalation and stuck handling](../../../directions/escalation.md)
- [Reproducible computation](../../../directions/reproducibility.md)
- [Synthetic truth](../../../directions/synthetic-truth.md)
- [Generator and transform consistency](../../../directions/consistency.md)
- [Controls for checkers](../../../directions/controls.md)
