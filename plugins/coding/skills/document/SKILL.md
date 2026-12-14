---
name: document
description: Create or update source-backed package usage documentation and durable architecture documentation. Use after meaningful code changes, when docs are missing or stale, or when a package needs an architecture overview under docs/architecture; route specifications and Notion content to specification skills.
requirements:
  model: capable
  effort: deliberate
argument-hint: "[--project=<path>] [--architecture|--no-architecture] [--readme-only] [--force-plan] [notes]"
---

# Document package

<purpose>
Set `CODING_DOCUMENT_SKILL_DIR` to the absolute directory containing this loaded `SKILL.md` before invoking its scripts.

Produce accurate package documentation from code. This skill owns package `readme.md` content and durable `docs/architecture/*.md` artifacts; it does not author product specifications, Notion pages, or implementation changes.
</purpose>

## Boundaries

<boundaries>
- Use for: creating or refreshing a package `readme.md`, adding source-backed durable architecture documentation, and realigning documentation after code changes.
- Do not use for: product specifications or Notion documentation (specification skills), implementation changes, or documenting a package other than the resolved selector.
- Never invent API behavior: every claim must trace to package metadata, exports, entry points, scripts, configuration, or relevant source/tests.
- Reject a missing project root, unreadable source, or a request to document a different package without changing the selector.
- Only the main agent writes root `README.md` or `docs/**`. A delegated run returns a source-backed patch proposal and verification evidence without editing tracked documentation.
- When `goal.mdcx` selects an external specification authority, tracked documentation cites only its canonical external URL. Reject the state root, `spec/`, transport-mirror, absolute-path, and `file://` references to that specification. Ordinary links among tracked documents remain allowed.
</boundaries>

## Inputs

<inputs>
- **Required**: none — the project resolves from the working directory. Resolution order: explicit `--project`, nearest workspace/package manifest containing the target, then repository root. In a monorepo, document only the selected package unless the selector is the workspace root.
- **Optional**: `--architecture` is on by default; `--no-architecture` and `--readme-only` disable it. `--force-plan` asks for an outline even when a local template or sibling README is authoritative. Free-form notes may clarify audience or positioning but cannot override code evidence.
- **Prerequisites**: readable package metadata, exports, entry points, scripts, configuration, and relevant source/tests.
</inputs>

## State gate

<state>
Before creating or materially rewriting a project artifact, read the absolute `state.md` path injected by Essential. If unavailable, stop artifact writes and report the missing contract. The main-agent caller follows `essential:directions/establish-work-stream.md`: preserve an explicit user Work-ID override; otherwise select or derive the identity contextually, reuse a candidate only when its charter already owns the requested outcome, and rerun the resolver with the selected ID after `work_id_required`; never ask the user merely to approve an identifier. When delegated, start from the mission capsule's resolved Work ID/root and exact source, specification, and design paths; if the resolver instead returns `work_id_required`, return its payload to the main agent without asking the user. Through `state_read` (`essential:references/state-tools.md`), read the `working` document only when navigation is missing, and the `stream` document only for resume, cross-slice dependency, or alignment work. Never write main-agent-owned work pointers or overview files.
</state>

## Workflow

<workflow>
<IMPORTANT>
Classify the documentation change through the Coding workflow before choosing topology. Tier 0/1 stays with the main-agent writing owner; do not delegate its drafting. That owner performs the evidence check, drafting, [applicable verification](../../directions/validation.md#classify-documentation-only-changes), and self-review. Add an independent read-only reviewer only when the change is consequential, explicitly requested for review, or publication-bound. Tier 3 or genuinely multi-milestone work may use its governed coordination without transferring document-write ownership.
</IMPORTANT>

Load [references/authoring-rules.md](references/authoring-rules.md) for the concrete drafting rules (section order, TOC discipline, Support Matrix, folder notation, banned behaviors), the ARCHITECTURE tree/diagram/split rules, the review audit checklist, and the retry/rollback criteria.

1. Resolve the package/workspace and its anchors. Precedence is local explicit template/checklist, existing `readme.md` and `docs/architecture/` structure, repository documentation rules, then closest same-archetype sibling. Use this skill's bundled templates and, when `references/package-types.md` maps the archetype to one, a matching public example only when repository anchors do not decide the shape. A bundled template/example entrypoint may be a split manifest; when it is, load every linked child in manifest order before drafting.
2. When `--force-plan` is set, or neither a repository anchor nor a bundled template decides the document shape, propose a section outline with a one-line rationale per section and wait for user approval before drafting.
3. Build an evidence map before drafting: manifest metadata, public exports, entry points, scripts, environment/configuration, tested examples, error behavior, dependency direction, and important source modules. Classify the package archetype (library, CLI, service, data/IaC, stateless app, or monorepo) and map each intended claim to a file or executable command.
4. Keep artifact ownership separate. `readme.md` explains audience, installation, quick start, public usage/API, configuration, and links. A durable `docs/architecture/<architecture-slug>.md` explains boundaries, components, runtime/data flow, dependency direction, extension points, and operational constraints; do not duplicate usage tutorials. Compute links relative to the package `readme.md` rather than assuming the documents are siblings. New files use lowercase names. If only a legacy uppercase README exists, do not create a duplicate: report the compatibility migration and rename it with all links atomically only when repository evidence makes that safe.
5. Draft from the evidence map. Use real imports, commands, paths, inputs, outputs, and failure cases that were verified against code/tests. Never invent a convenience API. Preserve the existing voice and integrate updates into the owning sections.
6. Generate a table of contents only when the document benefits from one. Review its displayed width by inspection for documentation-only work; otherwise check it with `bun run "${CODING_DOCUMENT_SKILL_DIR}/scripts/toc_width.ts" <file>` and shorten rows reported as `OVER`.
7. Create or update `docs/architecture/<architecture-slug>.md` when explicitly requested or when the package has multiple public/runtime entry points, cross-process or persistent data flow, meaningful dependency layering, or at least three cooperating components whose relationship is not clear from `readme.md`. Name it per `naming.md` in the essential plugin's `references/` directory and repository capability, not a task title. At this write decision, read `${ESSENTIAL_ROOT}/templates/docs/readme.md` and `${ESSENTIAL_ROOT}/templates/docs/architecture.md`, using the root derived from the injected state contract. Reconcile `docs/architecture/README.md` and `docs/README.md`; individual architectural choices remain ADRs under `docs/architecture/decisions/<domain>/`. Follow `essential:directions/adr-authoring.md` when creating, clarifying, or indexing an ADR and `essential:directions/adr-supersession.md` when replacing an accepted choice; use `essential:templates/docs/adr.md` for the record layout.
8. The main agent applies the coherent documentation patch. A delegated run returns the patch for it to apply. Run the verification below and the audit checklist in `references/authoring-rules.md` as the owning writer's self-review. When the independent-review predicate above applies, delegate that same checklist to a read-only reviewer after the self-review. When a check fails, fix the cause and re-run that check; repeat until every check passes or a concrete blocker remains, then report the blocker instead of looping.
</workflow>

## Verification

<verification>
- Every documented export, command, environment variable, path, link, and dependency exists in the evidence map and matches the source.
- Apply the [documentation-only exemption](../../directions/validation.md#classify-documentation-only-changes); inspect examples against their source. Execute examples only when applicable to accompanying implementation changes, and report executed and inspected examples separately.
- The owning writer's self-review found no unsupported claims, wrong archetype, README/architecture overlap, unusable examples, stale text, or broken durable-index links. When the independent-review predicate applied, its read-only review found none either.
</verification>

## Completion

<completion>
Report project path and archetype, anchors/templates/examples used, evidence-map coverage, architecture create/skip decision, commands/examples verified, review mode and verdict, stale claims removed, and unresolved gaps. The main agent returns created or materially rewritten final paths as `generated_files`; a delegated run returns proposed paths and patch content. Do not measure or split `docs/**` or project README files: durable documentation has no mechanical size limit, but it is still length-calibrated under `essential:references/output-manifest.md`. Follow that contract when writing eligible work Markdown.
</completion>
