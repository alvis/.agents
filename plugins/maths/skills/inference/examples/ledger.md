# Inference ledger

A worked ledger for one small inference task, in the format that [the ledger format](../../../templates/claims.md) owns: what the stationary law of a mean-reverting process can identify, how the drift estimator and its intervals behave at the real design, and one fit. Paths in it resolve from `maths/claims.yaml`. The data file's `sha256` is the digest of the series as written for this example; with any other bytes, the validator reports the mismatch.

```yaml
# Drift of a mean-reverting series: what the marginal law can identify, how the estimator behaves at the design, and one fit.
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: definition
    statement: "X solves dX_t = k (m - X_t) dt + s dW_t, with X_0 drawn from its stationary law independently of the Brownian motion W."
    domain: {k: "real", m: "real", s: "real"}

  - id: C-0002
    revision: 1
    kind: assumption
    statement: "k > 0 and s > 0."
    domain: {k: "k > 0", s: "s > 0"}

  - id: C-0003
    revision: 1
    kind: assumption
    statement: "data/series.csv holds 121 values of X from C-0001 recorded exactly, without measurement noise, at spacing 1/12."
    evidence:
      - {key: audit-notes, path: "notes/observations.md"}

  - id: C-0004
    revision: 1
    kind: conjecture
    statement: "Under C-0002, the stationary marginal law of the process of C-0001 determines (k, s)."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    label: undetermined
    verification:
      counterexample_search:
        state: found
        at_revision: 1
        space: "pairs (k, s) on the curve s^2 = c k for fixed c > 0"
        witness: "C-0005@1"
        evidence: []
    open:
      - "C-0005 refutes this once maths:verification has reviewed that its program computes what its statement says; the label then becomes false."

  - id: C-0005
    revision: 1
    kind: counterexample
    statement: "For any m, (k, s) = (1, 1) and (k, s) = (2, sqrt 2) give the same stationary law N(m, 1/2), because s^2/(2k) = 1/2 at both."
    refutes: "C-0004@1"
    label: undetermined
    verification:
      numerical:
        state: supported
        at_revision: 1
        method: "exact rational arithmetic on s^2/(2k), with s^2 entered as 1 and 2"
        method_family: symbolic
        config: {points: "(k, s^2) = (1, 1) and (2, 2)"}
        versions: {python: "3.9.6"}
        tolerance: "exact equality"
        observed: "1/2 at both points"
        certified: true
        control: variance-control
        evidence: [variance-check]
    evidence:
      - {key: variance-check, path: "checks/stationary_variance.py", sha256: "8c5a3039aad0241b5ed2885caa4a1e73cc55adc631cee95978ee848373e39413"}
      - {key: variance-control, path: "checks/stationary_variance_control.txt", sha256: "f772d74da1f194db1667378253b2ec2243e6392f3bfbe0aafa0c16fc9fe544cb"}
    open:
      - "The program and its control run are in place; the label becomes true when maths:verification reviews that the program computes what the statement says and records alignment_reviewed: true."

  - id: C-0006
    revision: 1
    kind: estimator
    statement: "For C-0001 with k = 0.5, s = 1, m = 0, spacing 1/12 and 121 values, the estimator k_hat = -12 log b, where b is the lag-one least-squares slope fitted with an intercept, has mean above 0.9, and its nominal 95% Wald interval covers k = 0.5 with probability below 0.92."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    label: undetermined
    verification:
      statistical:
        state: supported
        at_revision: 1
        method: "10000 exact-transition replications of the design from child 0 of SeedSequence(20261209).spawn(3); k_hat and the Wald interval k_hat +/- 1.96 sqrt((1 - b^2)/120)/(b/12) from each"
        method_family: monte-carlo
        config: {k: 0.5, s: 1, m: 0, spacing: "1/12", values: 121, replications: 10000}
        seeds: [20261209]
        versions: {python: "3.9.6", numpy: "2.0.2"}
        tolerance: "each bound lies at least 3 Monte Carlo standard errors from the observed value"
        observed: "mean k_hat 0.9757, median 0.8589; Wald coverage 0.9002, with the interval entirely above k in 0.0903 of replications"
        uncertainty:
          sampling: "Monte Carlo standard errors 0.0056 for the mean and 0.0030 for the coverage, from 10000 independent replications"
          bias: "none from the simulation: paths use the exact Gaussian transition and nothing is truncated"
        evidence: [coverage-check]
    evidence:
      - {key: coverage-check, path: "checks/drift_coverage.py"}
    open:
      - "Simulation is not proof grade; an exact or certified computation of the sampling law of b at this design would settle it."

  - id: C-0007
    revision: 1
    kind: estimator
    statement: "At the design of C-0006, the parametric-bootstrap basic interval [max(0, 2 k_hat - q97.5), 2 k_hat - q2.5], with quantiles from 999 resamples of the fitted model, covers k = 0.5 with probability between 0.93 and 0.97."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    label: undetermined
    verification:
      statistical:
        state: supported
        at_revision: 1
        method: "2000 replications of the design, replication i from child i of child 1 of SeedSequence(20261209).spawn(3), each refitted and bootstrapped with 999 resamples from its own fit"
        method_family: monte-carlo
        config: {k: 0.5, s: 1, m: 0, spacing: "1/12", values: 121, replications: 2000, resamples: 999}
        seeds: [20261209]
        versions: {python: "3.9.6", numpy: "2.0.2"}
        tolerance: "both bounds lie at least 3 Monte Carlo standard errors from the observed coverage"
        observed: "basic coverage 0.9470; the percentile interval on the same resamples covers 0.5350"
        uncertainty:
          sampling: "Monte Carlo standard error 0.0050 for the coverage, from 2000 independent replications"
          bias: "none from the simulation: paths use the exact Gaussian transition; the 999 resamples per replication add bootstrap noise that the sampling error already contains"
        evidence: [coverage-check]
    evidence:
      - {key: coverage-check, path: "checks/drift_coverage.py"}
    open:
      - "Simulation is not proof grade, and the coverage is measured at k = 0.5 only; a run across the plausible range of k would show where it holds."

  - id: C-0008
    revision: 1
    kind: empirical_finding
    statement: "Under C-0003, the estimator of C-0006 applied to data/series.csv gives k_hat = 0.364, with 95% parametric-bootstrap basic interval [0, 0.587] by the method of C-0007."
    assumes: ["C-0002@1", "C-0003@1"]
    depends_on: ["C-0001@1", "C-0007@1"]
    label: undetermined
    verification:
      statistical:
        state: supported
        at_revision: 1
        method: "least-squares fit with intercept, then 999 parametric-bootstrap resamples from the fitted (k_hat, m_hat, s_hat), drawn from child 2 of SeedSequence(20261209).spawn(3)"
        method_family: empirical
        config: {values: 121, spacing: "1/12", resamples: 999, trials: 1}
        seeds: [20261209]
        versions: {python: "3.9.6", numpy: "2.0.2"}
        tolerance: "the interval is reported as computed; its method's coverage is C-0007"
        observed: "k_hat 0.3640, m_hat 0.8834, s_hat 0.9525; bootstrap quantiles 0.1405 and 2.2038; basic [0, 0.5874]; percentile [0.1405, 2.2038]"
        uncertainty:
          sampling: "95% parametric-bootstrap basic interval from 999 resamples, lower end truncated at 0; its method covers 0.947 at the design, from C-0007"
          bias: "none from discretisation: the lag-one regression uses the exact transition of C-0001; the small-sample bias of k_hat, which C-0006 measures, is what the basic interval subtracts"
        evidence: [series, fit]
    evidence:
      - {key: series, path: "data/series.csv", sha256: "287774634356dd1d978418def19687482cc2bed7b16bf943e8945e1c84e03875"}
      - {key: fit, path: "checks/fit_series.py"}
    open:
      - "Development evidence from one prespecified fit; no held-out segment was split, so nothing here is a sealed confirmation."
      - "The interval's coverage rests on C-0007, which is itself supported only by simulation."
```

C-0005's certified record vouches for particular bytes, so every file it cites carries a `sha256`. Both files are shown here in full, each ending with a newline, and each `sha256` is the digest of exactly these bytes. `checks/stationary_variance.py`, the program the record checked:

```python
"""Stationary variance s^2/(2k) of dX = k(m - X) dt + s dW, in exact rational arithmetic.
With no argument it checks the two points of C-0005; with --control it reproduces a known value and tells a planted unequal pair apart."""
import sys
from fractions import Fraction as F


def stationary_variance(k, s2):
    return s2 / (2 * k)


if "--control" in sys.argv:
    v = stationary_variance(F(1, 2), F(1))
    print(f"known value: (k, s^2) = (1/2, 1) gives {v}; expected 1; {'reproduced' if v == 1 else 'FAILED'}")
    a, b = stationary_variance(F(1), F(1)), stationary_variance(F(2), F(1))
    print(f"planted unequal pair: (1, 1) gives {a}, (2, 1) gives {b}; {'told apart' if a != b else 'FAILED'}")
else:
    a, b = stationary_variance(F(1), F(1)), stationary_variance(F(2), F(2))
    print(f"(k, s^2) = (1, 1) gives {a}; (2, 2) gives {b}; equal: {a == b}")
```

`checks/stationary_variance_control.txt`, the output of its control run, `python3 checks/stationary_variance.py --control`:

```text
known value: (k, s^2) = (1/2, 1) gives 1; expected 1; reproduced
planted unequal pair: (1, 1) gives 1/2, (2, 1) gives 1/4; told apart
```

With its files in place, the validator prints nothing and exits 0. What to notice:

- **Identifiability is settled first, as far as the author can settle it.** C-0005's exact-arithmetic record is `certified: true` and names a `control` run in which the same program reproduces a known variance and tells a planted unequal pair apart. Only `maths:verification` can add `alignment_reviewed: true`, so C-0005 and the conjecture it refutes, C-0004, stay `undetermined`, and each `open` line names that review; once it is recorded, C-0005 becomes `true` and C-0004 `false`. The fit in C-0008 already uses the time series, never the marginal law.
- **The observation model is a claim.** C-0003 records what the data are, and C-0008 lists it in `assumes`, so a later finding of measurement noise shows at once which results rest on the opposite.
- **Method behaviour sits on `estimator` claims at the design.** C-0006 records the bias and the Wald under-coverage, and C-0007 the coverage of the interval actually used; both stay `undetermined` because simulation is not proof grade, and each `open` line says what would settle it. Each `uncertainty` keeps the Monte Carlo error in `sampling` apart from any discretisation or truncation bound in `bias`.
- **One root seed.** Every simulation draws from a child of `SeedSequence(20261209).spawn(3)`, so `seeds` holds the root alone and `method` names the child; no stream is made by offsetting a seed by hand.
- **The finding inherits its interval's evidence.** C-0008 lists C-0007 in `depends_on`, so the interval's measured coverage travels with the estimate, and a revision of C-0007 marks C-0008 stale.
- **The finding is development evidence.** Its record has `method_family: empirical`, `config.trials: 1` for the one prespecified fit, and no `sealed` field; a search over specifications would raise `trials`, and only `maths:verification` adds a sealed record.
