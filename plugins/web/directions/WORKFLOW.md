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
| Review a rendered interface: rules (`audit`), a recorded walkthrough (`walkthrough`), design quality (`critique`), or Storybook states (`storybook`) | `web:review`, automatically after a build under [Review after a build](#review-after-a-build) |
| Create or maintain the root color-mode stylesheet | `web:css` |
| Generate or edit visual assets | `web:imagine` |
| Diagnose a Next.js runtime | `web:next` |
| Create or edit production frontend code | `frontend-implementer`, following `coding:directions/WORKFLOW.md` |
| Test, review, save, or publish frontend code | Read `coding:directions/WORKFLOW.md`, then use its action owner |
| Create or materially rewrite project artifacts | Follow the injected `essential:references/state.md` contract |

Before work delegation, read `web:references/ROUTING.md`.
</actions>

## Review after a build

<build-review>
Run `web:review` whenever a website, app, or user-facing flow has been built or materially changed and renders, whichever route built it: `web:design`, `frontend-implementer` directly, `design-lead`, `mobile-implementer`, or `desktop-implementer`. Run it after the build, typecheck, and tests pass and before the work is reported complete or its pull request is marked ready. Work whose review has not run, or whose P0 or P1 findings remain open under `web:templates/review.md`, is reported as partial, never complete.

One review covers one revision. When any route has already run the actions the table asks for on this revision, that review satisfies this rule; never dispatch a second evaluation of the same build. A review that ran through one of its own fallbacks counts as run, and the report names the gaps it left.

An implementer working as a subagent cannot start the reviewer, so it ends its report with the review the change needs from the table below; the main agent or the lead that assigned the work runs it before reporting.

Scale the review to the change: take the first row that matches, then every "add" row that applies. A skip ends there and adds nothing.

| Change | Review |
| --- | --- |
| Only copy edits, a refactor with no visual change, or backend work | Skip, and say why in one line |
| A new site or app | `audit` of every page, `critique`, and a full `walkthrough` |
| A new or changed flow, page, layout, or component in an existing product | `audit` of the affected pages and a `walkthrough` of that flow on phone and desktop |
| The design is new or materially changed, or the build implements an approved design | add `critique`, which also judges fidelity to that design |
| A component changed in a project with Storybook | add `storybook` |

When the change renders nowhere a reviewer can reach, follow the [walkthrough's fallbacks](../skills/review/directions/walkthrough.md#workflow); an unreachable native app is reported unverified, not skipped.
</build-review>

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
