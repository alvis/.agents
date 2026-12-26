/** the index beside a board of many questions, its principles, and its map. */
export const SPINE_CSS = `
/* 18.5rem holds a principle's sentence in two or three lines and a question's
   label in one, and leaves a 1280px screen the 60rem a card with a picture
   beside its answers needs */
body[data-layout="index"]{--index:18.5rem; display:grid; grid-template-columns:var(--index) minmax(0,1fr); padding-bottom:0}
body[data-layout="index"] > :not(.spine,.page){grid-column:1/-1}
body[data-layout="index"] > .page{box-sizing:border-box; width:100%; max-width:77rem; margin-inline:auto; padding:3rem clamp(1.25rem,4vw,3.5rem) 6rem}
.spine{border-right:1px solid var(--ui-border); background:var(--ui-surface)}
.spine-bar{display:none}
.spine-panel{position:sticky; top:0; display:flex; flex-direction:column; height:100vh; height:100dvh}
.spine-head{padding:1.25rem 1.25rem .5rem}
.spine-head p{margin:0; color:var(--ui-faint); font-size:.8125rem}
.spine-head strong{display:block; font:600 1rem/1.3 var(--font-display)}
.spine-scroll{flex:1 1 auto; min-height:0; padding:.25rem .75rem 1rem; overflow-y:auto; overscroll-behavior:contain}
.spine-nav ul{margin:0; padding:0; list-style:none}
.spine-group{margin-top:.5rem}
.spine-name{display:grid; grid-template-columns:1.25rem minmax(0,1fr) auto; gap:.25rem; align-items:baseline; padding:.375rem .5rem; border-radius:var(--radius-chip); color:var(--ui-ink); font:600 .875rem/1.35 var(--font-body); text-decoration:none}
.spine-group[data-spine-principle] .spine-name{font:600 .9375rem/1.3 var(--font-principle)}
.spine-name:hover,.spine-link:hover{background:var(--ui-raised)}
.spine-number{color:var(--ui-faint)}
/* a bar at the edge, so it is told apart from the box round the open question */
.spine-name[aria-current="location"]{border-radius:0; box-shadow:inset 3px 0 0 var(--ui-ink)}
.spine-name[aria-current="location"] .spine-number{color:var(--ui-ink)}
.spine-name .nav-tally{color:var(--ui-faint); font:500 .8125rem/1.3 var(--font-body); letter-spacing:0; white-space:nowrap}
.spine-link{display:grid; grid-template-columns:1.25rem auto minmax(0,1fr); gap:.4rem; align-items:center; min-height:1.75rem; padding:.125rem .5rem; border-radius:var(--radius-chip); color:var(--ui-muted); font-size:.84375rem; line-height:1.3; text-decoration:none}
.spine-link:hover{color:var(--ui-ink)}
.spine-link[aria-current="true"]{background:var(--ui-raised); box-shadow:0 0 0 1px var(--ui-border-strong); color:var(--ui-ink); font-weight:600}
.spine-notes{margin-top:1.25rem; padding-inline:.5rem}
.spine-notes h3{margin:0 0 .4rem; color:var(--ui-faint); font:500 .8125rem/1.3 var(--font-body)}
.spine .board-set{flex-direction:column; width:auto; margin-top:1rem; border:0; padding:0 .5rem; background:none}
.spine-foot{display:grid; gap:.625rem; padding:.875rem 1.25rem 1rem; border-top:1px solid var(--ui-border)}
.spine-progress{margin:0; font-size:.84375rem; font-variant-numeric:tabular-nums}
.spine-segments{display:flex; gap:3px}
.spine-segments i{flex:1; height:6px; border-radius:3px; background:var(--ui-border-strong)}
.spine-segments i[data-status="confirmed"]{background:var(--ui-positive)}
.spine-segments i[data-status="changed"]{background:var(--ui-amber)}
.spine-segments i[data-status="answered"]{background:var(--ui-accent)}
.spine-segments i[data-status="unneeded"]{background:var(--ui-border)}
.spine .copy{justify-content:center; width:100%; margin:0; padding:.5rem .875rem; border-radius:var(--radius-control); font:600 .9rem/1.3 var(--font-body); letter-spacing:0; text-transform:none}
.spine .copy:hover{color:var(--ui-on-primary)}
.spine-tools{display:flex; gap:.25rem; align-items:center; margin-left:-.5rem}
.spine-tools .btn{min-height:2rem; font-size:.8125rem}
.spine-tools .scheme{margin:0 0 0 auto}

/* the counts double as the key to the shapes, so a reader learns what each one
   means where they first meet it */
.triage{display:flex; flex-wrap:wrap; gap:.5rem 1.6rem; margin:.35rem 0 0; padding:.75rem 0; border-block:1px solid var(--ui-border); font-size:.9375rem}
.triage-link{display:inline-flex; gap:.5rem; align-items:center; min-height:2rem; color:inherit; text-decoration:none}
.triage-link > span{text-decoration:underline; text-decoration-color:var(--ui-border-strong); text-underline-offset:.25em}
.triage-link:hover > span{text-decoration-color:currentColor}
.triage-link[data-settled="true"]{color:var(--ui-faint); pointer-events:none}
.triage-link[data-settled="true"] > span{text-decoration:none}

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

/* one line of facts rather than a strip of figures, because every line above
   the first question is one the reader scrolls past to reach it */
body[data-layout="index"] .masthead .metrics{display:flex; flex-wrap:wrap; gap:.25rem 1.75rem; margin:0; clip-path:none; border:0; font-size:.9375rem}
body[data-layout="index"] .masthead .metric{display:flex; flex-wrap:wrap; gap:0 .45rem; padding:0; border:0}
body[data-layout="index"] .masthead .metric :is(dt,dd){margin:0; font:inherit; letter-spacing:0}
body[data-layout="index"] .masthead .metric dd{font-weight:600}

.map{display:grid; grid-template-columns:minmax(0,1fr); gap:.75rem; margin-bottom:1rem}
.map-heading{display:flex; gap:.8rem; align-items:center}
.map-filter{display:flex; flex-wrap:wrap; gap:.375rem}
.map-filter[hidden]{display:none}
.map-filter button{min-height:1.9rem; padding:.2rem .7rem; border:1px solid var(--ui-border-strong); border-radius:9999px; background:none; color:var(--ui-muted); font:500 .8125rem/1.3 var(--font-body); cursor:pointer}
.map-filter button:hover{border-color:var(--ui-ink); color:var(--ui-ink)}
.map-filter button[aria-pressed="true"]{border-color:var(--ui-ink); background:var(--ui-ink); color:var(--ui-canvas)}
.ask-pin{font:700 .78rem/1 var(--font-mono); text-decoration:none}
.ask-pin .glyph{width:.75rem; height:.75rem}
svg .ask-pin rect{fill:var(--ui-raised); stroke:var(--ui-ink); stroke-width:1.5}
svg .ask-pin text{fill:var(--ui-ink)}
svg .ask-pin:hover rect{fill:var(--ui-surface)}
svg .ask-pin:focus-visible{outline:3px solid var(--ui-focus); outline-offset:2px}
svg .ask-pin[data-status="confirmed"] rect{fill:var(--ui-positive-soft); stroke:var(--ui-positive)}
svg .ask-pin[data-status="confirmed"] text{fill:var(--ui-positive-ink)}
svg .ask-pin[data-status="changed"] rect{fill:var(--ui-amber-soft); stroke:var(--ui-amber)}
svg .ask-pin[data-status="changed"] text{fill:var(--ui-amber-ink)}
svg .ask-pin[data-status="answered"] rect{fill:var(--ui-accent-soft); stroke:var(--ui-accent)}
svg .ask-pin[data-status="answered"] text{fill:var(--ui-accent-ink)}
svg .ask-pin[data-status="unneeded"] rect{stroke:var(--ui-border-strong); stroke-dasharray:3 3}
svg .ask-pin[data-status="unneeded"] text{fill:var(--ui-faint)}
/* by its ink rather than its opacity: a see-through pin shows the box behind
   it as a line struck across its code */
svg .ask-pin[data-dimmed] rect{fill:var(--ui-raised); stroke:var(--ui-border)}
svg .ask-pin[data-dimmed] text{fill:var(--ui-border-strong)}
.ask-pin[data-dimmed] [data-pin-shape]{opacity:.4}
.dg-parts .ask-pin[data-dimmed]{border-color:var(--ui-border); background:none; color:var(--ui-border-strong)}
.dg-parts .ask-pin{display:inline-flex; gap:.3rem; align-items:center; justify-content:center; min-width:2.75rem; min-height:2rem; padding:0 .4rem; border:1.5px solid var(--ui-ink); border-radius:.45rem; color:var(--ui-ink)}
.dg-parts .ask-pin[data-status="confirmed"]{border-color:var(--ui-positive); background:var(--ui-positive-soft); color:var(--ui-positive-ink)}
.dg-parts .ask-pin[data-status="changed"]{border-color:var(--ui-amber); background:var(--ui-amber-soft); color:var(--ui-amber-ink)}
.dg-parts .ask-pin[data-status="answered"]{border-color:var(--ui-accent); background:var(--ui-accent-soft); color:var(--ui-accent-ink)}
.dg-parts .ask-pin[data-status="unneeded"]{border:1px dashed var(--ui-border-strong); color:var(--ui-faint)}

/* 60rem: below it the index would leave the page under 41rem, too narrow for a
   picture, so it folds into a bar with the same panel behind it */
@media (max-width:60rem){
  body[data-layout="index"]{grid-template-columns:minmax(0,1fr); padding-bottom:calc(4rem + env(safe-area-inset-bottom))}
  body[data-layout="index"] > .page{padding-block:1.75rem 3rem}
  .spine{border:0; background:none}
  .spine-bar{position:fixed; z-index:61; inset:auto 0 0; display:flex; gap:.75rem; align-items:center; padding:.5rem 1rem calc(.5rem + env(safe-area-inset-bottom)); border-top:1px solid var(--ui-border-strong); background:var(--ui-raised); font-size:.875rem; font-variant-numeric:tabular-nums}
  .spine-bar .copy{width:auto; margin-left:auto}
  .spine-panel{position:fixed; z-index:60; inset:0; height:auto; padding-bottom:calc(3.75rem + env(safe-area-inset-bottom)); background:var(--ui-surface); visibility:hidden}
  .spine[data-open="true"] .spine-panel{visibility:visible}
  body:has(.spine[data-open="true"]){overflow:hidden}
  .spine-foot .copy,.spine-foot .spine-progress{display:none}
  .spine-link{font-size:.9375rem}
  .spine-name{align-items:center}
}
/* 44rem: a phone, where the two sides of a principle share its width */
@media (max-width:44rem){
  .principle-act > .btn{flex:1 1 auto; justify-content:center}
}
`.trim();
