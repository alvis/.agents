import { describe, expect, it } from "vitest";

import { renderBlock } from "../block.ts";
import { emptyContext } from "../context.ts";

import type { Block } from "../types.ts";

/** what the builder writes on an equation, standing in for KaTeX's output. */
const TYPESET = '<span class="katex-display"><span class="katex">x</span></span>';

/**
 * renders one block at a fixed path
 * @param block the block to render
 * @returns the rendered HTML
 */
function html(block: unknown): string {
  return renderBlock(block as Block, "b", emptyContext());
}

describe("fn:renderBlock math", () => {
  it("should draw the typeset equation in a box a keyboard can reach", () => {
    // the box scrolls sideways for an equation wider than the column, and a
    // box that scrolls has to take focus and carry a name to be scrolled by key
    expect(html({ type: "math", tex: "x", typeset: TYPESET })).toBe(
      `<figure class="math-figure" id="eq-b"><div class="math-display" tabindex="0" role="group" aria-label="Equation">${TYPESET}</div></figure>`,
    );
  });

  it("should name the box by its caption where it has one", () => {
    const drawn = html({
      type: "math",
      tex: "x",
      typeset: TYPESET,
      caption: ["where ", { kind: "math", text: "s", typeset: "<span>s</span>" }, " is time"],
    });

    expect(drawn).toContain('role="group" aria-labelledby="eq-b-caption"');
    expect(drawn).toContain(
      '<figcaption class="math-caption" id="eq-b-caption">where <span class="math-inline"><span>s</span></span> is time</figcaption>',
    );
  });

  it("should refuse an equation the builder never typeset, by JSON path", () => {
    expect(() => html({ type: "math", tex: "x" })).toThrow(
      "b.typeset: this equation was never typeset",
    );
  });

  it("should refuse an equation with no TeX, by JSON path", () => {
    expect(() => html({ type: "math", typeset: TYPESET })).toThrow(
      "b.tex: required non-empty string",
    );
  });

  it("should refuse a caption that is not rich text, by JSON path", () => {
    expect(() => html({ type: "math", tex: "x", typeset: TYPESET, caption: [] })).toThrow(
      "b.caption: required non-empty array",
    );
  });
});
