# Ledger for a finished derivation

The entries `maths:derivation` writes for the drifted exit problem worked in [exit problems](../directions/exit-problems.md), in the format that [the ledger format](../../../templates/claims.md) defines. The derivation is complete and self-checked, but nobody independent has audited it, so the result stays `undetermined`.

```yaml
# Exit of a drifted Brownian motion from (-2, 3).
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: definition
    statement: "X_t = x + 0.5 t + W_t for a standard Brownian motion W, and tau = inf{t >= 0 : X_t is not in (-2, 3)}."
    domain: {x: "-2 < x < 3"}

  - id: C-0002
    revision: 1
    kind: theorem
    statement: "From x = 0, tau is finite almost surely with finite mean, P(X_tau = 3) = (e^2 - 1)/(e^2 - e^-3), and E tau = (3 P(X_tau = 3) - 2 P(X_tau = -2))/0.5."
    domain: {x: "x = 0"}
    depends_on: ["C-0001@1"]
    label: undetermined
    verification:
      analytic:
        state: derived
        at_revision: 1
        method_family: generator-equation
        of: statement
        evidence: [derivation]
      symbolic:
        state: passed
        at_revision: 1
        tool: "sympy 1.13.3"
        assumptions: ["mu > 0", "a > 0", "b > 0"]
        evidence: [bvp-check]
      special_cases:
        state: passed
        at_revision: 1
        cases:
          - "drift -> 0 gives P(X_tau = b) = a/(a + b) = 2/5 and E tau = a b = 6, the driftless values"
          - "drift -> infinity gives P(X_tau = b) -> 1 and drift times E tau -> b"
          - "the residual of (1/2) u'' + 0.5 u' + 1 vanishes identically and u(-2) = u(3) = 0"
        evidence: [bvp-check]
    evidence:
      - {key: derivation, path: "notes/exit-derivation.md"}
      - {key: bvp-check, path: "checks/exit_bvp.py"}
    open:
      - "A blind audit of notes/exit-derivation.md by maths:verification would allow the label true."
```

Run from the directory that holds `maths/claims.yaml`, the validator prints nothing and exits 0.

## Why each entry is there

- **The definition** fixes the process and the exit time, so the theorem's statement can stay short. Its `domain` is the whole interval; the theorem narrows it to the starting point it proves.
- **The theorem's `domain`** is the last line of the domain ledger: the formulas are claimed at x = 0 only.
- **`analytic: derived`** says every step is written and licensed. Its family is `generator-equation` because the boundary-value problem produced the representation; optional stopping was a step inside it.
- **`symbolic: passed`** records the computer-algebra solve of the boundary-value problem, with the assumptions declared to the tool.
- **`special_cases: passed`** lists the limits checked, as [limits and special cases](../../../directions/limits.md) requires.
- **The label** is `undetermined`, because none of these records is proof-grade on its own, and `open` names what would decide it. When the write-up is sent for audit, its `derivation` entry gains the `sha256` of the bytes sent. When `maths:verification` returns a blind audit that meets route a of [the format's rule R19](../../../templates/claims.md#rules), the claim can be labelled `true`.
- **Simulated exit times** from `maths:computation` would arrive as a `statistical` record on the same claim, naming the monitoring correction in its `method`. They support the claim but can never make it `true`.
