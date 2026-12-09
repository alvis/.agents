# A blind cross-check that disagrees

The full run behind the worked example in [the cross-check tactic](../directions/cross-check.md): the payload, the brief that was dispatched, both chains, the adjudication, and the ledger afterwards. The ledger format is owned by [`templates/claims.md`](../../../templates/claims.md).

## The payload

The sender asks for an independent check of C-0002, "the stationary variance of the process of C-0001 is 1/3", where C-0001 defines dX_t = −2 X_t dt + dW_t. Its only record is a `monte-carlo` simulation: Euler–Maruyama at step 0.25 from X_0 = 0, 200 steps on 20,000 paths, giving a sample variance of 0.3293 with standard error 0.0033. The payload states that a discrepancy of 0.01 in the variance would change what the sender builds on it.

## The brief

The primary family is `monte-carlo`, so the check family is `pathwise`, from the explicit solution. The brief inlines the definition instead of passing the ledger's path, because the ledger holds the claimed value and the simulation's `observed` field. It runs to 591 characters, well under the 4,096-character dispatch ceiling:

```text
Blind check. Work only from what is written here.

Process: X solves dX_t = -2 X_t dt + dW_t, with W a standard Brownian motion.

Find: the variance of the stationary law of X, exactly.

Method: start from the explicit solution of the equation. Do not use the Fokker-Planck or generator equation, and do not simulate.

Return:
1. The stationary variance.
2. At the test point h = 0.25: the coefficient a and the noise variance q in the transition X_{t+h} = a X_t + noise, and the variance of X_{t+h} when X_t has variance 1 and is independent of the noise.
3. One line justifying each step.
```

## The two chains

The check returned the stationary variance 1/4, with the chain: X_{t+h} = e^{−2h} X_t + ∫ e^{−2(t+h−u)} dW_u over [t, t + h], so a = e^{−0.5} = 0.6065 and, by the Itô isometry, q = (1 − e^{−1})/4 = 0.1580; the variance after one step from 1 is 0.3679 + 0.1580 = 0.5259; and the stationary variance solves v = a²v + q, giving q/(1 − a²) = 1/4 for every h.

The verifier evaluated the primary's chain at the same test point by reading its script: a = 1 − 2 × 0.25 = 0.5, q = 0.25, the variance after one step from 1 is 0.5, and the stationary variance of that chain is 0.25/(1 − 0.25) = 1/3.

## The adjudication

Both results are exact closed forms, so neither side carries an error that could blur the comparison. They differ by 1/12 ≈ 0.083, eight times the 0.01 the sender said matters, and 1/4 lies 24 standard errors from the simulation's 0.3293, so the gap is not sampling noise. The first diverging step is the coefficient a, 0.5 against 0.6065. The local check settles that step alone: the explicit solution makes E[X_{t+h} | X_t] = e^{−2h} X_t exactly, and 1 − 2h is its first-order Taylor polynomial, off by 0.1065 at h = 0.25. The simulation therefore estimates the stationary variance of the Euler chain, which is exactly 1/3 at this step, not that of the process.

## The ledger afterwards

Verification writes its `independent` record, the `disagreements` entry, and the relabel R24 forces; C-0002 was already `undetermined`, so its label stays. The validator prints nothing and exits 0:

```yaml
# Stationary variance of an Ornstein–Uhlenbeck process.
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: definition
    statement: "X solves dX_t = -2 X_t dt + dW_t."

  - id: C-0002
    revision: 1
    kind: numerical_result
    statement: "The stationary variance of the process of C-0001 is 1/3."
    depends_on: ["C-0001@1"]
    label: undetermined
    verification:
      statistical:
        state: supported
        at_revision: 1
        method: "Euler–Maruyama at step 0.25 from X_0 = 0, 200 steps on 20000 paths; sample variance at the last step"
        method_family: monte-carlo
        config: {step: 0.25, steps: 200, paths: 20000}
        seeds: [20261209]
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "1/3 lies within 3 standard errors of the sample variance"
        observed: "0.3293"
        uncertainty:
          sampling: "standard error 0.0033, the sample variance times (2/19999)^(1/2)"
          bias: "not bounded"
        evidence: [simulation]
      independent:
        state: disagrees
        at_revision: 1
        check_family: pathwise
        evidence: [brief, pathwise]
    disagreements:
      - with: "blind pathwise re-derivation from the exact solution, which gives 1/4"
        note: "first divergence at the one-step transition: the simulation steps with coefficient 0.5 and noise variance 0.25, the exact solution with e^{-0.5} = 0.6065 and (1 - e^{-1})/4 = 0.1580"
    open:
      - "A derivation of the process's stationary variance decides this claim. The local check found that the simulation steps with the Euler transition, whose chain has stationary variance exactly 1/3 at step 0.25, while the exact transition gives 1/4."
    evidence:
      - {key: simulation, path: "checks/ou_euler.py"}
      - {key: brief, path: "notes/crosscheck-brief.md"}
      - {key: pathwise, path: "notes/crosscheck-pathwise.md"}
```

The simulation's `uncertainty` already hinted at the trouble: its `sampling` error is 0.0033, but its `bias` reads `not bounded`, because no run at a smaller step measured the Euler step's effect, which is where the whole error lay. Its tolerance covers sampling error alone, so the record judged only the Euler chain, and [the claim ledger](../../../directions/claims.md#procedure) gives such a record state `inconclusive`, not the `supported` the sender wrote. Verification returns that as a finding with the disagreement and leaves the sender's record unchanged. A check written as a second simulation would have shared the Euler step, and the validator rejects it, as [a cross-check from the same family](../../../examples/claims.md#a-cross-check-from-the-same-family) shows.

## What the sender does next

The repair belongs to the sender. It first sets its simulation record to `inconclusive`. If the process's variance is what it needs, it derives 1/4 by a route of its own; once that derivation is audited, C-0002 can be labelled `false` with the audited record `of: negation`, and a new claim with `repairs` states 1/4. If the Euler chain's variance is what it needs, it restates C-0002 as a claim about the chain at step 0.25, which raises the revision and leaves the old records stale.
