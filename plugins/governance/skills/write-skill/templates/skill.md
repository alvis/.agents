---
name: skill-name
description: "[Description] — third person, what the skill does plus a 'Use when...' clause with concrete natural-language requests that express the activating intent; 25-60 words; lead with the key use case."
requirements:
  model: capable
  effort: deliberate
---

<!-- AUTHOR GUIDE — delete every comment before shipping. Policy lives in plugins/governance/skills/write-skill/references/authoring.md. This template is a seed, not a heading contract: adapt headings to the capability.

Frontmatter
- name: kebab-case, identical to the skill directory name.
- description: third person, what + when, key use case first. Repository budget is 25-60 words; Agent Skills allows up to 1024 characters. Name a neighboring exclusion only when it prevents a real trigger collision.
- requirements.model and requirements.effort: choose independent portable minimums from `essential:references/models.md`, defaulting to capable and deliberate. Do not write provider settings here.
- For a shared Claude Code, Codex, and Grok Build skill, follow the authoring contract's portable fields and never depend on experimental or harness-only metadata. -->

# [Skill Name]

<purpose>
[One or two sentences naming the owned outcome — and, when ownership is contested, which neighboring skill owns the adjacent work.]
</purpose>

## Boundaries

<boundaries>
- Use for: [specific triggers and owned outcomes].
- Do not use for: [neighboring responsibilities and their owning skills].
</boundaries>

## Inputs

<inputs>
- **Required**: [minimum information needed to begin].
- **Optional**: [flags, scope, or defaults that change behavior].
- **Prerequisites**: [tools, credentials, or running state that must exist before the skill starts — delete this line when there are none].
</inputs>

## Workflow

<workflow>
<!-- Write steps a reader can execute without asking questions.
- State each step's input and output whenever the handoff between steps is not obvious from the step itself.
- Make execution intent explicit: "Run scripts/x.py" executes a script; "See references/x.md" loads instructions.
- Match freedom to fragility: exact commands or scripts for fragile and deterministic operations, heuristics for open-ended judgment. Offer one default tool with an escape hatch, not a menu of options.
- No magic numbers: give every bound or threshold its reason. List the packages any bundled script depends on.
- Keep the always-used path inline. Put bulky conditional instructions in references/<topic>.md and link them at the decision point; keep short conditions inline. References stay one level deep from SKILL.md; give a reference file over ~100 lines a table of contents. Condensing a skill must never drop skill-specific procedure — concrete bounds, dispatch rules, decision criteria, and command sequences move to `references/`, they are not deleted.
- Delegation is a context-economics decision: delegate a step when doing it directly would consume more session context than describing the task and reading the report — bulk file reads, noisy command output, many independent resources. Do small work inline. When a step does delegate, follow plugins/governance/standards/delegation/ and state the dispatch bounds you adopt at that step.
- Keep every section body inside its role tag, as this template does; rename a tag when you rename its section, preferring the shared vocabulary (purpose, inputs, boundaries, direction, structure, workflow, build, rules, gotchas, examples, verification, completion, start). Nest <IMPORTANT>...</IMPORTANT> for hard guardrails and <report>...</report> for machine-readable output contracts.
- Use consistent terminology throughout, forward slashes in paths, and no time-sensitive facts. -->

1. Confirm the target and constraints.
2. Perform the smallest complete workflow that produces the owned outcome.
3. Handle explicit failure and ambiguity cases without widening scope.
4. Run the verification below; when a check fails, fix the cause and re-run that check. Repeat until every check passes or a concrete blocker remains, then report the blocker instead of looping.
</workflow>

## Verification

<verification>
<!-- Keep the portable and repository checks. Add skill-specific checks that prove the promised outcome actually happened, not merely that steps ran. -->

- Run the checks that demonstrate the promised outcome.
- Validate the skill with `uvx --python 3.13 --from skills-ref agentskills validate "<skill-root>"`.
- Run `bun run <loaded-write-skill-root>/scripts/quick_validate.ts --portable` against the skill directory; it validates a containing Claude plugin when resolvable.
</verification>

## Completion

<completion>
Report the outcome, verification performed, changed artifacts, and unresolved issues. Do not require a fixed report envelope when plain language is clearer.

<!-- Name this skill's concrete success evidence: which artifacts exist, which checks passed, and what a partial or blocked result must still state. Specify exact output fields only when a caller parses them. -->
</completion>
