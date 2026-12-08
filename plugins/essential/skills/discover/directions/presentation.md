# Presenting discovery results

<purpose>
Use an interactive HTML review surface when visual relationships, comparison, or in-context feedback will reduce ambiguity more than prose alone. HTML is required for a decision, an explanation, or a status answer, and when `essential:directions/plan.md#confirm-the-direction-and-architecture` requires a Discover board, and optional otherwise. When rendering or presentation is unavailable, a plan board follows that direction, a decision falls back to `essential:directions/questions.md`, and an explanation or status answer falls back to prose that names the board's file path. The board is never evidence by itself. The evidence ledger remains the source of truth after answers and annotations are transferred back.
</purpose>

## Choose a directional action

<actions>
| Discovery mode   | Directional action    | Best fit                                                                |
| ---------------- | --------------------- | ----------------------------------------------------------------------- |
| `blindspots`     | risk/context report   | Interacting risks, constraints, actors, or failure surfaces             |
| `blindspots`     | domain explainer      | An unfamiliar mechanism must become understandable before deciding      |
| `blindspots`     | blind spots           | A short request leaves its hard decisions to whoever reads it           |
| `blindspots`     | concept primer        | One idea must be learned well enough to ask a professional for it       |
| `options`        | ranked options        | Viable approaches or experiential directions need in-context comparison |
| `options`        | brainstorm spectrum   | The user should react to a deliberately broad solution space            |
| `interview`      | guided interview      | Several coupled questions need visible supporting context               |
| `plan`           | guided interview      | Each planning-interview round, closed by a readiness decision           |
| `reference`      | semantics map         | Terms, relationships, or observable behavior must map into the target   |
| `prototype`      | interactive prototype | A disposable interaction is the cheapest useful probe                   |
| `readiness`      | readiness check       | Evidence, assumptions, blockers, and the next owner need one view       |
| `readiness`      | plan review           | A drafted plan's judgment calls need user confirmation before hand-off  |
| `readiness`      | change walkthrough    | A finished change needs to be genuinely understood before it merges     |
| `state`          | project state         | Work already in flight, read from the state tree rather than retold     |
| `status`         | project state         | A Kanban glance: this session's stream by task, else every stream       |
| `implementation` | implementation notes  | A finished change owes its merger an account of what it departed from   |
| `decisions`      | decision explainer    | Recorded decisions explained to someone new to the repository           |

**Lifecycle actions.** plan-review, build-journal, and change-walkthrough serve the plan → implementation → change lifecycle and are also reached by direct request ("review this plan", "log the build deviations", "walk me through the change"). plan-review is the interview-over-a-plan; guided-interview remains the pre-planning interview. build-journal has no mode row because it is authored during implementation rather than chosen as a discovery mode. implementation-notes is the journal's counterpart at the end: the journal asks the author's reviewer to triage each divergence, the notes ask the merger to prove they understood it.

These actions are directions, not page schemas. Add, remove, reorder, combine, or redesign components to deliver the clearest experience for the actual information. Never preserve a component merely because an example contains it. The shared annotation and single-prompt behavior is mandatory; visual recipes and component counts are not.

Each action must nevertheless feel complete for its own job. Build from one credible scenario and enough realistic data to expose the relevant trade-offs. An action page is not complete when it merely places the catalog markers on a few generic cards. Its core composition must let the user perform the action: compare full directions, manipulate a prototype, traverse a mechanism, react across a spectrum, answer an ordered interview, inspect source-to-target semantics, evaluate risks, or reach a readiness verdict.

The approved [domain explainer](presentation/actions/domain-explainer.md) and its data at `examples/data/domain-explainer.json` define the shared visual hierarchy, responsive shell, annotation flow, and folded single-prompt experience. Render it to see them: `examples/html/` is generated, not committed, so the data is what to read and one `--set` run is what to look at. Every action example follows that contract while changing its content density and its blocks to fit the action.

Together, the sixteen action examples and four convention boards (specimen-board, board-hub, architecture-board, triage-board) must cover the complete reusable pattern catalog — sixteen against seventeen mode rows: build-journal has no row because it is authored rather than chosen, as above, `plan`'s row reuses the guided interview, and `status`'s row reuses project state. Use the [presentation coverage map](presentation/coverage.md) to see which action owns each demonstration. This is suite-level coverage: generated pages still select only the components that improve their task-specific UX. Neither is checked mechanically beyond `examples.spec.ts`, which renders the whole run and refuses a block type that reaches no board; rendered review is what judges whether an action is complete.
</actions>

## Variable length, modular sources

<modularity>
A board has no fixed shape. One single section demonstrating a component mockup is a complete, valid page; a ten-plus-section implementation-direction review is equally valid. Section count follows the information need, never the examples' density. Any section type repeats 1..N — several decision sections, several file cards — and the only per-page singleton is the generated-brief prompt host. The sidebar quick-links are not hand-authored; the runtime derives them at run time from the sections actually present.

Every board — including a generated user artifact — is authored as one JSON data file and rendered by `scripts/render-page/cli.ts`. Never write the page's markup, stylesheet, or script: the renderer owns every byte of the output, so the shell, the drawer, the annotation wiring, and the generated-prompt host are not yours to author, reproduce, or opt out of. What you author is the board's `kind`, `masthead`, `sections`, `sources`, and `reply`, and inside each section the ordered `blocks` that carry the content. That division is what keeps every board on the shared contract without a scaffold to copy or placeholders to fill. The twenty boards under `examples/data/` are the working catalogue of what the format can be asked to do.
</modularity>

## A board stands alone

<standalone>
A board is read cold: its reader has seen none of the session, the source pages, or the reviewer files it was written from, and must still understand every item and every question on it. This binds every board kind, not only research or decision boards:

- **Every code is defined where it first appears.** A hypothesis label such as `H1`, a task or result ID, a question ref such as `D1`, and a domain acronym are each said in plain words where the board first uses them, or in a [`glossary`](presentation/components.md#glossary) the board carries. A question's own `ref` is defined by the label drawn beside it; a code the board borrows from elsewhere is not.
- **Every item the reader decides on, or is given a result for, carries its case on screen**: a few sentences saying what it is or what it asked, what was found, and why the recommendation. The case sits beside the question, as the section `lede` or a visible block ahead of it, and never only inside a closed `disclosure` or a `ledger` row. A fold may hold detail, never the only explanation.
- **A recommendation for a group names every member.** "Park these eight" lists all eight, each with its own reason and what would reopen or change it.
- **The background is on the board.** What the project, hub, or system is, and the rules that bound what a result can claim, are stated rather than assumed.

The worked example is a triage board that asked its owner to close sixteen research result sets. Each set's hypotheses appeared only as `H1 · holds` inside collapsed ledger rows, so the board never said what any task was or what H1–H3 claimed; it recommended a new Parked status for "eight sets" without naming them; and its decision cards asked questions whose context lived in reviewer files the owner never saw. Standing alone, the board opens with what the research hub is and what a result set may claim; each set's section ledes what the task asked, what each hypothesis claimed and how it fared, and why to close it; and the Parked recommendation is a table of the eight sets, each with its reason and reopen trigger.

The renderer refuses the one part it can check reliably: a `choice` or `decision` reached before any case, in a section with no `lede` and no visible non-question block ahead of the question ([what the builder refuses](presentation/components.md#what-the-builder-refuses)). Whether a code is defined cannot be read from the data, because a code and an ordinary word share a shape, so the cold-read pass in the skill's [verification](../SKILL.md#verification) proves the rest.
</standalone>

## An abstract idea is explored, not only told

<explore>
A section explaining an idea whose consequence depends on a quantity — how retries multiply load as failures rise, how a hit rate moves latency, how a curve spends its duration — carries a live demo in an [`embed`](presentation/components.md#embed) block, with prose as its support rather than its substitute. A decision-maker who moves the quantity and watches the consequence move understands where a threshold sits; one who reads a paragraph about it has to trust it. The renderer cannot judge whether an idea is quantity-driven or whether a demo is honest, so the cold-read pass in the skill's [verification](../SKILL.md#verification) holds every board to this rule and to the demo contract below.

The demo is one HTML file the author writes beside the board's data, and it:

- gives the reader a labelled control for the quantity, shows the control's current value, and visibly changes the consequence across the control's whole range — a demo that looks the same at both extremes disproves the idea it teaches;
- states the consequence as a number with its unit, not only as a picture, so the reader can quote it back;
- never autoplays under `prefers-reduced-motion`, and gives any animation that loops or runs longer than 5 seconds a pause control (the threshold WCAG 2.2.2 sets), because motion the reader cannot stop is a barrier rather than an explanation;
- draws legibly in light and dark through `prefers-color-scheme` and works by keyboard alone — the frame cannot read the board's own scheme toggle, so the system setting is the one signal it has;
- is one self-contained file that fits one screen and loads nothing over the network, because the board travels as one offline file.

An equation the idea rests on is typeset with a [`math`](presentation/components.md#math) block or an inline [`math` run](presentation/components.md#inline-runs) on the board itself, never written as code or plain text.
</explore>

## Reading order inside a section

<order>
A section is a short argument, read top to bottom in this order: the title, which names the question; the [`lede`](presentation/components.md#the-section), which answers it in a sentence or two; one figure that proves the answer; the alternative the answer beat and why it lost; and any known edge, with what the rejected alternative would have cost. A reader who stops at the lede has the conclusion, and one who goes on finds the evidence before the rejected path, never the reverse. Where the section asks a question, [where the question goes and what the heading shows](presentation/components.md#the-section) is defined with the section.

A flow's figure is marked for the reader who will look for something in it. Emphasise only the moments the reader must find, because a figure with every box emphasised has emphasised none. Number those moments with `step` in the order they are read, and reuse the numbers through `tie` keys, so prose that says "step 3" lights the box rather than describing where it is. The fields are defined in [components](presentation/components.md#diagram).

A long pipeline is drawn `across` with a `wrap`, so it reads along the column rather than down a figure taller than the screen. Choose a wrap whose row fits the reading column: a row wider than the column scrolls sideways inside its figure, and a row wider than a phone (about 390px, the phone viewport the embed example uses) always does there, so prefer the smallest wrap that keeps the pipeline to a few rows. The caption on an edge that turns between rows widens the gap there, so keep a turn caption short.
</order>

## Shared interaction contract

<interaction>
Follow [components](presentation/components.md) for the declarative HTML hooks. Every user-facing section must be annotatable, at two scopes from one dialog: the whole section, and a passage the reader selects inside it. A selection note carries its quote into the generated prompt, so a comment on one sentence arrives attached to that sentence; both come from the shared runtime, and a section neither re-implements nor opts out of them. Answers, decisions, optional follow-up requests, overrides, and annotations regenerate one Markdown prompt immediately. The page displays that prompt in one host and provides exactly one control labelled **Copy prompt for LLM coder**. Do not add per-section prompt copy actions. A separately labelled copy control for non-prompt material, such as code, is allowed only when it cannot be mistaken for the generated reply.

Untouched defaults are suggestions, not user decisions, except a follow-up [`decision`](presentation/components.md#decision) that declares a `default`, which is an answer that asks for nothing. Record whether a control was touched. Show suggested responses in the sidebar immediately; do not fill empty lists with static explanatory strings. In the generated prompt, distinguish confirmed recommendations, explicit overrides, optional or selected follow-ups, unresolved suggestions, and free-form notes. User input always outranks a recommendation. Do not manufacture a decision for an explanatory page; it may contain only follow-up actions.

Use safe text APIs for user content. The page must remain legible when JavaScript fails, storage is unavailable, or the clipboard API is blocked. Persist only page answers and annotations in browser-local storage; fall back to in-memory state without preventing review.
</interaction>

## Shared theme contract

<theme>
The renderer emits its own stylesheet, and the `--ui-*` tokens it defines are the only theme-value source. Every colour on a board resolves through one of them, so a board is themed by re-pointing tokens rather than by writing rules.

The `theme` key. A board carries an optional `theme` object — the one place colour is re-pointed for the board at hand. Its `accent` is a hue in degrees, which rotates `--ui-accent`, `--ui-accent-soft`, `--ui-accent-ink`, and `--ui-focus` in both schemes while keeping the built-ins' lightness and chroma; one number is enough to give each board of a companion set its own identity so the set reads as themed siblings. Its `light` and `dark` maps override any `--ui-*` token by name, including the semantic ramps `--ui-verdict-*`, `--ui-status-*`, and `--ui-k-*`, which is how a board's domain states — go/stop verdicts, work statuses, finding categories — are mapped onto the shell's vocabulary. Nothing is whitelisted and nothing checks the result, so the contrast a themed board reaches in both schemes is the author's to hold. Prefer aliasing the shell's own families (`--ui-positive`, `--ui-insight`, `--ui-provenance-amber`, `--ui-sev-critical`) over inventing hues.

The specimen exception. House tokens stay the default for page chrome, but an embedded specimen or mockup should read as the subject product, not the tool. An `image` or `svg` block carries the product's own palette inside the picture itself, and an inlined SVG that draws with `var(--ui-*, …)` fallbacks inherits the board's tokens where it wants to and keeps its own where it does not. The annotation pins layered over a specimen stay on house tokens, because they are the tool's layer rather than the product's.

The page follows the host system's scheme by default and carries one control that cycles auto, light, dark; the choice is saved across boards rather than per board, because a reader who picks dark on one wants dark on its companions. Both schemes are first-class — a token overridden in one and not the other is a board that only half works.

The shared visual direction is an empowering developer workspace with liquid glass depth and the warm editorial grammar of the approved source reference: a natural canvas, translucent layered surfaces, crisp code typography, terracotta interaction energy, and restrained olive for insight. Glass supports hierarchy rather than decorating every region; prose sections can remain open on the canvas. Preserve readable fallback colors whenever `backdrop-filter` is unavailable.
</theme>

## Guided conventions and extensibility

<conventions>
Four optional conventions raise the honesty and depth of a review surface when the content warrants them. Reach for [components](presentation/components.md) for the exact hooks:

- provenance pills wire each claim's status from the evidence ledger, so the reader sees what is observed, inferred, assumed, decided, approved, or open;
- a "Trade-offs, honestly" block states the wins, costs, and failure modes of a direction, with an invented-data flag for illustrative filler;
- author annotation pins over a browser-frame specimen teach a mockup in place, distinct from the user's own Add-note mechanism;
- a multi-board hub links sibling boards by session-relative href.

Two things are standard rather than optional, because a reader needs them whether or not the content warrants a convention. A run that produces more than one board puts the **board set** in every board's docnav, not only on a hub — the runtime hides the block below two entries, so a single-artifact run shows nothing and the author does nothing differently. And a section explaining a flow, pipeline, or state machine **draws it**: hand-authored SVG where the drawing carries the claim, otherwise a Mermaid figure, with prose supporting the diagram rather than replacing it. How a drawn flow is marked and laid out is under [reading order inside a section](#reading-order-inside-a-section).

The foundation is fixed: the page shell, annotatable sections, **per-card response capture** (an option set with reasons and a badged recommendation wherever a card carries a real decision with alternatives — never a bare accept; an accept toggle for single-recommendation cards; a note affordance per card; every response reflected on the card, in the docnav counters, and in the live prompt), the single-prompt contract, a board that [stands alone](#a-board-stands-alone), the `--ui-*` tokens and the `theme` rules above, and these provenance, trade-off, pin, and board conventions. `references/features.md` enumerates this floor as a checklist with its validation mapping.

**Above that floor, design freely.** The block catalog is a reference shelf of proven devices, not a completeness requirement, and the action recipes are starting points, not prescribed section lists. Section order, block choice, and the shape of each block are the executor's design decisions, made for the content at hand — approach each board like a design lead giving this product its own treatment, not a form-filler. Guided, not rigid — and never omit ledger content because no block fits it neatly; say it in prose rather than losing it.
</conventions>

## Temporary artifact lifecycle

<lifecycle>
Always save generated, user-specific board data before presenting it. Use the platform temp root through Python's `tempfile.mkdtemp` to open one session workspace, with sanitized slugs and a unique suffix:

```python
workspace_dir = tempfile.mkdtemp(
    prefix=f"essential-discover-{repo_slug}-session-"
)
```

One workspace holds every board produced during the session. Name user-specific boards and matching JSON under `essential:references/naming.md`; a unique workspace does not replace the filename convention. Cross-link using the actual output filenames with session-relative hrefs. The workspace resolves through the operating system (`$TMPDIR` on macOS, the configured temp root such as `/tmp` on Linux, and `%TEMP%` on Windows) without a shared filename collision. Write each board's JSON and any assets it cites inside that workspace; asset paths resolve against the data file's own directory and may not escape it. Artifacts stay ephemeral — durable, bookmarkable, and cross-linked only within the session, never a permanent deliverable.

The presentation flow is always the same: write the data into the session workspace and render it.

```bash
# one board
bun --install=force run scripts/render-page/cli.ts <timestamped-board>.json -o <timestamped-board>.html
# a whole run, every board carrying the same set list
bun --install=force run scripts/render-page/cli.ts --set <run>.json -o <dir>
```

A run file names each board's data, its output, and the label and blurb the set list shows for it. Set each user-specific board's output to its timestamped filename before rendering so the renderer derives matching cross-links; do not rename outputs afterward. The set block appears in every board's drawer, not only on a hub, and stays hidden below two entries — so a single-board run shows nothing and the author does nothing differently.

The output is one self-contained document that makes no network request: the stylesheet and runtime are emitted inline, images arrive base64, SVG arrives as markup, and a prototype arrives packed into a sandboxed `srcdoc`. A remote URL is refused rather than fetched. Mermaid is the one heavy inclusion, and it is inlined **only** into a board that carries a `mermaid` block, because the bundle is several megabytes; a board without one weighs a few hundred kilobytes. That is the trade the figure buys, taken per board.

Never hand-edit the rendered HTML — it is generated, and the next render discards the edit. To change anything about a board, change its data and render again.

After the user's decisions and annotations are captured in the one generated prompt and transferred to the ledger, discard the whole session workspace and every board rendered from it.
</lifecycle>

## Present the board

<present>
Show every board in the first of these ways the harness supports. The user can answer, annotate, and copy the generated prompt only in a live page, so each way must hand them one:

1. **Preview in the user's browser view.** Open the board file in a harness preview that renders it in the user's own view. Skip a preview that shows a screenshot, a recording, or a stream of a browser the agent drives — the user watches it but cannot reliably answer in it.
2. **Inline in the message.** Show the board inside the reply through a harness tool that displays an interactive page loaded from the board's file path. Never paste the board's HTML into the message or the tool. When the tool accepts only markup but loads local image files by path, give it a wrapper that loads the board from an image companion, as below.
3. **File link.** Reply with `[<board>.html](/absolute/path/<board>.html)`.
4. **Cloud artifact viewer**, only when the harness cannot open that file for the user and the content is safe to externalize.
5. **Local desktop browser**, only when no artifact viewer exists either.

The image companion is a valid SVG beside the board whose `data-board` attribute carries the board's bytes in base64; the wrapper names its absolute path as a script string, which the tool replaces with the image's data URL, then decodes the attribute into an iframe:

```bash
python3 -c 'import base64,sys; b=base64.b64encode(open(sys.argv[1],"rb").read()).decode(); open(sys.argv[2],"w").write(f"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\" data-board=\"{b}\"><rect width=\"1\" height=\"1\" fill=\"none\"/></svg>")' <board>.html <board>.board.svg
```

The wrapper sets the iframe to the tool frame's pixel height and hides its own overflow, so the board scrolls inside a frame that never grows; a viewport-relative height makes a frame that grows to fit its page grow without end. Give the tool a height of about 760px, one screen of board that still leaves the reply in view. The 480px floor keeps the board usable while a host reports a collapsed frame.

The wrapper also injects a script into the board, because a `srcdoc` page cannot otherwise:

- **Follow a same-page `#` link.** The frame resolves it against the host's URL and navigates away from the board, so the script scrolls to the target in place and opens any `<details>` around it.
- **Zoom without losing work.** A host viewer that opens the page again starts a fresh copy and drops every answer and note. A click on the board's background, never on a control or with text selected, instead puts the same page into full screen; Esc or the corner button leaves.

End the tool's title with U+200B, an invisible zero-width space. It marks a page that zooms itself, so a host theme can leave the page's clicks to it instead of covering it with a click-to-zoom layer. Replace only the companion path:

```html
<!doctype html><html><head><meta charset="utf-8">
<style>html{padding:0 !important;overflow:hidden}body{margin:0}</style>
</head><body>
<iframe id="board" style="width:100%;border:0;display:block" allow="fullscreen; clipboard-write"></iframe>
<script>
const frame = document.getElementById("board");
const fit = () => { frame.style.height = Math.max(window.innerHeight, 480) + "px"; };
fit(); window.addEventListener("resize", fit);
const inFrame = `<script>(function () {
  var INTERACTIVE = 'a[href],button,input,select,textarea,label,summary,option,dialog,[role=button],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=radio],[role=switch],[role=slider],[contenteditable]:not([contenteditable=false]),[tabindex]:not([tabindex="-1"])';
  addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    var href = a && a.getAttribute("href");
    if (!href || href.charAt(0) !== "#" || (a.target && a.target !== "_self")) return;
    e.preventDefault();
    if (href.length < 2) { scrollTo(0, 0); return; }
    var t = document.getElementById(decodeURIComponent(href.slice(1)));
    if (!t) return;
    for (var d = t.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true;
    t.scrollIntoView({ block: "start" });
  });
  addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || document.fullscreenElement || !document.fullscreenEnabled) return;
    var t = e.target;
    if (!(t instanceof Element) || t.closest(INTERACTIVE)) return;
    var s = getSelection();
    if (s && !s.isCollapsed) return;
    document.documentElement.requestFullscreen().catch(function () {});
  });
  var css = document.createElement("style");
  css.textContent = 'html:not(:fullscreen) body{cursor:zoom-in}'
    + ':where(' + INTERACTIVE + '){cursor:pointer}'
    + ':where(input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]),textarea,[contenteditable]:not([contenteditable=false])){cursor:text}'
    + '#board-exit-fs{position:fixed;top:12px;right:12px;z-index:2147483647;font:12px/1 system-ui,sans-serif;padding:8px 12px;border-radius:999px;'
    + 'border:1px solid color-mix(in srgb,CanvasText 25%,transparent);background:color-mix(in srgb,Canvas 88%,transparent);color:CanvasText;cursor:pointer;backdrop-filter:blur(6px)}'
    + '#board-exit-fs[hidden]{display:none}';
  document.head.appendChild(css);
  var exit = document.createElement("button");
  exit.id = "board-exit-fs"; exit.type = "button"; exit.hidden = true; exit.textContent = "Exit full screen (Esc)";
  exit.addEventListener("click", function () { document.exitFullscreen().catch(function () {}); });
  document.body.appendChild(exit);
  document.addEventListener("fullscreenchange", function () { exit.hidden = !document.fullscreenElement; });
})();<\/script>`;
fetch("/absolute/path/<board>.board.svg").then((r) => r.text()).then((t) => {
  const b64 = new DOMParser().parseFromString(t, "image/svg+xml").documentElement.getAttribute("data-board");
  const html = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  const at = html.lastIndexOf("</body>");
  frame.srcdoc = at < 0 ? html + inFrame : html.slice(0, at) + inFrame + html.slice(at);
});
</script></body></html>
```

The path must stay absolute: a relative one resolves against the host's page origin, which refuses it, and the board stays blank.

The companion carries the whole board, so a board with Mermaid weighs several megabytes; when the tool refuses that size, move on to the file link. Never externalize sensitive discovery content merely to satisfy the preference order.
</present>

## Golden-example confirmation

<golden>
The domain-explainer example was explicitly approved after desktop and narrow review. Treat it as the golden baseline for new action pages. Preserve its right-side desktop navigation, bottom narrow navigation, shared button language, section annotation dialog, live decision/note lists, and one folded generated prompt. The action recipe remains directional: change, remove, or add content components whenever that improves the task-specific UX.

Read the golden examples as a ceiling of craft to aspire to, not a floor to clear. They deliberately showcase the system at full stretch — a complete provenance table, every trade-off group, a richly illustrated specimen — so one page can demonstrate the whole catalog at once. A generated page is not obliged to match that density: fill only what its own artifact needs, and let the showcase set the bar for polish and personality rather than hand you a checklist of sections to reproduce. Matching the golden board's delight is the goal; copying its inventory is the failure mode.
</golden>

## Non-goals and routing

<non-goals>
Some presentation types are deliberately not offered here. Each would break the single-prompt or disposable-surface contract, so route it to its proper owner instead.

| Not offered                                                    | Why it is out of scope                                                                                                    | Where it belongs                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Recurring status reports, incident postmortems                 | Backward-looking reporting is not discovery, and a disposable surface is the wrong home for a record meant to last.       | reporting / documentation flows |
| Design-system reference sheets                                 | A production design artifact is durable by definition, which the temporary-surface contract forbids.                      | `web:design`                    |
| Exportable asset sheets, client-side file downloads            | A file the user keeps is a durable deliverable, contradicting the discard-after-transfer contract.                        | a durable-artifact skill        |
| Durable config or prompt editors with state-serialized exports | The atoms exist — live previews, toggle rigs — but a board's one output is the single generated prompt, not a saved blob. | the single generated prompt     |
| Pre-authored per-card prompt fragments                         | A board exposes exactly one live prompt, so per-card prompt snippets are prohibited outright.                             | the single prompt host          |
</non-goals>
