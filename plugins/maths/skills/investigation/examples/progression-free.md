# Progression-free sets: the construction ledger

The controls and the ledger that [construction search](../directions/construction-search.md) writes for subsets of {1, …, 20} with no three-term arithmetic progression, shown after `maths:verification` has reviewed both programs. The ledger passes the validator with exit 0. The programs and control outputs are not shown, so their `sha256` values, ending in 3 to 6, are stand-ins for the real digests.

## Controls, fixed before the search

| Control | Kind | Exact checker | Checker limited to differences 1 to 3 |
| --- | --- | --- | --- |
| {1, 5, 9} | Planted loophole: difference 4 | Rejects | Accepts, so the checker fails |
| {2, 11, 20} | Planted loophole: difference 9 | Rejects | Accepts, so the checker fails |
| {1, 11, 20} | Valid: 11 is not the midpoint of 1 and 20 | Accepts | Accepts |
| {1, 2, 6, 7, 9, 14, 15, 18, 20} | Valid: an enumerated optimum | Accepts | Accepts |
| The empty set | Trivial | Accepts with score 0, below every non-empty candidate | Accepts with score 0 |

The calibration control is the enumerated optimum itself: a search at N = 20 that reports more than 9 elements has found a loophole.

## The ledger

```yaml
# Progression-free subsets of {1, ..., 20}.
ledger: 1
claims:
  - id: C-0030
    revision: 1
    kind: numerical_result
    statement: "The set {1, 2, 6, 7, 9, 14, 15, 18, 20} has 9 elements and contains no three-term arithmetic progression."
    label: true
    verification:
      numerical:
        state: supported
        at_revision: 1
        method: "every pair a < c of elements checked for (a + c)/2 in the set, by a checker written apart from the search"
        method_family: enumeration
        config: {pairs: 36}
        versions: {python: "3.13.6"}
        tolerance: "no pair has its midpoint in the set"
        observed: "0 of 36 pairs"
        certified: true
        control: recheck-control
        alignment_reviewed: true
        alignment: recheck-alignment
        evidence: [recheck]
    evidence:
      - {key: recheck, path: "checks/ap_recheck.py", sha256: "0000000000000000000000000000000000000000000000000000000000000003"}
      - {key: recheck-control, path: "checks/ap_recheck_control.txt", sha256: "0000000000000000000000000000000000000000000000000000000000000004"}
      - {key: recheck-alignment, path: "reviews/recheck-alignment.md", sha256: "ff573e384eb27f929b815e4e541ecd18ea11506d570cfc17ad6935526641115e"}

  - id: C-0031
    revision: 1
    kind: theorem
    statement: "Every 10-element subset of {1, ..., 20} contains a three-term arithmetic progression."
    domain: {S: "a 10-element subset of {1, ..., 20}"}
    label: true
    verification:
      counterexample_search:
        state: exhausted
        at_revision: 1
        space: "all C(20, 10) = 184756 ten-element subsets of {1, ..., 20}, each checked over every pair"
        control: exhaust-control
        alignment_reviewed: true
        alignment: exhaust-alignment
        evidence: [exhaust]
    evidence:
      - {key: exhaust, path: "checks/ap_exhaust.py", sha256: "0000000000000000000000000000000000000000000000000000000000000005"}
      - {key: exhaust-control, path: "checks/ap_exhaust_control.txt", sha256: "0000000000000000000000000000000000000000000000000000000000000006"}
      - {key: exhaust-alignment, path: "reviews/exhaust-alignment.md", sha256: "14f3318fcf860e90ab4f8563bc4429b700cb1f46e9c50b41c9d22fa63f219142"}
```

What to notice:

- **C-0031's `domain` is the 10-element subsets of {1, …, 20},** so the enumerated space equals it, as an `exhausted` search requires, and its alignment note says so. That every larger subset also contains a progression follows at once, because it contains a 10-element subset; together with C-0030, the largest progression-free subset has exactly 9 elements.
- **Each claim has a control run of its own program.** The re-check rejects the planted set {1, 2, 6, 7, 9, 10, 14, 15, 18}, made by swapping 20 for 10 so that 2, 6, 10 is a progression, and the planted {2, 11, 20}, and accepts {1, 11, 20}. The first plant's progressions have differences 4 and 8 only, so a re-check that skipped larger differences would still reject it; {2, 11, 20} has difference 9, the largest any progression in {1, …, 20} can have, so only a re-check of every difference rejects it. The enumeration, run on {1, …, 5}, finds exactly {1, 2, 4, 5} among the 4-element subsets and nothing among the 5-element ones, as a hand check confirms, and run for 9-element subsets of {1, …, 20} it finds two sets, C-0030's among them: a search that finds nothing at size 10 has been shown to find sets where they exist.
- **Both claims became `true` only after the alignment review.** Exact arithmetic and complete enumeration certify what each program computed, not that it computes what the statement says. Construction search wrote every field except `alignment_reviewed: true` and the two `alignment` notes, which `maths:verification` wrote after re-implementing both checks separately; until then both claims were `undetermined`, each with an `open` line naming the review.

## The alignment notes

Each note is a file of its own that `maths:verification` wrote after its review; the ledger's `sha256` for each is the digest of the bytes shown, ending with one newline.

`maths/reviews/recheck-alignment.md`:

```text
# Alignment review of C-0030@1
Reviewer: maths:verification
Program: checks/ap_recheck.py
Statement checked: {1, 2, 6, 7, 9, 14, 15, 18, 20} has 9 elements and contains no three-term arithmetic progression.
Program reviewed: it counts the elements and tests every pair a < c for its midpoint (a + c)/2 in the set, which covers every common difference. That is the statement's computation.
Recomputation: a checker written separately from the program finds 9 elements and no progression.
Verdict: the program computes what the statement says.
```

`maths/reviews/exhaust-alignment.md`:

```text
# Alignment review of C-0031@1
Reviewer: maths:verification
Program: checks/ap_exhaust.py
Statement checked: every 10-element subset of {1, ..., 20} contains a three-term arithmetic progression.
Domain: S ranges over the 10-element subsets of {1, ..., 20}.
Search space: all C(20, 10) = 184756 ten-element subsets of {1, ..., 20}. It equals the domain.
Program reviewed: it enumerates every 10-element subset and applies the exact midpoint test to every pair in each. That is the statement's computation.
Recomputation: an enumeration written separately from the program finds no progression-free set among the 184756.
Verdict: the program computes what the statement says.
```
