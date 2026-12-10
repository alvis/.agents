# Investigation tactics

Every tactic `maths:investigation` can select, with a one-line summary of what it does, the shelf that holds it, and its status. Each shelf's When to use section owns the tactic's trigger, so this catalog does not restate it, and [the skill](../SKILL.md#choosing-a-tactic) owns the order in which tactics are taken when several triggers fire. Every tactic is experimental until a controlled evaluation, as the plugin's README describes, shows that it prevents the failure it targets; the status names the parts least settled.

## Own tactics

| Tactic | Summary | Shelf | Status |
| --- | --- | --- | --- |
| Literature first | Search under several phrasings, copy each candidate's hypotheses with a locator, check them one by one, and keep novelty as a claim of its own | [literature](../directions/literature.md) | Experimental |
| Decomposition | Sketch two or three routes, keep the one whose weakest open step is cheapest to refute, write it as a ladder of ledger claims, and gate every rung against offloading | [decomposition](../directions/decomposition.md) | Experimental; least settled are the ladder as the default structure and the comparison of sketches |
| Guessing | Compute cases independently of any guess, bound their growth, fit on the first terms, and test on held-out terms where a rival fit disagrees | [guessing](../directions/guessing.md) | Experimental |
| Construction search | Write and harden an exact scorer first, search generator programs within a budget fixed in advance, and re-check the winner outside the loop | [construction-search](../directions/construction-search.md) | Experimental throughout |
| Reframe | Solve an easier variant that keeps the difficulty, or bring in an auxiliary object, then carry the technique back as a claim of its own | [reframe](../directions/reframe.md) | Experimental throughout |
| Frontier | List the ready claims, refute doubtful load-bearing ones first, prove in order of value per cost, and record every stopped line | [frontier](../directions/frontier.md) | Experimental; least settled is the value-per-cost ordering |

## Shared tactics run as steps

Each shared tactic has one shelf at plugin level, which owns its trigger and procedure. This table says only where investigation runs it.

| Tactic | Where investigation runs it | Shelf |
| --- | --- | --- |
| Claim ledger | Every claim, from the first statement on | [claims](../../../directions/claims.md) |
| Statement fidelity | Fixing the statement before anything else, and checking a guessed statement's definitions | [fidelity](../../../directions/fidelity.md) |
| Refutation | Before any proof effort on the target, every rung, and every guess | [refutation](../../../directions/refutation.md) |
| Limits | Special cases of every guessed formula and every transferred result | [limits](../../../directions/limits.md) |
| Escalation | Stuck signatures, attempt logs, and the stop rule of each line | [escalation](../../../directions/escalation.md) |
| Reproducibility | Every computation behind a guess or a search | [reproducibility](../../../directions/reproducibility.md) |
| Controls | Every checker, scorer or search trusted to say "pass" or "none found" | [controls](../../../directions/controls.md) |
