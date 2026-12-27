/**
 * keys an option and its part of the picture to each other.
 *
 * pointing at either lights both, and choosing one fills its key, so a reader
 * finds an answer in the picture without reading its name. One rule per key
 * because a stylesheet cannot match an attribute against another element's;
 * the letters run to H and the numbers to 7, past the longest list a question
 * is meant to offer.
 */
const KEYED = [..."ABCDEFGH", ..."1234567"]
  .flatMap((key) => [
    `.question:has([data-key="${key}"]:hover) [data-o="${key}"],.question:has([data-key="${key}"] input:checked) [data-o="${key}"]{--ground:var(--ui-surface); --edge:var(--ui-border-strong)}`,
    `.question:has([data-key="${key}"] input:checked) :is([data-o="${key}"],[data-key="${key}"]) .key{background:var(--ui-ink); color:var(--ui-canvas)}`,
  ])
  .join("\n");

/** the four pictures that compare a question's answers. */
export const COMPARISON_CSS = `
.ask-picture{margin-top:1.1rem}
/* a lit part has an edge as well as a ground, since the ground alone is close
   to the card's own; a table's cells share theirs, so they go without */
[data-o]{background:var(--ground,transparent)}
:is(.cmp-row,.cmp-route){box-shadow:inset 0 0 0 1px var(--edge,transparent)}
.cmp{margin:0; padding:.9rem 1rem 1rem; border:1px solid var(--ui-border); border-radius:var(--radius-card); background:var(--ui-raised)}
.cmp-title{font:600 1rem/1.35 var(--font-display)}
.cmp-caption{margin-top:.6rem; color:var(--ui-muted); font-size:.92rem}
.cmp-caption p,.cmp-note p{margin:0}
.cmp[data-past="true"] [data-when="within"],.cmp:not([data-past="true"]) [data-when="past"]{display:none}
.cmp-slide{display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:.75rem; align-items:center; margin-top:.7rem; padding:.6rem .85rem; border-radius:var(--radius-control); background:var(--ui-surface); font-size:.92rem}
.cmp-slide[hidden]{display:none}
.cmp-slide input{width:100%; min-height:1.5rem; margin:0; accent-color:var(--ui-ink)}
.cmp-slide output{min-width:3.2rem; font-weight:700; font-variant-numeric:tabular-nums; text-align:right}
.cmp-rows{margin-top:.4rem}
.cmp-row{display:grid; grid-template-columns:1.5rem minmax(0,1fr); gap:.75rem; padding:.5rem; border-radius:var(--radius-chip)}
.cmp-track{position:relative; height:1.25rem}
.cmp-stretch{position:absolute; top:0; height:100%; min-width:3px; border-radius:4px}
:is(.cmp-stretch,.cmp-key i)[data-is="solid"]{background:var(--ui-ink)}
/* hatched rather than paler: what goes on beside the thing being compared
   differs from it by pattern, so it is still apart from it in greyscale */
:is(.cmp-stretch,.cmp-key i)[data-is="hatched"]{background:repeating-linear-gradient(-45deg,var(--ui-hatch) 0 3px,transparent 3px 7px); box-shadow:inset 0 0 0 1px var(--ui-border-strong)}
.cmp-stretch[data-is="bad"]{background:var(--ui-critical)}
.cmp-limit{position:absolute; top:-.375rem; bottom:-.25rem; left:calc(var(--limit) * 1%); border-left:2px dashed var(--ui-critical)}
.cmp-break{display:none; position:absolute; top:0; left:calc(var(--limit) * 1% - 5px); width:6px; height:100%; border-radius:2px; background:var(--ui-critical)}
.cmp[data-past="true"] .cmp-break{display:block}
.cmp-note{margin-top:.3rem; color:var(--ui-muted); font-size:.875rem; line-height:1.4}
.cmp[data-past="true"] [data-breaks] .cmp-note{color:var(--ui-critical-ink); font-weight:600}
.cmp-axis{display:grid; grid-template-columns:1.5rem minmax(0,1fr); gap:.75rem; padding:0 .5rem}
.cmp-ticks{position:relative; height:1.4rem; border-top:1px solid var(--ui-border-strong); color:var(--ui-faint); font-size:.8125rem; font-variant-numeric:tabular-nums}
.cmp-ticks span{position:absolute; top:.15rem; transform:translateX(-50%); white-space:nowrap}
.cmp-ticks span:first-child{transform:none}
.cmp-ticks span:last-child{transform:translateX(-100%)}
/* the first mark of a lifespan need not sit at the start of the line */
.cmp[data-cmp="lifespans"] .cmp-ticks span:first-child{transform:translateX(-40%)}
/* it ends at the limit, unless its words are longer than the way there */
.cmp-limit-name{width:calc(var(--limit) * 1%); min-width:fit-content; margin:0; padding-right:.4rem; color:var(--ui-critical-ink); font-size:.8125rem; font-weight:600; text-align:right}
.cmp-key{display:flex; flex-wrap:wrap; gap:.25rem 1rem; margin:.35rem 0 0; color:var(--ui-muted); font-size:.8125rem}
.cmp-key i{display:inline-block; width:1rem; height:.625rem; margin-right:.4rem; border-radius:2px}

.cmp-scroll{overflow-x:auto}
.cmp-gates{width:100%; margin-top:.4rem; border-collapse:collapse; font-size:.92rem}
.cmp-gates :is(th,td){padding:.45rem .3rem; text-align:center; vertical-align:middle}
.cmp-gates thead th{vertical-align:bottom; font-size:.8125rem; font-weight:600; line-height:1.3}
.cmp-gates thead .key{display:grid; margin:0 auto .25rem}
.cmp-gates tr > th:first-child{width:31%; padding-left:0; font-weight:400; line-height:1.35; text-align:left}
.cmp-gates thead th:first-child,.cmp-gates tfoot th:first-child{font-weight:600}
.cmp-gates :is(tbody,tfoot) :is(th,td){border-top:1px solid var(--ui-border)}
.cmp-gates td{font-size:.8125rem}
.cmp-gates tfoot td{font-size:.875rem; font-weight:600}
.cmp-gates svg{display:block; width:100%; max-width:5.5rem; height:1.375rem; margin:0 auto; fill:none}
.cmp-gap{stroke:var(--ui-control)}
.cmp-ok{stroke:var(--ui-positive)}
.cmp-no{stroke:var(--ui-critical)}
.cmp-ok-word{color:var(--ui-positive-ink)}
.cmp-no-word{color:var(--ui-critical-ink); font-weight:600}

/* 22rem: two names and an arrow between them that still has room for a word.
   A picture above the options can have that twice over, and its answers then
   stand two to a row rather than push the options off the screen */
.cmp-routes{display:grid; grid-template-columns:repeat(auto-fit,minmax(min(22rem,100%),1fr)); gap:.35rem .75rem; align-items:end; margin-top:.4rem}
.cmp-route{padding:.5rem .5rem .6rem; border-radius:var(--radius-control)}
.cmp-route-name{display:flex; gap:.5rem; align-items:center; margin:0 0 .45rem; font-size:.875rem; font-weight:600}
/* the names are text in columns and only the arrows are stretched between
   them, so the picture narrows to a phone without its type shrinking */
.cmp-route-map{display:grid; grid-template-columns:minmax(0,1fr) minmax(4.5rem,1fr) minmax(0,1fr); padding-left:2rem}
.cmp-route-map ul{display:grid; grid-auto-rows:1fr; gap:.4rem; margin:0; padding:0; list-style:none}
.cmp-route-map li{display:grid; place-items:center; min-height:2rem; padding:.2rem .4rem; border:1px solid var(--ui-control); border-radius:.5rem; background:var(--ui-canvas); font-size:.8125rem; font-weight:600; line-height:1.25; text-align:center}
.cmp-links{position:relative}
.cmp-links svg{position:absolute; inset:0; width:100%; height:100%; overflow:visible}
.cmp-links path{fill:none; stroke:var(--ui-positive); stroke-width:2; vector-effect:non-scaling-stroke}
.cmp-links path[data-link="wrong"]{stroke:var(--ui-critical); stroke-dasharray:5 4}
.cmp-head{position:absolute; right:0; width:0; height:0; margin-top:-5px; border-block:5px solid transparent; border-left:8px solid var(--ui-positive)}
.cmp-head[data-link="wrong"]{border-left-color:var(--ui-critical)}
/* a halo rather than a box, so an arrow that passes behind the words is still
   seen to go on */
.cmp-why{--halo:var(--ground,var(--ui-raised)); position:absolute; left:50%; text-shadow:2px 0 var(--halo),-2px 0 var(--halo),0 2px var(--halo),0 -2px var(--halo),2px 2px 1px var(--halo),-2px 2px 1px var(--halo),2px -2px 1px var(--halo),-2px -2px 1px var(--halo); color:var(--ui-critical-ink); font-size:.8125rem; font-weight:600; line-height:1.2; text-align:center; transform:translate(-50%,-50%); white-space:nowrap}

${KEYED}

@media (max-width:44rem){
  .cmp{padding-inline:.75rem}
  .cmp-slide{grid-template-columns:minmax(0,1fr) auto}
  .cmp-slide label{grid-column:1/-1}
  /* every other tick, because at this width their labels would touch */
  .cmp[data-cmp="time-bars"] .cmp-ticks span:nth-child(even):not(:last-child){display:none}
  /* marks may stand close together, so every other one drops to a second line */
  .cmp[data-cmp="lifespans"] .cmp-ticks{height:2.6rem}
  .cmp[data-cmp="lifespans"] .cmp-ticks span:nth-child(even){top:1.35rem}
  .cmp-route-map{padding-left:0}
  .cmp-why{white-space:normal}
}
@media (prefers-reduced-motion:no-preference){
  .cmp-stretch{transition:width .2s cubic-bezier(.2,.7,.3,1)}
}
`.trim();
