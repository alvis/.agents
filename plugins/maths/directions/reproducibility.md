# Reproducible computation

<purpose>
This experimental tactic prevents a number that nobody, its author included, can regenerate, and an improvement that exists only for one random seed.
</purpose>

## When to use

<trigger>
You write or run a numerical check whose result will be recorded, displayed or relied on. Throwaway exploration that nothing cites is exempt, but rerun it under this tactic before citing it.
</trigger>

## Procedure

<procedure>
1. **One script per evidence entry, with pinned versions.** The script declares its dependencies and their exact versions inline, so a rerun resolves the same versions. For Python, an inline metadata block run by a tool that honours it does this:

   ```python
   # /// script
   # requires-python = ">=3.12"
   # dependencies = ["numpy==2.5.5", "scipy==1.18.1"]
   # ///
   ```

2. **Derive every random stream from one root seed.** Spawn child seed sequences from the root, one per stream, for example `numpy.random.SeedSequence(root).spawn(k)`, or key each stream by a distinct fixed tag, as in `SeedSequence([root, tag])`. Number tags from 1 and never also seed a stream with the bare root: `SeedSequence` pads short entropy with zeros, so `[root, 0]` and `root` give the same stream. Seeds passed through `SeedSequence` give unrelated streams even when they are adjacent integers; the danger is reuse. Never use one seed for two streams, and never number runs by offsetting a base seed by hand, because two runs whose offsets overlap share draws: replications seeded 1000 + i for i < 500 and 1200 + i for i < 500 share 300 of their 500 seeds, so the second run is not fresh.
3. **Print every number you display.** Each number in the text traces to a script, its seed and the output line that printed it. A number typed by hand is a defect even when it is right.
4. **Fill the computation record** that [the ledger format](../templates/claims.md#computation-record) requires, from the script's own settings rather than from memory.
5. **Reproduce to a tolerance.** A rerun with the same seeds and versions should agree to rounding; thread counts and linear-algebra libraries may reorder sums, so bit-for-bit agreement is not required. A rerun with fresh seeds should agree within 3 combined standard errors, a band that normal sampling error leaves only about 0.3% of the time.
6. **Tune with fixed randomness, validate with fresh.** Compare candidate settings on common random numbers, so that seed noise does not rank them, then validate the chosen setting on seeds the tuning never saw.
7. **Recompute downstream after any fix.** Rerun every evidence script that depends on the fix, update each `sha256` only from a rerun, and let the validator's staleness report in [the claim ledger](claims.md) list what else must be reviewed. A file that an audited, proved, exhausted or certified record checked is the exception: its hash changes only after a new audit or review of the changed bytes, as R28 in [the format](../templates/claims.md#rules) requires.
</procedure>

## Failure modes

<failure-modes>
- **Tuning against one seed.** The chosen setting wins on its tuning seed and loses its edge elsewhere. Step 6's fresh-seed validation exposes it.
- **An orphan number.** A value in the text that no script prints, often edited by hand after a rerun. Step 3 forbids it.
- **Version drift.** An unpinned dependency changes a default, and the rerun differs beyond tolerance. Step 1 pins versions.
- **A hash refreshed without a rerun.** The ledger stops reporting a stale file, but the recorded value no longer matches what the file computes.
- **Overlapping streams.** One seed used for two streams, including the bare root beside tag 0, or offset seeds whose ranges overlap across runs, repeat draws that are meant to be independent; spawned sequences never overlap.
</failure-modes>

## Worked example

<example>
Ten settings of a tuning parameter have identical true error. Each is scored by its estimated error on one seed, which equals the true error plus standard-normal noise in units of the Monte Carlo standard error, and the lowest score wins.

The winner shows an apparent improvement equal to the expected maximum of 10 independent standard normals: 1.5388 standard errors by quadrature, and 1.537 across 200,000 simulated selections. Rescored on a fresh seed, the improvement is 0.001 standard errors, with a standard error of 0.002: nothing.

Read on its tuning seed alone, the result reports a gain of one and a half standard errors that does not exist. Step 6 catches it at the first fresh seed.
</example>

## Verify

<verify>
Every `numerical` or `statistical` record carries a complete computation record, which the validator checks, and cites a script whose rerun reproduces `observed` within the record's `tolerance`. Every hashed evidence file matches its `sha256`, and every number in the text appears in some script's output.
</verify>
