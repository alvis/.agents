# Web workflow

<purpose>
Read this before UI/UX design, CSS, image-generation, Next.js diagnosis, rendered-interface or Storybook review, or frontend implementation work.
</purpose>

## Actions

<actions>
| Action | Instruction |
| --- | --- |
| Design, redesign, or refine an interface and orchestrate its implementation | `web:design` |
| Set design targets or evaluate a design, build, or concept under the six dimensions | [Evaluation](evaluation.md) |
| Measure rendered text contrast for a design, build, or review | [Contrast protocol](contrast-protocol.md) |
| Review a rendered interface against the rules (`audit`) or its Storybook states (`storybook`) | `web:review` |
| Create or maintain the root color-mode stylesheet | `web:css` |
| Generate or edit visual assets | `web:imagine` |
| Diagnose a Next.js runtime | `web:next` |
| Create or edit production frontend code | `frontend-implementer`, following `coding:directions/WORKFLOW.md` |
| Test, review, save, or publish frontend code | Read `coding:directions/WORKFLOW.md`, then use its action owner |
| Create or materially rewrite project artifacts | Follow the injected `essential:references/state.md` contract |

Before work delegation, read `web:references/ROUTING.md`.
</actions>

## Standards

<standards>
Select every row matching the artifact, read its scans before editing, and apply them under `essential:directions/standards.md`.

| Applies to | Scans |
| --- | --- |
| Visual and interaction design or rendered review | [Design](../standards/design/scan.md) |
| Light, dark, and system color modes | [CSS](../standards/css/scan.md), [Design](../standards/design/scan.md), and [Theming](../standards/theming/scan.md) |
| Brand and token theming | [Theming](../standards/theming/scan.md) plus [CSS](../standards/css/scan.md) and [Design](../standards/design/scan.md) |
| Color-mode or brand token names and scope identifiers | `coding:standards/naming/scan.md` |
| Page, route, component, and end-to-end testing | [Testing](../standards/testing/scan.md) plus `coding:standards/testing/scan.md` |
| Frontend implementation | [Testing](../standards/testing/scan.md), `coding:standards/universal/scan.md`, `coding:standards/function/scan.md`, `coding:standards/typescript/scan.md`, `coding:standards/naming/scan.md`, `coding:standards/testing/scan.md`, and `coding:standards/documentation/scan.md` |
| Files and project setup | `coding:standards/file-structure/scan.md` |
| Review | `coding:standards/code-review/scan.md` plus the Web scans above |
| Rendered PR messages and implementation-diff size or composition | `coding:standards/git/scan.md` |

Selecting a `coding:` scan requires the Coding plugin to be enabled.

Web does not declare another framework plugin as a dependency; do not load its standards or skills.
</standards>
