# Derivation tactics

Every tactic `maths:derivation` follows, what it does, and the shelf that holds it. This page only points: each shelf's When to use section is the sole statement of its trigger, and a shelf is reference to open when you are not confident how to approach a step that meets it. Every tactic here is experimental: none has yet been shown, by a controlled comparison of runs with and without it, to prevent the failure it targets.

## Skill tactics

| Shelf | Summary |
| --- | --- |
| [Domain ledger](../directions/domain-ledger.md) | Carry a domain line and an equivalence label through every step, and substitute every candidate into the original statement |
| [Asymptotics](../directions/asymptotics.md) | Name the dimensionless small parameter, write the remainder's order, and state the region where the remainder stays small |
| [Interchange](../directions/interchange.md) | Name the licensing theorem for each swap, check its hypothesis, and localise before Dynkin's formula or optional stopping |
| [Itô calculus](../directions/ito-calculus.md) | Keep every covariation, local-time, Stratonovich and full jump-difference term, and keep expectations outside exponentials of random hazards |
| [Affine structure](../directions/affine.md) | Test the structure on e^{ux}, solve by integrating factor, Lyapunov equation or Riccati system, and record the explosion time |
| [Moments](../directions/moments.md) | Test whether the hierarchy closes, prove each moment exists before using it, and read existence from the tail index |
| [Conditional Gaussian](../directions/conditional-gaussian.md) | Split correlated noise, express the correlated part through the driver's path, and write the conditional mean and variance as path functionals |
| [Well-posedness](../directions/well-posedness.md) | Prove existence, non-explosion, invariant law, its uniqueness and the rate as separate claims, and classify boundaries with Feller's test |
| [Measure change](../directions/measure-change.md) | Prove E Z_T = 1 by a named criterion or direct computation, change measure on a finite horizon only, and never change volatility |
| [Exit problems](../directions/exit-problems.md) | Use the scale function and a boundary-value problem on attainable boundaries, and name the monitoring correction for any simulated check |

## Shared tactics

The skill also runs these plugin-level tactics as steps; each shelf owns its own trigger and procedure.

- [Claim ledger](../../../directions/claims.md)
- [Statement fidelity and hypothesis use](../../../directions/fidelity.md)
- [Refutation](../../../directions/refutation.md)
- [Limits and special cases](../../../directions/limits.md)
- [Identity checking](../../../directions/identities.md)
- [Escalation](../../../directions/escalation.md)
- [Generator and transform consistency](../../../directions/consistency.md)
- [Controls for checkers](../../../directions/controls.md)
