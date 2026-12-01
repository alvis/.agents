# Specification workflow

<purpose>
Read this before specification, architecture, requirements, documentation, implementation planning, alignment review, or Notion synchronization work.
</purpose>

## Actions

<actions>
| Action | Instruction |
| --- | --- |
| Author or revise a specification | `specification:spec-code` |
| Plan approved specification work | `specification:plan-code` |
| Implement an approved plan | `specification:implement-code` |
| Review implementation against its specification | `specification:review-implementation` |
| Materialize or synchronize a specification | `specification:sync-spec` or `specification:sync-notion`; semantic MDC changes use the explicit `--body-author=specification:mdc` selector, while other body dialects require the caller's exact `--body-author=<plugin:skill>` |
| Write, review, save, or publish code | Read `coding:directions/WORKFLOW.md`, then use its action owner |
| Create or materially rewrite project artifacts | Follow the injected `essential:references/state.md` contract |

Before work delegation, read `specification:references/ROUTING.md`.
</actions>

## Standards

<standards>
Specification owns no standards. Specifications and technical documentation follow `coding:standards/documentation/scan.md`, `coding:standards/naming/scan.md`, and `coding:standards/universal/scan.md`. Implementation additionally follows every standard selected by `coding:directions/WORKFLOW.md`.
</standards>
