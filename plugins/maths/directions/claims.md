# Claim ledger

<purpose>
This experimental tactic prevents a result from being trusted, reused or reported beyond the evidence recorded behind it.
</purpose>

## When to use

<trigger>
You state, revise or rely on a mathematical claim that a later step, another skill or the final report will use. A passing remark that nothing builds on needs no entry. [The ledger format](../templates/claims.md) owns every field, kind, label, dimension, rule and command this shelf names; the shelf says only how to work with them.
</trigger>

## Procedure

<procedure>
1. **Open the ledger.** If the work has none, copy [the skeleton](../templates/claims.yaml) to the path [the format](../templates/claims.md) gives, or to the path the user names. Never edit the plugin's copy.
2. **Add a claim before a later step uses it.** Choose the kind by what sort of statement it is, not by how sure you are: a formula you guessed and intend to prove is a `conjecture`, and it stays one after it is proved. Write the statement with every quantifier explicit and its region in `domain`; when the wording came from someone else, run [statement fidelity](fidelity.md) first.
3. **Pin what it rests on.** Name each claim it uses in the field the format assigns to that kind of support, pinned to the revision you actually read.
4. **Start undecided.** A new truth claim is `undetermined`, with an `open` line saying what would decide it.
5. **Add one record per check.** Each check you run writes its own record in the dimension that describes it and cites the evidence it produced. Never fold several checks into one record, and never add a record for a check that did not run. A `statistical` record whose `bias` reads `not bounded` judges only the scheme that ran, not the claim, so its state is `inconclusive` unless its tolerance also covers the bias. The records that only `maths:verification` writes are listed in [the workflow](WORKFLOW.md#claim-ledger); ask for them through its hand-off.
6. **Move a label only on a new record.** Before relabelling, find the rule in the format that the new label must satisfy and the record that satisfies it. An argument that "looks fine" is not a record.
7. **Refute without overwriting.** When a statement fails, record the witness as a `counterexample` claim that refutes it, relabel the refuted claim as R23 requires without touching its statement, and write any correction as a new claim under R12. [Refutation first](refutation.md) finds and minimises the witness.
8. **Revise deliberately.** Editing a claim's statement, domain or premises raises its revision and retires its records at the old one. Recheck the claim, then review every dependent claim the validator reports as stale before you move its pin.
9. **Run the validator after every edit**, with the command in [the format](../templates/claims.md#command-line), where `<plugin-root>` is the parent of the `directions/` directory that holds this file. Fix every error. Review each staleness warning against the new revision, and move the pin only once the dependent claim still holds.
10. **Abstain explicitly.** When the evidence or the budget runs out, leave the claim `undetermined` and make `open` say what would decide it.
</procedure>

## Failure modes

<failure-modes>
- **A label upgraded on fluency.** The label moved but no new record supports it. The validator reports a missing proof-grade record; a fix that deletes the label's requirement, rather than adding the record, repeats the failure.
- **Pins moved without review.** Staleness warnings vanish because pins were bumped, not because anyone reread the changed claim. Notice it when a pin changed in the same edit as its target, with no new evidence on the dependent claim.
- **A refuted statement patched in place.** The statement of a claim already labelled `false` was edited, so its revision rose and the counterexample's `refutes` pin went stale. Restore the old statement and move the correction into a new claim.
- **Records that outlive their evidence.** A record's `at_revision` is current but its evidence was produced before the statement changed. The validator cannot see this; compare the evidence file's date or hash with the revision change.
- **A ledger written at the end.** Claims reconstructed from memory cite evidence that no longer produces the recorded value. Add each claim when you state it, and rerun evidence under [reproducibility](reproducibility.md) before citing it.
</failure-modes>

## Worked example

<example>
The conjecture is that n² + n + 41 is prime for every integer n ≥ 0.

**Record it undecided.** One claim, `undetermined`, with `open` naming what would settle it: "a proof, or a counterexample from an exact search".

**Record the refutation.** An exact search over n = 0, …, 100 finds composite values, the smallest at n = 40, where 40² + 40 + 41 = 1681 = 41². The witness becomes claim C-0002 with `refutes: "C-0001@1"`, and C-0001 gains a `counterexample_search` record in state `found`. Forgetting to relabel C-0001 leaves the ledger inconsistent, and the validator exits 1:

```text
maths/claims.yaml: C-0001 R23 refuted at its current revision by C-0002, so the label must be false; relabel it and write any correction as a new claim with repairs
```

**Control the program and have it reviewed.** One program, `checks/euler_polynomial.py`, does every search and factorisation here: <!-- doc-path-gate: ignore -->

```python
# Exact search of n^2 + n + 41 for lo <= n <= hi; usage: euler_polynomial.py lo hi
import sys
from sympy import factorint, isprime

lo, hi = int(sys.argv[1]), int(sys.argv[2])
bad = [n for n in range(lo, hi + 1) if not isprime(n * n + n + 41)]
print(f"n = {lo}..{hi}: first composites {bad[:3]}")
if bad:
    print(f"n = {bad[0]}: {bad[0] ** 2 + bad[0] + 41} = {factorint(bad[0] ** 2 + bad[0] + 41)}")
```

Each run of record keeps its own output, so that a record cites the run it rests on. The search over 0..100 behind C-0001 and C-0002 is saved as `checks/euler_search_0_100.txt`: <!-- doc-path-gate: ignore -->

```text
$ python checks/euler_polynomial.py 0 100
n = 0..100: first composites [40, 41, 44]
n = 40: 1681 = {41: 2}
```

The search over the repaired domain 0..39 below is saved as `checks/euler_search_0_39.txt`: <!-- doc-path-gate: ignore -->

```text
$ python checks/euler_polynomial.py 0 39
n = 0..39: first composites []
```

Its controls are runs where the answer is known: on 0..40 it must find the composite at n = 40, and at n = 41 it must reproduce 41² + 41 + 41 = 41 × 43, where every term shares the factor 41. Their output is saved as `checks/euler_controls.txt`. The 0..40 control also covers 0..39, but it tests the program, not the claim, so it never stands in for the run of record: <!-- doc-path-gate: ignore -->

```text
$ python checks/euler_polynomial.py 0 40
n = 0..40: first composites [40]
n = 40: 1681 = {41: 2}
$ python checks/euler_polynomial.py 41 41
n = 41..41: first composites [41]
n = 41: 1763 = {41: 1, 43: 1}
```

A record that rests on this program as proof also needs `maths:verification` to confirm that the program tests what the statement says, over the whole domain and in exact arithmetic, and that each saved run of record came from this program and reached the end of its range. The reviewer, never the program's author, sets `alignment_reviewed` and writes its findings to a note of its own, cited through `alignment`; for a search, the note states that the search space equals the claim's domain. Here one note, `notes/euler-alignment.md`, covers both records below: <!-- doc-path-gate: ignore -->

```text
Alignment review by maths:verification of checks/euler_polynomial.py, for C-0002 and C-0003 at revision 1.
Predicate: the program evaluates n*n + n + 41 in exact integers, tests it with sympy.isprime, which is definitive below 2^64, and factors the first composite with sympy.factorint, as both statements require.
C-0002: the run of record, checks/euler_search_0_100.txt, gives 1681 = {41: 2} at n = 40; the control run 41 41 in checks/euler_controls.txt reproduces the known 1763 = 41 x 43.
C-0003: the search space, every integer n with 0 <= n <= 39, equals the claim's domain; the run of record, checks/euler_search_0_39.txt, covers n = 0..39 and finds no composite; the control run 0 40 finds the known composite at n = 40.
Rerunning the program reproduced both runs of record, and it has no early exit and no exception handler.
```

**Relabel, then repair.** C-0001 becomes `false` with its revision still 1, so the pin `C-0001@1` in C-0002 stays current. The corrected statement is a new claim restricted to 0 ≤ n ≤ 39; its run of record covers all 40 values of that domain, so its search is `exhausted`. The finished ledger passes with no output and exit 0:

```yaml
# Euler's polynomial n^2 + n + 41.
ledger: 1
claims:
  - id: C-0001
    revision: 1
    kind: conjecture
    statement: "For every integer n >= 0, n^2 + n + 41 is prime."
    domain: {n: "integer, n >= 0"}
    label: false
    verification:
      counterexample_search:
        state: found
        at_revision: 1
        space: "n = 0, 1, ..., 100 with exact integer primality testing"
        witness: "C-0002@1"
        evidence: [search, run]
    evidence:
      - {key: search, path: "checks/euler_polynomial.py", sha256: "1a62dcb6bdaad40cb1b112d591d9982aa86c5e07b604505a33443e3765fc6226"}
      - {key: run, path: "checks/euler_search_0_100.txt", sha256: "ac4e910345d3e0c109aeb895838488acca1869ab4170f6e749443cfc35446447"}

  - id: C-0002
    revision: 1
    kind: counterexample
    statement: "At n = 40, n^2 + n + 41 = 1681 = 41^2, which is not prime."
    refutes: "C-0001@1"
    label: true
    verification:
      numerical:
        state: supported
        at_revision: 1
        method: "exact integer evaluation and factorisation of 40^2 + 40 + 41"
        method_family: enumeration
        config: {n: 40}
        versions: {python: "3.13.6", sympy: "1.14.0"}
        tolerance: "exact equality"
        observed: "1681 = 41^2"
        certified: true
        control: control
        alignment_reviewed: true
        alignment: alignment
        evidence: [search, run]
    evidence:
      - {key: search, path: "checks/euler_polynomial.py", sha256: "1a62dcb6bdaad40cb1b112d591d9982aa86c5e07b604505a33443e3765fc6226"}
      - {key: run, path: "checks/euler_search_0_100.txt", sha256: "ac4e910345d3e0c109aeb895838488acca1869ab4170f6e749443cfc35446447"}
      - {key: control, path: "checks/euler_controls.txt", sha256: "61e849d36bae3f8b9bb1ce92ace90fac55d47bf2653bd96957ffcc79cdd7ce2f"}
      - {key: alignment, path: "notes/euler-alignment.md", sha256: "b9e18601a96ee9c679f7362b6584bb4d96af0067bbb9474c0a96a3782639f65d"}

  - id: C-0003
    revision: 1
    kind: theorem
    statement: "For every integer n with 0 <= n <= 39, n^2 + n + 41 is prime."
    domain: {n: "integer, 0 <= n <= 39"}
    repairs: "C-0001@1"
    label: true
    verification:
      counterexample_search:
        state: exhausted
        at_revision: 1
        space: "all 40 integers 0 <= n <= 39 with exact integer primality testing"
        control: control
        alignment_reviewed: true
        alignment: alignment
        evidence: [search, run]
    evidence:
      - {key: search, path: "checks/euler_polynomial.py", sha256: "1a62dcb6bdaad40cb1b112d591d9982aa86c5e07b604505a33443e3765fc6226"}
      - {key: run, path: "checks/euler_search_0_39.txt", sha256: "00cf18686a2ad9069a5f4b6307353ca1d764b78c0d8b6b1a06051f0ab4e64d64"}
      - {key: control, path: "checks/euler_controls.txt", sha256: "61e849d36bae3f8b9bb1ce92ace90fac55d47bf2653bd96957ffcc79cdd7ce2f"}
      - {key: alignment, path: "notes/euler-alignment.md", sha256: "b9e18601a96ee9c679f7362b6584bb4d96af0067bbb9474c0a96a3782639f65d"}
```

Every file the ledger cites is shown above in full, and each `sha256` is the digest of those bytes. A change to any of them, the note included, stops the records of C-0002 and C-0003 counting until verification reviews the program again, as R28 requires.

Had the correction been typed into C-0001's statement instead, C-0001 would have reached revision 2, its search record would have stopped counting, and C-0002's pin would have gone stale. [Worked ledgers](../examples/claims.md) show conditional claims, sealed records and the validator's output on other broken ledgers.
</example>

## Verify

<verify>
The validator exits 0, or 2 when its only findings are staleness warnings you have reviewed. Every claim the final report relies on is in the ledger, and each label is backed by a current record that cites evidence a reader can open.
</verify>
