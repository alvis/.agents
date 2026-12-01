# Governance Authoring Invariants: Compliant Patterns

## Key Principles

- Keep only content that changes what someone does.
- Integrate policy where readers expect it and remove superseded prose.
- Preserve the decisions, failure behavior, and verification needed to execute the contract.
- Use headings that fit the capability; boundaries, inputs, workflow, verification, and completion are useful defaults rather than mandatory names.
- Enclose every section in a balanced tag naming its role, keep the headings, and compose prompts to other agents as tag blocks.
- Delegate only when a bounded assignment and report save context.

## Core Rules Summary

### Content (AUT-CONT)

- **AUT-CONT-01**: Every shipped line must change behavior; omit filler and unbounded illustrative negations.
- **AUT-CONT-02**: Maintain one coherent document by replacing superseded prose rather than appending corrections.
- **AUT-CONT-03**: Concision must retain operational decisions, failure behavior, and verification.

### Boundaries (AUT-BOUN)

- **AUT-BOUN-01**: Enclose the lead and every `##` section body of a skill, direction, or agent body in a tag naming its role, and compose prompts to other agents as tag blocks.
- **AUT-BOUN-02**: Keep tags alone on unindented lines, balanced, within one section, beside their headings, and pass `scripts/check_section_tags.ts`.

### Delegation (AUT-DELG)

- **AUT-DELG-01**: Compare direct-execution context cost with assignment-plus-report cost and follow `standard:delegation` when dispatching subagents.

## Patterns

### Coherent Revision

Before adding content, identify the existing section that owns the behavior. Replace contradictory or obsolete prose there, then read the whole artifact for one executable flow.

### Section Tag Convention

A section reads like this, with the heading kept for anchors and the tag naming what the reader does with the content:

```markdown
## Inputs

<inputs>
- **Required**: the target path.

<IMPORTANT>
Never write outside the target.
</IMPORTANT>
</inputs>
```

Name tags from the shared vocabulary in [`AUT-BOUN-01`](rules/aut-boun-01.md) before coining one. Keep a tag to one to three words; a name that restates a long heading is a sign the section mixes concerns. A prompt to another agent drops the headings and keeps only the tag blocks.

### Delegation Decision

Delegate bulk reads, noisy commands, or independent resource transformations when briefing and receiving a bounded report costs less context than doing the work inline. Keep small work inline and then apply the delegated-execution standard at the dispatch step.

## Anti-Patterns

- Appending a changelog-style correction to a normative artifact.
- Trimming an outcome until its required decisions or verification disappear.
- Leaving a section, the lead, or an agent prompt's concern outside a role tag.
- Letting a tag span two `##` sections, or replacing a heading with a tag.
- Treating delegation as ceremony when it saves no context.

## Quick Decision Tree

1. Does the content change behavior? If not, delete it (`AUT-CONT-01`).
2. Does related policy already exist? Integrate and supersede it in place (`AUT-CONT-02`).
3. Can a reader execute and verify the result? Restore any missing operational contract (`AUT-CONT-03`).
4. Is every section, and every concern of an agent prompt, inside a balanced role tag? Tag it and run the checker (`AUT-BOUN-01`, `AUT-BOUN-02`).
5. Would delegation reduce context cost? If yes, follow `standard:delegation`; otherwise work inline (`AUT-DELG-01`).
