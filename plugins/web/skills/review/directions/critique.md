# Critique action

<purpose>
Answer whether the interface is good work for its brief: an independent judgment under the six dimensions of [the evaluation rubric](../../../directions/evaluation.md), which owns every criterion, rating, stage, evidence chain, and the shared rework budget. This direction adds no criteria; it states how the review skill runs the rubric so that a design or build is judged once. The shared browser, evidence, independence, severity, and completion policy lives in [the skill](../SKILL.md#shared-policy).
</purpose>

## Inputs

<inputs>
- **Required**: the exact artifact (a concept, design, or rendered build at a named revision and address) and the neutral brief: audience, intended tasks, agreed constraints and direction, and the targets set before review.
- **Optional**: the approved design to check the build's fidelity against, and evidence another action of this run already captured.
- **Prerequisites**: the isolated Chrome DevTools browser for a rendered artifact.
</inputs>

## Workflow

<workflow>
1. Assign the critique to `aesthetic-evaluator`, with only the [reviewer context](../../../directions/evaluation.md#reviewer-context-and-independence) the rubric allows. When it runs with `walkthrough` in the same review, the same evaluator may do both, because the two judge one experience; the builder never does either.
2. Judge at the artifact's [stage](../../../directions/evaluation.md#stages), against the targets as set, never lowered after seeing the work. Reuse frames, measurements, and contrast results another action of this run captured instead of capturing them again; measure contrast only through `web:directions/contrast-protocol.md`.
3. Give each finding one owning dimension and route it to the canonical flow through `web:templates/review.md`; a symptom another action already reported merges into its finding under [the shared policy](../SKILL.md#shared-policy).
4. Summarize with `web:templates/evaluation.md`.
</workflow>

## Completion

<completion>
- **success**: every applicable dimension has an achieved level and target attainment, and every applicable readiness check has a status.
- **partial**: a dimension or readiness check is unverified; name the missing evidence.
- **blocked**: the artifact could not be rendered or the brief is missing.
</completion>
