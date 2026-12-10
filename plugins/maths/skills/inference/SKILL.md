---
name: inference
description: "Estimates model parameters from data with honest uncertainty: checks identifiability and information, ladders estimators against baselines, fits diffusions, latent-state and Bayesian models, accounts for dependence, selection and regime changes, and records every estimate in the claim ledger. Use when fitting, calibrating or testing a model on data, or asking what data can pin down."
requirements:
  model: expert
  effort: deliberate
---

# Inference

<purpose>
Turn data into parameters with uncertainty that a reader can trust: decide what the data can identify, choose and check an estimator at the real design, fit it, and record every estimate with its evidence in the claim ledger. Sibling skills own the mathematics an estimator needs, the numerics it runs on, and the audit of what it finds. This skill is experimental, like every tactic it runs, so trust a result only as far as its ledger evidence goes.
</purpose>

## Boundaries

<boundaries>
- Use for: identifiability and information analysis, sampling design, estimator choice and comparison, likelihoods for diffusions and latent-state models, filtering, Bayesian computation and its diagnostics, intervals under dependence, predictive evaluation, regime stability, and accounting for the specifications tried.
- Do not use for:
  - deriving a density, moment, transform or consistency proof an estimator needs: send it to `maths:derivation` with the inference → derivation payload;
  - building a simulator or computing simulated moments or likelihoods: send the request to `maths:computation` with the inference → computation payload;
  - choosing what to study, or reframing a question that two estimation routes have stalled on: `maths:investigation`;
  - auditing a result, checking it independently, or running the sealed confirmation of a finding: `maths:verification`, with the any skill → verification payload;
  - analysis code that states no mathematical claim, which is ordinary software work.

[The workflow](../../directions/WORKFLOW.md#hand-offs) owns every payload's contents.
</boundaries>

## Inputs

<inputs>
- **Required**: the model or the question, the data or the design that will produce it, and the decision the estimate informs.
- **Optional**: a payload from a sibling skill, such as an empirical question with every specification tried so far, a density with the domain where it is valid, or a simulator with its scheme, order and seed policy; a ledger already in progress.
- **Prerequisites**: a numerical environment with seeded random number generation, such as Python with NumPy and SciPy, and Bun to run the ledger validator.
</inputs>

## Workflow

<workflow>
[The tactic index](references/tactics.md) lists every inference shelf and the shared tactics it uses. Run the steps in order; each is mandatory. The shelf a step links explains how to carry it out: open it when you are not confident how to approach the step, as [using a skill](../../directions/WORKFLOW.md#using-a-skill) directs. Record a step that does not apply as skipped, with the reason, rather than dropping it silently.

1. **Open the ledger and the stop rule.** Record the model as a `definition`, its parameter domain as an `assumption`, and the estimand, following the [claim ledger](../../directions/claims.md). Write the stop rule of [escalation](../../directions/escalation.md) step 1. Split off and hash the held-out segment now, before the first trial, as [search accounting](directions/selection.md) step 1 requires; when the data are too few to spare one with the power that step asks for, record that instead, because no finding can then be confirmed on sealed data.
2. **Audit the observations** with [observation audit](directions/observations.md).
3. **Settle identifiability, then information,** with [identifiability](directions/identifiability.md) and then [information](directions/information.md), before spending effort on an estimator.
4. **Choose the estimator** that fits the model; when unsure which, the estimation shelves are the reference: [diffusion likelihoods](directions/diffusion-likelihood.md), [filtering](directions/filtering.md) and [particle methods](directions/particle.md), [moment, transform and simulation estimators](directions/moment-estimators.md), and [Bayesian computation](directions/bayesian.md). Request any missing density or moment from `maths:derivation`.
5. **Climb the [baseline ladder](directions/baselines.md)** with the chosen estimator as the top rung, and run [synthetic truth](../../directions/synthetic-truth.md) at the real design for the estimator and the interval method together, with [controls](../../directions/controls.md) on every diagnostic and test that will be trusted. An estimator that fails recovery does not touch the real data.
6. **Fit the real data** under [reproducible computation](../../directions/reproducibility.md), with [fit failure triage](directions/failure-triage.md).
7. **Attach uncertainty** with [uncertainty under dependence](directions/uncertainty.md), reporting the interval method's coverage measured in step 5 beside the interval.
8. **Check the use of the result** with [predictive evaluation](directions/predictive.md) and [regimes](directions/regimes.md).
9. **Account for the search** with [search accounting](directions/selection.md): count every trial into `config.trials`, judge the best of many against the null distribution of the best, and freeze the pipeline of every reported finding and send it to `maths:verification` for the sealed confirmation on the held-out segment.
10. **Write and validate the ledger** as described under Ledger, then report.
</workflow>

## Ledger

<ledger>
[The ledger format](../../templates/claims.md) owns every field, kind and rule; [the inference ledger example](examples/ledger.md) shows a complete one. This skill writes:

- `definition` and `assumption` claims for the model, the parameter domain, the observation model, an adopted reparameterisation, and an estimated break date;
- identifiability results: a `conjecture` or `theorem` with an `analytic` record, and non-identification as a `counterexample` whose `numerical` record is `certified: true` when exact arithmetic produced it, with a `control` run;
- `estimator` claims for a method's bias and coverage at the real design, each with a `statistical` record, `method_family: monte-carlo`, its seeds and its `uncertainty` map;
- `empirical_finding` claims for each reported estimate, with a `statistical` record, `method_family: empirical`, the interval in `uncertainty.sampling`, and `config.trials` counting every specification tried; each lists in `depends_on` the `estimator` claim for its interval method.

Check the ledger with the validator that [the ledger format](../../templates/claims.md#command-line) names, and fix every error before reporting.

<IMPORTANT>
- Never label an inference claim `true` on simulation or fit evidence; it stays `undetermined` with `open` naming what would settle it.
- Never write a `sealed: true`, audited `analytic`, `independent` or `formal` record, or `alignment_reviewed: true`; those belong to `maths:verification`.
- Never open the held-out segment during the search, and never start an optimiser at the true parameter in a synthetic check.
</IMPORTANT>
</ledger>

## Stop conditions

<stop>
- **Done** when every reported estimate is an `empirical_finding` with its interval, the measured coverage of that interval method, and its trial count; the validator exits 0; and every reported finding has gone to `maths:verification` with its frozen pipeline, or the report says why no held-out segment could be spared.
- **Stop and report non-identification** when step 3 finds a parameter the design cannot determine and no reparameterisation, design change or outside assumption is available; report the combinations that are identified instead.
- **Stop before the real data** when the estimator or its interval fails recovery at the real design and the escalation stop rule has fired; record the stuck signature in `open`.
- **Stop the search** when the trial budget fixed in step 1 is spent; the best result so far is reported with its trial count, not refined further on the same data.
</stop>

## Completion

<completion>
Report the estimates with their intervals and measured coverage, the identifiability verdict, the steps run and those skipped with reasons, the trial count, the ledger claim ids with the validator's result, every hand-off sent, and the open questions. A blocked result names the stuck signature and the stop condition that fired.
</completion>
