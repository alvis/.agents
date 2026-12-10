# Research plan

A research plan says what an investigation must establish, by which methods and hand-offs, what each result must carry, and when the work stops. It sits beside the ledger in the user's work, by default at `maths/plan.md`, and [a worked plan](../examples/plan.md) shows one filled in.

## Rules

- **Cite, never copy.** Name every claim by its pinned ref, such as `C-0011@2`, and never copy its statement, so the plan cannot disagree with the ledger. When a claim's revision rises, update every pin to it.
- **One task per hand-off.** Each task carries the payload that [the workflow's hand-off table](../../../directions/WORKFLOW.md#hand-offs) defines for its receiving skill.
- **Write before working.** Fill in the stop rule and any frontier estimates before the first hand-off, because a rule written after results arrive bends to fit them.
- **Keep it current.** Change a task's status as results return, and move a refuted claim's dependants into a repaired ladder or into the unresolved questions.

## Skeleton

```markdown
# Plan: [the question in a few words]

Ledger: [path to the ledger]

## Objectives

- [pinned ref of a target claim] must reach [the label it needs], because [what the user will do with it].

## Assumptions

- [pinned ref of each assumption claim, and why the user accepts it]

## Candidate methods

| Claim | Method | Receiving skill |
| --- | --- | --- |
| [pinned ref] | [the key idea, in a phrase] | [maths:<skill>] |

## Dependencies

[The order the ledger's depends_on implies, as a chain of pinned refs; the ledger holds the graph itself.]

## Tasks

| Task | Claim | To | Payload | Status |
| --- | --- | --- | --- | --- |
| [number] | [pinned ref] | [maths:<skill>] | [the payload the workflow's hand-off table defines] | [waiting on, sent, returned, or stopped] |

## Expected artifacts

| Artifact | Path in the user's work |
| --- | --- |
| [proof, script, report, or data] | [path] |

## Verification requirements

| Claim | Records it needs before its label can be upgraded |
| --- | --- |
| [pinned ref] | [dimension and state, such as analytic audited with blind true] |

## Frontier estimates

[The estimates the frontier tactic asks for, written before any test; omit when only one claim is ready at a time.]

## Unresolved questions

- [a question for the user, or a choice the plan defers, with what would settle it]

## Stop rule

[When the investigation stops: the objective's label, the stop rule for each line, and the budget.]
```
