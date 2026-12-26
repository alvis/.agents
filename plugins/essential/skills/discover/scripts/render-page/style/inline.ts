/** the styled spans a rich-text value can carry. */
export const INLINE_CSS = `
code.mono{padding:.1em .35em; border:1px solid var(--ui-border); border-radius:.35rem; background:var(--ui-surface)}
mark{padding:.05em .2em; border-radius:.25rem; background:var(--ui-surface); background:color-mix(in srgb, var(--ui-ink) 12%, var(--ui-canvas)); color:var(--ui-ink)}
a{color:var(--ui-link); text-decoration-color:var(--ui-control); text-underline-offset:.2em}
a:hover{text-decoration-color:currentColor}
.dim{color:var(--ui-faint)}
/* a cell's second line, so a figure and its qualifier share one cell without
   the qualifier competing with it */
.sub{display:block; color:var(--ui-faint); font-size:.85em}
/* SC-6 — the rule under a term is the channel that survives greyscale; the
   definition is carried here and given a real disclosure in a later stage */
.term{border-bottom:1px dotted var(--ui-border-strong)}
.source-ref{padding:.05em .4em; border:1px dashed var(--ui-border-strong); border-radius:.35rem; color:var(--ui-muted); font-family:var(--font-mono); font-size:.86em}
/* the id is authored into the page rather than drawn by the stylesheet, so
   a reader searching for it finds it */
.source-id{font-weight:700; overflow-wrap:anywhere}
/* SC-6 — the level is a word in the markup, not a colour and not generated
   content: it survives greyscale, reaches the accessibility tree, and answers
   find-in-page */
.provenance{padding:.05em .5em; border:1px solid var(--ui-border-strong); border-radius:9999px; font-family:var(--font-mono); font-size:.86em}
.provenance-level{font-weight:700}
/* how far a figure can be trusted reads as how solid its edge is, never as a
   colour, which would say it had been answered. An invented one is inverted,
   because it is the one a reader must not quote */
.provenance[data-provenance="measured"]{border-color:var(--ui-ink)}
.provenance[data-provenance="estimated"]{border-style:dashed; border-color:var(--ui-control)}
.provenance[data-provenance="assumed"]{border-style:dotted; border-color:var(--ui-control); color:var(--ui-muted)}
.provenance[data-provenance="invented"]{border-color:var(--ui-ink); background:var(--ui-ink); color:var(--ui-canvas)}
`.trim();
