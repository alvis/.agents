# Maths

> **Experimental.** The skills and their tactics may change or be removed without notice; check every result against its ledger evidence rather than trusting the workflow.

Research-grade mathematical work: proposing conjectures, deriving and proving results, making numbers trustworthy, fitting models to data, and checking all of it independently. Depends on `essential`. Every result lands in a claim ledger, a YAML file in your own work that records each claim, the verdict on it, and the evidence behind that verdict, so a reader can see exactly what was proved, what was only computed, and what is still open.

## Usage

Describe the mathematical task, or call a skill by name, for example `/maths:derivation find the stationary law of dX = -kX dt + s dW`. When a request looks like mathematical research, the plugin's context hook tells the agent to read [the workflow](directions/WORKFLOW.md) and invoke the skill that owns the action, following it as [using a skill](directions/WORKFLOW.md#using-a-skill) directs. Grok Build never shows the model that SessionStart output, so Essential attaches the plugin's context to the tool call after the session's one refused first call.

[The ledger format](templates/claims.md#command-line) owns the ledger's default location, its fields and rules, and the validator command. The validator checks structure and consistency, never the mathematics itself.

## Picking a skill

Pick by what you want done, not by the topic.

| You want to | Skill |
| --- | --- |
| Plan an open problem, find out what is already known, guess a pattern from small cases, search for a construction, reframe a stuck problem, or decide what to try next | `maths:investigation` |
| Prove a lemma, or derive a formula, expansion, density, transform, or stochastic-calculus representation | `maths:derivation` |
| Trust a number: bound its error, measure a convergence order, or run a simulation you can rerun | `maths:computation` |
| Estimate parameters from data with honest uncertainty, or ask whether a model is identifiable | `maths:inference` |
| Have finished work checked by someone other than its author | `maths:verification` |

Writing ordinary statistics or numerics code, such as a function that computes a mean, belongs to the coding workflow.

## Using skills together

**From a pattern to a theorem.** `maths:investigation` counts the regions formed by chords between points on a circle for small cases, fits a formula on the first few counts, and checks it against counts it did not fit, recording a conjecture labelled `undetermined`. `maths:derivation` proves the formula and records an `analytic` `derived` record. `maths:verification` audits the write-up blind and adds an `audited` record, which lets the claim be labelled `true`.

**Calibrating a diffusion.** `maths:inference` asks `maths:derivation` for the transition density of an Ornstein–Uhlenbeck process and its domain of validity, then asks `maths:computation` for a simulator whose convergence order is checked at the sampling interval of the data. Inference fits the model on simulated data with known parameters first, reports the estimator's bias with its simulation error, and only then fits the real data. `maths:verification` then judges the frozen estimate once against a held-out segment that was hashed before the fitting began, using a criterion stated before the run; the verdict supports or contradicts the finding but never by itself makes the claim `true`.

**Checking a claimed theorem.** You paste a proof that every Itô integral is Gaussian. `maths:verification` audits it from the statement and write-up alone and reports the first invalid step, with the integrand equal to the Brownian path itself as a counterexample. `maths:derivation` records the original claim as `false` and states the corrected version, for deterministic integrands, as a new claim that names the old one in `repairs`.

## Adding a tactic

A tactic is one named procedure a skill follows, such as a refutation sweep or an error budget. Write it from [the tactic template](templates/tactic.md), which owns where a tactic lives, its sections, the rules its text follows, and when it stops being experimental.

## Evaluating a tactic

Measure a tactic by whether it changes outcomes, not by whether it reads well.

1. **Fix the task set first.** Choose tasks before running anything, each with an answer or a failure that can be checked without judgement, and include tasks where the tactic should not apply, so harm shows up as well as help. Keep the tasks, answers, and transcripts outside the plugin, so shipped text can never leak them.
2. **Run control against treatment.** Run every task without the tactic and with it, changing nothing else: the same model, effort, budget, tools, and number of attempts. Repeat each pair enough times to separate a real difference from run-to-run noise.
3. **Grade blind.** The grader sees each answer without knowing which arm produced it and scores it against a rubric fixed before the runs.
4. **Report paired differences.** Compare the two arms task by task, report the difference with its uncertainty, and list the tasks where the tactic made things worse.

A tactic loses its experimental mark only when the treatment beats the control on the failure the tactic targets and does no measurable harm elsewhere.
