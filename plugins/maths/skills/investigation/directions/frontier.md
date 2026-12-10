# Frontier

<purpose>
This experimental tactic prevents effort from going to claims nothing depends on while a cheap refutation of a load-bearing claim waits, and abandoned lines from vanishing without a record.
Its least settled part is the value-per-cost ordering in steps 3 and 4; listing the ready claims and recording stopped lines are the most settled.
</purpose>

## When to use

<trigger>
Use it whenever the ledger holds more than one open claim that could be worked on next, after every result that returns from a hand-off, after any claim is refuted, and when a line of work stalls. With a single open claim and nothing returned, there is nothing to choose, and the claim's own tactic continues.
</trigger>

## Procedure

<procedure>
1. **List the ready claims:** open claims, labelled `undetermined`, whose `depends_on` lists only claims labelled `true` or claims that take no label. A claim resting on an open one is not ready, because working on it bets on that claim.
2. **Estimate, in writing and before any test,** for each ready claim: p, the probability it is false; d, the probability that a cheap refutation attempt catches it if it is false; the cost of that attempt; the cost of proving it; W, the work that rests on it, summed over the claims that depend on it, directly or through others; and the number of claims it would make ready. Write the estimates into the plan, so later outcomes can show how well they were judged.
3. **Refute first where it pays.** A false claim that goes untested wastes its own proof attempt and W, so a refutation attempt saves p × d × (proof cost + W) in expectation. Run [refutation](../../../directions/refutation.md) on ready claims in decreasing order of that saving per hour of refutation, and only while the saving exceeds the attempt's cost, because below that the attempt costs more than it can save.
4. **Then prove in order of value per cost:** the number of claims a proof makes ready, divided by its proof cost. A claim with nothing resting on it has no value here unless it is the target itself.
5. **Re-estimate after every result.** A refuted claim leaves its dependants unsupported: send them back to [decomposition](decomposition.md) for a repaired ladder. A surviving refutation attempt lowers p but does not remove it.
6. **Stop each line** by [escalation](../../../directions/escalation.md)'s stop rule, and record it: the claim stays `undetermined`, and an `open` line starting `Stopped:` names the obstruction, the attempts' common signature, and what would reopen the line.
7. **Hand the next claim on** with its payload, or apply the skill's stop rule when no ready claim is worth its cost.
</procedure>

## Failure modes

<failure-modes>
- **Polishing a leaf:** effort spent on a claim nothing depends on, such as a sharper constant, while the target waits. Its W and the number of claims it makes ready are both 0.
- **Skipping a cheap refutation of a load-bearing claim,** so its dependants are built on a claim a small case would have broken.
- **Estimates written after the outcome,** which bend to fit it; step 2 writes them first.
- **Abandoned work with no record:** the plan drops a line and the ledger still shows it as merely open, with no obstruction named.
- **Treating a survived test as proof:** a claim that passed a refutation attempt is less doubtful, not settled.
</failure-modes>

## Worked example

<example>
**Ledger.** The target rests on lemmas A and B. Three claims, each about 4 hours of work, rest on A; one claim of about 4 hours rests on B. A leaf L, a sharper constant in a bound, has nothing resting on it. All three are ready.

**Estimates, in hours, written before any test.**

| Claim | p | d | Refutation cost | Proof cost | W | Made ready |
| --- | --- | --- | --- | --- | --- | --- |
| A | 0.40 | 0.5 | 0.1 | 3 | 12 | 3 |
| B | 0.05 | 0.5 | 0.1 | 2 | 4 | 1 |
| L | 0.10 | 0.5 | 0.1 | 1 | 0 | 0 |

**Refutation order.** Expected savings are 0.40 × 0.5 × (3 + 12) = 3.0 hours for A, 0.05 × 0.5 × (2 + 4) = 0.15 for B, and 0.10 × 0.5 × (1 + 0) = 0.05 for L, which is 30, 1.5 and 0.5 per hour of refutation. A's small-case test runs first. B's runs after it, since 0.15 still exceeds its cost of 0.1. L's is skipped, since 0.05 does not.

**Proof order.** A makes 3 claims ready for 3 hours, 1.0 per hour, against B's 1 for 2 hours, 0.5 per hour. L makes none ready and is not worked on unless the user asks for it.

**What skipping the tactic risks.** Proving A and building its three dependants first commits 15 hours that are lost, with probability 0.4, if A is false. Testing first costs 0.1 hours and catches that case half the time. If A survives its test, its probability of being false falls only to 0.4 × 0.5 / (0.4 × 0.5 + 0.6) = 0.25, so a second test of a different kind, one that could catch what the first missed, still saves 0.25 × 0.5 × 15 ≈ 1.9 hours in expectation, far more than its 0.1-hour cost.

**A stopped line.** If three attempts on B all end at the same unbounded term, B is recorded as stopped, not dropped:

```yaml
    label: undetermined
    open:
      - "Stopped: three attempts each ended at an unbounded fourth-moment term; reopen when a bound on E X^4 is available."
```
</example>

## Verify

<verify>
- The plan holds the estimates of step 2, written before the tests they inform, and its task list matches the ledger's ready claims.
- Every refuted claim is labelled `false` and its dependants appear in a repaired ladder or in the plan's unresolved questions.
- Every stopped line has an `open` line starting `Stopped:` that names its obstruction and what would reopen it.
- The ledger validator passes.
</verify>
