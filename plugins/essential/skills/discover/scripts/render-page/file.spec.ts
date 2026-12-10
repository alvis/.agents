import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { removeDirectory, temporaryDirectory } from "../test-support.ts";
import { RenderError } from "./error.ts";
import { renderFile } from "./file.ts";
import { DEVIATION_CSS } from "./style/deviation.ts";
import { LEDGER_CSS } from "./style/ledger.ts";
import { MATH_CSS } from "./style/math.ts";
import { OBSERVATION_CSS } from "./style/observation.ts";
import { QUIZ_CSS } from "./style/quiz.ts";
import { VARIANTS_CSS } from "./style/variants.ts";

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
        sections: [{ id: "s", label: "S", title: "T", lede: "Why.", blocks }],
        reply: { heading: "Reply", template: "{{answers}}" },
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

/** every per-format sheet, against the smallest block that draws its format. */
const SHEETS: [string, string, unknown][] = [
  [
    "observations",
    OBSERVATION_CSS,
    {
      type: "observations",
      id: "o",
      ref: "O1",
      label: "L",
      ask: "A",
      items: [{ title: "T", found: "F", impact: "I" }],
    },
  ],
  [
    "deviations",
    DEVIATION_CSS,
    { type: "deviations", items: [{ title: "T", planned: "P", found: "F", chose: "C" }] },
  ],
  [
    "ledger",
    LEDGER_CSS,
    {
      type: "ledger",
      groups: [{ label: "G", facts: [], entries: [{ code: "A1", title: "T", status: "working", tone: "busy", facts: [] }] }],
    },
  ],
  [
    "quiz",
    QUIZ_CSS,
    {
      type: "quiz",
      id: "q",
      ref: "Q1",
      label: "L",
      ask: "A",
      explains: "s",
      options: [
        { value: "Right", correct: true, because: "B" },
        { value: "Wrong", because: "B" },
      ],
    },
  ],
  [
    "variants",
    VARIANTS_CSS,
    {
      type: "variants",
      items: [
        { label: "Keep", blocks: [{ type: "prose", text: "Stay." }] },
        { label: "Move", blocks: [{ type: "prose", text: "Go." }] },
      ],
    },
  ],
];

describe("fn:renderFile format sheets", () => {
  it.each(SHEETS)(
    "should carry the %s sheet into a board that draws it, and no other sheet",
    async (_type, sheet, block) => {
      const html = await render([block], async () => KATEX);

      expect(html).toContain(sheet);
      for (const [, other] of SHEETS)
        if (other !== sheet) expect(html).not.toContain(other);
    },
  );

  it("should carry no format sheet into a board that draws none", async () => {
    const html = await render([{ type: "prose", text: "p" }], async () => KATEX);

    for (const [, sheet] of SHEETS) expect(html).not.toContain(sheet);
  });
});
