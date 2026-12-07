import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { removeDirectory, temporaryDirectory } from "../test-support.ts";
import { RenderError } from "./error.ts";
import { renderFile } from "./file.ts";
import { MATH_CSS } from "./style/math.ts";

import type { PageAssets } from "./bundle.ts";
import type { Katex } from "./katex.ts";

/** the assets a board would carry, reduced to what this file asserts on. */
const ASSETS: PageAssets = { css: "/* page */", boot: "", runtime: "" };

/** a typesetter standing in for KaTeX, so the wiring is what is under test. */
const KATEX: Katex = {
  typeset: (tex) => `<span class="katex">${tex}</span>`,
  css: ".katex{font:KaTeX_Main}",
  font: async () => new Uint8Array(),
};

/**
 * writes a one-section board to a scratch directory and renders it
 * @param blocks the section's blocks
 * @param katex resolves the typesetter the render may ask for
 * @returns the rendered document
 */
async function render(blocks: unknown[], katex: () => Promise<Katex>): Promise<string> {
  const dir = await temporaryDirectory();
  try {
    const data = join(dir, "board.json");
    await writeFile(
      data,
      JSON.stringify({
        kind: "concept-primer",
        id: "b",
        title: "B",
        action: "Read",
        masthead: { eyebrow: "e", headline: "h", lede: "l" },
        sections: [{ id: "s", label: "S", title: "T", blocks }],
      }),
      "utf8",
    );

    return await renderFile(data, join(dir, "board.html"), ASSETS, {
      highlight: async () => undefined,
      katex,
    });
  } finally {
    await removeDirectory(dir);
  }
}

describe("fn:renderFile math", () => {
  it("should never load KaTeX for a board that sets no equation", async () => {
    const katex = vi.fn(async () => KATEX);
    const html = await render([{ type: "prose", text: "p" }], katex);

    expect(katex).not.toHaveBeenCalled();
    expect(html).not.toContain(MATH_CSS);
    expect(html).not.toContain(KATEX.css);
  });

  it("should typeset the board and carry both sheets it then needs", async () => {
    const html = await render(
      [{ type: "math", tex: "x^2", typeset: "<b>forged</b>" }],
      async () => KATEX,
    );

    expect(html).toContain('<span class="katex">x^2</span>');
    expect(html).not.toContain("<b>forged</b>");
    expect(html).toContain(MATH_CSS);
    expect(html).toContain(KATEX.css);
  });

  it("should stop the build when KaTeX cannot be loaded", async () => {
    const refusal = new RenderError("no cached KaTeX katex.min.js runtime");

    await expect(
      render([{ type: "prose", text: [{ kind: "math", text: "x" }] }], async () => {
        throw refusal;
      }),
    ).rejects.toEqual(refusal);
  });
});
