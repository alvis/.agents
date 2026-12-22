# Discover board — feature inventory

The definitive checklist for every board the discover skill generates. **Floor** features are mandatory and validator-enforced; **Menu** features are proven options the generator reaches for when the content calls for them. Consult this file before composing (workflow step 7) and again at verification (step 8) — no generation may silently drop a Floor feature.

## A. Shell (floor)

- [ ] **Docbar**: document title (primary), product label (`<Product> · Discover`), `Generated reply ↓` quick link. No logo/docmark — the document title leads. `position: static` below the narrow-viewport breakpoint so a wrapped title never collides with content.
- [ ] **Docnav** (right rail, hidden on narrow viewports): section nav with scroll-spy active state; **live input counters** (decisions/accepted, notes); **board set** — one `<li>` per board the run produced, on *every* board of a multi-board run, `aria-current` set by the runtime, whole block hidden below two entries so a single-artifact run shows nothing
- [ ] **Masthead**: eyebrow (glyph + `Question N of M — Topic · Product` position line), display `h1`, dek/lede with `.mono` inline refs, stat strip with color rails when the content carries counts
- [ ] **Footer**: sources with provenance, flagged live checks

## B. Theming (floor)

- [ ] Colors **only** via tokens: base `--ui-*` set + the board-theme overlay (whitelisted: board accent, `--ui-verdict-*`, `--ui-status-*`, `--ui-k-*` ramps with `-soft`/`-ink` variants)
- [ ] Every token defined for **light and dark**; `prefers-color-scheme` + `data-theme` override both directions
- [ ] Per-board accent so companion boards read as a themed set; ramps preferentially alias the shell's own palette families
- [ ] Contrast floor holds in both themes

## C. Interactive response capture (floor — the template's core value)

Per **card** (any card carrying a recommendation, verdict, or decision):
- [ ] **Choose between options when real alternatives exist** — never a bare Accept button in that case: render the option set as selectable cards, each with its reason, the recommended one badged; selection = the decision (keyboard `A` selects the recommended option)
- [ ] **Accept** for single-recommendation cards — visible button (plus keyboard `A` on card-stage boards); toggleable; state shown on the card and on its pip/index entry (✓)
- [ ] **Note per card** — visible button opening the note dialog; saved state shown on the button; editable/removable

Per **section**:
- [ ] Annotation trigger (`✎ Add note`) with the same dialog
- [ ] **Selection-scoped note**: selecting text inside a section — prose, a table, code — offers an `Annotate` pill at the selection (plus keyboard `n`); the dialog quotes the passage; the passage stays marked, and pressing the mark or the note's row reopens it to edit or remove; the note reaches the generated prompt with its section, heading, enclosing card, and quote

Board level:
- [ ] Live counters in the docnav update on every accept/choice/note
- [ ] Exactly **one** generated-reply prompt host; the prompt **rebuilds live** from: accepted/overridden recommendations, option selections, per-card notes, per-section notes, and active filters
- [ ] Copy button with `aria-live` copied-status feedback

## D. Navigation & wayfinding (floor where the device is used)

- [ ] Section nav scroll-spy
- [ ] Filter chips: `aria-pressed`, show/hide or dim, counts where useful
- [ ] Pip index for card stages: state-aware (blocking = danger color, accepted/decided = ✓, filtered-out = dimmed)
- [ ] Keyboard: `←`/`→` between cards, `A` accept/choose-recommended, all controls focusable with visible focus
- [ ] `Generated reply ↓` docbar link

## E. Content devices (menu — reach for what the content calls for)

verdict/finding cards with semantic edge + pill · option card set with recommended badge · readiness meter (`n/5`) · provenance chips (observed / inferred / needs-live-query) · owner chips with initials · severity tags · landing-map disposition rows · critical-path strip · risk-matrix table · Prevent/Detect/Contain failure map · timeline rail with recheck triggers · scope-cuts note · sign-off card · tl;dr block · glossary · entity card · flow strip · stat tiles · plain-English translation line · `file:line` source chips · data-driven card sets rendered from a JSON array · section lede with heading chips and drawer tallies · status-marked change inventory linking to its sections · numbered and emphasised diagram nodes shared with prose and code through ties · across-flow pipeline wrapped to the column · side-by-side variants panels · typeset display and inline equations

Fields and rules for the last six live in [the JSON block catalogue](../directions/presentation/components.md).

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
| Every code defined, every item's case beside it, every group member listed, the background on the board | the read that the skill's Verification requires; no check reads it from the data, because a code and an ordinary word share a shape |
| Dual-theme completeness | the author's: `theme` overrides no token by default, and nothing checks the contrast a board reaches once it does |
| Self-containment — zero network subresources, including inside a packed `srcdoc` | `scripts/render-page.spec.ts`, `scripts/render-page/pack.spec.ts` |
| Every block type and every inline run kind reaches a board | nothing: the example run is documentation, rebuilt on demand by `render-page/cli.ts` |
| Every quantity-driven idea carries a demo meeting the contract | the read that the skill's Verification requires; whether an idea depends on a quantity cannot be read from the data |
| KaTeX checksums pinned, unparseable or untrusted TeX refused by path, only used font families kept | `scripts/render-page/katex.spec.ts` |
| KaTeX stylesheet inlined only for a board holding an equation | `scripts/render-page/file.spec.ts`, `scripts/render-page.spec.ts` |
| Mermaid bundle inlined only for a board carrying a `mermaid` block; bundle shape checked; no dynamic `import()` | `scripts/render-page/vendor.ts` `acceptMermaidRuntime`, spec'd in `vendor.spec.ts` |
| Per-card capture + live prompt rebuild | `scripts/render-page/runtime/*.spec.ts` drive the emitted runtime directly; the reference boards (`examples/reference/`) remain the craft target |
