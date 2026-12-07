import { slugOf } from "../id.ts";
import { renderInline } from "../inline.ts";
import { readTypeset } from "../typeset.ts";
import { requireString } from "../validate.ts";

import type { Block } from "../types.ts";

/**
 * draws a display equation the builder already typeset.
 *
 * the equation sits in a box of its own that scrolls sideways, so one wider
 * than the column scrolls inside itself rather than pushing the page. A box
 * that scrolls has to be reachable by key, or a keyboard reader cannot see its
 * right-hand end, so it takes focus and carries a name: the caption where
 * there is one, otherwise what it is.
 * @param block the math block as the author wrote it, plus the builder's markup
 * @param path JSON path of the block, named verbatim by every refusal
 * @returns the figure's HTML
 */
export function renderMath(
  block: Extract<Block, { type: "math" }>,
  path: string,
): string {
  // read for its refusal: the markup was typeset from it, and an equation
  // whose source is missing is one the author has not written yet
  requireString(block.tex, `${path}.tex`);
  const typeset = readTypeset(block.typeset, `${path}.typeset`);
  const caption =
    block.caption === undefined
      ? ""
      : renderInline(block.caption, `${path}.caption`);
  const slug = slugOf(path, "eq");
  const name = caption
    ? ` aria-labelledby="${slug}-caption"`
    : ' aria-label="Equation"';

  return [
    `<figure class="math-figure" id="${slug}">`,
    `<div class="math-display" tabindex="0" role="group"${name}>${typeset}</div>`,
    caption
      ? `<figcaption class="math-caption" id="${slug}-caption">${caption}</figcaption>`
      : "",
    `</figure>`,
  ].join("");
}
