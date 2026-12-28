# Discover board — feature inventory

The definitive checklist for every board the discover skill generates. **Floor** features are mandatory and validator-enforced; **Menu** features are proven options the generator reaches for when the content calls for them. Consult this file before composing (workflow step 7) and again at verification (step 8) — no generation may silently drop a Floor feature.

## A. Shell (floor)

- [ ] **Drawer or index**: every section, every question with where it stands, every note, the board set, and the one reply. Which of the two a board gets, and how each behaves on a phone, is [the layout rule](../directions/presentation.md#layout-follows-what-the-board-asks)
- [ ] **Board set**: one entry per board the run produced, on *every* board of a multi-board run, the current one marked; hidden below two entries, so a single-board run shows nothing
- [ ] **Masthead**: eyebrow, headline, and a lede that says what the board asks of the reader; figures in `meta` when the content carries counts
- [ ] **Footer**: `sources`, each with the `level` that says how far the author stands behind it

## B. Theming (floor)

- [ ] Colours **only** via `--ui-*` tokens, each defined for light and dark, under [the theme contract](../directions/presentation.md#shared-theme-contract)
- [ ] Colour only where the theme contract gives it a meaning; no decoration
- [ ] A hue per board on a companion set, away from green, amber, and red; none on a single board
- [ ] 4.5:1 text contrast in both schemes, the floor WCAG 1.4.3 sets, wherever `theme` overrides a token

## C. Interactive response capture (floor — the template's core value)

Per **board that asks**:
- [ ] **Principles** once the board asks enough to need them, each one a reader could reject, under [their rule](../directions/presentation.md#questions-group-under-principles)
- [ ] Under a principle, `follows` only where the principle alone is enough, and `yourCall` with its reason everywhere it is not

Per **question**:
- [ ] **Choose between options when real alternatives exist** — never a bare approve in that case: a `choice`, each answer with its reason, the recommended one badged
- [ ] **Approve** for a single recommendation — a `decision`
- [ ] **Its case** in `case`, or ahead of it on the page
- [ ] **A picture** comparing described answers, or a [reason](../directions/presentation.md#described-answers-are-compared-in-a-picture) that says what a picture would not show
- [ ] **What undoing it costs**, rated by what will already have happened
- [ ] **What it depends on** in `onlyIf`, `unless`, or `after`, never in prose alone

Per **section**:
- [ ] A note control, and a **selection-scoped note**: selecting text inside a section or on the map — prose, a table, code, a question's name — offers a `Note selection` pill at the selection (plus keyboard `n`); the dialog quotes the passage; the passage stays marked, and pressing the mark or the note's row reopens it to edit or remove; the note reaches the reply with its section, heading, enclosing card, and quote

Board level:
- [ ] Counts update on every answer and note
- [ ] Exactly **one** generated reply, rebuilt live from every answer, principle, and note; an untouched recommendation prints as open
- [ ] A copy button that says it copied

## D. Navigation & wayfinding (floor where the device is used)

- [ ] The current section is marked in the drawer or index
- [ ] Filter chips dim rather than hide, and carry counts
- [ ] Every link to a question opens the card or fold it sits in
- [ ] Keyboard: `J`/`K` between questions, the key an answer shows to pick it in the focused card, quizzes and observations included, `N` to note a selection; every control focusable with a visible focus
- [ ] Printing opens every question, its background and the map's list of parts, leaves off the bar at the foot of the window, and leaves the page as it was

## E. Content devices (menu — reach for what the content calls for)

verdict/finding cards with semantic edge + pill · option card set with recommended badge · readiness meter (`n/5`) · provenance chips (observed / inferred / needs-live-query) · owner chips with initials · severity tags · landing-map disposition rows · critical-path strip · risk-matrix table · Prevent/Detect/Contain failure map · timeline rail with recheck triggers · scope-cuts note · sign-off card · tl;dr block · glossary · entity card · flow strip · stat tiles · plain-English translation line · `file:line` source chips · data-driven card sets rendered from a JSON array · section lede with heading chips and drawer tallies · status-marked change inventory linking to its sections · numbered and emphasised diagram nodes shared with prose and code through ties · across-flow pipeline wrapped to the column · side-by-side variants panels · a page map of where each question lands · comparison pictures for time, cases, lifetime, and destination · typeset display and inline equations

Fields and rules live in [the JSON block catalogue](../directions/presentation/components.md).

## F. Legibility (floor)

- [ ] **The board stands alone** for a reader who has seen nothing else, meeting every part of [its rule](../directions/presentation.md#a-board-stands-alone): codes defined, a visible case beside each question, every member of a group recommendation named, and the background on the board
- [ ] **A flow is drawn, not narrated**: a section explaining a flow, pipeline, sequence, or state machine carries a diagram — hand-authored SVG where the drawing carries the claim, otherwise a Mermaid figure — with prose as its support, not its substitute
- [ ] **An abstract idea is explored, not only told**: a section explaining an idea whose consequence depends on a quantity carries an `embed` demo meeting [its contract](../directions/presentation.md#an-abstract-idea-is-explored-not-only-told), and every equation is typeset with `math`
- [ ] **Column width follows content kind**, chosen by the renderer and never by the author: a `variants` block draws `wide` when a panel holds code or a figure and `prose` otherwise. The widths, and what each is derived from, are in `scripts/render-page/style/variants.ts`
- [ ] Body text sits inside a readable measure (~45–75ch) at every breakpoint

## G. Engineering (floor)

- [ ] Fully self-contained: no external scripts/styles/fonts/images
- [ ] Data-driven rendering uses the `esc()` idiom; **no un-interpolated `${…}` literals** in emitted text
- [ ] A11y: `:focus-visible` states, `aria-pressed`/`aria-live`/roles, dialog semantics, `prefers-reduced-motion`
- [ ] Responsive: no horizontal body scroll; wide content scrolls in its own container; `tabular-nums` for aligned digits
- [ ] Weight discipline: carry nothing the board does not use. A board without a Mermaid figure renders in the low hundreds of KB; one Mermaid figure inlines the Mermaid bundle and takes the board to several megabytes. That is a deliberate, per-board trade — never inline a runtime "in case" — and an equation carries [what its `math` block states](../directions/presentation/components.md#math), never a script

## H. Validation mapping

| Feature | Enforced by |
|---|---|
| Shell presence, single prompt host, annotatable sections | structural: the renderer emits them for every board, so no board can omit one; `scripts/render-page.spec.ts` asserts they are there |
| Board-set block, hidden below two entries, marking exactly the current board | `scripts/render-page/set.spec.ts` |
| Every authored value escaped; no HTML pass-through | `scripts/render-page/escape.ts`, exercised by every block spec |
| Unknown or malformed data refused by name, with its JSON path | `scripts/render-page/validate.ts` and `validate`'s callers, spec'd per block |
| A `choice` or `decision` reached before its case: no section `lede` and no visible non-question block ahead of it | `scripts/render-page/section.ts`, spec'd in `section.spec.ts` |
| A board with enough questions to need principles states at least one, and every principle names an answer it argues against | `scripts/render-page/basis.ts`, spec'd in `basis.spec.ts` |
| `follows` only on an easy-to-undo recommendation under a principle; `undo` on every recommended decision; dependencies only on earlier questions | `scripts/render-page/basis.ts`, spec'd in `basis.spec.ts` |
| Described answers carry a picture or a written reason, and a comparison picture shows every answer | `scripts/render-page/basis.ts` and `scripts/render-page/picture.ts`, spec'd in `basis.spec.ts` and `picture.spec.ts` |
| Every ADR on a decision explainer has a drawing in its own section | `scripts/render-page/basis.ts`, spec'd in `basis.spec.ts` |
| Agreeing with a principle fills in only its open `follows` questions, never replaces an answer, and takes back only what it filled in | `scripts/render-page/runtime/principle.spec.ts` |
| A principle a reader could reject, honest `follows` and `undo` labels, a `noPicture` reason that names what a picture would not show | the read that the skill's Verification requires; each is a judgement about meaning |
| Every code defined, every item's case beside it, every group member listed, the background on the board | the read that the skill's Verification requires; no check reads it from the data, because a code and an ordinary word share a shape |
| Dual-theme completeness | the author's: `theme` overrides no token by default, and nothing checks the contrast a board reaches once it does |
| Self-containment — zero network subresources, including inside a packed `srcdoc` | `scripts/render-page.spec.ts`, `scripts/render-page/pack.spec.ts` |
| Every block type and every inline run kind reaches a board | nothing: the example run is documentation, rebuilt on demand by `render-page/cli.ts` |
| Every quantity-driven idea carries a demo meeting the contract | the read that the skill's Verification requires; whether an idea depends on a quantity cannot be read from the data |
| KaTeX checksums pinned, unparseable or untrusted TeX refused by path, only used font families kept | `scripts/render-page/katex.spec.ts` |
| KaTeX stylesheet inlined only for a board holding an equation | `scripts/render-page/file.spec.ts`, `scripts/render-page.spec.ts` |
| Mermaid bundle inlined only for a board carrying a `mermaid` block; bundle shape checked; no dynamic `import()` | `scripts/render-page/vendor.ts` `acceptMermaidRuntime`, spec'd in `vendor.spec.ts` |
| Per-card capture + live prompt rebuild | `scripts/render-page/runtime/*.spec.ts` drive the emitted runtime directly; the reference boards (`examples/reference/`) remain the craft target |
