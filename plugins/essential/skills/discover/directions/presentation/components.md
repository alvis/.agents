# JSON block catalogue

<purpose>
Every board this skill ships is one JSON file rendered by `scripts/render-page/cli.ts`. The author writes data; the builder produces the bytes. This catalogue is the vocabulary that data is written in: the page envelope, the section, each block type, and the inline runs a sentence can carry.

Nothing here is markup. There is no HTML pass-through anywhere in the format — not in a block, not in a run, not in a table cell — so a data file can describe an inline citation or a glossary term without being able to author a tag.

**A reference shelf, not a ceiling.** A board reaches for the blocks its content calls for and no others. There is no completeness requirement and no block a board must contain.
</purpose>

## The envelope

<envelope>
```json
{
  "kind": "ranked-options",
  "id": "ranked-options-storage-v1",
  "action": "Pick a storage engine",
  "title": "Storage engines, ranked",
  "masthead": {
    "eyebrow": "Decision",
    "headline": "Three engines, one of them ours",
    "lede": "What each buys, what it costs, and where it stops working.",
    "meta": [{ "label": "Options", "value": "3" }]
  },
  "sections": [],
  "reply": { "heading": "Reply", "template": "{{summary}}" }
}
```

| Field | Required | What it is |
| --- | --- | --- |
| `kind` | yes | one of the twenty presentation kinds in `PAGE_KINDS` |
| `id` | yes | stable identifier, emitted as `data-page-id` and used as the key the reader's answers are saved under |
| `action` | yes | the label the collapsed drawer carries |
| `title` | yes | the document title |
| `masthead` | yes | `eyebrow`, `headline`, `lede`, and optional `meta` figures |
| `theme` | no | `accent` hue in degrees, or raw `--ui-*` overrides per scheme |
| `map` | no | the system the board is about, one [`diagram`](#diagram) block drawn above the first section, whose boxes and arrows name the questions that act on them |
| `sections` | yes | the body, numbered in the order given |
| `sources` | no | what the board rests on, listed beneath the last section: entries of `{ label, ref?, level? }`, `ref` saying where to find it and `level` [how far it is known](#inline-runs) |
| `reply` | when the board asks anything | `heading` plus a `template` whose `{{markers}}` fill as the reader answers |

`id` is the storage key. Two boards sharing one `id` share one set of a reader's answers, and a run listing two of them is refused by name.

A board that asks a question must carry a `reply` and is refused without it. A board that asks nothing draws no reply half at all — no count, no reply, no copy button — because a drawer offering to copy an empty reply invites the reader to send one.

The template's markers are filled in as the reader works: `{{summary}}` becomes one paragraph saying where the board stands, `{{answers}}` the questions grouped by whether each was confirmed, changed, answered or left unmarked, and `{{notes}}` the passages the reader annotated, each named by its section, the section's heading, and the question or card holding it, so the reply locates every passage without the page. On a board that states [principles](#the-section), `{{answers}}` groups by principle instead: each prints the side the reader took and any answer they gave against a principle they agreed with, and a question still open prints as `OPEN` beside the answer the board recommends. `{{provenance}}` and `{{caveats}}` are filled once at render time, because neither moves as the reader answers.
</envelope>

## The section

<section>
```json
{
  "id": "cost",
  "label": "Cost",
  "eyebrow": "Section two",
  "title": "What each engine costs to run",
  "lede": "B-tree costs twice the disk of LSM and is the only one that never loses a write.",
  "blocks": []
}
```

`id` is unique across the board and is what the drawer's navigation, a quiz's `explains`, every in-page jump link and a `tree` entry's `section` resolve against. Every id in the format — section, question, finding, probe — must match `[A-Za-z0-9_-]+`, because it becomes a URL fragment, and a space or a `#` produces a jump that silently fails rather than an error. Each kind is unique within its own peer group.

`lede` is optional and is `Rich`. It is the section's answer in a sentence or two, drawn under the title, so a reader skimming the headings gets the conclusion without opening anything; the blocks below hold the evidence. The reading order that goes with it is in [presenting discovery results](../presentation.md#reading-order-inside-a-section).

`principle` makes the section a principle the reader can agree or disagree with. Its `title` is the statement, its `lede` says why it holds and becomes required, and its questions are the ones it bears on. `against` names a `choice`, `scale` or `decision` on the board, by `id`, and the answers the principle rules out: each by its `value`, or for a `decision` by the words on its button, such as `Change`:

```json
"principle": {
  "against": { "question": "execution-boundary", "options": ["Complete in request"] }
}
```

When a board needs principles, and how to write one, is in [presenting discovery results](../presentation.md#questions-group-under-principles).

A section that asks gets a readout of where its questions stand, repainted as the reader answers:

- **the link's tally**, in the drawer or the index, on every section that asks, counting its open and settled questions;
- **the index**, which takes the drawer's place on a board with enough questions to [need one](../presentation.md#layout-follows-what-the-board-asks) and lists every section with its questions and the state of each;
- **heading chips**, only on a board without the index, one per question the section holds, nested ones included, each a link to its card carrying a state word so the state never rests on colour — and only when the section does not open with every question it asks. Chips under a title that is followed directly by its question cards repeat what is already on screen. A question after other content, or inside a container such as a `disclosure` or `variants`, is not part of that opening run, so the chips announce it.

A question that chooses between the panels of a `variants` block goes after the block, not inside a panel, so the reader has seen every alternative before being asked. A question that does sit inside a panel or a closed `disclosure` is still reached by key navigation, counted and replied, and every link to it opens the fold it sits in.
</section>

## Blocks

<blocks>
Grouped by what they are for. Every one carries `type`. `scripts/render-page/block.ts` is the authority on which types exist, so no count of them is kept here.

### Prose and structure

#### `prose`

A paragraph, capped to a comfortable reading measure.

```json
{ "type": "prose", "text": "The engine is chosen once and lived with." }
```

`text` is `Rich` — a string, or a list of runs (see **Inline runs**).

#### `list`

A bulleted or numbered list, each item optionally led by its claim.

```json
{
  "type": "list",
  "ordered": false,
  "items": [{ "lead": "Durability", "text": "survives a hard kill" }]
}
```

#### `tldr`

An executive summary of two to four strong-lead bullets.

```json
{
  "type": "tldr",
  "title": "In short",
  "points": [{ "lead": "Pick B", "text": "it is the only one that fsyncs." }]
}
```

#### `steps`

An ordered sequence with numbered markers: `items` of steps. Each step takes `title`, `text`, and an optional `state` of `done`, `current` or `todo`.

#### `callout`

An aside set off from the surrounding prose.

```json
{
  "type": "callout",
  "tone": "bad",
  "title": "This loses writes",
  "lead": "3 engines",
  "text": "None of them fsync by default."
}
```

`tone` is `neutral`, `good` or `bad`, and is carried as a word in the heading as well as a colour, so the difference between a warning and a reassurance survives greyscale.

#### `disclosure`

Content the reader opens for themselves — `summary`, an optional `open`, and its own `blocks`. A board earns its length by not spending it up front.

#### `variants`

Two or more alternatives side by side, each a panel of its own: `title?` and `items` of `{ label, blocks }`. A panel holds whole blocks, so an alternative can carry a table or an excerpt and not only prose.

```json
{
  "type": "variants",
  "title": "The two ways to approve",
  "items": [
    { "label": "Approve with step 6 held", "blocks": [{ "type": "prose", "text": "…" }] },
    { "label": "Hold the whole plan", "blocks": [{ "type": "prose", "text": "…" }] }
  ]
}
```

Panels wrap to a stack where the column is too narrow for them. The panels' width follows what they hold, never a number the author picks: the grid is `wide` when any panel holds, at any depth, a code excerpt, table, diagram or other figure, and `prose` otherwise, because a figure needs more room than a track made for prose. The widths, and what each is derived from, are in `scripts/render-page/style/variants.ts`. Panels are never hidden, so a question inside one stays visible to key navigation. The block is refused with fewer than two items, and nested in another `variants` block.

#### `table`

A comparison table. Every row must be as long as `columns`.

```json
{
  "type": "table",
  "columns": ["Engine", { "label": "p99", "align": "right" }],
  "rows": [
    [{ "text": "B-tree" }, { "text": "4ms", "verdict": "good" }]
  ]
}
```

A column may be a string or `{ label, width?, align? }`. A cell carries `text` and an optional `verdict` of `good`, `mixed` or `bad`. A row may instead be `{ cells, provenance }` where the whole row's figures share one source.

#### `metrics`

A responsive strip of labelled figures: `items` of `{ label, value }`.

#### `tree`

A directory listing drawn with box-drawing characters — `root` plus nested `items` of `{ name, note?, status?, section?, children? }`. It is text, not a picture: it survives copy and paste into a reply, reads aloud in order, and costs the page nothing.

`status` is `new`, `changed`, `removed` or `moved`, and makes the listing the inventory of a change. Once any entry carries one, every line opens with a three-letter gutter code (`NEW`, `CHG`, `DEL`, `MOV`), so the status is a word and never rests on colour. An entry's status passes to its children until a child states its own, because a file is new when its directory is. One status in the tree is a sentence under the title saying how many entries carry it; two or more are a bar of chips with counts that dim the rows they do not match, the same bar a `findings` list uses.

`section` is the `id` of a section on this board, and turns the entry's name into a link to it, so the inventory doubles as the jump map into the explanations. It is refused when no section has that id, because a link that scrolls nowhere promises an explanation the page does not hold.

#### `glossary`

Terms the board defines rather than assumes: `entries` of `{ term, detail }`. A `term` run elsewhere on the page lights its entry, and is lit by it.

#### `faq`

Anticipated reviewer questions: `items` of `{ term, detail }`, where `detail` may carry a `source` run.

### Figures

#### `diagram`

A layered node-and-edge graph, drawn as inline SVG. It shrinks a little to fit a narrower column; past that, the page shows the same parts as a list, so give every box a `note` that reads on its own.

```json
{
  "type": "diagram",
  "title": "Write path",
  "nodes": [
    { "id": "wal", "label": "Write-ahead log", "layer": 0, "role": "source" },
    { "id": "table", "label": "Table", "layer": 1, "role": "derived" }
  ],
  "edges": [{ "from": "wal", "to": "table", "kind": "derive", "label": "replayed into" }],
  "pins": [{ "x": 50, "y": 50, "text": "the seam that loses writes" }]
}
```

`layer` is the band a box sits in, counted from 0, and is required. `role` says what the box is and prints as a plain word in it: `client`, `edge`, `domain` (the default), `engine`, `source`, `derived` or `ephemeral`; `scripts/render-page/diagram/vocabulary.ts` holds the words. An edge's `kind` is `flow` (the default), `fanout` or `derive`, and its `label` replaces the kind's own words. A node's `note` is one clause on what it owns. The diagram's own `caption`, `Rich`, says what to take from it or what it leaves out.

Every edge end must name a declared node. A node's `detail` explains one box; a `pin` explains a place — a junction, a boundary, a gap between two boxes that no single node owns — with `x` and `y` as percentages of the drawing. The list a narrow column shows has no places to point at, so a pin's text names its own.

Three optional marks on a node say which boxes the reader must find and in what order:

- `emphasis: true` fills the box and strengthens its outline, for the few boxes the design turns on. It changes fill and stroke only, so the role's tag, dash pattern and weight, which carry the role without colour, survive it.
- `step` is an integer from 1 to 99, used once per diagram, drawn as a square numbered tile on the box's corner. The tile is square so it cannot be mistaken for a round annotation `pin`. Numbers say where to begin and which way to read; they do not have to cover every node.
- `tie` is a key shared with prose `tie` runs and a `code` block's `ties`: hovering or focusing any one lights all of them. A prose sentence that cites "step 3" can tie to the box carrying it, so the number is reused rather than re-explained.

A node or an edge may also carry `asks`, a list of question `id`s. Each is drawn there as a link showing the question's `ref` and where it stands, which is how a page `map` shows a reader where every question lands before they open one. A map drawn for one answer says so in its `caption`, with what another answer would change.

`flow` is `down` (the default) or `across`. Down is the layered graph, which routes an edge that skips or returns round the margin. A long pipeline drawn down is a column far taller than it is wide; `across` lays the layers left to right so the sequence reads like a sentence. `wrap` is the number of layers per row of an across flow, an integer of at least 2 and allowed only with `across`; rows alternate direction so each turn drops down the shared column instead of crossing the drawing. An across flow draws only edges between adjacent layers and refuses any other, naming the edge: use `down`, or a `mermaid` block, for a graph that skips or returns. Choosing a `wrap` whose row fits the reading column is covered in [presenting discovery results](../presentation.md#reading-order-inside-a-section).

#### `mermaid`

A Mermaid graph, rendered in the browser from its own `source`. The source travels with the page and stays visible when the runtime is absent or the graph is malformed, so a broken diagram degrades to the text that describes it rather than to nothing. `alt` is required.

#### `svg`

A hand-authored SVG, inlined as markup from a file beside the data. Inlined rather than referenced, because a board is one file; as markup rather than a data URL, so its own text inherits the page's tokens and stays selectable. Takes `src`, `alt`, an optional `title` and optional `pins`.

#### `image`

A picture, inlined so the board stays one file. Takes `src`, `alt`, an optional `caption` and optional `pins`. An SVG is inlined as markup rather than base64, because that is both smaller and themeable.

#### `embed`

A packed HTML document, embedded in a sandboxed frame.

```json
{
  "type": "embed",
  "src": "prototypes/picker.html",
  "alt": "The engine picker, running",
  "viewports": [{ "name": "Phone", "width": 390, "height": 780 }],
  "chrome": "example.internal/picker"
}
```

The author names a path; the builder packs that file's own stylesheets, scripts and images into one document and hands it over as `srcdoc`. The frame runs scripts but is denied `allow-same-origin`, so a prototype behaves like itself while being unable to read the page it sits in. The first viewport is the initial one, each gets a button, and the reader can turn the frame on its side; with none, the frame is 3:2 at the column's width. A viewport wider than the column is scaled down to fit, so a demo a phone reader must use declares a phone's width, such as 360.

An `embed` is also how a board lets the reader explore an abstract idea; such a demo meets [the demo contract](../presentation.md#an-abstract-idea-is-explored-not-only-told).

### Equations

#### `math`

A display equation, typeset by KaTeX when the board is built.

```json
{
  "type": "math",
  "tex": "B(t) = (1-t)^3 P_0 + 3(1-t)^2 t P_1 + 3(1-t) t^2 P_2 + t^3 P_3",
  "caption": "A CSS easing curve is this cubic Bézier"
}
```

`tex` is the TeX source and `caption` is optional `Rich`. The page carries typeset HTML and MathML, so the equation reads with scripting off and a screen reader speaks it; no KaTeX script reaches the page. A board holding any equation, block or [run](#inline-runs), carries KaTeX's stylesheet and the font families its equations use, inlined; a board holding none carries neither. An equation wider than the column scrolls inside its own box. `scripts/render-page/katex.ts` owns the pinned release, its checksums and the font selection.

### Source excerpts

#### `code`

A source excerpt, held verbatim. The block *is* the excerpt — its fields sit directly on it.

```json
{
  "type": "code",
  "language": "typescript",
  "label": "store/write.ts",
  "code": "await log.append(record);\nawait table.commit();",
  "highlight": [1],
  "selections": [
    { "text": "log.append(record)", "note": "the only durable step" }
  ],
  "comments": [{ "line": 2, "text": "not fsynced", "severity": "high" }],
  "ties": [{ "key": "commit", "lines": [2] }]
}
```

`language` is required and decides both the formatter and the grammar. The builder formats the excerpt before rendering it, then measures colour as ranges — never as markup — so no author byte can become a tag and no entity can be cut in half by a span boundary. `tokens` is written by the builder and is never authored.

A `selection` names the code it covers by its own `text`, verbatim as it reads *after* formatting, so re-indentation cannot move it. Where the text appears more than once, `occurrence` picks which match, 1-based, counted over non-overlapping runs. A selection that matches nothing, matches more than once with no `occurrence`, or names an `occurrence` past the last match is refused by JSON path.

#### `codepair`

Two excerpts read against each other, sharing one annotation sequence. Takes `eyebrow`, `caption` and `panels` — the two excerpts, left first.

#### `diff`

A before-and-after comparison whose changes the builder finds, so no change is hand-marked and no mark can disagree with the text. Author exactly one shape:

- `pairs` of `{ before, after, label? }` paragraphs, each word-diffed into one row; an empty side reads as `(new)` or `(removed)`;
- `before` and `after` as two whole texts, paired by paragraph at their blank lines;
- `panels`, two code excerpts as a `codepair` takes them, drawn as a pair with every changed line highlighted — use it for code and for a data contract, written as two interfaces whose doc comments say what each field means.

```json
{
  "type": "diff",
  "location": "Section of the page",
  "columns": ["Round 3", "Round 4"],
  "pairs": [{ "label": "ACID Profile", "before": "within timeoutThreshold", "after": "within TIMEOUT_THRESHOLD (5 minutes)" }]
}
```

`location` heads a leading column saying where each change sits, in whatever terms locate it best — a section heading, a line number, a clause. A pair's `label` fills it; whole texts under a `location` are numbered by paragraph. `columns` renames the two sides and, for `panels`, labels a panel that names no `label` of its own. `title` captions the comparison.

### Findings and readings

#### `findings`

Severity-ranked observations, the risk report's core. `items` of `{ id?, title, severity, text, owner?, evidence? }` where severity is `critical`, `elevated`, `watch` or `clear`.

`filters` adds a chip per severity present. A chip dims what it does not match rather than hiding it, so the set the reader is looking at never shrinks and the counts on the chips keep meaning what they say.

#### `risk-matrix`

Severity, likelihood and mitigation, one row per risk: `{ risk, severity, likelihood, mitigation }`.

#### `failure-map`

One failure, split into what prevents, detects and contains it: `failure` plus `prevent`, `detect` and `contain`, each a list of `Rich`.

#### `tradeoffs`

What a direction buys, what it costs, and where it stops working: `wins`, `costs`, `failsWhen`. The third is the one that makes the block honest — wins and costs alone read as a balanced case.

#### `readiness`

Labelled `n of m` readings, drawn as bars and stated as numbers: `items` of `{ label, value, of, note? }`.

#### `owners`

Who each piece of work is routed to: `people` of `{ name, initials?, role?, due? }`.

#### `kanban`

Lanes whose membership is itself the claim: `lanes` of `{ label, cards }`. A card is inline text, or `{ face, detail }` where `face` is that text and `detail` is `{ title, facts }` with `facts` shaped as a `ledger` fact; a detailed card opens its facts in a modal and, without the runtime, shows only its face. Give cards a detail when each stands for a record the reader will want to open one at a time without leaving the lanes.

#### `ledger`

Grouped rows that open for the whole of what is recorded about them: `groups` of `{ label, note?, progress?, facts, entries, empty? }`, each entry `{ code, title, status, tone?, facts }`, and each fact a `{ label, value }` pair. `progress` is `{ done, of }` and draws as a bar beside the group name; `tone` is `good`, `busy`, `bad` or `neutral`.

Where a `kanban` card carries only what fits on it, a ledger keeps the rest one disclosure away, in native `details` elements — no runtime, open when the page is printed, and already a disclosure to a screen reader. Use it when the record behind each row has more fields than a card can hold and the reader will want them one row at a time.

#### `timeline`

A dated or timestamped rail of moments: `items` of `{ when, title, state?, kind?, tags? }`, where `kind` is `plan-confirmed`, `discovery`, `deviation` or `todo`.

#### `deviations`

Where the build departed from the plan: `items` of `{ title, planned, found, chose, revisit? }`. The plan and the code are drawn against each other rather than in one paragraph, because the comparison is the claim.

#### `boards`

The hub's index of every board the run produced. It carries no fields: the boards come from the run's set file, which is the same list every board's drawer or index is drawn from.

### Questions

The questions are `choice`, `note`, `checklist`, `scale`, `decision`, `observations` and `quiz`. Each carries `id`, `ref`, `label` and `ask`, and may carry `response`. `id` is what the answer store keys by. `ref` is the citation code drawn on its chip and beside it — `D4`, `T5`, `Q2` — and must match `[A-Za-z0-9][A-Za-z0-9-]{0,5}`, six characters at most, because it is drawn inside a fixed chip. Both are unique across the board: two questions under one `id` share a radio group and erase each other, and two under one `ref` make every later citation ambiguous in exactly the conversation the code exists to serve. `response` is `decision` or `follow-up` — a decision is something the reader settles, a follow-up something they may ask for, and the reply keeps them apart so an untouched optional question is never reported as a refusal.

`gate` and `probe` are described here too because they belong to the same reading, but neither is a question block: a gate asks nothing and only scores, and a probe is answered by ranking rather than by choosing, so it carries an `id` and a `label` but no `ref` and no `ask`.

#### What a question rests on

`choice`, `note`, `checklist`, `scale` and `decision` also take the fields below, which the card draws around the answers. An "earlier" question is one that comes first in reading order; naming any other is refused, which keeps the board free of circles.

| Field | What it holds |
| --- | --- |
| `case` | `Rich`: what the question is about, drawn under the ask. It counts as the case a [cold reader](../presentation.md#a-board-stands-alone) needs |
| `recommendation` | why the recommended answer is the recommended one |
| `undo` | `{ "how": "easy" \| "hard", "why": "…" }`: what leaving the recommended answer later involves, or the hardest of the answers where none is recommended. Required wherever a question asked as a decision recommends an answer, and a `decision` block always recommends its approve |
| `follows` | `true` when the section's principle alone settles the question, so agreeing with the principle fills in the recommended answer. Accepted only under a principle, with a recommended answer that is easy to undo |
| `yourCall` | why the reader has to judge this one; never beside `follows` |
| `onlyIf`, `unless` | `{ "question": "…", "answer": "…" }`: the question matters only with, or only without, that answer to an earlier question. `answer` is a `choice` or `scale` answer by its `value`, or a `decision`'s approve words. Once it stops mattering the question reads "not needed" and is no longer counted; it stays on the page. When the earlier question itself stops mattering, one that is `onlyIf` its answer stops too, and one that is `unless` it still matters |
| `after` | the `id` of an earlier question to answer first. While that one has no answer, agreeing with the principle leaves this one open, and it stays the reader's to answer afterwards |
| `picture` | one picture showing every answer against the others: a [comparison picture](#comparison-pictures), or a `diagram`, `svg`, `image`, `embed` or `mermaid` block that does, or a `variants` block with one of those in every panel. It stands beside the answers where the page and the card are wide enough, and above them where they are not. `variants` always stand above, so that their panels can stand side by side |
| `noPicture` | why no picture would help, in one sentence, drawn on the card as "No picture: …" |
| `background` | blocks only some readers need, folded away inside the card; never a question |

A `choice` whose answers carry a `summary`, `pros` or `cons` needs `picture` or `noPicture`. How to pick one, and what counts as a reason, is in [presenting discovery results](../presentation.md#described-answers-are-compared-in-a-picture).

#### Comparison pictures

A picture drawn from data for the answers of a `choice` or a `scale`. Each has a `title`, names answers by their `value`, and marks the one the reader picks. `gates` draws every answer itself; the others need a row for each. `caption` says what to take from the picture.

| `type` | Use when the answers differ in | Fields beyond `title` and `caption` |
| --- | --- | --- |
| `time-bars` | how long something takes, or who waits for it | `unit`, `max`, `key`, `rows`, and optional `limit`, `slider`, `past` |
| `gates` | which cases each one stops | `heading`, and `cases` of `{ label, stoppedBy }` listing the answers that stop the case. Stopping is drawn as the good outcome, so use it only where each case is something to keep out |
| `lifespans` | how long each one keeps something | `marks` of `{ label, at }` with `at` a percentage of the line, and `rows` of `{ option?, until, note, tone? }` ending at a mark's `label`. A row with no `option` is the same whatever is answered; `"tone": "bad"` draws it as a cost |
| `routes` | where each one sends things | `from` and `to`, two lists of names, and `rows` of `{ option, links }` with links of `{ from, to, wrong? }`, `wrong` saying why that is the wrong place |

```json
{
  "type": "time-bars",
  "title": "What the caller sees while one invoice finalizes",
  "unit": "s",
  "max": 90,
  "key": { "solid": "Caller is waiting", "hatched": "Work continues without the caller" },
  "limit": { "at": 60, "label": "Gateway limit" },
  "slider": { "label": "This invoice takes", "min": 4, "value": 74 },
  "rows": [
    {
      "option": "Accept, then finalize",
      "stretches": [{ "is": "hatched", "to": "slider" }, { "is": "solid", "to": 0.8 }],
      "note": "Job ID in 0.2 s, and notified at {value} s."
    },
    {
      "option": "Complete in request",
      "stretches": [{ "is": "solid", "to": "slider" }],
      "note": "Invoice returned at {value} s.",
      "past": "Timed out at 60 s."
    }
  ],
  "caption": "At {value} s both work.",
  "past": "At {value} s B breaks."
}
```

A stretch runs `from` (0 when absent) `to` a number or `"slider"`, and later stretches are drawn over earlier ones. `{value}` is where the slider stands. A row with `past` breaks at the `limit` once the slider passes it, and the picture's own `past` then replaces its `caption`. `examples/data/guided-interview.json` holds one of each type.

#### `choice`

A single-answer question.

```json
{
  "type": "choice",
  "id": "engine",
  "ref": "D1",
  "label": "Storage engine",
  "ask": "Which engine do we build on?",
  "recommendation": "It is the only one that fsyncs on commit, and losing a write is the one failure we cannot repair.",
  "undo": { "how": "hard", "why": "Moving engines means rewriting every stored record." },
  "picture": {
    "type": "gates",
    "title": "What each engine survives",
    "heading": "The machine stops",
    "cases": [{ "label": "Halfway through a commit", "stoppedBy": ["B-tree"] }]
  },
  "choices": [
    {
      "value": "B-tree",
      "summary": "Durable by default.",
      "tags": ["Recommended"],
      "pros": ["fsyncs on commit"],
      "cons": ["slower writes"]
    },
    { "value": "LSM", "summary": "Fast writes, and a commit can be lost." }
  ]
}
```

`tags` come from a closed vocabulary — `Architectural`, `Ideal`, `Recommended`, `Pragmatic`, `Hotfix`, `Workaround` — and a tag outside it is refused rather than drawn, because an unrecognised word in a badge reads as an endorsement the page never made. Each tag has a colour of its own, and `Recommended` comes first whatever order they were listed in. `pros` and `cons` are drawn side by side, and stack where the option is too narrow for both. `summary`, `pros` and `cons` are plain text.

A material decision must explain its recommendation: the badge says which without saying why, and `recommendation` says why, under the answers. The options keep their authored order, and letters and shortcuts follow it.

#### `checklist`

A multi-select question; its answer is a set, joined by `", "`. Takes `options` of `{ value, summary?, recommended? }`; the options marked `recommended` together are the board's answer, accepted by one button. Optional `effect` of `{ heading, ticked, unticked }` puts beside every option what ticking it or leaving it leads to, so the list shows its own consequences. The renderer adds a **None** option last, so a reader who wants none of them answers `None` rather than leaving the question unanswered; ticking it clears the others and ticking another clears it. A `follow-up` whose whole answer is None, whatever its type, files under _Not requested_. Author one yourself (`None`, `None of these`, `None of them` or `None of the above`) only to give it a `summary`; it then replaces the added one.

#### `scale`

An ordered scale; its answer carries the chosen ordinal position. Takes `points` of `{ value, label?, recommended?, amount?, includes? }`, lowest first. `amount`, 0 to 100, draws how much a position comes to as a bar; `includes` lists what a position allows, drawn as steps instead. Give every point the same one of the two, so the scale shows its own differences.

#### `decision`

A yes/no question, answered by pressing Approve or Change, with an optional `placeholder` for the note beneath. Optional `labels` of `{ approve?, change?, note? }` rename the two buttons and the note's label; the answer and the reply print the same words. The two buttons must read differently, because the reply tells them apart by their words. A `follow-up` may set `"default": "approve"`; its approve button then carries a **Default** badge, pressing it or leaving the question alone files it under _Not requested_ as `<approve label> (default)`, and it counts as neither unanswered nor pending for the bulk approve. Without `default`, approving a follow-up requests it. A `decision` asked as a decision cannot declare a default, because leaving it alone settles nothing.

#### `note`

A free-text question, with an optional `placeholder`. Optional `nothing` is a button that answers with its words, such as `Nothing remains`, so a reader with nothing to add can say so rather than leave the question open.

#### `observations`

Numbered cards the reader ticks where one lands: `items` of `{ title, file?, found, impact, source? }`.

A `finding` states a risk the author already judged; an observation states something they noticed and are asking the reader whether it lands. That is why it carries no severity and does carry a tick — the reader's agreement is the missing half of it.

#### `quiz`

A question with a right answer, asked of whoever is about to merge.

```json
{
  "type": "quiz",
  "id": "fsync",
  "ref": "Q1",
  "label": "Durability",
  "ask": "What happens to an uncommitted write on a hard kill?",
  "explains": "cost",
  "options": [
    { "value": "It is lost", "correct": true, "because": "the log is not fsynced" },
    { "value": "It is replayed" }
  ]
}
```

`explains` is required. It names the section a wrong answer links back to, and is refused when the board holds no section by that name: a link-back that scrolls nowhere tells a reader who got the answer wrong that there is nothing more to read.

Exactly one option must be marked `correct`; none and the gate could never clear, two and the board holds a question with no single answer. `because` is revealed once the question is answered, on the right option and the wrong ones alike.

A quiz saves as a `choice` and reaches the reply like any other question. What `correct` adds is read only by `gate` — a wrong answer is never reported to the disposition machinery as a disagreement, because the reader was not being asked what they preferred.

#### `gate`

The merge verdict, filled from every quiz question on the board.

```json
{
  "type": "gate",
  "title": "Ready to merge?",
  "pass": "Merge it.",
  "fail": "Not yet — re-read the sections linked above."
}
```

It ships showing the unanswered state rather than being built by the runtime, so a board read with scripting off says plainly that the quiz decides whether to merge instead of showing an empty box. A gate on a board that asks no quiz question is refused: a gate with nothing to score would clear itself.

#### `probe`

A list the reader ranks, by dragging or by key: `id`, `label`, `items`. The authored order is the page's own proposal; the reply reports the reader's only once it differs from it, so a list left as drawn is never reported back as a ranking somebody made.
</blocks>

## Inline runs

<inline>
Any field typed `Rich` takes a string, or a list of runs. A run states what a span *is*, never what it should look like.

| Kind | What it marks |
| --- | --- |
| `text` | plain text, escaped and otherwise unstyled |
| `code` | an identifier, path, or fragment of code, set in the mono face |
| `mark` | a passage the page is drawing the reader's eye to |
| `dim` | a qualifier that should read quieter than the sentence around it |
| `sub` | a secondary label under a table cell's own value |
| `term` | a term the board defines; ties to its glossary entry both ways |
| `tie` | a span tied to the region of a code block that produces it |
| `link` | a link; only `http`, `https` and `mailto` are accepted |
| `source` | a citation naming where the surrounding claim came from |
| `provenance` | a figure and how far it is known: `measured` was read off a run or a record, `estimated` was worked out from something that was, `assumed` was taken as given and not checked, and `invented` only illustrates |
| `math` | an inline equation whose `text` is TeX, typeset as the [`math`](#math) block is |

```json
{
  "type": "prose",
  "text": [
    "A commit costs ",
    { "kind": "provenance", "text": "4ms", "level": "measured" },
    " on the write path, in ",
    { "kind": "code", "text": "store/write.ts" },
    "."
  ]
}
```

A bare string anywhere in the list is shorthand for a `text` run.
</inline>

## What the builder refuses

<refusals>
Every refusal names the problem *and* the JSON path it is at, so an author never has to search for it.

- a field of the wrong type, or a required field absent
- a `kind` outside `PAGE_KINDS`, or a block `type` the dispatcher does not know
- an `id` that is not a safe URL fragment, or a `ref` longer than six characters
- a duplicate section, question, finding or probe `id`, or a duplicate `ref`
- a table row that is not as long as its `columns`
- a diagram edge naming a node that was never declared, an `emphasis` that is not a boolean, a `step` that is not an integer from 1 to 99 or is used twice, a `wrap` with a `down` flow or below 2, and an across flow's edge between layers that are not adjacent
- a `tree` entry whose `status` is outside the four, or whose `section` names no section on the board
- a `variants` block with fewer than two items, or nested inside another
- a quiz whose `explains` names no section on the board
- a quiz that does not mark exactly one option `correct`
- a gate on a board that asks no quiz question
- a code selection whose `text` is only whitespace, matches nothing, matches more than once with no `occurrence`, or names an `occurrence` past the last match
- two code selections overlapping, since neither can wrap the other's characters
- a code line number past the end of the excerpt
- a `codepair` that does not hold exactly two panels
- a `diff` holding none or more than one of `pairs`, `before`/`after` and `panels`, a pair with no text on either side, or `columns` that are not two headings
- a choice tag outside the closed vocabulary
- a link whose scheme is not `http`, `https` or `mailto`
- a `math` block or run whose TeX KaTeX cannot parse, or that uses a command drawing a link, an image or raw markup (`\href`, `\url`, `\includegraphics`, `\htmlClass` and its kin), quoting KaTeX's message
- a board holding an equation when KaTeX cannot be loaded — no cache and no network, or a checksum that does not match — naming the cache file to delete or the URL to check, because an equation left as TeX is unreadable to the reader the board is for
- a board that asks a question and carries no `reply`
- a board with enough questions for the [index](../presentation.md#layout-follows-what-the-board-asks) and no `principle`
- a `principle` with no `lede`, holding no question the reader has to settle, or whose `against` names no `choice`, `scale` or `decision` on the board, or an answer it does not offer
- a question asked as a decision that recommends an answer and carries no `undo`
- `follows` outside a principle, on a follow-up, with no recommended answer or more than one, on an answer that is not easy to undo or that the principle argues against, or beside `yourCall`
- an `onlyIf`, `unless` or `after` naming a question that does not come earlier or an answer it does not offer, or a question carrying both `onlyIf` and `unless`
- a `choice` with described answers and neither `picture` nor `noPicture`, a question with both, a `variants` picture with a panel that draws nothing, or a question inside another's `picture` or `background`
- a `decision-explainer` section whose question has an ADR `ref` (`ADR-<n>`, or `A<n>` from ADR-100) and that holds no drawing or a second ADR
- a comparison picture that leaves out an answer, names one the question does not offer, or sits on a question other than a `choice` or a `scale`
- an `asks` naming no question on the board
- a `choice` or `decision` reached before its case: it has no `case`, its section has no `lede`, and no block other than a question, `gate`, `probe`, or `ledger` comes before it where the reader sees it. An open `disclosure` and a `variants` panel count for what follows them; a closed `disclosure` counts only for the questions it holds, because a reader who never opens it sees none of it. The rule is [a board stands alone](../presentation.md#a-board-stands-alone)
- a run set listing two boards under one `id`, omitting the board being rendered, or giving a board an `href` that leaves the run
</refusals>

## Where each shape is defined

<shapes>
| Shape | Module |
| --- | --- |
| page, section, theme, kinds | `scripts/render-page/types/page.ts` |
| the block union | `scripts/render-page/types/block.ts` |
| question blocks | `scripts/render-page/types/question.ts` |
| what a question rests on | `scripts/render-page/types/basis.ts` |
| comparison pictures | `scripts/render-page/types/picture.ts` |
| choices, options, observations, quiz options | `scripts/render-page/types/answer.ts` |
| excerpts, selections, ties, comments | `scripts/render-page/types/code.ts` |
| inline runs | `scripts/render-page/types/inline.ts` |
| the content sub-shapes | `scripts/render-page/types/content.ts` |
| ledger groups, rows and facts | `scripts/render-page/types/ledger.ts` |
| the diagram graph, node marks, `flow` and `wrap` | `scripts/render-page/diagram/shape.ts` |
| the `variants` block | `scripts/render-page/types/block.ts` |
| the run set | `scripts/render-page/types/set.ts` |
| the `math` block and run, KaTeX release, font selection | `scripts/render-page/types/block.ts`, `scripts/render-page/types/inline.ts`, `scripts/render-page/katex.ts` |

`scripts/render-page/block.ts` is the dispatcher every entry above answers to. Nothing checks the two against each other: a test comparing this file to that one would assert agreement between two checked-in artifacts, which `TST-CORE-13` forbids. Adding a block type therefore means adding its entry here in the same change.
</shapes>
