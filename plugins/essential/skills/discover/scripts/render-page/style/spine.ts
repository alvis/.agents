/** a principle: its statement, and where the reader takes a side on it. */
export const SPINE_CSS = `
/* serif is spent on one thing: a sentence the reader may agree or disagree
   with. Everything they answer, and everything the page says of itself, is sans */
.section[data-principle] h2{max-width:34ch; font:500 clamp(1.75rem,2.7vw,2.375rem)/1.12 var(--font-principle); letter-spacing:-.018em; text-wrap:pretty}
.section[data-principle] .section-heading{margin-bottom:-.35rem}
.principle-against{margin:-.5rem 0 0; color:var(--ui-faint); font-size:.9rem}
.principle-against a{color:var(--ui-link); font-weight:600}
.principle-act{display:flex; flex-wrap:wrap; gap:.4rem .5rem; align-items:center}
.principle-act[hidden]{display:none}
.principle-act small{color:var(--ui-muted); font-size:.875rem}
/* agreeing with a principle and then answering against it is the reader's
   right, and the one thing here worth interrupting them for */
.principle-act small[data-conflict="true"]{color:var(--ui-amber-ink); font-weight:600}
.principle-act .btn.quiet{border-color:var(--ui-border-strong); color:var(--ui-ink); padding-inline:.875rem}
.principle-act [data-agree][aria-pressed="true"]{border-color:var(--ui-positive); background:var(--ui-positive-soft); color:var(--ui-positive-ink)}
.principle-act [data-disagree][aria-pressed="true"]{border-color:var(--ui-amber); background:var(--ui-amber-soft); color:var(--ui-amber-ink)}
.principle-reason{margin-top:0}

/* 44rem: a phone, where the two sides of a principle share its width */
@media (max-width:44rem){
  .principle-act > .btn{flex:1 1 auto; justify-content:center}
}
`.trim();
