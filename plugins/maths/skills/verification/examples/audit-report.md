# A proof audit over two rounds

The full run behind the worked example in [the proof-audit tactic](../directions/proof-audit.md): the first write-up, its audit report, the ledger after the failed round, the rewritten proof, its report, and the ledger after it passes. The ledger format is owned by [`templates/claims.md`](../../../templates/claims.md). Each file under `notes/` holds exactly the lines of its block below, each ending in a newline, and every `sha256` in the ledgers is the digest of that file, so the ledgers validate as shown.

## The first write-up

C-0001 states that the integral of n xⁿ (1 − x) over [0, 1] tends to 0 as n → ∞. The sender's proof, `notes/limit-proof.md`, is recorded as `analytic` `derived` in the family `series-asymptotic`:

```text
Claim C-0001: the integral of n x^n (1 - x) over [0, 1] tends to 0 as n -> infinity.

1. For each x in [0, 1), n x^n -> 0, since x^n decays geometrically.
2. Hence, for large n, n x^n (1 - x) < epsilon on [0, 1).
3. So the integral is at most epsilon for large n, and its limit is 0.
```

## The round 1 report

A fresh context received the statement and this write-up only, and wrote `notes/limit-audit-1.md`:

```text
Audit report: C-0001@1, write-up notes/limit-proof.md
Round 1 of 3. Blind: yes; the auditor saw the statement and the write-up only.

Statement fidelity: the write-up's statement matches C-0001.
Hypotheses: none beyond n a positive integer and x in [0, 1]; n = 1, x = 1/2
  satisfies them.

First invalid step: 2.
  Text: "Hence, for large n, n x^n (1 - x) < epsilon on [0, 1)."
  Quantified: for every epsilon > 0 there is N such that for all n >= N and all
    x in [0, 1), n x^n (1 - x) < epsilon.
  Why it fails: step 1 gives, for each x, an N that depends on x; nothing makes
    it uniform. For x^n < 0.01 alone, x = 0.999 needs n >= 4603.
  Witness: the supremum of n x^n (1 - x) over [0, 1] is (n/(n+1))^(n+1), at
    x = n/(n+1): 0.25 at n = 1, 0.351 at n = 10, 0.366 at n = 100, rising to
    1/e = 0.368. For epsilon = 0.1 no N exists.
  Sibling test: the same step proves that the integral of n x^n over [0, 1]
    tends to 0, but that integral is n/(n+1), which tends to 1.

Use map: the factor (1 - x) has no use site. Dropping it gives the sibling
  statement above, which is false, so the proof must use the factor and does not.
Constants: N in step 2 depends on x, though written as if it did not.
Interchanges: step 3 passes from a pointwise limit to the limit of an integral.
  The write-up names no theorem that justifies it; the uniform convergence
  claimed in step 2 is false.
Circularity: none.

Secondary findings, in steps that do not depend on step 2:
  Step 1: "x^n decays geometrically" does not account for the factor n.
  The conclusion holds, but the justification as written is incomplete.

Not checked: step 3 beyond its use of step 2, since it rests on step 2.
  Whether C-0001 is true is outside this audit.

Outcome: invalid step found. No audited record written.
```

The report states no repair. The sender demotes its own record to `sketched`, adds the report as evidence, and names the gap in `open`. The validator prints nothing and exits 0:

```yaml
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: theorem
    statement: "The integral of n x^n (1 - x) over [0, 1] tends to 0 as n -> infinity."
    label: undetermined
    verification:
      analytic:
        state: sketched
        at_revision: 1
        method_family: series-asymptotic
        of: statement
        evidence: [proof]
    open:
      - "Step 2 of notes/limit-proof.md is invalid (audit report notes/limit-audit-1.md): no N makes n x^n (1 - x) < epsilon for every x in [0, 1)."
    evidence:
      - {key: proof, path: "notes/limit-proof.md", sha256: "4b44a42e9c2d571f78288db4b7e948e0a86f9429b0281f0e91a48c13040b3180"}
      - {key: audit-1, path: "notes/limit-audit-1.md", sha256: "e586ff2c17f889dfa81de8ec594f464ade5b90ff7bed24dbf1c87c11bec9e190"}
```

## The rewritten proof

The sender saves a new argument, a direct computation, as `notes/limit-proof-2.md` and records it as `analytic` `derived` in the family `algebraic`. It never overwrites `notes/limit-proof.md`: the round 1 report judged those bytes, and both stay checkable against their hashes.

```text
Claim C-0001: the integral of n x^n (1 - x) over [0, 1] tends to 0 as n -> infinity.

1. By the power rule, the integral of n x^n over [0, 1] is n/(n+1), and that of n x^(n+1) is n/(n+2).
2. Subtracting, the integral of n x^n (1 - x) is n/(n+1) - n/(n+2) = n/((n+1)(n+2)).
3. The integrand is non-negative, and (n+1)(n+2) > n^2, so the integral lies between 0 and 1/n, and it tends to 0.
```

At n = 10 the integral is 0.0758 against the bound 0.1, and at n = 100 it is 0.00971 against 0.01.

## The round 2 report and the ledger afterwards

A new fresh context, which had not seen round 1, audited the rewrite and wrote `notes/limit-audit-2.md`:

```text
Audit report: C-0001@1, write-up notes/limit-proof-2.md
Round 2 of 3. Blind: yes; the auditor saw the statement and the write-up only.

Statement fidelity: the write-up's statement matches C-0001.
Hypotheses: none beyond n a positive integer and x in [0, 1]; n = 1, x = 1/2
  satisfies them.

Steps:
  1. Valid: the power rule, for each fixed n.
  2. Valid: linearity of the integral; n/(n+1) - n/(n+2) = n/((n+1)(n+2)).
  3. Valid: the integrand is non-negative on [0, 1], so the integral is at
     least 0; (n+1)(n+2) > n^2 gives the bound 1/n; the two bounds give the
     limit 0.

First invalid step: none found.
Use map: the factor (1 - x) is used in step 2.
Constants: none.
Interchanges: none; each integral is evaluated for fixed n before the limit.
Circularity: none.

Outcome: no invalid step found.
```

Verification then upgrades the record to `audited`, citing `proof-2` with its hash, which with `blind: true` and `of: statement` meets the ledger's bar for `true`, and the sender, which owns the claim, relabels it. The validator prints nothing and exits 0:

```yaml
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: theorem
    statement: "The integral of n x^n (1 - x) over [0, 1] tends to 0 as n -> infinity."
    label: true
    verification:
      analytic:
        state: audited
        at_revision: 1
        method_family: algebraic
        of: statement
        blind: true
        report: audit-2
        evidence: [proof-2]
    evidence:
      - {key: proof, path: "notes/limit-proof.md", sha256: "4b44a42e9c2d571f78288db4b7e948e0a86f9429b0281f0e91a48c13040b3180"}
      - {key: audit-1, path: "notes/limit-audit-1.md", sha256: "e586ff2c17f889dfa81de8ec594f464ade5b90ff7bed24dbf1c87c11bec9e190"}
      - {key: proof-2, path: "notes/limit-proof-2.md", sha256: "ca98486a1639d8fa839325eb82264e03dd25541217954a522a58fa3af5d27fb7"}
      - {key: audit-2, path: "notes/limit-audit-2.md", sha256: "29c4e8ea7ecdcfafa0e47b9f499648820b98390828918f317c02df7a16a859c9"}
```

The round 1 write-up and report stay as evidence, so a reader can see that the first proof failed and why. Editing `notes/limit-proof-2.md` after the audit changes its digest, and the validator then reports R28: the audited record stops counting, and the claim loses its `true` label's support, until the proof is audited again. Recording the new digest without that audit would vouch for bytes nobody checked.
