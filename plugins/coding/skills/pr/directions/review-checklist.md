# Review checklist and finding schema

<purpose>
Load this from the *Review* step of `coding:pr review`. `coding:standards/code-review/` owns evidence eligibility, settled dispositions, and stopping rules; `coding:directions/review.md` applies them across areas. This file adds what is specific to reviewing a PR diff.

Qualify blockers under the standard's evidence-based feedback rule (`CRV-FDBK-01`) before recording them or assigning blocking priority. Work beyond the minimum sufficient solution and unexplained differences from comparable existing work remain reviewable standard violations: identify the removable work or comparable artifacts, establish applicability, and explain the concrete cost. Parser acceptance alone does not establish supported input. Encourage abstraction; do not flag abstraction alone or count callers as proof of unnecessary complexity.
</purpose>

## Depth

<depth>
Scale reading depth to the size zone: green reviews line by line, yellow leads with the key areas then goes line by line, and red leads with architecture and goes line-level only where it matters. A black PR first proves that it is one genuinely self-contained unit, such as a large-area edit or rename, then receives a full review whose depth is not capped solely by size. Human verification tasks do not control review depth or the AI review event. Depth controls investigation; the shared evidence threshold controls findings.

Before approving a black-zone PR, require specific Risk, Test plan, and Why this size evidence in its canonical body. The later human verification task belongs only in the ready PR description; it does not cap the AI verdict.

Publish every qualified P0 through P3 finding; ranking decides their order, not their eligibility. P4 is the sole capped level — [review-tone.md](review-tone.md) publishes the five highest-ranked and counts the rest in the overall body. Specific speculation may be a non-blocking `thought`: label the uncertainty and state that it is not a request. Questions, notes, praise, and optional suggestions remain available with context appropriate to their claims. Unsupported hypotheticals never become blocking priorities, chores, required tests, or approval caps.

One finding per problem, at the highest priority that applies. The same mistake in eight places is one finding on the clearest instance, noting that it applies throughout.
</depth>

## Checks worth reading outside the diff for

<context-checks>
These are the findings a diff-only reader cannot make, and they are usually the most valuable ones in the review:

- **Does it really work as intended?** Trace every stated goal and behavioral requirement through the implementation, callers, failure paths and edge cases realistic under `coding:standards/universal/rules/gen-safe-04.md`, and tests. Exercise or otherwise prove the relevant runtime path when static reading cannot establish behavior. Report behavior that only appears to work on the happy path when the missing path is realistic; finding none is a valid result.
- **Is this the best solution?** Apply `essential:references/working-attitude.md`. Search the repository before accepting new code, content, tests, helpers, types, fixtures, utilities, or constants. Reimplementing an available equivalent is a finding. Encourage abstractions that clarify responsibilities or enable reuse.
- **Is this the right place?** A correct change in the wrong location is still a finding. Watch for a guard repeated at every call site that belongs in the callee, validation in a controller that belongs in the domain layer, a constant copied locally that belongs in shared constants, and a symptom patched downstream of the function that actually produced the bad value. Propose the destination by exact path in `alternative`, and explain what moving it buys — usually that the other callers get the fix too. Root-cause-versus-symptom placement is P1, because the bug stays live everywhere else; ordinary layering misplacement is P2. When the right home is a lower PR in the stack, say so and point at `coding:commit --reorder`, which owns reparenting; never reshape history from here.
- **Callers of what changed.** Follow a changed signature, return shape, or thrown error into its actual call sites. A caller that now receives `undefined`, ignores a new error, or breaks on a renamed field is a verified finding — anchor it to the changed line that breaks it, and name the call site in the body.
- **Siblings the new file should resemble.** Open the files with the same role in the same directory and compare naming, parameter and return shape, error, log, retry, and cache behavior. Unexplained divergence from an established local pattern is the most common real finding in a PR review.
- **Scope against the approved task.** Audit the checked-out delivery under `essential:references/working-attitude.md#logical-change-units`; report unmet requirements and additional work.
- **Read the linked specification before grading alignment.** A resolvable spec makes `goal_spec_alignment: skipped_unknown` unavailable: confirm every deviation from it is captured under Additional Notes, and raise each uncaptured deviation as an unanchored merge-blocking chore. Treat an unticked `- [ ] Specification deviations approved:` task in Verification as the same process chore owed against the PR body — the deviations it records stay unapproved until that task is ticked.
- **Does it follow every applicable standard?** Review file placement against `file-structure/`, behavior and APIs against `universal/` and `function/`, tests against `testing/`, docs and comments against `documentation/`, and each changed language against its language-specific standard. Cite the exact rule for a violation.
- **Can anything be removed without changing the result?** Flag code, content, tests, helpers, wrappers, assertions, or repeated prose whose removal leaves required behavior and readability unchanged; abstraction alone is not evidence of removable work. Repetition is justified only when it materially improves readability or preserves a required boundary.
- **Can the code be clearer, and do its checks prove what they claim?** Perform the mandatory semantic passes in `coding:directions/review.md`; report their coverage limits and assign findings to their owning areas.
- **Secrets and trust boundaries the diff introduces.** Any token, credential, internal hostname, or widened trust boundary entering the repository in this diff. Text only [presumed to hold a sensitive value](../../../standards/code-review/write.md#presumed-sensitive-text) (`CRV-FDBK-04`) is omitted entirely.
- **Docs the change makes wrong.** Read the README, API doc, or example the changed surface belongs to, and flag it when the diff contradicts it.

`style` reports only what the candidate scan surfaced plus naming-policy gaps, each with its rule id. Never run project lint — `coding:lint` owns that.

Record the delivery audit under [Minimality evidence](review-publishing.md#minimality-evidence). Reuse task-delivery evidence only when its bindings still match.
</context-checks>

## Finding schema

<schema>
Record each finding as:

<report>

```yaml
findings:
  - path: <repo-relative path as it appears in the diff, or null when the finding anchors to no line>
    line: <line number in the head revision, or null wherever path is null>
    side: RIGHT | LEFT, or null wherever path is null
    start_line: <first line of a multi-line range, or null>
    subject: <what the finding is about, for an unanchored finding: a repo-relative path, or null for the PR as a whole>
    concern: alignment | correctness | security | quality | testing | docs | style | process
    priority: P0 | P1 | P2 | P3 | P4 | null
    kind: question | thought | note | chore | praise | null
    title: <concise raw title without marker or template markup>
    body: <raw explanatory body without marker or title wrapper>
    evidence: <context supporting the comment's claims; for a blocker, governing source with a brief explanation, supported trigger or structural applicability, revision-bound proof, and concrete impact>
    alternative: <exact path this change belongs in instead, or null>
goal_spec_alignment: matches | diverges | skipped_unknown
spec_deviations: captured | missing | skipped
intent_behavior: matches | diverges | skipped
standards_alignment: matches | diverges | skipped
reuse: no_missed_reuse | missed_reuse | skipped
minimality: <structured assessment under review-publishing.md>
not_reviewed:
  - path: <path>
    reason: <binary, generated, vendored, deleted, or too large>
```

</report>

`title` and `body` are the authoritative raw finding. Render them through the selected review template only while assembling a GitHub payload. Retaining raw fields lets failure recovery move an unanchored finding and render it into the overall body without copying inline-only markers or markup.

- `path` and `line` must come from the changed-line map. A finding rooted in unchanged code anchors to the changed line that causes it.
- A finding that anchors to no line is posted in the body's *Not Anchored to a Line* section, and every anchoring field goes null together: `path`, `line`, `side`, and `start_line`. They describe one anchor between them, so a surviving non-null `side` would assert a diff position the finding does not have. Null is the only alternative to a real anchor: inventing a plausible line to satisfy the schema is how a merge blocker ends up attached to code that has nothing to do with it.
- `subject` carries identity where `path` carried anchor, and only the anchored case lets one field do both jobs. A deleted or missing file has a real path and no line to point at; a rebase `chore` has neither. Set `subject` to that path where the finding is about a file, and leave it null only where the finding is genuinely about the PR as a whole — the body renders a null `subject` as `This PR`, which is a lie about a finding that actually names a file.
- `side` is `RIGHT` for added lines and `LEFT` for removed ones; most findings are `RIGHT`. `start_line` opens a multi-line range and must be below `line` on the same side — use it when the problem is a block, not a line.
- `priority` is about consequence, not effort: **P0** breaks correctness, security, or data integrity; **P1** violates a standard or will cause a real defect; **P2** is maintainability or design; **P3** is optional polish; **P4** is trivia. It drives the verdict. A race, edge-case, or failure-path finding receives a priority only after passing `coding:standards/universal/rules/gen-safe-04.md`; below that bar it is a `kind: thought`, and a transient window the [transient-window rule](../../../standards/code-review/write.md#transient-windows) (`CRV-FDBK-03`) excludes is omitted entirely.
- `concern` is what the finding is about. Every value but `process` grades the code; `process` is the one that does not, and it exists so a `chore` — which demands a step the author owes rather than a change to the diff — has somewhere honest to sit. Every `chore` is `process`, and nothing else is.
- `kind` classifies a comment that makes no priority claim: `chore` for a process step the author owes before merge, `question` where intent is genuinely unclear, `thought` for a non-blocking idea that is explicitly not a request, `note` for a fact the author should know, `praise` where the work is genuinely good.
- Exactly one of `priority` and `kind` is non-null. A comment that claims a consequence carries a priority; one that does not carries a kind. [review-tone.md](review-tone.md) selects the marker semantics and [inline-review.md](../templates/inline-review.md) owns their rendering through [review-publication.ts](../scripts/review-publication.ts), so this field decides the marker and no judgement is left at render time.
- `chore` is the one kind that blocks merge, because it demands an action even though it grades nothing. An outstanding `chore` drives the verdict exactly as a P0 or P1 does; every other kind leaves the verdict untouched.
- `evidence` is mandatory and follows the evidence-based feedback rule (`CRV-FDBK-01`): blockers need governing source, applicability proof, and concrete impact; non-blocking feedback needs specific context, support for factual claims, and explicit uncertainty where relevant. A question or praise needs no invented violation or failure impact. Briefly explain any cited rule ID. Reopened findings also cite the new evidence invalidating the prior disposition, as required by the settled-finding rule (`CRV-FDBK-02`).
- `alternative` carries a real path, not a direction. "Move this to the service layer" is not actionable; `src/orders/order.service.ts` is. Leave it `null` unless a better location was actually found.
- `goal_spec_alignment` is `skipped_unknown` when no goal or spec can be resolved. Never infer a goal from the diff and then grade the diff against it.
- `spec_deviations` is `captured` when every deviation observed against the linked specification is recorded under Additional Notes, `missing` when one is not — each missing deviation is published as an unanchored chore — and `skipped` only when the PR links no resolvable specification.
- The other verdict fields summarize the corresponding mandatory checks; use `skipped` only when the concern could not be completed and name that blocker in `not_reviewed`.
</schema>

## When a concern cannot be finished

<unfinished>
Name it in the completion report and record the applicable trust cap per [review-publishing.md](review-publishing.md). Never present a partial review as complete, and never fill the gap by dispatching another reviewer.
</unfinished>
