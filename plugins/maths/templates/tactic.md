# Tactic shelf

A tactic is one named procedure a skill follows, such as a refutation sweep or an error budget. Each tactic lives in one shelf file under a `directions/` directory and follows the layout below. Copy the skeleton, replace every bracketed line, and keep the section order.

## Rules

- **One home.** A tactic that one skill runs lives in that skill's `directions/`; a tactic that two or more skills run lives in the plugin-level `directions/`. Other tactics name it and never restate its procedure.
- **Role tags.** Every section body sits in one balanced role tag that closes before the next heading, because files under `directions/` are checked for it and an agent locates each concern by its tag.
- **Concrete example.** The example is numeric and checkable, ideally a case where skipping the tactic gives a wrong answer that the tactic catches.
- **Reasoned thresholds.** Every numeric threshold carries its reason in the same or the next sentence, because no citation backs it.
- **Hand-offs, not links.** Send work to another skill through a payload from the plugin workflow's hand-off table instead of linking into that skill's files.
- **Experimental mark.** A new tactic says it is experimental in its first sentence until a controlled evaluation shows it prevents the failure it targets; the plugin README describes that evaluation.
- **Original text.** Name no external source, author or title; eponymous theorem and method names, such as Itô's formula or Richardson extrapolation, are fine.

## Skeleton

```markdown
# <Tactic name>

<purpose>
[One sentence: the failure this tactic prevents.]
</purpose>

## When to use

<trigger>
[The observable situation that calls for it, sharp enough that a reader can tell when it does not apply.]
</trigger>

## Procedure

<procedure>
1. [Each step is an action with a checkable result.]
2. [Name the shared tactic a step runs instead of restating it.]
</procedure>

## Failure modes

<failure-modes>
- [A way the procedure goes wrong even when followed, and how to notice it.]
</failure-modes>

## Worked example

<example>
[A concrete numeric example or counterexample, worked step by step, showing the wrong answer that skipping the tactic gives and the step that catches it.]
</example>

## Verify

<verify>
[How a reader confirms the tactic was applied: the claim-ledger records it writes, with their dimension and state, and any evidence file they cite.]
</verify>
```
