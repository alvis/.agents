# Universal Coding Standards

_Core engineering principles that apply to all implementation work._

## Dependent Standards

Relationships below explain the selection owned by [WORKFLOW.md](../../directions/WORKFLOW.md).

- TypeScript Standards (standard:typescript) - strict typing and import discipline
- Naming Standards (standard:naming) - identifier consistency and intent clarity
- Documentation Standards (standard:documentation) - contract and rationale documentation rules

## What's Stricter Here

This standard enforces requirements beyond common team conventions:

| Standard Practice                       | Our Stricter Requirement                                           |
|-----------------------------------------|--------------------------------------------------------------------|
| Suppression comments used pragmatically | **Suppression is exceptional and requires explicit user approval** |
| Wrapper functions often tolerated       | **Zero wrapper tolerance unless value is added**                   |
| Defensive runtime checks added routinely | **Runtime checks require a trust boundary or an invariant that supported execution realistically invalidates** |
| Every possible edge case handled | **Only realistic failures are handled; a race needs an occurrence estimate under `GEN-SAFE-04`** |
| Optimize while implementing | **[Measured gains](rules/gen-scal-01.md) must justify added complexity and continued work** |
| Mixed style tolerated                   | **Must match established project patterns**                        |
| New package added when convenient       | **Native runtime API, then existing helper, then dependency tree, transitive included (declared in the importing package's manifest before import), before any new package; one library per job** |
| Provider plan or tier encoded as a constant, default, or environment variable | **Provider plans never appear in the codebase; an integration assumes full capability, and only configuration narrows it** |
| Bulky working code accepted             | **A concrete clearer equivalent is required when complexity adds no behavior or readability** |
| Quick fixes accepted                    | **Root-cause remediation required**                                |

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

- `GEN-SAFE-*`: Safety and root-cause remediation guardrails.
- `GEN-DESN-*`: Core design hygiene (responsibility, DRY, wrapper value, dead code, reuse before adding, provider-plan independence).
- `GEN-CONS-*`: Consistency and readability conventions.
- `GEN-SCAL-*`: Performance/scalability decision discipline.
