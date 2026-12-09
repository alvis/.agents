---
name: computation
description: "Use when a number must be trustworthy: sizing its error budget, measuring a convergence order, diagnosing conditioning, certifying roots or bounds, choosing ODE, PDE or quadrature methods, inverting transforms, simulating SDEs, reducing Monte Carlo variance, or computing sensitivities, with each result and its computation record written to the claim ledger."
requirements:
  model: capable
  effort: deliberate
---

# Computation

<purpose>
Turn mathematical structure into numbers someone can rely on: every reported number carries an error budget sized to the decision it feeds, a measured account of each error term, and a computation record another person can rerun. This skill is experimental, like every tactic it runs; check each result against its ledger evidence rather than trusting the procedure.
</purpose>

## Inputs

<inputs>
- **The request.** Either the user's question or a hand-off payload from `maths:investigation`, `maths:derivation` or `maths:inference`, as the [workflow's hand-offs](../../directions/WORKFLOW.md#hand-offs) define it.
- **The deciding discrepancy.** The smallest difference that would change the conclusion. The [error budget](directions/error-budget.md) sets the budget from it and says where to find it when the request gives none.
- **The ledger.** The user's claim ledger, at the default path [the ledger format](../../templates/claims.md) names unless the user gives another.
</inputs>

## Ownership

<ownership>
This skill owns making a number trustworthy: error budgets, refinement and convergence orders, conditioning, certified numerics, ODE and PDE solver choice, quadrature, transforms and their inversion, SDE simulation, variance reduction and sensitivities. Its checks are author self-checks; an independent record comes only from `maths:verification`.

It hands work on through the payloads the [workflow's hand-offs](../../directions/WORKFLOW.md#hand-offs) define, never by linking into a sibling's files: to `maths:derivation` when a numerical anomaly needs an explanation, to `maths:inference` when a simulator is ready for fitting, and to `maths:verification` when a result needs an independent record.

Writing ordinary numerical software, such as a function that computes a variance, belongs to the coding workflow; this skill owns the mathematics of whether the number is right.
</ownership>

## Picking a tactic

<routing>
Start every request by sizing the error budget: the error terms to measure and how small each must be. Then choose a method that produces the number and the measurements that bound each term. The [catalog](references/tactics.md) links a shelf for each method, starting with the [error budget](directions/error-budget.md); open one, by its When to use section, only when you are not confident how to approach a term, as [using a skill](../../directions/WORKFLOW.md#using-a-skill) directs. A request usually needs one method that produces the number and others that measure its error terms.
</routing>

## Workflow

<workflow>
1. Locate or add the claim the number serves, with its exact statement, and pin every reference to it, following the [shared claim-ledger tactic](../../directions/claims.md).
2. Set the budget and list its terms with the [error budget](directions/error-budget.md).
3. Compute with the method chosen under Picking a tactic.
4. Measure every budget term at the production configuration, through refinement, conditioning or the sample variance.
5. Check the result against closed-form anchors with the [shared limits tactic](../../directions/limits.md), run transform and density property checks with the [shared consistency tactic](../../directions/consistency.md), and test exact residuals with the [shared identity tactic](../../directions/identities.md).
6. Show that each check can fail, under the [shared controls tactic](../../directions/controls.md).
7. Make the evidence rerunnable under the [shared reproducibility tactic](../../directions/reproducibility.md). A simulator that inference will rely on also passes the [shared synthetic-truth tactic](../../directions/synthetic-truth.md).
8. Write the records described under the claim ledger below, run the validator, and report or hand off.

When an attempt stalls or a budget will not close, follow the [shared escalation tactic](../../directions/escalation.md) instead of retrying unchanged.
</workflow>

## Rules

<rules>
<IMPORTANT>
- Treat a value outside its valid range as [conditioning](directions/conditioning.md) directs, before reporting any number.
- Size and measure every number's error with the [error budget](directions/error-budget.md) before reporting it or relying on it.
- Label a claim only through a route [the ledger rules](../../templates/claims.md#rules) allow; check the route before writing `true`.
- Never write `alignment_reviewed: true`. Only `maths:verification` reviews whether a program computes what a claim states, because the program's author cannot check that independently.
</IMPORTANT>

- **Select engines by mathematical need, and check them.** Confirm the working precision, the arithmetic and the algorithm a library actually uses before trusting it. An array library that defaults to single precision ruins a convergence study: in single precision the trapezoid rule for the integral of eˣ over [0, 1] leaves its second-order decrease at about 2¹² intervals and stalls near 10⁻⁷, the exact level depending on how the library sums, while double precision keeps decreasing to 1.3 × 10⁻¹³ at 2²⁰ intervals. Likewise, a guarantee needs an interval or exact-arithmetic engine, and a stiff problem needs an implicit solver.
- **Report every number with its budget.** Give the value, the uncertainty and how it was computed, and the terms of the budget with the settings each was measured at.
</rules>

## Claim ledger

<ledger>
[The ledger format](../../templates/claims.md) owns every field and rule; [worked ledgers](../../examples/claims.md) show valid and broken ones. This skill writes:

- **Claims** of kind `numerical_result` for a computed value or bound, and `algorithm` for a scheme with a claimed order, cost or correctness. A number that checks another skill's claim is recorded on that claim instead.
- **`numerical` records** for deterministic computations.
- **`statistical` records** for every Monte Carlo result.

Each shelf's "Verify" section names the method family and the fields its records carry. When the records meet no route to `true`, the claim stays `undetermined`, with an `open` line naming what would decide it, such as a certified computation or a proof. The [branch-continuity example](examples/branch-continuity.md) shows a complete entry with both record types.
</ledger>

## Stop

<stop>
Stop and report when one of these holds:

- **Done.** The budget is met, every term was measured at the production configuration, each check has a control that could have failed, and the ledger validates.
- **Budget out of reach.** The error cannot be brought inside the error budget within the stated compute budget. Record what was achieved, leave the claim `undetermined` with an `open` line naming what would close the gap, and report the gap.
- **Unexplained anomaly.** The result moves with precision, the order is refused at every window, or a property check fails, and the escalation tactic's stop rule is reached. Hand the anomaly to `maths:derivation`.
- **No discrepancy.** The error budget cannot be set; ask the sender for the discrepancy before computing further.
</stop>

## Report

<output>
For each number, report the value with its uncertainty, the budget table (term, measured size, knob setting), the claim refs it supports at their revisions, the ledger validator's result, and any hand-off sent with its payload.
</output>
