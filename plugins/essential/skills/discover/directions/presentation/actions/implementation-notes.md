# Implementation notes direction

<purpose>
Use this direction when a change is built and someone else has to understand it before they can merge it. The page is the account the author owes the merger: what was built against what was planned, every departure with the reasoning behind it, the code where the decisions actually live, and what folds back into the plan.

It is not the [build journal](build-journal.md), which it closely resembles. The journal is written while the build is still moving and asks the *author's reviewer* to triage each divergence — accept as shipped, or reopen — and closes on a verdict about the work. Implementation notes are written when the work is done and explain it to the *merger*, who needs to understand each departure rather than rule on it. When both are wanted, journal the build during it and write the notes at the end.
</purpose>

## Entry conditions

<entry>
Reached from the [implementation](../../implementation.md) mode. It needs a plan the work was measured against and a revision range the work covers. An account written from the diff alone silently reports every decision as intended, which is the failure this direction exists to prevent.
</entry>

## Suggested composition

<composition>
1. Open with what shipped and what it cost: a short summary and counters for entries, deviations, and the judgements still owed.
2. Walk the build in order, classifying each moment as plan-confirmed, discovery, deviation, or todo. The confirmations and discoveries are what give the deviations their scale; a log of deviations alone reads as a build that went wrong.
3. Expand each deviation into what the plan said against what the code revealed, then the choice made and why it was the conservative one, and what would trigger revisiting it. A deviation with no account of its reasoning is an unreviewed decision wearing a label.
4. Show the code that carries the decisions as a before/after pair, with the passages a reader would otherwise skim past selected and annotated.
5. Say what folds back into the plan: which deviations become its new text, which stay as recorded exceptions, and what the next owner inherits. This is where a free note belongs — the author's read of what is still unsettled.
</composition>

## Interaction instructions

<interaction>
- Make every section annotatable, including the timeline, each deviation, the code pair, and the fold-back.
- Keep the log, the deviations, and the code pair readable without JavaScript.
</interaction>
