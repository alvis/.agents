/** the list a reader puts in order. */
export const PROBE_CSS = `
/* an ordering probe. The list is numbered by CSS rather than by an <ol>
   marker so the number stays put as items move past each other: a marker that
   travelled with its item would report the order the reader started from. */
.probe{margin:0; padding:1.4rem 1.5rem; border:1px solid var(--ui-border); border-radius:var(--radius-question); background:var(--ui-raised); box-shadow:var(--ui-shadow)}
.probe-title{margin:0; font-family:var(--font-display); font-size:1.2rem; font-weight:560; letter-spacing:-.015em}
.probe-hint{margin:.5rem 0 1rem; max-width:70ch; color:var(--ui-muted); font-size:.9rem}
.probe-list{counter-reset:rank; margin:0; padding:0; list-style:none; display:grid; gap:.5rem}
.probe-item{counter-increment:rank; display:flex; gap:.7rem; align-items:center; min-height:2.75rem; padding:.6rem .9rem; border:1px solid var(--ui-border-strong); border-radius:var(--radius-control); background:var(--ui-canvas); cursor:grab}
.probe-item::before{content:counter(rank); flex:0 0 auto; min-width:1.4rem; color:var(--ui-faint); font:700 .82rem/1.4 var(--font-mono)}
.probe-item:focus-visible{outline:3px solid var(--ui-focus); outline-offset:2px}
/* the dragged item stays visible rather than being hidden: a reader watching
   a gap move has to guess what is in it */
.probe-item.is-dragging{opacity:.55; border-style:dashed; cursor:grabbing}
.probe-text{flex:1 1 auto; min-width:0}
.probe-moves{display:flex; gap:.3rem; flex:0 0 auto}
.probe-move{width:2.2rem; min-height:2.2rem; border:1px solid var(--ui-border-strong); border-radius:var(--radius-control); background:var(--ui-raised); color:var(--ui-muted); font:700 .9rem/1 var(--font-mono); cursor:pointer}
.probe-move:hover{border-color:var(--ui-ink); color:var(--ui-ink)}
`.trim();
