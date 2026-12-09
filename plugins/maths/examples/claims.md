# Claim ledger examples

Worked ledgers for the format in [`templates/claims.md`](../templates/claims.md), which owns every field and rule cited here. Each output block is the validator's complete output, run from the directory that holds `maths/claims.yaml`.

## A valid ledger

The ledger covers the stationary law of an Ornstein–Uhlenbeck process, whether Itô integrals are Gaussian, and the bias of a drift estimator fitted to sampled data. The note files and scripts it names sit under `maths/` beside the ledger, and each `sha256` value stands in for the digest of the file as run or audited; with any other bytes, S4 reports the mismatch. [R18](../templates/claims.md#rules) requires the hashes on the audited proofs and the audit report, so an edit to a proof after its audit stops the audit counting until it is audited again ([R28](../templates/claims.md#rules)).

```yaml
# Ornstein–Uhlenbeck stationary law, Gaussianity of Itô integrals, and a discretisation bias.
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: definition
    statement: "X solves dX_t = -k X_t dt + s dW_t, with X_0 independent of the Brownian motion W."
    domain: {k: "real", s: "real"}

  - id: C-0002
    revision: 1
    kind: assumption
    statement: "k > 0 and s > 0."
    domain: {k: "k > 0", s: "s > 0"}

  - id: C-0003
    revision: 1
    kind: theorem
    statement: "Under C-0002, the process of C-0001 has exactly one stationary law, N(0, s^2/(2k))."
    domain: {k: "k > 0", s: "s > 0"}
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    label: true
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: generator-equation
        of: statement
        blind: true
        report: audit
        evidence: [proof]
      independent:
        state: agrees
        at_revision: 1
        check_family: pathwise
        evidence: [crosscheck]
      special_cases:
        state: passed
        at_revision: 1
        cases:
          - "s = 0 gives variance 0"
          - "k -> infinity gives variance -> 0"
          - "s^2/k has the units of x^2"
        evidence: []
      statistical:
        state: supported
        at_revision: 1
        method: "Euler–Maruyama from X_0 = 0 to T = 20 at dt 0.01 and 0.005 on coupled paths; variance extrapolated by Richardson"
        method_family: monte-carlo
        config: {k: 2, s: 1, x0: 0, T: 20, dt: [0.01, 0.005], paths: 100000}
        seeds: [20261209]
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "the claimed 0.25 lies inside the 99% interval"
        observed: "V(0.01) 0.25197, V(0.005) 0.25071, extrapolated 0.24944 with 99% half-width 0.00287"
        uncertainty:
          sampling: "normal-approximation 99% interval from the per-path standard error 0.00111 of the extrapolated estimator"
          bias: "Richardson extrapolation removes the first-order step bias; the remaining second-order bias and the truncation at T = 20 are not bounded"
        evidence: [ou-check]
    evidence:
      - {key: proof, path: "notes/ou-stationary.md", sha256: "81c01a8ff573b872221239ff317be191902cef94ceef4f5aa9051a7c74f24a47"}
      - {key: crosscheck, path: "notes/ou-explicit-solution.md"}
      - {key: audit, path: "notes/audit.md", sha256: "06f177865068e067b6dae984c737275ec6a7b0ade783d9809cc93de9891f52da"}
      - {key: ou-check, path: "checks/ou_check.py", sha256: "27342b26f5fc82b49129165f9adb942574ebd47cef8fe962ea7a48bbb42bcf5b"}

  - id: C-0004
    revision: 1
    kind: conjecture
    statement: "For every adapted H with E of the integral of H_t^2 over [0, 1] finite, the Itô integral of H dW over [0, 1] is Gaussian."
    label: false
    verification:
      counterexample_search:
        state: found
        at_revision: 1
        space: "H = W, H = sign(W), H = 1{W > 0}"
        witness: "C-0005@1"
        evidence: []

  - id: C-0005
    revision: 1
    kind: counterexample
    statement: "With H = W, the Itô integral of W dW over [0, 1] equals (W_1^2 - 1)/2, which is at least -1/2 almost surely and has variance 1/2, so it is not Gaussian."
    refutes: "C-0004@1"
    label: true
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: pathwise
        of: statement
        blind: true
        report: audit
        evidence: [proof-ce]
    evidence:
      - {key: proof-ce, path: "notes/ito-gaussian.md", sha256: "666d62eacb43fa378b199f3947e8ae2e55b1fd5918a63817185303016b0b0162"}
      - {key: audit, path: "notes/audit.md", sha256: "06f177865068e067b6dae984c737275ec6a7b0ade783d9809cc93de9891f52da"}

  - id: C-0006
    revision: 1
    kind: numerical_result
    statement: "For C-0001 with k = 2, s = 1 and sampling spacing 0.25, the Euler-regression drift estimator (1 - b)/0.25, where b is the lag-one least-squares slope over 4000 exact-transition steps started from the stationary law, has a mean within 0.011 of (1 - e^{-0.5})/0.25 = 1.5739 and more than 0.4 below k = 2."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1", "C-0003@1"]
    label: undetermined
    verification:
      statistical:
        state: supported
        at_revision: 1
        method: "200 replications of 4000 exact-transition steps started from the stationary law; Euler-regression and exact-log estimators applied to each replication"
        method_family: monte-carlo
        config: {k: 2, s: 1, spacing: 0.25, steps: 4000, replications: 200}
        seeds: [20261209]
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "the limit 1.5739 lies within the mean plus or minus 3 standard errors"
        observed: "Euler-regression mean 1.5753; exact-log mean 2.0032"
        uncertainty:
          sampling: "standard error of the mean across replications: 0.0036 (Euler regression), 0.0060 (exact log)"
          bias: "none from discretisation, since the transitions are exact; the finite-sample bias of the 4000-step regression is not bounded"
        evidence: [euler-check]
    evidence:
      - {key: euler-check, path: "checks/euler_bias.py", sha256: "ad3feb8ef5dfe806d53d1e44707d33cbe5ebf43111b6ff65e4b36d8dd60321b2"}
    open:
      - "Proving the limit, via the ergodic theorem applied to the lag-one autocorrelation e^{-k times spacing}, would allow the label true."

  - id: C-0007
    revision: 1
    kind: theorem
    statement: "For deterministic measurable H with the integral of H_t^2 over [0, 1] finite, the Itô integral of H dW over [0, 1] is N(0, integral of H_t^2 over [0, 1])."
    repairs: "C-0004@1"
    label: true
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: transform
        of: statement
        blind: true
        report: audit
        evidence: [proof-det]
    evidence:
      - {key: proof-det, path: "notes/ito-gaussian.md", sha256: "666d62eacb43fa378b199f3947e8ae2e55b1fd5918a63817185303016b0b0162"}
      - {key: audit, path: "notes/audit.md", sha256: "06f177865068e067b6dae984c737275ec6a7b0ade783d9809cc93de9891f52da"}

  - id: C-0008
    revision: 1
    kind: theorem
    statement: "Under C-0002 and given C-0009, for C-0001 started from its stationary law and sampled at spacing d > 0, the Euler-regression drift estimator (1 - b_n)/d, where b_n is the lag-one least-squares slope of the first n samples, converges almost surely to (1 - e^{-k d})/d."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    conditions: ["C-0009@1"]
    label: conditional
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: algebraic
        of: statement
        blind: true
        report: audit
        evidence: [proof-limit]
    evidence:
      - {key: proof-limit, path: "notes/euler-limit.md", sha256: "7b7cfe0cab60cbc88fa765689f31f0a6127162ca1f331196aa6dd8968cd9a801"}
      - {key: audit, path: "notes/audit.md", sha256: "06f177865068e067b6dae984c737275ec6a7b0ade783d9809cc93de9891f52da"}

  - id: C-0009
    revision: 1
    kind: conjecture
    statement: "Under C-0002, for C-0001 started from its stationary law and sampled at spacing d > 0, the lag-one least-squares slope of the first n samples converges almost surely to e^{-k d} as n -> infinity."
    assumes: ["C-0002@1"]
    depends_on: ["C-0001@1"]
    label: undetermined
    open:
      - "Needs an ergodic theorem for the sampled chain; a located theorem with its hypotheses checked would settle it."
```

With its files in place, the validator prints nothing and exits 0. What to notice:

- **C-0004 is `false`** even though a corrected statement is proved. The correction is C-0007, a separate claim that points back through `repairs`. Relabelling C-0004 from `undetermined` to `false` left its revision at 1, so C-0005's pin `C-0004@1` is still current. Had the correction been written into C-0004 itself, its revision would have become 2 and C-0005's refutation would have gone stale.
- **C-0008 is `conditional`** because its proof is complete but its premise C-0009 is still `undetermined`. Once C-0009 is `true`, moving `C-0009@1` into `depends_on` and relabelling C-0008 `true` needs no new revision, so its audit still counts. If C-0009 turns out `false`, C-0008 is reported instead.
- **C-0006 stays `undetermined`** despite strong simulation evidence, because simulation is not proof grade. Its `open` line says what would settle it.
- **One audit report serves four claims.** C-0003, C-0005, C-0007 and C-0008 each list `notes/audit.md` as their own `audit` entry and cite it only through `report`.
- **C-0003's cross-check** uses `pathwise`, a family different from both of its primary records, `generator-equation` and `monte-carlo`.

## A sealed confirmation

An `empirical_finding` confirmed once on a held-out segment. The `holdout` entry, with its hash, was written when the data was split, before the first trial; the hash below stands in for the digest of the real file.

```yaml
    verification:
      statistical:
        state: supported
        at_revision: 1
        sealed: true
        segment: holdout
        method: "frozen threshold rule from the trial log, run once on the final 20% of the series"
        method_family: empirical
        config: {trials: 20, criterion: "one-sided t > 1.645"}
        versions: {python: "3.13.6", numpy: "2.5.5"}
        tolerance: "one-sided t above 1.645, stated before the run"
        observed: "t = 2.1 on 1000 sealed observations"
        uncertainty: {sampling: "t from a standard error robust to serial dependence", bias: "none, since the rule is applied to the data as recorded"}
        evidence: []
    evidence:
      - {key: holdout, path: "data/sealed.csv", sha256: "1e2b7faa204b994f632a3b1864c2e6b4e28268d1ac57d4cfd83f931801bfd5ff"}
```

`config.trials` tells the reader that 20 rules were tried on development data before this one was frozen. If `data/sealed.csv` changes, the record no longer counts as sealed and the validator reports R27.

## A revision upstream

Suppose the assumption is relaxed to allow `s = 0`, so C-0002 moves to revision 2:

```yaml
  - id: C-0002
    revision: 2
    kind: assumption
    statement: "k > 0 and s >= 0."
    domain: {k: "k > 0", s: "s >= 0"}
```

Nothing is wrong yet, but every claim that relied on revision 1 needs a fresh look. The validator exits 2:

```text
maths/claims.yaml: C-0003 S1 assumes C-0002@1 but C-0002 is at revision 2; review C-0003 against the new revision, then update the pin
maths/claims.yaml: C-0006 S1 assumes C-0002@1 but C-0002 is at revision 2; review C-0006 against the new revision, then update the pin
maths/claims.yaml: C-0006 S2 depends_on C-0003, which is stale; review C-0003's warnings first
maths/claims.yaml: C-0008 S1 assumes C-0002@1 but C-0002 is at revision 2; review C-0008 against the new revision, then update the pin
maths/claims.yaml: C-0008 S2 conditions C-0009, which is stale; review C-0009's warnings first
maths/claims.yaml: C-0009 S1 assumes C-0002@1 but C-0002 is at revision 2; review C-0009 against the new revision, then update the pin
```

## Broken ledgers

Each fragment below is placed in the valid ledger above, which is otherwise unchanged.

### A floating-point result labelled `true`

A new identity whose only support is quadrature in floating point, which [R19](../templates/claims.md#rules) does not accept:

```yaml
  - id: C-0010
    revision: 1
    kind: identity
    statement: "For a > 0, the integral of e^{-ax} over [0, infinity) equals 1/a."
    domain: {a: "a > 0"}
    label: true
    verification:
      numerical:
        state: supported
        at_revision: 1
        method: "adaptive Gauss–Kronrod quadrature at a = 0.5, 1 and 2"
        method_family: deterministic-numerics
        config: {a: [0.5, 1, 2]}
        versions: {python: "3.13.6", scipy: "1.18.1"}
        tolerance: "relative error below 1e-10"
        observed: "within tolerance at all three points"
        certified: false
        evidence: []
```

```text
maths/claims.yaml: C-0010 R19 label true needs proof-grade evidence at revision 1; add a current blind audit with its report, a reviewed formal proof in a system with listed axioms, or an exhausted search or certified computation with its control and alignment review, or relabel undetermined with open
```

The integral is elementary, so a blind audit of a two-line derivation is the quickest fix; until then, `undetermined` with an `open` line is the honest label.

### A cross-check from the same family

This record, added to C-0006's `verification`, rechecks a simulation with another simulation, which [R16](../templates/claims.md#rules) rejects:

```yaml
      independent:
        state: agrees
        at_revision: 1
        check_family: monte-carlo
        evidence: []
```

```text
maths/claims.yaml: C-0006 R16 independent check_family monte-carlo matches the method_family of current statistical record; cross-check with a different family
```

A `pathwise` check fits here: the ergodic limit of the lag-one autocorrelation gives (1 - e^{-k times spacing})/spacing directly, sharing none of the simulation's sampling error.

### A proof that rests on an open lemma

C-0012 is labelled `true` but depends on C-0011, which is still open, against [R25](../templates/claims.md#rules):

```yaml
  - id: C-0011
    revision: 1
    kind: conjecture
    statement: "The remainder R_n(x) satisfies |R_n(x)| <= C/n for all x in [0, 1], with C independent of n."
    label: undetermined
    open: ["A uniform bound on the third derivative would give C."]
  - id: C-0012
    revision: 1
    kind: theorem
    statement: "The scheme converges at rate 1/n uniformly on [0, 1]."
    depends_on: ["C-0011@1"]
    label: true
    verification:
      analytic: {state: audited, at_revision: 1, method_family: series-asymptotic, of: statement, blind: true, report: audit, evidence: [proof]}
    evidence:
      - {key: proof, path: "notes/rate.md", sha256: "aec020539c5bdd97d62dba8f5f915cd4a807d1db56882be61cd59b0135f688f2"}
      - {key: audit, path: "notes/audit.md", sha256: "06f177865068e067b6dae984c737275ec6a7b0ade783d9809cc93de9891f52da"}
```

```text
maths/claims.yaml: C-0012 R25 label true but depends_on C-0011, which is labelled undetermined; move the ref to conditions and relabel C-0012 conditional, or settle C-0011 first
```

Moving `C-0011@1` into `conditions` and relabelling C-0012 `conditional` needs no new revision, so the audit keeps counting. The other way out is to prove C-0011.

### A refuted claim patched in place

C-0004 is relabelled `conditional`, with its repair written as free text instead of as a new claim:

```yaml
  - id: C-0004
    revision: 1
    kind: conjecture
    statement: "For every adapted H with E of the integral of H_t^2 over [0, 1] finite, the Itô integral of H dW over [0, 1] is Gaussian."
    label: conditional
    conditions: ["H is deterministic"]
    verification:
      counterexample_search: {state: found, at_revision: 1, space: "H = W", witness: "C-0005@1", evidence: []}
```

With C-0007 also removed, the validator reports four rules, [R7, R20, R23 and R24](../templates/claims.md#rules), all on C-0004:

```text
maths/claims.yaml: C-0004 R7 conditions item "H is deterministic" does not match the ref pattern; write C-NNNN@revision, such as C-0002@1, or move the text into statement or open
maths/claims.yaml: C-0004 R20 label conditional needs proof-grade evidence at revision 1 and at least one ref in conditions; a conditional claim has a complete proof from premises not yet settled
maths/claims.yaml: C-0004 R23 refuted at its current revision by C-0005, so the label must be false; relabel it and write any correction as a new claim with repairs
maths/claims.yaml: C-0004 R24 label conditional but counterexample_search is found; relabel false, because the counterexample refutes the statement as written, and write any correction as a new claim with repairs
```

The free-text condition is reported once, as an unresolvable ref; since no condition resolves, no label check on conditions applies. Keeping C-0007 adds one more line, because C-0007 now repairs a claim that is not `false`:

```text
maths/claims.yaml: C-0007 R12 repairs C-0004@1, which is labelled conditional, not false; repair only a refuted claim
```

The fix is the valid ledger's own shape: label C-0004 `false`, drop `conditions`, and keep the correction as C-0007 with `repairs: "C-0004@1"`.
