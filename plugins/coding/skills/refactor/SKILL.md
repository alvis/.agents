---
name: refactor
description: Improve green code through behavior-preserving structural changes to organization, naming, readability, documentation, or redundant defensive logic, or to improve performance without changing behavior. Use to remove meaningless helpers or internal runtime checks when existing tests pass and the requested outcome is maintainability or speed rather than changed behavior.
requirements:
  model: capable
  effort: deliberate
context: fork
argument-hint: "<area> [--focus=naming|structure|redundancy|docs|performance|all]"
---

# Refactor Code

<purpose>
Improve green code's structure, readability, naming, documentation, and speed without changing behavior, keeping every test passing throughout. `coding:fix` owns failing code; `coding:write-code` owns new functionality; `coding:modernize` owns version-driven API upgrades.

<IMPORTANT>
Coherence Mandate: every edit must produce one continuous, deliberate work — rewrite over restructure, restructure over integrate, never append. A reader must not be able to tell which parts are new. That standard is why refactoring exists: it absorbs earlier compromises into the current shape of the code rather than layering niceties on top — and the Two-Stage Rule in step 2 is its concrete application to file size.
</IMPORTANT>
</purpose>

## Boundaries

<boundaries>
- Use for: behavior-preserving improvements to structure, complexity, naming, readability, redundant helpers or defensive checks, JSDoc, and inline documentation on code whose tests pass, plus performance-only changes that keep supported behavior. Supported behavior must stay unchanged; typed-contract violations by closed first-party implementations are not supported behavior.
- Do not use for: new features or business logic (`coding:write-code`), fixing bugs or failing tests (`coding:fix`), tests that change expectations (deleting tests of removed unsupported internal checks is not an expectation change), or modifying project configuration; the pins `coding:test` adds under `TST-CORE-16` are allowed. Reject when tests fail in the target area (fix first) or the area path resolves to no files.
</boundaries>

## Inputs

<inputs>
- **Required**: `area` — path to the code to refactor.
- **Optional**: `--focus=naming|structure|redundancy|docs|performance|all` (default `all`, which excludes `performance`); `--from-composite` when invoked from a composite workflow.
- **Prerequisites**: all tests in the target area pass.
</inputs>

## Standards

<standards>
Select `universal`, `typescript`, `function`, `documentation`, and `naming`, plus `file-structure` when creating, moving, or renaming files or directories. Apply each as a writer under `essential:directions/standards.md`.
</standards>

## Workflow

<workflow>
1. **Analyze.** Parse the area and `--focus`. Run the existing tests; if any fail, reject and direct to `coding:fix`. Read the target files and list opportunities: speed-ups (only under `--focus=performance`), structural improvements (extract functions, reduce complexity), readability enhancements, naming violations, missing or incomplete JSDoc, inline-comment gaps on complex logic, inconsistencies with established codebase patterns, and redundancy candidates. For redundancy, search for validate/assert/check/ensure helpers, schema parses, catch-and-translate blocks, and guards immediately after internal calls; these are candidates, not violations. Then run `coding:test for-performance --phase=before` when the focus is `performance`, otherwise `coding:test for-refactor --phase=before`, over the behaviors those opportunities touch.
2. **Restructure** (focus `structure` or `all`). Apply design patterns per the standards, reduce function complexity, extract reusable helpers, and run tests continuously so no functionality breaks. When a desired domain basename collides with an existing file, or a file exceeds the project's `max-lines` threshold, apply the Two-Stage Rule before any ad-hoc split: Stage 1 — extract logic into another file as a genuinely reusable helper, preferred when more than one caller shares it; Stage 2 — when the desired entry would exceed the threshold, keep `<domain>.ts` as the thin re-export/orchestrator and move short-named sub-domains into `<domain>/*.ts` (the folder provides the context). Never derive a filename from the main export (`compute-similarity.ts` for `computeSimilarity()`), or split into arbitrary sibling files (`similarity-vector.ts`) when the nested entry pattern applies. The full rule and examples live in the coding plugin's `standards/file-structure/` under "Domain Collisions and Long-File Decomposition."
3. **Remove redundancy** (focus `redundancy` or `all`). For every candidate, trace all producers, callers, registration paths, dynamic loading, unsafe casts, and external inputs. Apply `GEN-SAFE-03`'s decision test. Retain guards at real trust boundaries and for conditions supported execution can invalidate independently. When a check only reasserts a postcondition of closed, typed, tested first-party code—even one the type cannot fully express—locate and cite the exact producer test for that postcondition, then remove the check and any helper, import, error mapping, or test made unreachable. Broad producer coverage is insufficient. If provenance is ambiguous or the exact test is absent, report the site without editing it; route missing producer coverage to `coding:test` `for-maintenance` before retrying.
4. **Improve readability** (focus `naming` or `all`). Apply naming standards to variables, functions, and files; simplify complex expressions; improve flow and logical grouping; remove dead code and unnecessary comments.
5. **Speed up** (focus `performance` only). Change the hot path so the pinned behaviors stay unchanged, taking the before/after measurement `for-performance` defines. A pin that must change is a logic change under `TST-CORE-16`: reject it and route to `coding:write-code`.
6. **Document** (focus `docs` or `all`). Add JSDoc for all public functions, classes, and interfaces — parameters, returns, behavior, and `@example` blocks where appropriate — and inline comments that explain why, not what; report known limitations in the handoff, never as TODO/FIXME tags, which `DOC-LIFE-01` forbids committing.
7. **Validate.** Run focused tests after each redundancy removal, then `coding:test` with the same action and `--phase=after`, and reuse its full-suite, coverage, lint, and type results rather than rerunning them. When a check fails, fix the cause and re-run that check; repeat until every check passes or a concrete blocker remains, then report the blocker instead of looping.
</workflow>

## Verification

<verification>
- All tests pass with coverage maintained at its prior level; behavior is unchanged.
- Lint and type checks pass.
- Every removed runtime check has recorded producer provenance; no public, external, dynamic, unsafe, persistence, or deserialization path reaches it, and supported execution cannot invalidate the condition independently.
- Every removed producer postcondition check cites the existing test path and test name that proves that exact postcondition.
- Public APIs in the area carry complete JSDoc, and no file exceeds `max-lines` without a recorded blocker.
</verification>

## Completion

<completion>
Report the area and focus, files refactored, improvements applied with file:line entries, retained and removed redundancy candidates with trust-boundary rationale and exact producer-test evidence, JSDoc blocks added, naming fixes, the before/after measurement for `performance`, and quality-gate results (tests, coverage, types, lint). Suggest commit via `coding:commit` when relevant. A partial result names the failing check and the blocker.
</completion>
