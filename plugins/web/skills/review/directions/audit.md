# Audit action

<purpose>
Answer whether a rendered interface follows the rules: the design standard, accessibility and contrast, layout, tokens, and responsive behavior. The bundled deterministic CLI owns the checks; this direction runs it, adjudicates the findings it marks for AI review, and maps them into canonical reviews. Use it for design QA, WCAG checks, responsive assessment, visual review, and launch readiness. The shared browser, evidence, severity, and completion policy lives in [the skill](../SKILL.md#shared-policy).
</purpose>

## Inputs

<inputs>
- **Required**: a seed URL or project path whose dev server can be started.
- **Optional**: supported CLI options only: `--project`, `--max-pages`, `--all-pages`, `--seeds`, `--viewport mobile|tablet|desktop|wide|all`, `--dry-run`, and `--cdp-url`. A main-agent `--out` must resolve inside the audit artifacts directory; a delegated `--out` must resolve inside its assigned temporary directory and is imported by the main agent afterward. Reject unsupported `--scope`, `--source`, or `--viewports`.
- **Prerequisites**: Bun, `agent-browser`, and the isolated Chrome DevTools browser.

Default `--viewport all` audits mobile 390×844, tablet 820×1180, desktop 1440×900, and wide 1920×1080. `--all-pages` adds link-role interaction exercise; `--max-pages` bounds the crawl; `--project` adds source-route discovery.
</inputs>

## Workflow

<workflow>
1. **Attach the shared browser.** Confirm it, navigate the target, attach `agent-browser`, obtain its full CDP URL, and pass that exact URL. The CLI neither opens nor closes the shared session.
2. **Start the target when necessary.** Detect Next.js, Vite, CRA, or static HTML from marker files and use the project's actual command. Reuse an existing ready server when appropriate; record process ownership. Stop on a missing browser, target, or dependency.
3. **Run the installed CLI into the authorized output.** A main-agent run uses work artifacts; a delegated run uses its assigned temporary directory. Use paths from the installed skill, never a source checkout:

   ```bash
   SKILL_DIR="${WEB_REVIEW_SKILL_DIR}"
   OUT="<work-dir>/artifacts/web-audit/<audit-slug>"
   bun "$SKILL_DIR/../../scripts/audit-cli/audit_cli/cli.ts" audit "$TARGET" \
     --out "$OUT" --viewport all --max-pages 25 --cdp-url "$CDP_URL"
   ```

   Add only supported requested arguments. Capture the exit status and final stdout path. Require `report.json` with `contract_version: 3.0`. Preserve stderr and the action log on failure; warnings or zero pages mean partial coverage even with exit zero.

4. **Adjudicate AI-marked findings.** Read, do not recrawl, `report.json`. Require a focused section crop per [AI visual review](ai-visual-review.md); capture one beneath `$OUT/evidence/` when missing. Record grounded `{passed, confidence, rationale}` or explicit `missing_section_crop`, then write `report-final.json` without changing deterministic fields or scores.
5. **Classify once and propose canonical reviews.** Render from the final report when available, otherwise clearly partial deterministic data. Use `web:templates/review.md` and [the audit output template](../templates/audit-output.md) to map every finding into exactly one of:
   - `alignment.mdcx`: divergence from an active work design, durable design, or approved scope;
   - `correctness.mdcx`: broken interaction, navigation, feedback, or semantics;
   - `security.mdcx`: only an observed trust, permission, unsafe-content, or abuse issue—never infer security coverage from a visual audit;
   - `quality.mdcx`: visual hierarchy, typography, color, spacing, responsiveness, imagery, motion, branding, or maintainability;
   - `testing.mdcx`: missing viewport/page/state/crop coverage or unreliable verification;
   - `docs.mdcx`: inaccurate or missing durable/user-facing design documentation;
   - `style.mdcx`: mechanical token or repository-style violations.

   Preserve rule IDs, severity, route, viewport, selector, evidence paths, score, recommendation, acceptance check, and canonical finding disposition. Return complete proposed content only for applicable detail files, and zero counts for absent areas so the main agent can reconcile `review.mdcx` without creating empty files.

6. **Verify and finish.** Ensure claimed pages/viewports have data, each AI verdict cites a real crop or explicit coverage defect, JSON remains contract v3, review counts agree with source findings, and skill-owned processes are torn down while reused processes remain.

For alignment, discover active work design paths first, then read `docs/design/README.md`, `docs/design/system.md`, and relevant `docs/design/<slug>.md`; never depend on a legacy root design file.
</workflow>

## Completion

<completion>
Deliver raw `report.json`, `action-log.jsonl`, optional `report-final.json`, cited evidence, applicable proposed canonical review content, and the main-agent reconciliation summary. Return `success` only when deterministic and required manual review are complete; `partial` for coverage defects or warnings; `blocked` when the CLI or target cannot run.
</completion>
