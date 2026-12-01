# Governance Authoring Invariants: Violation Scan

Any single violation blocks submission by default. Protocol: `essential:directions/standards.md`.

## Quick Scan

- DO NOT retain content whose removal would not change what someone does [`AUT-CONT-01`]
- DO NOT append corrections, addenda, or duplicate guidance instead of integrating policy coherently [`AUT-CONT-02`]
- DO NOT make an artifact concise by removing decisions, failure behavior, or verification required to execute it [`AUT-CONT-03`]
- DO NOT leave the lead, a `##` section body, or a prompt-to-agent concern outside a tag naming its role [`AUT-BOUN-01`]
- DO NOT indent block tags, leave them unbalanced, let one span two sections, replace a file heading with one, or omit language hints inside fenced blocks [`AUT-BOUN-02`]
- DO NOT delegate small inline work or retain context-heavy work solely to avoid a bounded assignment and report [`AUT-DELG-01`]

## Rule Matrix

| Rule ID | Violation | Bad Examples |
|---|---|---|
| `AUT-CONT-01` | Non-operational filler | Generic encouragement; unbounded example-negation lists |
| `AUT-CONT-02` | Fragmented policy | `## Addendum`; a second contradictory workflow |
| `AUT-CONT-03` | Under-specified contract | An outcome with no failure behavior or verification |
| `AUT-BOUN-01` | Untagged section or prompt concern | `## Inputs` followed by bare bullets; a dispatch with `Goal:` prose labels |
| `AUT-BOUN-02` | Malformed boundary structure | `<report>` without `</report>`; `<workflow>` still open at the next `##`; a tag replacing `## Completion` |
| `AUT-DELG-01` | Context-inefficient execution | Delegating a one-line edit; reading hundreds of files inline |
