# A worked plan

A plan from [the plan template](../templates/plan.md) for the ladder that [decomposition](../directions/decomposition.md) builds for the cubic-drift diffusion, followed by the ledger it cites. The ledger passes the validator with exit 0.

## The plan

```markdown
# Plan: uniform second-moment bound for dX = -X^3 dt + dW

Ledger: maths/claims.yaml

## Objectives

- C-0011@2 must reach true, because the user needs a bound on E X_t^2 that holds for all time before trusting long simulations of this model.

## Assumptions

- None beyond the definition C-0010@1: the start x0 is deterministic. A random start would need an assumption claim that E X_0^2 is finite.

## Candidate methods

| Claim | Method | Receiving skill |
| --- | --- | --- |
| C-0012@1 | Algebra on the generator applied to V = x^2 | maths:derivation |
| C-0013@1 | Itô's formula for e^{2t} X_t^2, stopped when abs(X) reaches R | maths:derivation |
| C-0011@2 | Assembly: non-explosion from C-0013, then Fatou's lemma as R grows | maths:derivation |
| C-0011@2 | Considered and dropped: simulation can show consistency but never reach true, and no outcome it could have would change this plan | none |

## Dependencies

C-0012@1, then C-0013@1, then the assembly of C-0011@2.

## Tasks

| Task | Claim | To | Payload | Status |
| --- | --- | --- | --- | --- |
| 1 | C-0012@1 | maths:derivation | The statement in the ledger; it may use only C-0010@1; it must reach true | Sent |
| 2 | C-0013@1 | maths:derivation | The statement in the ledger; it may use C-0010@1 and C-0012@1; it must reach true | Waiting on 1 |
| 3 | C-0011@2 | maths:derivation | The assembly in its open line; it may use C-0010@1, C-0012@1 and C-0013@1; it must reach true | Waiting on 2 |
| 4 | C-0011@2, C-0012@1, C-0013@1 | maths:verification | The three write-ups without their reasoning traces, and the ledger | Waiting on 3 |

## Expected artifacts

| Artifact | Path in the user's work |
| --- | --- |
| Proof of C-0012 | maths/notes/lyapunov.md |
| Proof of C-0013 | maths/notes/stopped-bound.md |
| Assembly proof of C-0011 | maths/notes/assembly.md |
| Audit report | maths/notes/audit.md |

## Verification requirements

| Claim | Records it needs before its label can be upgraded |
| --- | --- |
| C-0012@1 | analytic audited with blind true |
| C-0013@1 | analytic audited with blind true |
| C-0011@2 | analytic audited with blind true; special_cases listing t = 0, which gives x0^2, and t -> infinity, which gives 3/4, above the stationary value 0.478 |

## Frontier estimates

Only one claim is ready at a time on this ladder, so there is nothing to order.

## Unresolved questions

- Does the user want the sharper uniform bound max(x0^2, 1/sqrt(2))? It needs a fourth-moment bound first, from the same argument with V = x^4, and would be a separate claim.

## Stop rule

Stop when C-0011 is true. If a rung is refuted, rebuild the ladder once from the other sketch; if that ladder also fails, stop and report. A rung whose attempts record the same stuck signature twice goes to reframing once; if it is still stuck after that, record it as stopped and report. Budget: one working session.
```

## The ledger it cites

```yaml
# Uniform second-moment bound for the cubic-drift diffusion.
ledger: 1
claims:
  - id: C-0010
    revision: 1
    kind: definition
    statement: "X solves dX_t = -X_t^3 dt + dW_t up to its explosion time, from a deterministic X_0 = x0; tau_R is the first time |X_t| reaches R; L is the generator, L f = -x^3 f' + f''/2."

  - id: C-0011
    revision: 2
    kind: theorem
    statement: "For C-0010, X does not explode, and E X_t^2 <= e^{-2t} x0^2 + (3/4)(1 - e^{-2t}) <= max(x0^2, 3/4) for every t >= 0."
    depends_on: ["C-0010@1", "C-0012@1", "C-0013@1"]
    label: undetermined
    open:
      - "Assembly: let R -> infinity in C-0013, using R^2 P(tau_R <= t) <= x0^2 + (3/4)(e^{2t} - 1) for non-explosion and Fatou's lemma for the bound."

  - id: C-0012
    revision: 1
    kind: theorem
    statement: "For every real x, with V(x) = x^2, L V(x) = 1 - 2x^4 <= 3/2 - 2V(x)."
    depends_on: ["C-0010@1"]
    label: undetermined
    open:
      - "Algebra: 3/2 - 2x^2 - (1 - 2x^4) = 2(x^2 - 1/2)^2 >= 0."

  - id: C-0013
    revision: 1
    kind: theorem
    statement: "For C-0010, every R > |x0| and every t >= 0, E[e^{2(t ^ tau_R)} X_{t ^ tau_R}^2] <= x0^2 + (3/4)(e^{2t} - 1)."
    depends_on: ["C-0010@1", "C-0012@1"]
    label: undetermined
    open:
      - "Ito's formula for e^{2t} X_t^2 up to tau_R, where the integrands are bounded so the stochastic integral has mean 0, plus C-0012."
```

C-0011 is at revision 2 because listing its rungs in `depends_on` changed what its proof rests on. Its `open` line holds the assembly until `maths:derivation` returns a proof of it.
