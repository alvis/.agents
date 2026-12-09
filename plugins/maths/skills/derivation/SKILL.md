---
name: derivation
description: "Derives mathematical results rigorously: tracks domains, bounds asymptotic expansions, licenses interchanges of limits, keeps Itô, generator and jump bookkeeping, uses affine and moment structure, reduces conditionally Gaussian models, and settles well-posedness, measure change and exit problems. Use to prove a lemma or derive a closed form, expansion, density, transform or stochastic-calculus representation."
requirements:
  model: expert
  effort: deliberate
---

# Derivation

<purpose>
Carry one lemma or representation from its hypotheses to a stated result with no silent step: every domain restriction, approximation, interchange of limits, stochastic-calculus term, structural shortcut, boundary and change of measure is named, licensed and checked. Like the rest of the plugin this skill is experimental, so a result is worth exactly what its ledger evidence shows.
</purpose>

## Boundaries

<boundaries>
- **Owns:** proving a lemma; deriving a closed form, expansion, density, moment, transform, generator or stochastic-calculus representation; establishing that a solution, stationary law, martingale property or exit law exists before it is used; stating the correction of a statement that a counterexample refuted.
- **Hands to siblings** through the payloads in [the workflow's hand-off table](../../directions/WORKFLOW.md), never by reading their files:
  - `maths:investigation` plans the problem, locates known results and guesses statements. Derivation receives one lemma from it and returns the stuck signature when a line of work stops.
  - `maths:computation` makes a number trustworthy: a refinement study across a validity boundary, a transform evaluated on a continuous branch, a simulation, a conditional Monte Carlo estimator. Derivation sends the representation; computation owns the error budget.
  - `maths:inference` receives densities, conditional moments and transforms with the domains where they are finite, and sends models that need one.
  - `maths:verification` audits a finished derivation blind, re-derives it by a different method or proves it formally.
- **Not covered:** averaging, homogenisation and other multiscale reductions beyond naming the small parameter; large deviations; rough, Volterra and other non-Markov models; state augmentation beyond an Ornstein–Uhlenbeck process paired with its time integral. Say the method is out of scope and stop rather than improvising one. Ordinary statistics or numerics code belongs to the coding workflow.
</boundaries>

## Inputs

<inputs>
- **Required:** the statement to prove or the object to derive, with the hypotheses it may use. It comes from the user, as a lemma from `maths:investigation` (exact statement, usable hypotheses, target label), as a model from `maths:inference` (with its parameter range), or as a numerical anomaly from `maths:computation` (with the configuration that produced it).
- **Optional:** the ledger path, by default `claims.yaml` in the `maths` folder of the user's work; the result type wanted; the smallest discrepancy that would change the conclusion, which any numerical check must resolve.
</inputs>

## Workflow

<workflow>
1. **Fix the statement.** Run [statement fidelity](../../directions/fidelity.md) on it, then record its definitions and assumptions as claims through [the claim ledger tactic](../../directions/claims.md) before deriving anything.
2. **Try to refute it.** For a universal statement, run [refutation](../../directions/refutation.md) on degenerate and extreme cases before proving it. A counterexample ends the proof attempt; see When to stop.
3. **Pick the tactics** as the next section describes, and plan the derivation as a list of steps, each tagged with any shelf you opened for it.
4. **Derive.** Write every step as its line, the domain where it holds and the licence for any interchange or change of measure. Follow each opened shelf's procedure at its step, not afterwards.
5. **Self-check** through the shared checks the shelves name: [limits and special cases](../../directions/limits.md), [identity checking](../../directions/identities.md) and [generator and transform consistency](../../directions/consistency.md). Give every checker you rely on a planted defect it must catch, per [controls for checkers](../../directions/controls.md).
6. **Record** the result, its type, its domain and its checks in the ledger as Claim ledger describes, then run the validator.
7. **Hand off** what needs a trusted number, data or independent checking, naming the claim with a ref pinned to its revision.
8. **Stop** by the rule in When to stop. When an attempt stalls, follow [escalation](../../directions/escalation.md) instead of retrying the same approach.
</workflow>

## Picking a tactic

<direction>
Select by what the next step of the derivation does, never by the topic. Every step states the domain where it holds and the licence for any interchange of limits. When you are not confident how to carry out or justify a step, use [the catalog](references/tactics.md) to find candidate shelves, read each candidate's When to use section, which alone states its trigger, and follow the shelf whose trigger the step meets, as [using a skill](../../directions/WORKFLOW.md#using-a-skill) directs. When nothing justifies a step that still changes the meaning of the statement, record the step's justification as an open premise rather than inventing a procedure.

Order the shelves by what each result rests on:

- Well-posedness comes before any use of a solution, its stationary law or its boundary behaviour; an exit problem needs its attainability check first.
- A moment's existence comes before any use of the moment, and a transform's explosion time before any evaluation of the transform.
- A change of measure comes after the martingale property of its density process is proved.
- Domain and interchange checks run at every step that needs them, from the first line to the last.

The method that produces the final representation sets the `method_family` of the claim's `analytic` record, from the format's list: a Riccati transform is `transform`, a boundary-value problem `generator-equation`, a change of measure `measure-change`, an explicit solution or a conditioning argument `pathwise`. The other methods used are steps inside it.
</direction>

## Rules

<rules>
- **Name the filtration.** State which Brownian motions, jump measures and initial data generate it, and check that every integrand is adapted to it. Conditioning on future information breaks Itô calculus; the conditional Gaussian shelf shows when conditioning on a driver's whole path is legitimate.
- **Separate exact from approximate.** An expansion or a numerical approximation is kind `approximation`, with its error order in `statement` and its validity region in `domain`, never an `identity` or a `theorem`.
- **Say where a representation is unstable.** Equal formulas can differ in floating point. The hand-off payload names the parameter regime where a representation cancels catastrophically, crosses a branch cut or nears an explosion point, and `maths:computation` chooses how to evaluate it there.
- **A missing closed form is not the end.** Work down the result types below before stopping.
</rules>

## Result types

<output>
State which type of result the derivation reached:

1. a closed form;
2. an exact conditional-expectation representation;
3. a reduced-dimensional integral;
4. an ODE or PDE system, such as a Riccati system or a boundary-value problem;
5. a recursion;
6. a convergent series;
7. a spectral representation;
8. a controlled asymptotic expansion, with its error order and validity region;
9. a numerical approximation, whose accuracy `maths:computation` establishes.

The first seven are exact on their stated domain and take the kind their statement has, usually `theorem` or `identity`. The last two are kind `approximation`.
</output>

## Claim ledger

<ledger>
[The ledger format](../../templates/claims.md) owns every field, label and rule, and [the claim ledger tactic](../../directions/claims.md) owns how claims are added, labelled and strengthened. Derivation writes these entries:

| Work | Ledger entry |
| --- | --- |
| Objects and hypotheses | `definition` and `assumption` claims; the result lists assumptions in `assumes` and pinned prerequisites in `depends_on` |
| The result | a `theorem`, `identity` or `approximation` claim whose `domain` is the last line of the domain ledger |
| The derivation | an `analytic` record, `sketched` while a step is open and `derived` once every step is written and licensed, with `of: statement`, the `method_family` chosen as Picking a tactic describes, and the write-up as evidence |
| Exact checks | a `symbolic` record naming the tool and the assumptions declared to it |
| Limits and special cases | a `special_cases` record listing every case checked |
| A refutation | a `counterexample_search` record on the target with its space, and a `counterexample` claim whose `refutes` names the target; once the target is `false`, the corrected statement as a new claim whose `repairs` names it |

`derived` is the strongest analytic state an author may write. Every route to `true` in [the format's rule R19](../../templates/claims.md#rules) needs a record or field that [the workflow's ledger table](../../directions/WORKFLOW.md#claim-ledger) reserves for `maths:verification`, so derivation never writes those and never labels its own result `true` before verification's record returns. Leave the result `undetermined`, write in `open` which check would settle it, and send `maths:verification` the payload that [the hand-off table](../../directions/WORKFLOW.md#hand-offs) names, prepared for that check:

- **For a blind audit,** cite the write-up as an evidence entry with the `sha256` of the bytes you send. When the proof applies a cited theorem, include the `literature` record that locates it.
- **For an alignment review** of an exhausted `counterexample_search` or a certified `numerical` record you wrote, give the record the evidence key of its control run, as [controls for checkers](../../directions/controls.md) describes, and send the program so verification can check it computes what `statement` says.

A counterexample takes the same hand-off before its target can be labelled `false` and repaired. [A worked ledger](examples/exit-ledger.md) shows a finished derivation's entries.
</ledger>

## When to stop

<stop>
Stop when one of these holds, and report which:

- **Derived.** The target claim has a current `analytic` `derived` record, every shelf you opened has the records its Verify section names, the result type is stated, every hand-off is sent with a pinned ref, and the validator exits 0, or 2 when the only findings are staleness you reviewed.
- **Refuted.** A counterexample refutes the target. Record it as Claim ledger describes, propose the corrected statement as a new claim, and stop proving the original.
- **Stuck.** The stop rule set under [escalation](../../directions/escalation.md) fires, or a stuck signature survives a change of representation and escalation sends it on for reframing. Record any weaker result as its own claim, leave the target `undetermined` with the obstruction in `open`, and return the signature to whoever sent the lemma.
- **Out of scope.** The derivation needs a method that Boundaries lists as not covered.
</stop>

## Verification

<verification>
- `bun "<plugin-root>/scripts/claims-check.ts" <ledger>` exits 0, or 2 with only reviewed staleness, where `<plugin-root>` is two levels above this skill's directory.
- Every step of the write-up shows the domain where it holds, and every interchange or change of measure names the theorem that licenses it.
- Every shelf you opened has the ledger records its Verify section names.
- No record or field this skill wrote is one that [the workflow's ledger table](../../directions/WORKFLOW.md#claim-ledger) reserves for `maths:verification`.
</verification>

## Completion

<completion>
Report the target claim with its pinned ref, the result type, its label and the reason for it, the shelves you opened, each hand-off with its payload, and what remains in `open`. A refuted, stuck or out-of-scope derivation reports the same fields with its stop reason.
</completion>
