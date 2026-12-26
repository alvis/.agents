# Overall review body template

Fill this and submit it as the review `body`, in the voice from [review-tone.md](../directions/review-tone.md). Always populate Goal and Requirements, Tests, Standards, Reuse and Minimality, and Verdict. Drop any other section that would be empty rather than writing "None" under a heading. Include each finding’s location, explanation and evidence here. When [publication routing](../directions/review-publishing.md#publish) permits inline comments, render them through [inline-review.md](inline-review.md).

```markdown
📌

{{verdict_status}} Reviewed `{{head_sha_short}}` — {{files_changed}} files, +{{additions}}/-{{deletions}}, {{zone}} zone {{zone_glyph}}

{{#carry_over}}
Carried over to `{{current_sha_short}}` without a new review: every file this PR changes is identical there, and the base changed none of them.

{{/carry_over}}
{{one_paragraph_read}}

{{#must_change}}
### 🚨 Must Change

{{#must_change_alert}}
> [!CAUTION]
> {{text}}

{{/must_change_alert}}
{{#must_change_findings}}
- {{marker}} **{{location}}** — {{title}}: {{body}} Evidence: {{evidence}}
{{/must_change_findings}}

{{/must_change}}
{{#worth_considering}}
### 💡 Worth Considering

{{#worth_considering_alert}}
> [!TIP]
> {{text}}

{{/worth_considering_alert}}
{{#worth_considering_findings}}
- {{marker}} **{{location}}** — {{title}}: {{body}} Evidence: {{evidence}}
{{/worth_considering_findings}}

{{/worth_considering}}
{{#previous_reports}}
### 🔄 Previous Reports

{{#previous_report_entries}}
- [{{label}}]({{url}}) — {{verdict}}: {{evidence}}
{{/previous_report_entries}}

{{/previous_reports}}
### 🎯 Goal and Requirements

{{goal_spec_verdict}}

{{intent_behavior_verdict}}

### 🧪 Tests

{{test_verdict}}

### 📏 Standards

{{standards_verdict}}

### ♻️ Reuse and Minimality

{{reuse_verdict}}

{{minimality_verdict}}

{{#unanchored}}
### 📍 Not Anchored to a Line

> [!IMPORTANT]
> {{unanchored_alert}}

{{#unanchored_findings}}
- {{marker}} **{{location}}** — {{title}}: {{body}} Evidence: {{evidence}}
{{/unanchored_findings}}

{{/unanchored}}
{{#not_reviewed}}
### 👀 Not Reviewed

> [!IMPORTANT]
{{#excluded_paths}}
> - `{{path}}` — {{reason}}
{{/excluded_paths}}

{{/not_reviewed}}
### 🧾 Verdict

> [!{{verdict_alert}}]
> {{verdict_sentence}}
```

Notes for the sections where the guidance is not self-evident:

- **Opening marker** — render `📌` on its own line, then a blank line and the review facts prefixed by the review's result: `❌ Changes requested.`, `❌ CI failed.`, or `❌ Changes requested, CI failed.` for a failure; `⏳ CI running.` while CI runs; `⏸️ CI not run.` when CI has [not run](../directions/create-update.md#poll-contract); `⚠️ Not fully verified.` for a passing review with a trust cap; `✅✋ Passed, awaiting human approval.` for an uncapped pass with green CI that still needs required human sign-off; or `✅ Passed.` after every recorded gate passes. A known failure takes precedence over a pending or not-run state and over any trust cap. End the line with the zone square: `🟩` green, `🟨` yellow, `🟥` red, `⬛` black. Preserve one space between `{{zone}}`, `zone`, and `{{zone_glyph}}`.
- **Section headings** — every `###` heading starts with its template emoji; use Title Case exactly as shown, preserving conjunctions and prepositions such as “and” and “to”; never emit an unprefixed review section.
- **Opening paragraph** — lead with the judgement, not a summary of the diff the author already knows: "This gets the retry logic right and the shape is good; two things need to change before it merges." Name the zone when it is not green, and lead with it when it is black.
- **Markers** — every bullet opens with the same marker as its inline comment, if any, per [review-tone.md](../directions/review-tone.md): a P0–P4 badge when the finding claims a consequence, a tag when it demands a process step, an emoji when it demands nothing. The body and the inline comment must not disagree about a finding's level.
- **Alerts** — at most one per section, and only where it changes what the author does next; [review-tone.md](../directions/review-tone.md) owns which alert means what. `> [!CAUTION]` opens *Must Change* under every substantive `REQUEST_CHANGES` with anchored blockers, capped or not, and on a self-authored review too — a cap names what the review could not verify, never hides a blocker it did find. `> [!TIP]` opens *Worth Considering* only under a substantive `PASS`, and carries the single highest-value optional improvement. An alert whose section is dropped is dropped with it.
- **Goal and Requirements** — state whether the change matches its stated goal and spec and whether the implementation actually delivers each behavioral requirement. Say *skipped — goal/spec unknown* only for external goal/spec alignment. Render a deviation from the specification that Additional Notes fails to capture as an unanchored chore; an outstanding chore drives the verdict to request changes exactly as any other does.
- **Tests** — answer whether these tests would fail if the implementation broke. "Coverage is fine" is not a verdict.
- **Standards** — name each applicable standard checked, the `scan.md` paths read, the rule IDs checked, and its result; list violations with the exact rule, affected location, evidence, and correction. Cover file structure, testing, documentation, universal code, function/API, and every applicable framework and language-specific standard.
- **Reuse and Minimality** — report missed reuse, unnecessary work, and unexplained differences from comparable work. For each violation, name the affected location, existing reusable resource or comparison, evidence, and actionable correction; link its inline finding when present. Report standards violations under Standards rather than duplicating them here. Render the structured minimality evidence required by [review-publishing.md](../directions/review-publishing.md), including both verdicts, approved scope, and the logical change inventory; a bare no-findings statement cannot establish a pass. Encourage abstraction; abstraction alone or a single caller is not a minimality violation.
- **Relocations** — a change that belongs elsewhere goes in whichever section its priority earns, with the destination path in the bullet: "Move the null guard into `src/orders/order.service.ts:88` — every other caller needs it too." When the right home is a lower PR in the stack, say that instead and name `coding:commit --reorder`.
- **Not Anchored to a Line** — findings about deleted files, missing files, architecture, or anything GitHub cannot attach to a diff line. Unanchorable is not unimportant; never drop these. The finding's `subject` names the affected path; use `This PR` only when that field is null, because a blank or `null` label reads as a rendering fault rather than deliberate scope.
- **Not Reviewed** — excluded paths and any concern that could not run. The author is entitled to know the boundary of what was actually looked at.
- **Previous Reports** — include this section only when an issue reported before the immediately preceding review has a latest verdict that changed since that review. Add one bullet per changed issue, link its original report, and summarize the latest verdict and the evidence that changed it. Omit unchanged `still_applies`, `fixed`, and `does_not_apply` verdicts; this is a review-to-review delta, not issue history.

*Verdict* is the one section that is never dropped, and it carries its own heading so the closing alert is never read as part of the exclusion list above it. Close it with the verdict in one sentence.

`{{verdict_alert}}` is not a free choice. Resolve it from the **substantive verdict**, live CI, and declared human sign-off requirement, never from the submitted event. On conversation reviews the publisher appends the independent verdict and any trust caps separately so the CI result cannot obscure them. First matching row wins:

| Substantive verdict, and what happened to it | `{{verdict_alert}}` |
|---|---|
| `REQUEST_CHANGES` or red CI, regardless of pending evidence elsewhere | `CAUTION` — name what failed and what clears it |
| Pending CI without a known failure | `WARNING` — explicitly say the review is waiting for CI |
| CI not run without a known failure | `WARNING` — say no CI result exists: the expected checks were skipped, or no hosted check ran on the head at all |
| Green CI and `PASS` with a review trust cap | `WARNING` — name the evidence gap |
| Green CI and `PASS` without a cap | `NOTE` — say so plainly, name any required human sign-off still outstanding, and name anything to watch after merge |

A trust cap makes the review evidence incomplete; report the limitation in the verdict while retaining any concrete findings.
