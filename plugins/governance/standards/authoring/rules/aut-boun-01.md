# AUT-BOUN-01: Tag Every Section by Its Role

In every skill entry point, direction, and agent body, enclose the lead under the title and the body of each `##` section in one block tag that names the content's role, so an agent can find each concern without parsing prose. The lead is `<purpose>` in a skill or direction and `<role>` in an agent body. Prefer the shared vocabulary — `<inputs>`, `<boundaries>`, `<direction>`, `<structure>`, `<workflow>`, `<build>`, `<rules>`, `<gotchas>`, `<examples>`, `<routing>`, `<verification>`, `<completion>`, `<start>` — and coin a short kebab-case role name only when none fits. `<IMPORTANT>` marks a hard guardrail and `<report>` a machine-readable output contract; both nest inside section tags.

Compose a prompt sent to another agent — a dispatch, first handover, or long teammate message — as tag blocks with no Markdown headings, one concern per block. `essential:directions/delegate.md#first-handover` owns the first handover's first line and required blocks; their names take precedence over this vocabulary.

Terse post-dispatch deltas such as `ok` or `blocked: <one line>` stay single lines.
