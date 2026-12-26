/** the reading column, the masthead, and section structure. */
export const LAYOUT_CSS = `
/* the reading column is min(available, cap) and is centred, so it never
   narrows as the window widens. Only a board of many questions gives up space
   beside it, to the index in the spine's own sheet */
.page{width:min(100% - 2 * var(--pad), var(--cap)); margin-inline:auto; padding-block:3rem 4rem}
.prose{max-width:70ch}

.masthead{display:flex; flex-direction:column; gap:.9rem; margin-bottom:2.5rem}
.eyebrow{margin:0; color:var(--ui-faint); font-size:.875rem}
h1{margin:0; max-width:24ch; font:600 clamp(2rem,3.4vw,2.75rem)/1.08 var(--font-display); letter-spacing:-.03em; text-wrap:balance}
.lede{margin:0; max-width:60ch; color:var(--ui-muted); font-size:1.05rem}

.section{display:flex; flex-direction:column; gap:1.1rem; margin-block:4rem}
@media (max-width:44rem){.section{margin-block:3rem}}
/* the note control follows the title in a column of its own, never inside the
   heading text, where it would be read as part of the section's name */
.section-heading{display:grid; grid-template-columns:minmax(0,max-content) auto; gap:.45rem .8rem; align-items:center; justify-content:start}
.section-heading h2{margin:0; max-width:32ch; font-family:var(--font-display); font-weight:540; font-size:clamp(1.6rem,2.6vw,2.1rem); line-height:1.12; letter-spacing:-.025em}
.section-no{grid-column:1/-1; margin:0; color:var(--ui-faint); font-size:.875rem}
/* 70ch is the longest line that still reads as a sentence rather than a
   column of text to track across; the lede is the section's answer, so it is
   set apart from the blocks below by being muted rather than by being small */
.section-lede{margin:0; max-width:70ch; color:var(--ui-muted); font-size:1.05rem; line-height:1.55}
.section-asks{display:flex; flex-wrap:wrap; gap:.4rem; align-items:center; margin:0}
.section-asks-label{margin-inline-end:.2rem; color:var(--ui-faint); font:600 .8125rem/1.2 var(--font-body)}
/* the status colours come from .q-chip[data-status], the same rules the
   drawer's strip uses; only the shape differs, because this chip carries a
   state word beside the ref and so cannot be the strip's two-character square */
.section-asks .q-chip{display:inline-flex; gap:.4rem; align-items:baseline; height:auto; min-height:1.7rem; padding:.25rem .55rem}
.q-chip-state{font:600 .8125rem/1.2 var(--font-body)}
.section-body{display:flex; flex-direction:column; gap:1.4rem}
`.trim();
