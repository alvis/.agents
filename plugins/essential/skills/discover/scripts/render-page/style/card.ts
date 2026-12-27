/** a question's card: its row, its answers, and what it rests on. */
export const CARD_CSS = `
/* shut, a question is one row of a list; open, it is the one raised surface on
   the page, so a reader always knows which question they are in */
.ask{container:ask/inline-size; border-top:1px solid var(--ui-border); scroll-margin-top:1rem}
.ask + .ask{margin-top:-1.4rem}
/* the label takes the room it needs and the state what is left, down to the
   8rem that still shows a couple of its words */
.ask-row{display:grid; grid-template-columns:1.25rem auto minmax(0,max-content) minmax(8rem,1fr); gap:.6rem; align-items:center; min-height:3.25rem; padding:.5rem .75rem; border-radius:var(--radius-chip); list-style:none; cursor:pointer}
.ask-row::-webkit-details-marker{display:none}
.ask-row:hover{background:var(--ui-surface)}
.ask-label{font-weight:600}
.ask-state{display:flex; gap:.35rem; justify-content:flex-end; min-width:0; color:var(--ui-muted); font-size:.875rem; text-align:right}
.ask-state [data-ask-state]{min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap}
/* the cost of a wrong answer matters while the question is being answered, so
   it joins the row when the card opens and leaves once there is an answer */
.ask-undo{display:none; white-space:nowrap}
.ask-undo::before{content:"· "}
.ask[open]:is([data-status="suggested"],[data-status="unanswered"]) .ask-undo{display:inline}
.ask[data-status="unneeded"] .ask-label{color:var(--ui-muted); font-weight:400}
.ask[open]{margin-block:.25rem; border:1px solid var(--ui-border); border-radius:var(--radius-question); background:var(--ui-raised); box-shadow:var(--ui-shadow)}
.ask[open] + .ask{margin-top:0; border-top-color:transparent}
.ask[open] > .ask-row{min-height:0; padding:1.125rem 1.5rem 0}
.ask[open] > .ask-row:hover{background:none}
.glyph{display:block; flex:none; width:1rem; height:1rem}
.q-ref{color:var(--ui-ink); font:600 .78rem/1 var(--font-mono)}

/* a fieldset defaults to min-inline-size:min-content, which makes it refuse to
   shrink: without this the card overflowed a 272px page by 50px */
.question{min-width:0; margin:0; padding:.25rem 1.5rem 1.25rem; border:0; scroll-margin-top:4.5rem}
.question:focus{outline:none}
.question:focus-visible{outline:none}
.ask:has(> .question:focus-visible){outline:2px solid var(--ui-focus); outline-offset:3px}
.ask-title{display:block; float:left; width:100%; margin:0; padding:0}
.ask-title + *{clear:both}
/* the block after a float loses its top margin to the clearance, so the title
   carries the gap where no line of its own explains it first */
.ask-title:not(:has(+ :is(.ask-case,.ask-depends))){padding-bottom:1rem}
.ask-title,.ask-title h3{max-width:44ch; margin:0; font:600 1.45rem/1.25 var(--font-display); letter-spacing:-.018em; text-wrap:balance}
.ask-case{max-width:74ch; margin:0; padding-top:.5rem; color:var(--ui-muted)}
.ask-depends{margin:0; padding-top:.6rem; color:var(--ui-muted); font-size:.9rem}
.ask-depends a{color:var(--ui-link); font-weight:600}
/* in one column the picture leads, so the answers are read by someone who has
   seen them compared; the reading flow has the keyboard and a screen reader
   follow, where the browser knows it */
.ask-grid{display:grid; grid-template-columns:minmax(0,1fr); align-items:start; reading-flow:grid-order}
.ask-grid > *{min-width:0}
.ask-picture{order:-1}
/* 5 to 7: an option's text needs about 24rem to keep its lines near 45
   characters, and a picture comparing three of them needs the rest. In a card
   under 50rem, as beside the index on a small laptop, the option falls below 30
   characters a line. 68rem: a page without an index gives its card that much
   sooner, and waits so that every board changes over on a wide page only */
@media (width > 68rem){@container ask (width >= 50rem){
  .ask-grid:not(.is-stacked){grid-template-columns:minmax(0,5fr) minmax(0,7fr); gap:1.25rem}
  .ask-grid:not(.is-stacked) > .ask-picture{order:0}
}}
.ask-no-picture{margin:.9rem 0 0; color:var(--ui-muted); font-size:.9rem}

.choices{display:grid; gap:.5rem; margin-top:1.1rem}
.choice{display:grid; grid-template-columns:1.125rem 1.5rem minmax(0,1fr); gap:.5rem; padding:.75rem .875rem; border:1px solid var(--ui-border-strong); border-radius:var(--radius-control); background:var(--ui-raised); cursor:pointer}
.choice:hover,.tick:hover,.scale-point:hover{border-color:var(--ui-ink)}
.choice input,.scale-point input,.tick input{width:1.05rem; height:1.05rem; margin:.2rem 0 0; accent-color:var(--ui-ink)}
.key{display:inline-grid; flex:none; place-items:center; width:1.5rem; height:1.5rem; border-radius:.4rem; background:var(--ui-surface); color:var(--ui-ink); font:700 .8125rem/1 var(--font-mono)}
.choice-body{min-width:0}
.choice-head{display:flex; flex-wrap:wrap; gap:.25rem .4rem; align-items:baseline}
.choice-head strong{margin-right:.15rem; font-weight:600}
.choice-head + small{margin-top:.15rem}
.choice small,.tick small{display:block; color:var(--ui-muted); font-size:.92rem; line-height:1.45}
/* one group, so tags that do not fit beside the name drop below it together */
.tags{display:inline-flex; flex-wrap:wrap; gap:.25rem .4rem}
/* one hue per tag, so a reader scanning ten options finds every Hotfix by
   colour; the word says the same without it. A pill is never mistaken for an
   answer given, because an answer fills its whole card */
.tag{padding:.05rem .5rem; border:1px solid var(--ui-control); border-radius:9999px; font-size:.8125rem; font-weight:600; white-space:nowrap}
.tag[data-tag="Architectural"]{border-color:var(--ui-tag-architectural); background:var(--ui-tag-architectural-soft); color:var(--ui-tag-architectural-ink)}
.tag[data-tag="Ideal"]{border-color:var(--ui-tag-ideal); background:var(--ui-tag-ideal-soft); color:var(--ui-tag-ideal-ink)}
.tag[data-tag="Recommended"]{border-color:var(--ui-positive); background:var(--ui-positive-soft); color:var(--ui-positive-ink)}
.tag[data-tag="Pragmatic"]{border-color:var(--ui-tag-pragmatic); background:var(--ui-tag-pragmatic-soft); color:var(--ui-tag-pragmatic-ink)}
.tag[data-tag="Hotfix"]{border-color:var(--ui-critical); background:var(--ui-critical-soft); color:var(--ui-critical-ink)}
.tag[data-tag="Workaround"]{border-color:var(--ui-amber); background:var(--ui-amber-soft); color:var(--ui-amber-ink)}
/* a label admits only phrasing content, so these are spans laid out as two
   columns a reader weighs against each other. 14rem keeps about 30 characters
   on a line; an option with less room than two of those, as beside a picture
   or on a phone, stacks them */
.tradeoffs{display:grid; grid-template-columns:repeat(auto-fit,minmax(min(14rem,100%),1fr)); gap:.4rem 1.5rem; margin-top:.5rem; font-size:.875rem; line-height:1.45}
.tradeoff{display:grid; gap:.15rem; align-content:start; min-width:0}
.tradeoff-label{color:var(--ui-faint); font-size:.8125rem; font-weight:600}
.tradeoff-item{position:relative; padding-left:.95rem; color:var(--ui-muted); overflow-wrap:break-word}
/* the sign's alternative text is empty, since the column's own word is read */
.tradeoff-item::before{content:"+" / ""; position:absolute; left:0; font-family:var(--font-mono); font-weight:700}
.tradeoff[data-tradeoff="cons"] .tradeoff-item::before{content:"\\2212" / ""}

/* the answer wears the tone of what giving it means: green for going with the
   board, amber for going against it, and the plain one where the board
   recommended nothing. Nothing is lit until the reader answers, so a
   recommendation can never be mistaken for one */
:is(.choice,.scale-point,.tick):has(input:checked){border-color:var(--ui-accent); background:var(--ui-accent-soft); box-shadow:inset 0 0 0 1px var(--ui-accent)}
.question:has([data-recommended]) :is(.choice,.scale-point,.tick):has(input:checked){border-color:var(--ui-amber); background:var(--ui-amber-soft); box-shadow:inset 0 0 0 1px var(--ui-amber)}
.question:has([data-recommended]) :is(.choice,.scale-point,.tick):has(input[data-recommended]:checked){border-color:var(--ui-positive); background:var(--ui-positive-soft); box-shadow:inset 0 0 0 1px var(--ui-positive)}
:is(.choice,.scale-point,.tick):has(input:focus-visible){outline:3px solid var(--ui-focus); outline-offset:2px}
:is(.choice,.scale-point,.tick) input:focus-visible{outline:none}

/* every position shows its own size and wording, so the scale is its own
   picture and the middle of it means something */
.scale{display:grid; grid-auto-columns:minmax(min-content,1fr); grid-auto-flow:column; gap:.5rem; margin-top:1.1rem; overflow-wrap:anywhere}
.scale-point{display:flex; flex-direction:column; gap:.4rem; padding:.75rem; border:1px solid var(--ui-border-strong); border-radius:var(--radius-control); background:var(--ui-raised); cursor:pointer}
.scale-top{display:flex; gap:.5rem; align-items:center}
.scale-top input{margin:0}
.scale-label{font-size:.92rem; font-weight:600; line-height:1.35}
.scale-point > .tag{align-self:start}
.scale-bar{height:.5rem; min-width:2px; border-radius:3px; background:var(--ui-ink)}
.scale-steps{display:flex; flex-direction:column-reverse; gap:3px; min-height:5.5rem}
.scale-steps span{padding:.2rem .5rem; border-radius:4px; background:var(--ui-surface); box-shadow:inset 0 0 0 1px var(--ui-border-strong); font-size:.8125rem; line-height:1.3}

.ticks{display:grid; gap:.4rem; margin-top:1.1rem}
.tick{display:grid; grid-template-columns:1.25rem 1.5rem minmax(0,15rem) minmax(0,1fr); gap:.2rem .75rem; align-items:start; min-height:2.75rem; padding:.6rem .75rem; border:1px solid var(--ui-border); border-radius:var(--radius-control); cursor:pointer}
.ticks[data-effect] :is(.tick,.tick-head){grid-template-columns:1.25rem 1.5rem minmax(0,15rem) minmax(0,1fr) 10.5rem}
.tick strong{font-weight:600}
.tick-head{display:grid; gap:.75rem; margin:0; padding:0 .8rem; color:var(--ui-faint); font-size:.8125rem}
.tick-effect{font-size:.875rem; font-weight:600}
/* the column heading, said again on each row once there is no column */
.tick-when{display:none; color:var(--ui-muted); font-weight:400}
.tick:has(input:checked) [data-when="unticked"],.tick:not(:has(input:checked)) [data-when="ticked"]{display:none}
.tick:not(:has(input:checked)) .tick-effect{color:var(--ui-muted); font-weight:400}
:is([data-ask-accept],[data-ask-nothing]){margin-top:.75rem}

/* which verdict is pressed reaches three channels, colour last: the words are
   real text, the border goes dashed to solid, and the leading glyph changes */
.verdicts{display:flex; flex-wrap:wrap; gap:.6rem; margin-top:1.1rem}
.verdict{display:inline-flex; gap:.5rem; align-items:center; min-height:2.75rem; padding:.6rem 1.1rem; border:1px dashed var(--ui-control); border-radius:var(--radius-control); background:var(--ui-raised); color:inherit; font:600 .95rem/1.2 var(--font-body); cursor:pointer}
.verdict:hover{border-color:var(--ui-ink)}
.verdict::before{content:"\\25CB"; font-family:var(--font-mono)}
.verdict[aria-pressed="true"]{border-style:solid; box-shadow:inset 0 0 0 1px currentColor}
.verdict[aria-pressed="true"]::before{content:"\\2713"}
.verdict[data-verdict="approve"][aria-pressed="true"]{border-color:var(--ui-positive); background:var(--ui-positive-soft); color:var(--ui-positive-ink)}
.verdict[data-verdict="change"][aria-pressed="true"]{border-color:var(--ui-amber); background:var(--ui-amber-soft); color:var(--ui-amber-ink)}
.verdict[data-verdict="change"][aria-pressed="true"]::before{content:"\\270E"}
.badge{color:var(--ui-faint); font-size:.8125rem; font-weight:400}
.verdict-note{margin-top:1rem}
.verdict-note[hidden]{display:none}
.verdict-note label{font-weight:600}
textarea{display:block; width:100%; min-height:5rem; margin-top:.75rem; padding:.75rem .875rem; border:1px solid var(--ui-control); border-radius:var(--radius-control); background:var(--ui-canvas); color:inherit; font:1rem/1.5 var(--font-body); resize:vertical}
textarea[hidden]{display:none}
textarea::placeholder{color:var(--ui-faint); opacity:1}

/* why, whose call, and what being wrong costs: three columns so none is read
   without the others beside it */
.ask-why{display:grid; grid-template-columns:repeat(auto-fit,minmax(min(14rem,100%),1fr)); gap:.6rem 1.5rem; margin:1.1rem 0 0; padding-top:.9rem; border-top:1px solid var(--ui-border); font-size:.9375rem; line-height:1.5}
.ask-why dt{font-weight:600}
.ask-why dd{margin:0; color:var(--ui-muted)}
.ask-background{margin-top:.9rem; font-size:.9375rem}
.ask-background > summary{width:max-content; padding:.35rem 0; color:var(--ui-link); font-weight:600; cursor:pointer}
.ask-foot{display:flex; flex-wrap:wrap; gap:.5rem; align-items:center; justify-content:space-between; margin-top:1rem}
.ask-foot > div{display:flex; flex-wrap:wrap; gap:.25rem; margin-left:-.5rem}

.btn{display:inline-flex; gap:.4rem; align-items:center; min-height:2.5rem; padding:.45rem .875rem; border:1px solid var(--ui-control); border-radius:var(--radius-control); background:var(--ui-raised); color:var(--ui-ink); font:600 .875rem/1.3 var(--font-body); text-align:left; text-decoration:none; cursor:pointer}
.btn:hover{border-color:var(--ui-ink)}
.btn.primary{border-color:var(--ui-primary); background:var(--ui-primary); color:var(--ui-on-primary)}
.btn.quiet{border-color:transparent; background:none; color:var(--ui-link); padding-inline:.5rem}
.btn.quiet:hover{background:var(--ui-surface)}
.btn[hidden]{display:none}

/* 44rem: a phone, or a window as narrow as one */
@media (max-width:44rem){
  /* on its own line, where a separator would lead rather than separate */
  .ask[open]:is([data-status="suggested"],[data-status="unanswered"]) .ask-undo{display:block}
  .ask-undo::before{content:none}
  .ask-row{grid-template-columns:1.25rem auto minmax(0,1fr); gap:.1rem .6rem; min-height:3rem; padding-inline:.25rem}
  .ask-state{grid-column:3; justify-content:flex-start; text-align:left}
  .ask[open] > .ask-row{padding:1rem 1rem 0}
  .ask[open] .ask-state{flex-wrap:wrap}
  .ask[open] [data-ask-state]{white-space:normal}
  .question{padding:.25rem 1rem 1rem}
  .ask-title,.ask-title h3{font-size:1.25rem}
  .scale{grid-auto-flow:row}
  .scale-steps{flex-direction:column; min-height:0}
  .tick,.ticks[data-effect] .tick{grid-template-columns:1.25rem 1.5rem minmax(0,1fr)}
  .tick :is(small,.tick-effect),.tick > :is(small,.tick-effect){grid-column:3}
  .tick-head{display:none}
  .tick-when{display:inline}
  .verdict{flex:1 1 100%}
  .ask-foot .btn[data-ask-next]{width:100%; justify-content:center}
}
@media (prefers-reduced-motion:no-preference){
  .ask[name][open] > .question{animation:ask-open .22s cubic-bezier(.16,1,.3,1)}
  @keyframes ask-open{from{opacity:.4; transform:translateY(-4px)}}
}
`.trim();
