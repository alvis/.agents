# Naming Standards

_Compact naming rules for functions, types, variables, and data operations._

## Dependent Standards

Relationships below explain the selection owned by [WORKFLOW.md](../../directions/WORKFLOW.md).

- General Coding Principles (standard:universal) - baseline quality and consistency rules
- TypeScript Standards (standard:typescript) - naming must align with type-safety and import rules
- Python Standards (standard:python) - Python casing & identifier conventions are governed by `standard:python` (see `PYT-NAME-*`)
- Function Design Standards (standard:function) - function naming must match function design contracts

## What's Stricter Here

This standard enforces requirements beyond typical naming practices:

| Standard Practice                           | Our Stricter Requirement                                                                                      |
|---------------------------------------------|---------------------------------------------------------------------------------------------------------------|
| Abbreviations often tolerated               | **Only allowlisted abbreviations are allowed**                                                                |
| Mixed naming styles across teams            | **One canonical naming model per symbol type**                                                                |
| Prefix-heavy type naming (`IUser`, `TUser`) | **No legacy type prefixes**                                                                                   |
| Mixed `expireAt` / `expiresAt` / `expiry`   | **Fixed point-in-time forms: recorded `createdAt`, planned `expiresAt`, end of a wait or state `deferUntil`** |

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

- `NAM-CORE-*`: Base naming clarity, casing, abbreviation, units and point-in-time names, and path redundancy; filename domain semantics defer to `standard:file-structure`.
- `NAM-FUNC-*`: Function and operation naming semantics.
- `NAM-TYPE-*`: Type/interface and parameter-contract naming.
  - `NAM-TYPE-03`: Class companion types use `<Class>Params` / `<Class>Config` / `<Class>Dependencies`; capability fields use explicit action phrases; `#private` fields mirror capability names 1:1.
- `NAM-DATA-*`: Collection, map, boolean, and iteration naming patterns.
