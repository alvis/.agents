---
name: discover
description: "Answers every decision, explanation, and status question with an interactive board and discovers material unknowns before planning. Use for choosing between approaches, explaining anything, work status, blindspot passes, brainstorms, architecture and planning interviews, required pre-plan direction boards, reference semantics, disposable prototypes, readiness checks, finished-build accounts, or explaining recorded decisions or an ADR a change proposes."
requirements:
  model: capable
  effort: deliberate
---

# Discover

<purpose>
Reduce consequential uncertainty before it becomes an implementation assumption. This skill owns divergent exploration, a decision-ready evidence ledger, and converging on one approach under the [decide contract](directions/decide.md); domain skills own production artifacts, and implementing skills own application-source changes.
</purpose>

## Boundaries

<boundaries>
- Use for: every decision the user must make or approve, every explanation (asked or not, including the end-of-task summary), every status answer, explicit "blindspot pass" or "unknown unknowns" requests, unfamiliar code or domains, broad solution brainstorming, preferences the user can recognize but not yet articulate, a pre-plan direction review required by `essential:directions/plan.md#confirm-the-direction-and-architecture` or a multi-round interview, extracting semantics from a reference, disposable prototypes, readiness checks before planning, the standing of work already in flight, an account of a finished build for whoever has to merge it, the recorded decisions explained to someone new to the repository, and an ADR a change proposes explained to whoever must agree to it.
- Do not use for: fact-finding reports (`essential:deep-research`), metric-driven optimization (`essential:autoresearch`), or production UI design (`web:design`). Clear bounded implementation needs no exploratory discovery unless `essential:directions/plan.md#confirm-the-direction-and-architecture` requires a board.
- Never claim an unknown unknown has been found merely because it is plausible; record it as a hypothesis until evidence supports it.
</boundaries>

## Inputs and output

<inputs>
- **Required**: the problem, goal, or artifact to explore; `decisions` takes optional record selectors instead.
- **Optional**: a mode name; `--range` and `--only`, for `decisions` alone; `--persist`; explicit `--work-id`; the user's experience, confidence, references, hard constraints, and known unanswered questions.

Before creating or materially rewriting a project artifact, read the absolute `state.md` path injected by Essential. If unavailable, stop artifact writes and report the missing contract. Resolve the active work directory from that contract. Run the resolver normally, or with `--work-id` for an explicit user override or the identifier selected by Essential's work-stream lifecycle. Treat an existing match as a candidate and reuse it only when its charter owns the requested outcome. On `work_id_required`, a main-agent run follows that lifecycle to select an identifier and reruns without asking the user to approve it; a subagent returns the resolver payload unless it already received the resolved work ID and root. The main agent performs the contract's no-clobber bootstrap before the first persistent artifact.

Default to a conversational result. With `--persist`, `plan` mode, or a long-lived task, write the ledger to `state/discovery.mdcx` through `state_update` ([state-tools.md](../../references/state-tools.md)); each material finding also earns one appended `state/journal.mdcx` line from the main agent (a subagent returns the line as a reconciliation delta instead of appending it). Keep requested disposable prototypes under `artifacts/prototypes/<semantic-slug>/` and copied or summarized source material under `artifacts/discovery/`. Never modify application source.

For persistent discovery, follow `state-format.md` linked by the state contract. Register one `DSC` parent and every discovery leaf in root `state.mdcx`, through `state_update`, before writing the child. Keep the root as the complete task registry and make `state/discovery.mdcx` a reconciled child mirror with:

- `State role: child`, the resolved work ID, lifecycle status, and `Parent task: DSC`;
- `## Status` with the derived topology and local graph;
- `## Tasks` with the canonical marked table and full `DSC01` IDs; and
- the evidence ledger below as a separate section, never as task status.

Use `DSC01 → {DSC02,DSC03} → DSC04` when the work maps to capture, independent intent/system probes, then synthesis. Otherwise encode the smallest truthful linear or branching sibling DAG; never force this example onto a different dependency shape. Root and child task entities use the same immutable definition and mutable execution fields byte-for-byte at reconciliation. After each status transition, update the child, reconcile the complete root registry, re-read the root task definitions when immutable definition fields changed, and read `state.mdcx` and `state/discovery.mdcx` directly to determine runnable/ blocked tasks, owner, and next action from their task entities; proceed on that reading — there is no separate validation step. Only the main agent edits root state.

Name temporary review files, including non-HTML disposable prototypes, under `essential:references/naming.md`. For a decision, explanation, or status answer, and whenever structured comparison or preference capture would be easier to understand interactively, follow [presentation](directions/presentation.md). Generated HTML is a temporary review surface, not a durable deliverable: always create it in a collision-safe OS temporary directory and discard it after its decisions and annotations have been transferred. A persisted discovery ledger may record the temporary path and extracted decisions, but must not treat the HTML as long-lived evidence.

The evidence ledger uses these fields:

| ID  | Kind | Statement | Source or evidence | Decision impact | Reversibility | Disposition | Owner |
| --- | ---- | --------- | ------------------ | --------------- | ------------- | ----------- | ----- |

`Kind` is one of `intent`, `observed`, `inference`, `unknown`, or `assumption`. An accepted assumption must be low-impact, reversible, and have a recheck trigger. A material unknown must be resolved, explicitly deferred with an owner, or marked blocking.
</inputs>

## Workflow

<workflow>
1. **Capture the starting map.** State the goal, requested deliverable, why it matters, what the user already knows, their familiarity with the codebase or domain, known questions, hard constraints, and supplied references. Ask only when a missing answer changes which discovery mode is appropriate.
2. **Resolve exactly one mode.** A mode the request names, such as `/discover interview …`, wins. Otherwise map the trigger first: a decision → `options`, converging under the [decide contract](directions/decide.md), or `plan` before planning; an explanation → `blindspots` (domain explainer or concept primer), `decisions`, or `implementation`, and an end-of-task summary → `implementation` when the task built a change, otherwise the explanation mode that fits; a status answer → `state`. A request that needs both an explanation and a decision is `options`, and the explanation opens the board. Else infer the mode from the request:
   - `blindspots`: missing constraints, failure modes, history, or integration surfaces may change the problem;
   - `options`: the problem is understood but the solution space is too narrow or too broad;
   - `interview`: the user holds material intent or preferences not yet stated;
   - `plan`: the user wants to be interviewed toward an implementation direction or architecture, or `essential:directions/plan.md#confirm-the-direction-and-architecture` requires a board;
   - `reference`: a codebase, document, site, image, or example defines the desired semantics more precisely than prose;
   - `prototype`: the cheapest way to learn is a disposable artifact and the user has authorized creating it;
   - `readiness`: existing evidence needs a plan/implementation go-no-go check;
   - `state`: the unknown is where work already in flight actually stands — `/discover state <path>` renders the typed state tree's dashboard when one holds the work, else a board from labelled evidence;
   - `status`: only when named, as in `/discover status` — a Kanban glance at the current workstream's tasks when this session started or resumed one, otherwise at every live workstream by phase;
   - `implementation`: a change is built and someone else has to understand what it departed from before they can merge it;
   - `decisions`: someone new to the repository needs the decisions it already rests on — human-approved ADRs and agent-recorded local decisions — explained, or someone must understand an ADR a change proposes, and what it changes elsewhere, before agreeing to it.
3. **Load only the selected mode reference** and execute it:
   - [blindspots](directions/blindspots.md)
   - [options](directions/options.md)
   - [interview](directions/interview.md)
   - [plan](directions/plan.md)
   - [reference](directions/reference.md)
   - [prototype](directions/prototype.md)
   - [readiness](directions/readiness.md)
   - [state](directions/state.md)
   - [status](directions/status.md)
   - [implementation](directions/implementation.md)
   - [decisions](directions/decisions.md)
4. **Update the ledger.** Preserve provenance. Move an item between kinds only when evidence or a user decision justifies it; do not collapse inference into observed fact. Record rejected alternatives and why they were rejected when they would otherwise be rediscovered.
5. **Choose the next probe or stop.** Continue only when another cheap probe can resolve a material unknown. Stop when all material items are resolved, explicitly deferred with an owner, or blocking; remaining assumptions must be low-impact and reversible.
6. **Route the result.** Recommend exactly one next owner: another discovery mode, convergence under the [decide contract](directions/decide.md), `specification:spec-code`, `specification:plan-code`, `web:design`, an implementing skill, execution-plan formation under `essential:directions/plan.md` after a `plan` round marked ready, or stop. Pass the evidence ledger and artifact paths without rewriting them as certainty.
7. **Present interactive results.** For a decision, an explanation, or a status answer, or when presentation criteria are met, choose the most suitable directional action from the presentation reference (including the plan/implementation/change lifecycle actions). Write a JSON data file, never HTML: the renderer owns every byte of the page, so what is authored here is content and the shape it takes, and there is no markup, stylesheet, or script to hand-write. Before composing:
   - **Check `references/features.md`** — the Floor features are mandatory; the Menu is a shelf of proven devices, never a completeness requirement.
   - **Build a coverage map**: list every ledger finding, unknown, stream, and decision, and assign each to a section. Content that fits no block type goes in prose rather than being dropped — never lose ledger content to satisfy the catalog.
   - **Write for a cold reader**: the board [stands alone](directions/presentation.md#a-board-stands-alone) for someone who has seen none of this session, its sources, or its reviewer files, so list every code, ID, and acronym the board uses and where each is defined, and give every item to decide or result reported its visible case.
   - **Settle the ideas before the questions**: write each recommended answer with its real reason, and let the reasons that repeat become the board's [principles](directions/presentation.md#questions-group-under-principles). Mark what follows from one, what stays the reader's call, and what undoing each answer costs.
   - **Compare answers in a picture**: give every question whose answers need describing [one picture](directions/presentation.md#described-answers-are-compared-in-a-picture) showing them side by side, and a board about a system a `map` showing where each question lands.
   - **Leave the theme alone** unless the board belongs to a companion set or must carry a product's palette; colour already says [where an answer stands](directions/presentation.md#shared-theme-contract).
   - **Design within the block vocabulary.** Section order, block choice, and the shape of each block are yours to design for the content at hand — approach it like a design lead, not a form-filler. The boards under `examples/data/` are the working catalogue of what the blocks can be asked to do. Where a card carries a real decision with alternatives, render the option set with reasons and a badged recommendation — never a bare accept. Then render the board, which is self-contained and makes no network request:

   ```bash
   bun --install=force run scripts/render-page/cli.ts <timestamped-board>.json -o <timestamped-board>.html   # one board
   bun --install=force run scripts/render-page/cli.ts --set run.json -o <dir>        # a set, cross-linked
   ```

   Present the rendered file as [presentation](directions/presentation.md#present-the-board) orders. Capture the user's answers and section annotations in the page's single generated prompt and transfer them back to the ledger.
8. Run the verification below. Fix a failed check and repeat until it passes or a concrete blocker remains.
</workflow>

## Verification

<verification>
- Every consequential claim is labeled and carries evidence or an explicit user source; hypotheses are not reported as facts.
- No application source changed. Every prototype is visibly disposable; non-HTML prototypes are contained inside the active work's artifacts directory and generated HTML is contained inside a collision-safe OS temporary directory.
- Every material unknown has a disposition and owner; every accepted assumption is low-impact, reversible, and has a recheck trigger.
- The recommended next owner receives the ledger and all artifact paths.
- Any HTML result is stored under the OS temporary root, supports annotation of every user-facing section, and exposes exactly one live prompt intended for replying to the LLM coder.
- Parity self-check against the ledger: every finding, unknown, stream, and decision appears on the board or in an explicit scope-cuts note — nothing silently dropped. Every recommendation-bearing card captures a response (options with a badged recommendation where alternatives exist; accept otherwise; note everywhere), and each response feeds the generated prompt. Walk the Floor checklist in `references/features.md` before shipping.
- Every board that asks the user to decide or approve, on the board itself or through a question that points to it, passes a cold read before it is presented; for any other board, including one whose only questions are notes or follow-ups, read the data yourself for the same gaps instead. For a cold read, hand only the board's JSON or rendered page path to a fresh read-only reviewer with no session context, such as a new subagent given that path and nothing else, launched as a cold read under `essential:directions/delegate.md#select-model-and-effort`; it returns `ok`, or `blocked` with the absolute path of a temporary file listing every term, ID, and question it cannot understand from the board alone, every quantity-driven idea lacking a demo that meets [the demo contract](directions/presentation.md#an-abstract-idea-is-explored-not-only-told), every principle no reader would reject, every question marked `follows` whose recommended answer the principle alone does not settle, every `undo` that rates an answer easier than the board's own text supports, and every `noPicture` that does not say what a picture would fail to show, and where each appears. Fix the data, re-render, and give the new board to another fresh reviewer, for at most three reads in all: the first, and one after each of two fix rounds. When the third read still lists items, report them instead of presenting the board as standalone. Where no fresh reviewer can be started, read the JSON yourself as if cold and report that the pass was not independent. The renderer's own refusals are a floor under this pass, not a substitute for it: they check that a label is present and allowed, never that it is true.
- Every converged decision passes the [decide contract](directions/decide.md).
- Validate the Essential plugin and run repository policy plus trigger checks.
</verification>

## Completion

<completion>
Report the selected mode, starting point, material unknowns found or resolved, accepted assumptions, decisions and rejected alternatives, persistent workspace when any, readiness verdict (`ready`, `more-discovery`, or `blocked`), and the single recommended next owner. Return explicit final paths generated or materially rewritten as `generated_files`; the main agent reconciles overviews. Each writer keeps its own work Markdown inside the target state root within `essential:references/output-manifest.md` as it writes. Runtime trigger behavior is reported as exercised only when an executable evaluation actually ran.
</completion>
