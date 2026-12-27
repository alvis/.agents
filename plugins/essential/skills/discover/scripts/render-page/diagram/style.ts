/**
 * a drawing whose file asks for a share of the page's width, or fixes neither
 * its width nor its height. It takes its width from its frame, so a frame that
 * shrank to it would leave both with none.
 */
const UNSIZED = `div[role="img"] > svg:is([width$="%"],:is(:not([width]),[width="auto"]):is(:not([height]),[height="auto"],[height$="%"]))`;

/** the stylesheet the `diagram` block needs, appended to the page's own. */
export const DIAGRAM_CSS = `
.diagram{container:diagram/inline-size; display:flex; flex-direction:column; gap:.8rem; width:100%; min-width:0; margin:0}
.diagram-title{margin:0; font-family:var(--font-display); font-weight:560; font-size:1.15rem; letter-spacing:-.015em}
/* the drawing gives up a little size to fit its column. Past that its words
   would be too small to read, and the page's own rules, one for each width it
   draws, swap it for the list of parts below */
.diagram-frame{overflow-x:auto; padding:.4rem; border:1px solid var(--ui-border); border-radius:var(--radius-card); background:var(--ui-raised)}
.diagram-frame svg{display:block; max-width:100%; height:auto}
.diagram-caption{margin:0; max-width:75ch; color:var(--ui-muted); font-size:.875rem}

.dg-fold{display:none}
.dg-fold > summary{align-content:center; color:var(--ui-link); font-size:.9375rem; font-weight:600; cursor:pointer}
.dg-parts{display:grid; margin:.35rem 0 0; padding:0; border:1px solid var(--ui-border); border-radius:var(--radius-card); background:var(--ui-raised); list-style:none}
.dg-parts > li{padding:.75rem .9rem}
.dg-parts > li + li{border-top:1px solid var(--ui-border)}
.dg-parts > li.is-active{background:var(--ui-accent-soft); box-shadow:inset 3px 0 var(--ui-accent)}
.dg-parts p{display:flex; flex-wrap:wrap; gap:.35rem .5rem; align-items:center; margin:0}
.dg-parts .dg-part-note{display:block; color:var(--ui-muted); font-size:.875rem}
.dg-part-role{color:var(--ui-faint); font-size:.8125rem}
.dg-part-step{display:inline-grid; place-items:center; min-width:1.35rem; height:1.35rem; border-radius:.25rem; background:var(--ui-ink); color:var(--ui-canvas); font:700 .78rem/1 var(--font-mono)}
.dg-parts ul{display:grid; gap:.35rem; margin:.4rem 0 0; padding:0; color:var(--ui-muted); font-size:.875rem; list-style:none}
.dg-parts ul li{display:flex; flex-wrap:wrap; gap:.35rem .5rem; align-items:center}

.dg-tag{font:500 .8125rem/1 var(--font-body); fill:var(--ui-faint)}
.dg-label{font:560 .9rem/1 var(--font-body); fill:var(--ui-ink)}
/* the halo is painted under the glyphs, so a label stays readable wherever it
   crosses a line it does not belong to */
.dg-edge-label{font:.8125rem/1 var(--font-body); fill:var(--ui-muted); paint-order:stroke; stroke:var(--ui-raised); stroke-width:3px; stroke-linejoin:round}

/* role reaches the reader as tag, then stroke pattern, then stroke weight, and
   only then colour: blue does the work, green holds the record, amber does not
   last. The tag alone is injective. */
.dg-box{fill:var(--ui-canvas); stroke:var(--ui-border-strong); stroke-width:1.5}
.dg-node-client .dg-box{stroke:var(--ui-faint); stroke-dasharray:5 4}
.dg-node-edge .dg-box{stroke:var(--ui-accent); stroke-dasharray:5 4}
.dg-node-domain .dg-box{stroke:var(--ui-border-strong)}
.dg-node-engine .dg-box{stroke:var(--ui-accent); stroke-width:2.75}
.dg-node-source .dg-box{stroke:var(--ui-positive); stroke-width:2}
.dg-node-derived .dg-box{stroke:var(--ui-positive); stroke-width:1}
.dg-node-ephemeral .dg-box{stroke:var(--ui-amber); stroke-dasharray:1.5 3.5}
.dg-box-inner{fill:none; stroke:var(--ui-positive); stroke-width:1}
/* emphasis sets fill and stroke colour and nothing else, so the role's dash and
   weight, which carry the role without colour, are still there under it. The
   fill is the accent mixed into the canvas because the soft accent token is
   within 1.1:1 of the canvas in the light scheme and reads as no fill at all; a
   mix follows the scheme because both of its inputs do. The first declaration
   is what a browser without color-mix keeps */
.dg-node.is-emphasis .dg-box{fill:var(--ui-accent-soft); fill:color-mix(in srgb, var(--ui-accent) 22%, var(--ui-canvas)); stroke:var(--ui-accent-ink)}
/* the tag is the one channel that carries the role without colour, and the
   faint ink it has elsewhere falls to about 3:1 on a tinted ground */
.dg-node.is-emphasis .dg-tag{fill:var(--ui-muted)}
/* lit inverts the colours, as a lit pin does, so a box that is lit never looks
   like a box that is emphasised: one is a filled ground, the other a dark one */
.dg-node.is-active .dg-box{fill:var(--ui-accent-ink); stroke:var(--ui-accent-ink)}
.dg-node.is-active .dg-label,.dg-node.is-active .dg-tag{fill:var(--ui-accent-soft)}
/* the ring in the canvas colour keeps the badge apart from the box it sits on,
   lit or not */
.dg-step rect{fill:var(--ui-ink); stroke:var(--ui-canvas); stroke-width:1.5}
.dg-step text{font:700 .78rem/1 var(--font-mono); fill:var(--ui-canvas)}
.dg-node:focus{outline:none}
.dg-node:focus-visible{outline:3px solid var(--ui-focus); outline-offset:3px}
.dg-node:focus-visible .dg-box{stroke:var(--ui-focus); stroke-width:3; stroke-dasharray:none}

.dg-edge{fill:none; stroke-width:1.9}
.dg-edge-flow{stroke:var(--ui-accent)}
.dg-edge-fanout{stroke:var(--ui-amber); stroke-dasharray:5 4}
.dg-edge-derive{stroke:var(--ui-positive); stroke-dasharray:2 3}
/* last, so a long-range edge reads as long-range whatever it carries; its
   arrowhead still says which kind it is */
.dg-edge-around{stroke-dasharray:9 5}
.dg-head-flow{fill:var(--ui-accent)}
.dg-head-fanout{fill:none; stroke:var(--ui-amber); stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round}
.dg-head-derive{fill:var(--ui-positive)}

.diagram-legend{display:flex; flex-wrap:wrap; gap:.5rem 1.35rem; color:var(--ui-muted); font-size:.82rem}
.dg-key{display:inline-flex; gap:.5rem; align-items:center}
.dg-key-tag{color:var(--ui-ink); font-weight:600}
.dg-key-line{width:1.5rem; border-top:2px solid}
.dg-key-flow{color:var(--ui-accent)}
.dg-key-fanout{color:var(--ui-amber); border-top-style:dashed}
.dg-key-derive{color:var(--ui-positive); border-top-style:dotted}
.dg-key-around{color:var(--ui-muted); border-top-style:dashed}

/* a file tree is text, so it inherits the mono face and the reader's own size
   rather than being drawn at a fixed one */
.tree-figure{display:flex; flex-direction:column; gap:.6rem; margin:0}
.tree-title{font-family:var(--font-display); font-weight:560; font-size:1.05rem; color:var(--ui-ink)}
.tree{overflow-x:auto; margin:0; padding:.2rem 0 .2rem 1rem; border-left:2px solid var(--ui-border); color:var(--ui-ink); font:.82rem/1.7 var(--font-mono); tab-size:2}
.tree-note{color:var(--ui-muted)}
/* the gutter's word is what says the status; colour only echoes it, so it
   survives greyscale. Moved has no colour of its own: it is the one status that
   is neither good nor bad news, so it stays the muted base */
.tree-status{color:var(--ui-muted); font-weight:700}
.tree-status[data-status="new"]{color:var(--ui-positive-ink)}
.tree-status[data-status="changed"]{color:var(--ui-amber-ink)}
.tree-status[data-status="removed"]{color:var(--ui-critical-ink)}
.tree-link{color:inherit; text-decoration:underline; text-decoration-color:var(--ui-border-strong); text-underline-offset:.2em}
.tree-link:hover{text-decoration-color:currentColor}
.tree-link:focus-visible{outline:2px solid var(--ui-focus); outline-offset:2px; border-radius:.2rem}
.tree-legend{margin:0; color:var(--ui-muted); font:.82rem/1.5 var(--font-mono)}
/* the figure's own gap spaces the bar, so the bar brings no margin of its own */
.tree-figure .filter-chips{margin:0}

.mermaid-figure{display:flex; flex-direction:column; gap:.8rem; margin:0}
.mermaid-canvas{overflow-x:auto; padding:.4rem; border:1px solid var(--ui-border); border-radius:var(--radius-card); background:var(--ui-raised)}
.mermaid-canvas svg{display:block; max-width:none; height:auto}
/* a failed graph is stated, not hidden: the tone matches the critical callout
   so it reads as a defect in the page rather than as part of the diagram */
.mermaid-error{margin:0; padding:.7rem .9rem; border-left:3px solid var(--ui-critical); background:var(--ui-critical-soft); color:var(--ui-critical-ink); font:600 .84rem/1.5 var(--font-body)}
.mermaid-alt{margin:0; color:var(--ui-muted); font-size:.88rem}
.mermaid-source{border:1px solid var(--ui-border); border-radius:var(--radius-card); background:var(--ui-surface)}
.mermaid-source summary{padding:.45rem .7rem; color:var(--ui-muted); font:650 .78rem/1.4 var(--font-mono); letter-spacing:.08em; cursor:pointer}
.mermaid-source pre{overflow-x:auto; margin:0; padding:0 .7rem .7rem; color:var(--ui-ink); font:.8rem/1.6 var(--font-mono)}
.mermaid-figure[data-mermaid-state="failed"] .mermaid-source{border-color:var(--ui-critical)}

.svg-figure{display:flex; flex-direction:column; gap:.8rem; margin:0}
/* the drawing inherits the page's ink, so a hand-authored SVG that sets no
   fill of its own follows the scheme instead of staying black in the dark */
.svg-frame{width:fit-content; max-width:100%; padding:.4rem; border:1px solid var(--ui-border); border-radius:var(--radius-card); background:var(--ui-raised); color:var(--ui-ink)}
.svg-frame svg{display:block; max-width:100%; height:auto}
/* 44rem: past here fitting the drawing shrinks its words below reading size, so
   it keeps the size it was drawn at and the frame scrolls. The margin is room
   for a whole pin at the drawing's edge, which a frame that scrolls would cut */
@media (max-width:44rem){
.svg-frame{overflow-x:auto}
.svg-frame svg{max-width:none}
.svg-frame > .pin-frame{width:max-content; margin:1.25rem}
}
:is(.svg-frame,.pin-frame):has(${UNSIZED}){width:auto}
:is(.svg-frame,.pin-frame) ${UNSIZED}{width:100%}

.image-figure{display:flex; flex-direction:column; gap:.7rem; margin:0}
/* align-self is what keeps a picture at its own size: the figure is a column
   flex box, whose default stretch sets the used width and would blow a 400px
   screenshot up to the column and blur it. A max-width cannot prevent that —
   it bounds the width, it does not stop the stretch */
.image-shot{display:block; align-self:start; max-width:100%; height:auto; border:1px solid var(--ui-border); border-radius:var(--radius-card)}
/* an inlined drawing takes the page's ink, so an SVG that sets no fill of its
   own follows the scheme rather than staying black in the dark */
.image-drawing{overflow-x:auto; color:var(--ui-ink)}
.image-drawing svg{display:block; max-width:100%; height:auto}
.image-caption{margin:0; color:var(--ui-muted); font-size:.88rem}

.embed-figure{display:flex; flex-direction:column; gap:.8rem; margin:0}
.embed-chrome{overflow:hidden; border:1px solid var(--ui-border); border-radius:var(--radius-card); background:var(--ui-surface)}
.embed-chrome[data-embed-bare]{border:0; background:none}
.embed-bar{display:flex; flex-wrap:wrap; gap:.6rem; align-items:center; padding:.5rem .7rem; border-bottom:1px solid var(--ui-border); background:var(--ui-raised)}
.embed-chrome[data-embed-bare] .embed-bar{padding:0 0 .55rem; border-bottom:0; background:none}
.embed-dots{display:flex; gap:.32rem}
.embed-dots i{width:.5rem; height:.5rem; border-radius:50%; background:var(--ui-border-strong)}
.embed-chrome[data-embed-bare] .embed-dots{display:none}
/* the URL bar is chrome, not a link: it says what page the mockup is standing
   in for, and there is nothing behind it to follow */
.embed-url{flex:1 1 12rem; min-width:0; overflow:hidden; padding:.16rem .6rem; border:1px solid var(--ui-border); border-radius:999px; background:var(--ui-surface); color:var(--ui-muted); font:.78rem/1.6 var(--font-mono); text-overflow:ellipsis; white-space:nowrap}
.embed-controls{display:flex; gap:.45rem; align-items:center; margin-left:auto}
/* the widths read as one segmented control so it is plain they are mutually
   exclusive, while rotation sits outside it as the separate thing it is */
.embed-viewports{display:flex; overflow:hidden; border:1px solid var(--ui-border); border-radius:999px}
.embed-viewport,.embed-rotate{display:inline-flex; gap:.3rem; align-items:center; padding:.3rem .55rem; border:1px solid var(--ui-border); border-radius:999px; background:var(--ui-surface); color:var(--ui-muted); font:650 .8125rem/1.4 var(--font-body); cursor:pointer}
.embed-viewports .embed-viewport{border:0; border-radius:0}
.embed-viewports .embed-viewport + .embed-viewport{border-left:1px solid var(--ui-border)}
.embed-viewport:hover,.embed-rotate:hover{border-color:var(--ui-border-strong); color:var(--ui-ink)}
.embed-viewport[aria-pressed="true"],.embed-rotate[aria-pressed="true"]{border-color:var(--ui-ink); background:var(--ui-surface); color:var(--ui-ink)}
.embed-viewport:focus-visible,.embed-rotate:focus-visible{outline:2px solid var(--ui-ink); outline-offset:2px}
.embed-rotate{padding:.24rem .45rem}
.embed-icon{width:1rem; height:1rem; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round}
/* the stage is the fixed box the frame is scaled inside: the frame keeps its
   declared pixel size so the embedded document lays itself out at that width,
   and the transform is what fits it into the column */
.embed-stage{position:relative; overflow:hidden; width:100%; background:var(--ui-canvas)}
.embed-frame{display:block; position:absolute; top:0; left:0; width:100%; height:100%; border:0; transform-origin:top left; background:#fff}
/* with no declared viewport there is nothing to scale to, so the frame simply
   fills the column at a stated ratio rather than at a guessed height */
.embed-figure[data-embed-fluid] .embed-stage{aspect-ratio:3/2}
.embed-figure[data-embed-fluid] .embed-frame{position:static; transform:none}
`;
