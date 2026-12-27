/**
 * the dark half of the palette, without its selector.
 *
 * it is emitted twice — once behind `prefers-color-scheme` for readers who
 * never touch the control, and once behind `[data-theme="dark"]` for readers
 * who do. Holding it here is what keeps those two copies from drifting.
 */
const DARK_TOKENS = `
  --ui-canvas:oklch(.17 .004 260); --ui-surface:oklch(.205 .005 260); --ui-raised:oklch(.235 .006 260);
  --ui-ink:oklch(.955 .003 260); --ui-muted:oklch(.8 .005 260); --ui-faint:oklch(.71 .006 260);
  --ui-border:oklch(.32 .006 260); --ui-border-strong:oklch(.46 .008 260); --ui-control:oklch(.62 .008 260);
  --ui-primary:oklch(.955 .003 260); --ui-on-primary:oklch(.17 .004 260); --ui-link:oklch(.955 .003 260);
  --ui-accent:oklch(.74 .13 250); --ui-accent-soft:oklch(.29 .05 250); --ui-accent-ink:oklch(.88 .07 250);
  --ui-positive:oklch(.78 .16 160); --ui-positive-soft:oklch(.285 .06 162); --ui-positive-ink:oklch(.89 .14 160);
  --ui-amber:oklch(.82 .15 78); --ui-amber-soft:oklch(.3 .06 74); --ui-amber-ink:oklch(.92 .11 84);
  --ui-critical:oklch(.7 .19 22); --ui-critical-soft:oklch(.3 .08 22); --ui-critical-ink:oklch(.87 .1 20);
  --ui-tag-architectural:oklch(.78 .12 205); --ui-tag-architectural-soft:oklch(.28 .06 205); --ui-tag-architectural-ink:oklch(.87 .1 205);
  --ui-tag-ideal:oklch(.72 .18 305); --ui-tag-ideal-soft:oklch(.29 .08 305); --ui-tag-ideal-ink:oklch(.87 .12 305);
  --ui-tag-pragmatic:oklch(.74 .17 345); --ui-tag-pragmatic-soft:oklch(.3 .08 345); --ui-tag-pragmatic-ink:oklch(.87 .12 345);
  --ui-focus:oklch(.78 .13 250); --ui-highlight:oklch(.44 .09 98); --ui-hatch:oklch(.955 .003 260/.26); --ui-shadow:0 1px 2px oklch(.06 .01 260/.6), 0 16px 40px oklch(.06 .01 260/.45);
`.trim();

/**
 * the design tokens every rule reads, in both colour schemes.
 *
 * this is the default theme and only the default: a board rendered for a
 * product is expected to arrive with that product's own tokens, and every rule
 * in every other style module reads these names rather than a colour, so
 * replacing this block is the whole of retheming a board.
 *
 * the page and its controls are ink on a neutral ground, so colour is left for
 * what a reader looks up: where an answer stands, what an option is tagged, how
 * far a figure can be trusted, and what a diagram's boxes and arrows are. On an
 * answer, green goes with the board, amber against it, blue settles a question
 * it had no view on, and red is something that fails. Elsewhere blue is what to
 * look at, and yellow is the marker pen, on nothing else.
 */
export const TOKEN_CSS = `
:root{
  --ui-canvas:#fafafa; --ui-surface:#f2f2f3; --ui-raised:#fff;
  --ui-ink:#18181b; --ui-muted:#505157; --ui-faint:#66676e;
  --ui-border:#e2e2e5; --ui-border-strong:#b9babf; --ui-control:#7f8087;
  --ui-primary:#18181b; --ui-on-primary:#fff; --ui-link:#18181b;
  --ui-accent:#1f6fc9; --ui-accent-soft:#e9f2fd; --ui-accent-ink:#154f92;
  --ui-positive:#008a55; --ui-positive-soft:#e6f7ed; --ui-positive-ink:#006b3f;
  --ui-amber:#b87400; --ui-amber-soft:#fff3dc; --ui-amber-ink:#8a4f00;
  --ui-critical:#d4293b; --ui-critical-soft:#ffecea; --ui-critical-ink:#ab0f28;
  /* the three option tags no other family covers. Recommended, Hotfix and
     Workaround wear green, red and amber, because each says what that colour
     already says: go with it, it is urgent, mind it. These three sit away from
     those hues and from the blue of the reader's own marks */
  --ui-tag-architectural:#008f9f; --ui-tag-architectural-soft:#ddfafd; --ui-tag-architectural-ink:#006875;
  --ui-tag-ideal:#8e47cd; --ui-tag-ideal-soft:#f8efff; --ui-tag-ideal-ink:#6f29a7;
  --ui-tag-pragmatic:#ca449a; --ui-tag-pragmatic-soft:#ffecf8; --ui-tag-pragmatic-ink:#9d1f74;
  --ui-focus:#1f6fc9; --ui-highlight:#ffec99; --ui-hatch:rgba(24,24,27,.17); --ui-shadow:0 1px 2px rgba(24,24,27,.05), 0 16px 40px rgba(24,24,27,.07);
  /* Baseline v2 scale: controls sit tightest, cards one step up, question cards one more so the primary surface reads largest, chips stay small to read as labels */
  --radius-control:.75rem; --radius-card:1rem;
  --radius-question:1.25rem; /* the question and probe cards are the board's primary surface */
  --radius-chip:.5rem; /* small square-cornered labels must stay visibly squarer than controls */
  /* system faces only, because a board fetches nothing: the display and body
     stacks resolve to the platform grotesk a reader already has installed, and
     the layout's tight tracking is set for one */
  --font-display:"SF Pro Display",Inter,-apple-system,"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif;
  /* the platform's own reading serif, spent only on a principle */
  --font-principle:ui-serif,"New York",Charter,"Iowan Old Style","Sitka Text",Georgia,serif;
  --font-body:"SF Pro Text",Inter,-apple-system,"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;
  --font-mono:ui-monospace,"SF Mono","JetBrains Mono","Cascadia Code",Menlo,Consolas,monospace;
  --pad:1.5rem; --cap:78rem; --bar:48px;
  color-scheme:light dark;
}
/* 44rem: a phone, where 4px a side is a word more on every line */
@media (max-width:44rem){:root{--pad:1.25rem}}
/* the reader's own choice outranks the system's, so the system rule steps
   aside for it rather than being overridden after the fact */
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
${DARK_TOKENS}
}}
:root[data-theme="dark"]{
${DARK_TOKENS}
}
/* form controls and scrollbars follow the chosen scheme, not the system's */
:root[data-theme="light"]{color-scheme:light}
:root[data-theme="dark"]{color-scheme:dark}
html{scroll-behavior:smooth; scroll-padding-top:1.5rem}
body{
  margin:0; background:var(--ui-canvas); color:var(--ui-ink);
  font:1rem/1.6 var(--font-body); -webkit-font-smoothing:antialiased;
  padding-bottom:calc(var(--bar) + 1.5rem + env(safe-area-inset-bottom));
}
:focus-visible{outline:3px solid var(--ui-focus); outline-offset:2px; border-radius:6px}
.mono{font-family:var(--font-mono); font-size:.86em}
`.trim();
