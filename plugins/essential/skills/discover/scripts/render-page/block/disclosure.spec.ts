import { describe, expect, it } from "vitest";

import { refusalOf } from "../../test-support.ts";
import { renderBlock } from "../block.ts";
import { emptyContext } from "../context.ts";
import { RenderError } from "../error.ts";

import type { Block } from "../types.ts";

/**
 * renders a disclosure
 * @param block the block's fields beyond its type
 * @returns the HTML
 */
function html(block: Partial<Extract<Block, { type: "disclosure" }>>): string {
  return renderBlock(
    { type: "disclosure", summary: "Why", blocks: [{ type: "prose", text: "Because." }], ...block } as Block,
    "blocks[0]",
    emptyContext(),
  );
}

describe("disclosures", () => {
  it("should fold its content behind a native summary", () => {
    expect(html({})).toBe(
      '<details class="disclosure"><summary>Why</summary><div class="disclosure-body"><p class="prose">Because.</p></div></details>',
    );
  });

  it("should open on load when the author asked it to", () => {
    expect(html({ open: true })).toContain('<details class="disclosure" open>');
  });

  it("should nest, so a long aside can fold its own detail away", () => {
    const drawn = html({
      blocks: [{ type: "disclosure", summary: "Deeper", blocks: [{ type: "prose", text: "in" }] }],
    });

    expect(drawn).toContain("<summary>Deeper</summary>");
  });

  it("should name the inner block that was refused, by its full path", () => {
    expect(() => html({ blocks: [{ type: "prose" } as Block] })).toThrow(
      new RenderError("blocks[0].blocks[0].text: required non-empty string, received undefined"),
    );
  });

  it("should refuse a disclosure with nothing to disclose", () => {
    expect(refusalOf(() => html({ blocks: [] }))).toBe("blocks[0].blocks: required non-empty array, received []");
  });

  it("should escape a summary rather than let it author markup", () => {
    expect(html({ summary: "<b>x</b>" })).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});
