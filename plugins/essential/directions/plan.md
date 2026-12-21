# Making plans

<purpose>
Read this direction before creating, revising, or presenting any plan. A plan may be a short conversational sequence, a persisted handoff, a task graph, or a commit/PR structure. Domain directions may add detail; they do not replace the minimum contract below.

<IMPORTANT>
A plan is a route through authoritative truth, not another home for that truth. Read the current contract, decisions, execution state, and evidence first. Link to their owning files instead of copying details that can drift. If a required source is absent or contradictory, name the gap and route it to its owner; do not invent a coherent-looking plan around it.
</IMPORTANT>
</purpose>

## Scale the plan to risk

<sizing>
Use the lightest process that still protects the outcome. Low-risk, reversible, well-bounded work can proceed after a concise goal, scope, and assumption check, followed by proportionate validation. Add the material-work details below when a wrong choice would waste substantial work, the blast radius is unclear, the change is difficult to reverse, or the outcome carries consequential product, security, data, financial, operational, or user-visible risk.

Validation depth follows the risk and claims; ceremony cannot substitute for evidence. [ALLAGENT.md](../hooks/ALLAGENT.md) owns mandatory gates and changed-premise handling.
</sizing>

## Shape the plan before presenting

<shape>
A subagent planner returns its removed items, precedents, and architecture draft to its assigner, who asks the user under [subagent.md](subagent.md).

### Cut to the core

Every plan delivers only the core work that achieves its Goal and Requirements. After drafting, try to remove each task, deliverable, file, abstraction, dependency, and check under the [need test](../references/working-attitude.md#choose-the-first-sufficient-option). Record every removed item under Out of Scope. Before presenting, ask the user in one multi-select question that follows [questions.md](questions.md) which removed items to add back, splitting it into consecutive questions only when the harness caps options and asking a single item as yes or no; restore each chosen item as a task and record the user's decision on the rest. Skip the question when nothing was removed or the user already excluded every removed item. Items excluded by a charter, specification, or accepted decision need no question.

### Follow precedent

For material work, gather precedent before designing through each installed `<plugin>:research` skill the work touches, as [`essential:plan`](../skills/plan/SKILL.md) runs them. Where no researcher covers a domain, search the same repository for how similar work was carried out: first the local qmd index's `docs` collection under [local retrieval](../references/local-retrieval.md) and past streams through `state_find` ([state-tools.md](../references/state-tools.md)), then version-control history and merged pull requests touching the affected paths, sibling modules of the same kind, and their tests. Build the design on that precedent, list it under Context's **Precedents**, and state the reason for any departure.

### Confirm the direction and architecture

Before finalizing an execution plan, inventory the cumulative delivery using [logical change units](../references/working-attitude.md#logical-change-units). Run [`essential:discover plan`](../skills/discover/directions/plan.md) when the task is a [large delivery](../references/working-attitude.md#large-delivery) across code, instructions, and documentation. The board settles direction before work starts; a domain workflow may add a second direction gate on the built draft for the same trigger, such as `coding:directions/staged-delivery.md`, and a plan for such work schedules that gate rather than replacing the board. It also schedules the domain's finalization of the approved draft, such as that direction's peel-off and drift check, as tasks that name it, so finalization planned in a later round or stream still routes through it. Run the same review for every creation or change of architecture, regardless of count: component responsibilities, boundaries, relationships, dependencies, or data and control flows. Count the approved task across commits and planned slices. Reassess when scope changes; if execution crosses either trigger, pause dependent work until the review is complete.

When neither trigger applies, material work that adds or restructures code or file layout still needs the user's confirmation of its proposed structure before the plan is presented. Reuse an already confirmed Discover round only while its scope and direction match; otherwise ask whether the user wants visual rounds through [plan mode](../skills/discover/directions/plan.md), and use [questions.md](questions.md) if they do not. Show an example affected-path tree marking new and changed paths and representative code following precedents, including key types, signatures, and a call site. Revise until the user confirms a round without changes; after three unconfirmed rounds, ask whether to reopen Goal or Requirements, keep refining, or explicitly confirm the latest draft, recommending reopening.

Each required review presents a rendered Discover board with the intended outcome, proposed implementation steps showing what will be built or edited and how it will be checked, rather than only discovery or planning phases, an affected-path tree marking new, changed, and removed paths, and representative implementation sketches. Before rendering, inspect every affected path in the current tree: mark an absent path to create as new, an existing path to edit as changed, and an existing path to delete as removed; set each child's status independently when parent and child or sibling classifications differ, because tree statuses inherit. Show key types, signatures, and a call site for code when applicable; show illustrative instruction or document content for content-only work. Architecture creation includes a proposed architecture diagram explaining the structure and affected relationships or flows; a change also includes a diagram of the relevant current architecture. Follow repository precedents, and keep the board concise when the direction is already understood. If a required board cannot be rendered and presented, report the blocker and do not finalize the plan.

Ask the user to confirm or change the proposed direction through a required board. Reconcile answers and notes into the discovery ledger, revise and repeat until the user explicitly confirms a round without changes. A readiness choice confirms only the material the user actually answered; untouched recommendations remain open and cannot stand in for confirmation. A previously ready round can be reused only while its reviewed scope and direction still match. After three unconfirmed rounds, ask whether to reopen Goal or Requirements, keep refining, or explicitly confirm the latest draft; recommend reopening, because persistent disagreement usually concerns the goal. Record the confirmed architecture under Direction, or `Confirmed architecture: not applicable — <reason>` for material work without architecture change. Board confirmation settles the proposed direction; form the execution plan and present it for approval in the same turn.
</shape>

## Required ingredients

<ingredients>
Every presented plan, including main-agent, delegated, conversational, and sample plans, uses the headings below in order, with an emoji prefix on each main section heading. Keep small plans concise; do not create a plan artifact for formatting alone. When another artifact owns an ingredient, give its exact path and only the summary needed to navigate it. Progress checklists are not plan presentations.

### 🎯 Goal

State what improves, for whom, and the end state the work will achieve or a verifiable outcome when no clear end state exists. Every work item needs an improvement; completing its tasks is not itself the improvement. Name acceptance evidence without inventing numerical metrics. Link the authoritative charter or specification when one exists.

### 🧭 Context

Include these labeled entries and any other context needed to understand the plan:

- **Current Scenario** — explain in plain language how things behave today and what would happen if the planned work is not delivered.
- **Current state** — a brief, revision-aware status and the immediate next action or blocker.
- **Related decisions** — zero or more record items, one per directly related decision. Each summary uses at most 19 words, excludes decision detail, and links the file containing the full decision.
- **Related recent work** — zero or more record items, one per directly related work record. Each summary uses at most 19 words, excludes decisions, and links the file containing the full journey.
- **Precedents** — for material work, zero or more record items, one per similar past change found under [Follow precedent](#follow-precedent). Each summary uses at most 19 words, says whether the plan follows or departs from it, and links the commit, pull request, or path. Use `None — no similar work found` only after searching.

- **Assumptions** — a separate numbered list with stable assumption IDs, falsifiable statements, and task IDs that verify each through a documentation check or focused code test. Distinguish accepted assumptions from unknowns and defaults. Schedule verification before dependent work; already verified assumptions cite their task and evidence.
- **Known issues** — a separate numbered list with stable issue IDs and task IDs that rectify each. Verification alone does not discharge a corrective obligation. If correction is outside the plan's authority, name its owning task and blocker before presenting the plan as executable.

Exclude records that are merely adjacent to the plan. Use `None` for an empty assumption or issue list; never invent entries. If verification disproves an assumption, record the result, map the resulting issue to corrective work, and follow change control before dependent execution.

Under each related-record label, use `None — no directly related record` only after checking the applicable authority; never create a placeholder file to satisfy a context line.

### 📋 Requirements

List observable conditions the outcome must satisfy. Preserve identifiers from the authoritative contract so execution and verification can cite them.

When concrete deliverables are already established during planning, list them under an **Expected Delivery** subsection. This subsection supplements other requirements; it does not replace or restrict them. Omit it when no deliverables are established rather than inventing commitments.

### 🚧 Boundary

Name what is inside the plan and any limit on authority, time, systems, data, or validation that changes execution; Out of Scope owns what is excluded. Reference Context's assumption IDs when they constrain the boundary instead of restating them.

### ✂️ Out of Scope

List only items that were in the draft or the request and then removed under [Cut to the core](#cut-to-the-core), or that the user, a charter, a specification, or an accepted decision explicitly excluded. Never list work nobody proposed: naming it spends review attention and invites it back into scope, so the list stays no larger than what was drafted or asked. One line each: the item, why the outcome does not need it, and its disposition — the user's `declined` or `deferred to <owner>`, or `excluded by <link to the authority>`. Write `None — nothing removed` when empty.

### 📍 Working environment

Name the working directory and version-control arrangement, such as a separate jj workspace, Git worktree, or explicitly selected current checkout. For a Git-backed repository, declare proposed working refs as `Branch(es): <names> (git)` or `Bookmark(s): <names> (jj)`. List one or more comma-separated names, plain or individually wrapped in inline code; the VCS marker must match the field. Include every proposed ref when the work spans multiple PRs. Each name must follow [branch naming](../references/naming.md#branch); a repository without Git backing needs neither entry. Distinguish current directories and refs from proposed ones until creation is verified; name the intended base when relevant. Follow [workspace selection](establish-work-stream.md#select-the-workspace) before dependent work. This section is presentation metadata: retain it in immutable approval evidence, omit the entire section from saved root `plan.mdcx`, and keep necessary workspace anchors in their canonical state locations under [approved-plan persistence](approve-plan.md).

### 🗂️ Tasks

Present every active task and every task changed since the last approved plan with these columns. Keep unchanged terminal history in the canonical registry; link to that registry and the approved snapshot instead of repeating its rows in a growing plan:

```markdown
| ID | Description | Status | Delivery role | Agent | Model | Effort | Review | Change |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
```

Use stable IDs and the canonical statuses in [state-format.md](../references/state-format.md#task-identity-and-tables). Keep descriptions at most 19 words so the overview remains scannable. Assign every row to `EXPLORE`, `IMPLEMENTATION`, `REVIEW`, or `FOLLOWUP`. Render each nonempty checkpoint as a level-three heading with its own table; omit empty checkpoints. This grouping applies to human and agent delivery alike. Checkpoints never alter task dependencies or the canonical registry's single nine-column table; [orchestration.md](orchestration.md#gate-each-checkpoint) gates each transition between them.

Name each delivery agent's role and name, including future owners. Distinguish planned settings from observed execution. Select the task's portable Model Tier and Effort under [delegation](delegate.md), then record the supported native model and effort values in the table. Resolve inherited settings from runtime information or the active harness configuration before dispatch; an unexposed value is `unavailable` with its reason, such as `unavailable — human owner has no AI runtime`. Record observed settings when execution begins, including differences from the planned assignment, without rewriting the approved snapshot. Verify both skill minimums against observed settings separately; an assignment does not confer eligibility.

#### Declare reviews

Decide upfront which tasks get an independent review and what it checks, and record that in each row's `Review` cell. Review a task only when a mistake in it would be expensive to repair later: later tasks build on it, it is a public interface or a contract others consume, it changes data shape or persisted state, it changes architecture or crosses a component boundary, it touches a security or permission boundary, or it is hard to reverse once published. Mark every other row `—`; the implementor's self-check and the workflow's gates cover it.

Fill the cell with the focus codes the review covers. Each code files its findings in the named [review area](../references/reviews.md):

| Code | Checks | Area |
| --- | --- | --- |
| 🧭 | Direction adherence to the approved plan, specification, and decisions | `alignment` |
| 🏛️ | Architecture soundness: boundaries, dependencies, and data and control flows | `quality` |
| ♻️ | Reuse: no re-invented helpers or duplicated logic | `quality` |
| 🐞 | Correctness, including edge cases | `correctness` |
| 🔒 | Security: trust boundaries, data, and permissions | `security` |
| 🧪 | Test sufficiency | `testing` |
| 🧹 | Code quality and lint results | `quality`, `style` |
| 📝 | Documentation accuracy | `docs` |

Run a declared review once its task is done and before any dependent task starts, so a costly mistake is caught before other work builds on it; a task with no dependents may fold its review into the delivery's integrated review. The reviewer examines only the declared focus and reports any P0 or P1 problem it notices outside it without searching for one. Declared reviews add to every review a workflow gate requires, such as publication, and never replace one; those gates reuse matching declared-review evidence instead of repeating it. Select each reviewer under [Select a reviewer](delegate.md#select-a-reviewer).

Identify the last approved plan by revision or content hash and compare every row against that snapshot, never an unapproved draft. Mark `new`, `unchanged`, or `changed`; changed rows name fields and before/after values, including status, role, agent, model, effort, and review changes. With no approved baseline, mark all rows `new`. If an existing baseline is inaccessible, state `comparison unavailable` and the missing source instead of inventing deltas. Retain cancelled and superseded rows. Revisions removing or replacing mapped work must update affected assumption and issue references and required obligations together.

### 🛠️ Direction

State the route by task ID: dependencies, verification at each meaningful boundary, and stop or pivot signals. Name applicable skills beside the tasks and agents that use them; do not assign every skill to every agent. State when a task needs no skill. Link material choices to their decision records; do not reopen accepted decisions in the plan. For material work, include the **Confirmed architecture** from [Confirm the direction and architecture](#confirm-the-direction-and-architecture).
</ingredients>

## Material-work additions

<additions>
Where the risk warrants it, add only these details to the ingredients above. Adapt them to the domain and omit categories the work does not touch; role and workflow contracts determine who accepts the plan and when execution may begin.

<report>

- Under Boundary, cover relevant failure modes, permissions, and validation limits, referencing Context's assumptions.
- Under Direction, name the evidence that validates each material step and the rejected alternative for each material choice, with its reason in one clause.
- At the end of the plan, list only blocking questions whose wrong answer would throw work away, with a recommended default; write `0 — none` when there are none.

</report>
</additions>

## Truth ownership in work state

<ownership>
For a lifecycle-managed work stream, the shared ingredients are distributed without duplication:

- `goal.mdcx` supplies Goal, Requirements, Boundary, and Out of Scope through the charter link;
- root `state.mdcx` task definitions, assignments, status, and dependency edges supply Tasks and execution order under [the state contract](../references/state.md);
- root `plan.mdcx` supplies approved Direction and remaining detail; and
- root status plus links to `decisions/` and `state/journal.mdcx` supply Context.

Non-authoritative detail such as `state/plan.mdcx` may expand an existing task ID, but it cannot redefine any shared ingredient. [Complete-plan reads](../references/state.md#complete-plan-reads) defines ownership across the three canonical files. [Approved-plan persistence](approve-plan.md) preserves unrestricted full approval evidence and bounded projections; current execution belongs in the registry. Never measure or limit the plan presented to the user. Follow the state lifecycle for ownership, revisions, and approval.
</ownership>

## Act on approval

<approval>
Approval of a presented plan authorizes its execution, including the commits and pull requests it names: start the first runnable task in the same turn, after [approved-plan persistence](approve-plan.md) when it applies. Never ask for that approval again or end the turn on it; pause only at a blocker, or at a decision or gate the plan or its workflow names.
</approval>

## Revision and verification

<revision>
When evidence changes the route but Goal, Requirements, Boundary, and Out of Scope remain fixed, the owning workflow may authorize a Direction adjustment without operator approval. Record that adjustment in mutable `state/` detail keyed by existing task IDs, link it from `state.mdcx`, and journal its reason; preserve the approved remainder under [complete-plan reads](../references/state.md#complete-plan-reads). Surface any proposed contract change to its owner before continuing.

Before handing off, approving, or executing a plan, check these sections in order with emoji prefixes, an explicit improvement and evidenced outcome, and executable scope, dependencies, verification, and stop conditions. Check every assumption's verification task and every issue's corrective task, complete task rows and checkpoint groups, description lengths, Review cells drawn from the [focus codes](#declare-reviews), native delivery settings and their provenance, accurate approved-baseline changes, and task-specific skills. Check that Out of Scope lists only drafted, requested, or explicitly excluded items, each with a disposition, and that material plans list Precedents and a Confirmed architecture or its not-applicable reason. Verify the [direction review](#confirm-the-direction-and-architecture) against the current scope and its explicit user confirmation before treating the execution plan as final. Verify that Current Scenario explains today's behavior and non-delivery consequences, Expected Delivery preserves established commitments, context is current, links resolve, records are directly related, and each record summary is at most 19 words. Semantic quality remains the planner's and reviewer's responsibility; structural guards do not prove it. Hook feedback requires rereading this direction and presenting the corrected plan; an acknowledgement does not resolve rejected plan content.

Before presenting a plan that a work stream will persist, check it yourself against what [approved-plan persistence](approve-plan.md) projects, so the approval saves on the first pass: every required heading from Goal through Direction is present once and in order; each Tasks table has the nine columns above with a stable ID and a named Delivery role on every row; a row the registry does not hold yet is `planned` or `working`; a cited requirement or scope item you reworded ends with its `(<id>)`; and Goal through Out of Scope, and Direction with the unnamed sections, each stay well under the [work-Markdown limit](../references/output-manifest.md) once saved, while the task registry is exempt. This is your judgment before presenting, never a gate on presenting: a format problem it misses comes back after approval as a finding you repair without asking again, and an oversized projection saves with a warning to condense it.
</revision>
