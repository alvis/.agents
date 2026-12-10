# Maths workflow

<purpose>
Read this before proving or refuting a statement, deriving a representation, trusting a computed number, estimating parameters from data, or checking a claimed result. It names the skill that owns each action, what passes between skills, and what each skill writes to the claim ledger.
</purpose>

## Actions

<actions>
Select by the requested action, not by the subject: a question about a stochastic process may belong to any of them.

| Action | Owner |
| --- | --- |
| Plan a problem as a ladder of lemmas; locate known results and their exact hypotheses; guess a formula or constant from computed cases; search for an explicit construction; choose the next open claim or decide to stop | `maths:investigation` |
| Carry out one lemma or representation correctly: domains, scalings, interchanges of limits, stochastic calculus, structure, well-posedness, changes of measure, exit problems | `maths:derivation` |
| Make a number trustworthy: error budget, refinement and convergence order, conditioning, certified numerics, solvers, quadrature, transforms, SDE and other simulation outside Bayesian computation, variance reduction, sensitivities | `maths:computation` |
| Turn data into parameters and uncertainty: identifiability, information, estimators, filters, Bayesian computation including its MCMC diagnostics, dependence, predictive evaluation, regime stability, accounting for the number of specifications tried | `maths:inference` |
| Check finished work independently of its author: blind re-derivation by a different method, proof-gap audit, formal proof, sealed confirmation of an empirical claim | `maths:verification` |

An author never verifies their own work: a check the author runs is a self-check inside the owning skill, and only `maths:verification` supplies independence. Statistics or numerics as ordinary software, such as a function that computes a variance, belongs to the coding workflow; this workflow owns the mathematics.
</actions>

## Using a skill

<use>
Invoke the skill that owns the action before starting it. Its general procedure is mandatory on every request: the workflow steps in order, the rules, the stop conditions, and the verification or completion checks, each of which you confirm before reporting. Tactic shelves, in a skill's `directions/` and the shared tactics below, and worked examples, in `examples/`, are reference knowledge: open one only when you are not confident how to approach a step, finding it by its When to use section. A workflow step that links a shelf is still mandatory as a step; the shelf only explains how to carry it out. A shelf you open binds you to its procedure and to the ledger records its Verify section names.
</use>

## Hand-offs

<handoffs>
Investigation proposes, derivation proves, computation checks numerically, inference fits to data, and verification audits. A hand-off sends a payload; the receiving skill then runs its own procedure on it. Every payload names the ledger claim it concerns, pinned to a revision such as `C-0007@2`, so the receiver can tell when the claim has changed underneath it.

| From → to | Payload |
| --- | --- |
| investigation → derivation | One lemma: its exact statement, the hypotheses it may use, and the label it must reach |
| investigation → computation | An experiment: the question it settles, the discrepancy that would change the plan, and the budget |
| investigation → inference | An empirical question: the data, the decision it informs, and every specification tried so far |
| derivation → computation | A representation with its domain, parameter regime, failure regime, branch or blow-up points, and the discrepancy the check must resolve |
| computation → derivation | A numerical anomaly, reported unclipped, with the configuration that produced it |
| derivation → inference | Densities, conditional moments, or transforms, each with the domain where it is finite and valid |
| derivation → investigation | The claim at its new revision with its label and records, or the stuck signature with the attempts made |
| inference → derivation | A model that needs a density, moment, or transform, with its parameter range |
| computation → inference | A simulator with its scheme, convergence order, seed policy, and cost per path, checked at the sampling interval inference will use |
| inference → computation | A request for simulated moments or likelihoods, with the largest simulation noise allowed relative to the sampling error |
| any skill → verification | The write-up without its reasoning trace, plus the ledger; for an empirical claim, also the frozen pipeline with pinned versions and seeds, the trial log with the count and list of specifications tried, the hashed held-out segment's path, the smallest effect that would matter, and the criterion fixed before the run for supported, contradicted, and inconclusive |
| verification → sender | The first invalid step, a counterexample, a disagreement, or a verification record |

A request for a numerical check states the smallest discrepancy that would change the conclusion, and computation sets its error budget from it as [the error budget](../skills/computation/directions/error-budget.md#procedure) describes. Verification returns findings, never repaired work; the sending skill makes the repair as a new claim.
</handoffs>

## Claim ledger

<ledger>
Every skill records its results in the claim ledger, a YAML file in the user's work. [The ledger format](../templates/claims.md) owns its location, fields, labels, verification dimensions, rules, and validator command; start a ledger from [the skeleton](../templates/claims.yaml), see [worked ledgers](../examples/claims.md), and work with it through [the claim-ledger tactic](claims.md). Run the validator after every change to the ledger and before reporting a result.

| Skill | Usually writes |
| --- | --- |
| `maths:investigation` | Definitions, assumptions, and conjectures; `literature` records with locators; `counterexample_search` records with their search space; negative results for every stopped line of work |
| `maths:derivation` | Theorems, identities, and approximations; `analytic` records up to `derived`, plus `symbolic` and `special_cases` records |
| `maths:computation` | Numerical results and algorithms; `numerical` records with the full computation record, and `statistical` records for simulation |
| `maths:inference` | Estimators and empirical findings; development `statistical` records with their uncertainty and the number of specifications tried |
| `maths:verification` | `analytic` `audited`, `independent`, and `formal` records, `alignment_reviewed: true` on a `formal` record, an `exhausted` `counterexample_search`, or a `numerical` record with `certified: true`, and `sealed: true` on a `statistical` record |

Only `maths:verification` writes the records in its row, because each of them asserts independence from the author; any skill may write any other dimension its own work produces. [Kinds and labels](../templates/claims.md#kinds-and-labels) and [the rules](../templates/claims.md#rules) in the ledger format govern every label.
</ledger>

## Shared tactics

<shared-tactics>
A tactic that two or more skills run as a step lives once, at plugin level; a skill names the shelf below and never restates it. This table is an index: each summary is a pointer, and the shelf's own trigger section owns when the tactic applies and when it does not.

| Tactic | Summary of its trigger |
| --- | --- |
| [Claim ledger](claims.md) | You state, revise, or rely on a claim that a later step will use |
| [Statement fidelity and hypothesis use](fidelity.md) | You start on a problem, an answer arrives surprisingly easily, or a proof is finished |
| [Refutation first](refutation.md) | A universal claim is about to be proved, a finished proof's hypotheses need testing, or a search will report "none found" |
| [Limits, special cases and anchors](limits.md) | A formula with parameters is about to be relied on or handed off |
| [Identity checking](identities.md) | An identity is claimed, or a residual should vanish identically |
| [Escalation and stuck handling](escalation.md) | An attempt fails or stalls |
| [Reproducible computation](reproducibility.md) | A numerical check's result will be recorded, displayed, or relied on |
| [Synthetic truth](synthetic-truth.md) | An estimator, sampler, decision rule, or test is about to be used on real data |
| [Generator and transform consistency](consistency.md) | A derived density, expectation, transform, or generator result is about to be used |
| [Controls for checkers](controls.md) | A checker, test, search, or calibration will be trusted to say "pass" or "none found" |
</shared-tactics>

## Standards

<standards>
Maths owns no standards. Follow the selected skill and the ledger format; do not import standards from an undeclared plugin.
</standards>
