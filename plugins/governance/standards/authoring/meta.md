# Governance Authoring Invariants

_Repository-wide policy for authoring coherent, operational skills, agents, and standards._

## Dependent Standards

Relationships below explain the selection owned by [WORKFLOW.md](../../directions/WORKFLOW.md).

- Delegated Execution (standard:delegation) - batching, message, report, review, and retry limits

`plugins/governance/skills/write-skill/references/authoring.md` separately owns the portable Agent Skills directory, frontmatter, resource, and validation contract.

## What's Stricter Here

| Standard Practice | Our Stricter Requirement |
|---|---|
| Helpful context may be retained | **Every shipped line must change what someone does** |
| Corrections may be appended | **New policy must replace superseded prose in one coherent document** |
| Concision may omit execution detail | **Concision must preserve decisions, failure behavior, and verification** |
| XML-like wrappers are stylistic | **Every section of a skill, direction, agent body, or agent prompt sits in a balanced tag naming its role** |

## Exception Policy

Allowed exceptions only when:

- False positive
- No viable workaround exists now

Required exception note fields:

- `rule_id`
- `reason` (`false_positive` or `no_workaround`)
- `evidence`
- `temporary_mitigation`
- `follow_up_action`

If exception note is missing, submission is rejected.

## Rule Groups

- `AUT-CONT-*`: Load-bearing, coherent, operationally sufficient content.
- `AUT-BOUN-*`: Role-named section tags, tagged agent prompts, and machine-checkable structure.
- `AUT-DELG-*`: Context-economic delegation decisions.
