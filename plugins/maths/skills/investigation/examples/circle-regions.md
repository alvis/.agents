# Regions of a disk: the guessing ledger

The ledger that [guessing](../directions/guessing.md) writes for the regions cut from a disk by the chords between n points on a circle, shown after `maths:verification` has reviewed the region counter. It passes the validator with exit 0. The script it cites, `maths/checks/regions.py` in the user's work, places points at ((1 − s²)/(1 + s²), 2s/(1 + s²)) for rational s, intersects every pair of chords that share no endpoint in exact rational arithmetic, checks that every crossing lies on exactly two chords, and counts the regions inside the disk as E − V + 1, where V is the n points plus the crossings and E is the n arcs of the circle plus the pieces into which the crossings cut the chords. Its control run, `maths/checks/regions_control.txt`, shows the same counter reproducing values known by hand: 4 regions for three points, 8 for four, and 30 for six points with three chords through the centre, a configuration it also reports as not in general position. Neither file is shown, so their `sha256` values in the ledger, ending in 1 and 2, are stand-ins for the real digests.

```yaml
# Regions cut from a disk by chords between points on a circle.
ledger: 1
claims:
  - id: C-0020
    revision: 1
    kind: definition
    statement: "For a set P of points on a circle such that no three of the chords joining them pass through one interior point, R(P) is the number of regions into which those chords cut the open disk."

  - id: C-0021
    revision: 1
    kind: conjecture
    statement: "For every n >= 1 and every such P with n points, R(P) = 2^(n-1)."
    depends_on: ["C-0020@1"]
    label: false
    verification:
      counterexample_search:
        state: found
        at_revision: 1
        space: "one exact configuration for each n from 1 to 10"
        witness: "C-0022@1"
        evidence: [regions]
    evidence:
      - {key: regions, path: "checks/regions.py", sha256: "0000000000000000000000000000000000000000000000000000000000000001"}

  - id: C-0022
    revision: 1
    kind: counterexample
    statement: "The six points ((1 - s^2)/(1 + s^2), 2s/(1 + s^2)) with s = -3, -1/2, 0, 1/3, 1, 4 have no three chords through one interior point, and their chords cut the disk into 31 regions, not 2^5 = 32."
    refutes: "C-0021@1"
    depends_on: ["C-0020@1"]
    label: true
    verification:
      numerical:
        state: supported
        at_revision: 1
        method: "exact rational coordinates; every pair of disjoint chords intersected exactly; regions inside the disk from Euler's formula, regions = E - V + 1"
        method_family: enumeration
        config: {points: 6, parameters: "-3, -1/2, 0, 1/3, 1, 4"}
        versions: {python: "3.13.6"}
        tolerance: "exact integer equality"
        observed: "15 crossings, each on exactly two chords; 31 regions"
        certified: true
        control: regions-control
        alignment_reviewed: true
        alignment: regions-alignment
        evidence: [regions]
    evidence:
      - {key: regions, path: "checks/regions.py", sha256: "0000000000000000000000000000000000000000000000000000000000000001"}
      - {key: regions-control, path: "checks/regions_control.txt", sha256: "0000000000000000000000000000000000000000000000000000000000000002"}
      - {key: regions-alignment, path: "reviews/regions-alignment.md", sha256: "d759bd85f7698a0dc93f9f76b2a1f726d63325e46a351b72f2657bec3654d9c1"}

  - id: C-0023
    revision: 1
    kind: conjecture
    statement: "For every n >= 1 and every such P with n points, R(P) = C(n,4) + C(n,2) + 1."
    depends_on: ["C-0020@1"]
    label: undetermined
    verification:
      numerical:
        state: supported
        at_revision: 1
        method: "quartic fitted to R for n = 1 to 5, checked against exact counts for held-out n = 6 to 10, one random rational configuration per n"
        method_family: enumeration
        config: {fitted: "n = 1 to 5", held_out: "n = 6 to 10", configurations_per_n: 1, point_seed: 20261209}
        versions: {python: "3.13.6"}
        tolerance: "exact equality on every held-out term"
        observed: "held-out counts 31, 57, 99, 163, 256 equal the quartic; 2^(n-1) fails first at n = 6"
        certified: true
        evidence: [regions]
    evidence:
      - {key: regions, path: "checks/regions.py", sha256: "0000000000000000000000000000000000000000000000000000000000000001"}
    open:
      - "A proof would decide it: in general position each interior crossing and each chord adds one region."
```

What to notice:

- **C-0021 is `false` and stays in the ledger.** The refuted guess is a negative result a later reader needs.
- **C-0022 needed more than exact arithmetic to become `true`.** Exact arithmetic certifies what the counter computed; the control run shows that it can count correctly, and the alignment review shows that it counts what the statement says. Guessing wrote every field except `alignment_reviewed: true` and the `alignment` note, which `maths:verification` wrote after recomputing the witness with a separately written program. Until that review returned, C-0022 and C-0021 were both `undetermined`, each with an `open` line naming the review.
- **C-0023 stays `undetermined`** despite five exact held-out matches, because a finite check is evidence for a universal claim, never proof. Its `open` line says what would decide it, and it goes to `maths:derivation` next.
- **The definition carries the general-position condition.** Without it, R would depend on the configuration and not only on n, and six points with three concurrent diameters, which give 30, would refute every formula in n.

## The alignment notes

Each note is a file of its own that `maths:verification` wrote after its review; the ledger's `sha256` for each is the digest of the bytes shown, ending with one newline.

`maths/reviews/regions-alignment.md`:

```text
# Alignment review of C-0022@1
Reviewer: maths:verification
Program: checks/regions.py
Statement checked: the six points with s = -3, -1/2, 0, 1/3, 1, 4 have no three chords through one interior point, and their chords cut the disk into 31 regions.
Program reviewed: it places each point on the unit circle in exact rational arithmetic, intersects every pair of chords without a common endpoint, requires every crossing to lie on exactly two chords, and counts the regions inside the disk by Euler's formula. That is the statement's computation.
Recomputation: a counter written separately from the program finds 15 crossings, none on more than two chords, and 31 regions.
Verdict: the program computes what the statement says.
```
