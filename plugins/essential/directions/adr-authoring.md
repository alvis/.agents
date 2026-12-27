# Author an architecture decision record

<purpose>
Read this when creating, accepting, clarifying, or indexing a durable architecture decision record (ADR). Work-local `decisions/` children keep their separate lifecycle. For a changed accepted choice, follow [supersession](adr-supersession.md); for integrity checks or history, follow [review](adr-review.md).
</purpose>

## Place and identify the record

<identity>
Store effective ADRs directly under `docs/architecture/decisions/<domain>/`, where `<domain>` is exactly one lowercase kebab-case segment and cannot be `superseded`. Follow [naming.md](../references/naming.md) for the filename and matching first visible canonical heading. Moving an ADR never renumbers it.
</identity>

## Explain the choice

<rationale>
The ADR explains why a choice was accepted. The architecture document explains the current structure. Neither copies the other.

Follow the shared [durable documentation reader contract](../references/durable-documentation.md#terminology-and-migration). In Motivation, describe the required system behavior through a concrete situation and explain what would fail or become difficult without the decision. In Context, explain only the existing system facts, terms, and constraints needed to understand why that problem arises; leave the failure story in Motivation and the chosen approach in Decision. State the choice in plain English before its precise rules, then explain its benefits and costs. The [ADR template](../templates/docs/adr.md) supplies the prompts.

Before accepting an effective ADR, remove unresolved template placeholders and contradictory status declarations. Ordinary Markdown autolinks and inline HTML are not placeholders. An effective ADR must stand on its own: it contains no supersession metadata, explicit replacement/predecessor language, or links into `superseded/`.
</rationale>

## Clarify an accepted record

<amendments>
An active accepted ADR may be clarified in place when the edit changes only wording, definitions, or examples. Compare the diff with the prior version: the choice, rationale, alternatives, consequences, and technical guarantees must retain their meaning. Git history records the clarification; no new ADR metadata is needed. A substantive change follows [supersession](adr-supersession.md), which also owns historical-body preservation.
</amendments>

## Explain every change on a board

<explanation>
<IMPORTANT>
Every ADR creation, edit, or archive, a wording-only clarification included, is explained to the user on an `essential:discover` board where each ADR has its own drawing. An ADR change is not finished until that board is shown or recorded as pending.
</IMPORTANT>

1. Once the text is settled, save it as a local revision, because the mode compares revisions.
2. The main agent has an owner that meets the skill's requirements run `essential:discover decisions --range=<base>..<head>` over that change, and shows the board before publishing it. A subagent returns the ADR paths and range instead.
3. Record each ADR's path, blob ID, and whether its board is shown or pending in the work state, or the harness task without one, and show the board again only for an ADR whose blob changed since. A publication workflow, such as `coding:skills/pr/directions/create-update.md#explain-proposed-adrs`, reads the same record, so it never repeats a board, and takes over a pending one.
4. With no interactive user, record the board as pending and, unless a publication took it over, show it at the next turn with a user present. When rendering fails, follow [the fallback](../skills/discover/directions/presentation.md) and report it.
</explanation>

## Maintain the index

<index>
`docs/architecture/README.md` is the index. List every effective ADR with its `decisions/<domain>/` path and no archived ADR. Use a valid Markdown table whose delimiter row has the same number of columns as its header, include a `Status` column, and mark every effective ADR `Accepted`.
</index>
