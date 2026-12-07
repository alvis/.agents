/**
 * the frame an equation sits in, carried only by a board that sets one.
 *
 * appended per board for the reason the code sheet is: a board with no
 * equation gains nothing from a feature it does not use. KaTeX's own sheet
 * travels beside this one and draws the equation itself; this only places it
 * in the page.
 *
 * nothing here sets a colour on the equation: KaTeX draws its glyphs in the
 * text colour and its rules in `currentColor`, so an equation follows the
 * reader's scheme through the ink it inherits, and the dark scheme needs no
 * block of its own.
 */
export const MATH_CSS = `
.math-figure{margin:0; display:grid; gap:.45rem}
/* the box scrolls rather than the page: a long equation keeps its layout and
   the column keeps its measure. Vertical overflow is clipped because KaTeX's
   struts reach a hair past the line box, and auto would draw a scrollbar for
   that hair alone */
.math-display{overflow-x:auto; overflow-y:hidden; padding:.35rem .2rem; border-radius:var(--radius-control)}
.math-display>.katex-display{margin:0}
.math-display:focus-visible{outline:2px solid var(--ui-focus); outline-offset:2px}
.math-caption{font-size:.84rem; color:var(--ui-muted)}
`.trim();
