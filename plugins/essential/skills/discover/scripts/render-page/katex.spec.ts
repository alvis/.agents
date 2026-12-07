import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { RenderError } from "./error.ts";
import {
  acceptKatexFile,
  evaluateKatex,
  KATEX_CACHE,
  katexOnce,
  typesetMath,
} from "./katex.ts";

import type { Katex } from "./katex.ts";
import type { Block, PageData } from "./types.ts";

/** a bundle that publishes the one function this build asks a bundle for. */
const TOY = `
var katex = {
  renderToString: function (tex, options) {
    console.log("printed from TeX");
    return [tex, options.displayMode, options.output, options.throwOnError, typeof options.trust, options.strict].join("|");
  },
};
`;

/**
 * the pinned release, loaded once for the whole file.
 *
 * the font selection is a claim about KaTeX's real markup against its real
 * stylesheet, so it is asked of the pinned files rather than of a stand-in:
 * a toy stylesheet would only test that the toy agrees with itself.
 */
const katex = katexOnce();

/**
 * wraps blocks as a board
 * @param blocks the blocks the board's one section holds
 * @returns the board
 */
function board(blocks: unknown[]): PageData {
  return { sections: [{ blocks: blocks as Block[] }] } as unknown as PageData;
}

/**
 * typesets one display equation and lists the font families its sheet keeps
 * @param tex the TeX source
 * @returns the families whose faces the board would carry, sorted
 */
async function familiesFor(tex: string): Promise<string[]> {
  const css = await typesetMath(board([{ type: "math", tex }]), await katex());

  return [
    ...new Set(
      [...css.matchAll(/@font-face\{[^}]*?font-family:"?(KaTeX_[A-Za-z0-9]+)/g)].map(
        ([, family]) => family!,
      ),
    ),
  ].sort();
}

describe("fn:acceptKatexFile", () => {
  it("should refuse bytes that are not the ones this build pinned", () => {
    expect(() => acceptKatexFile("katex.min.js")("not the bundle")).toThrow(
      RenderError,
    );
  });

  it("should name the digest it got, so the pin can be checked by hand", () => {
    expect(() => acceptKatexFile("katex.min.css")("x")).toThrow(
      /hashes to 2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881, not the pinned 00e0b094/,
    );
  });

  it("should judge a font by its bytes", () => {
    expect(() =>
      acceptKatexFile("fonts/KaTeX_AMS-Regular.woff2")(new Uint8Array([1, 2, 3])),
    ).toThrow(/KaTeX fonts\/KaTeX_AMS-Regular\.woff2 hashes to/);
  });

  it("should tell a cached copy and a downloaded one apart in its remedy", () => {
    // the remedy is the whole of what the reader does next: delete the named
    // cache file, or look at the named URL before trusting it
    expect(() => acceptKatexFile("katex.min.js")("x", "cached")).toThrow(
      `delete ${join(KATEX_CACHE, "katex.min.js")} so the next run downloads a fresh copy`,
    );
    expect(() => acceptKatexFile("katex.min.js")("x")).toThrow(
      "check https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.js by hand",
    );
  });

  it("should refuse a file the release does not pin at all", () => {
    // a name read from the stylesheet is looked up, not trusted, so a name
    // only Object.prototype answers to is not a pin either
    expect(() => acceptKatexFile("constructor")("x")).toThrow(
      "KaTeX constructor is not one of the files this build pinned",
    );
  });
});

describe("fn:evaluateKatex", () => {
  it("should typeset with the options this build fixes, and nothing else", () => {
    expect(evaluateKatex(TOY)("x^2", true)).toEqual(
      "x^2|true|htmlAndMathml|true|function|ignore",
    );
  });

  it("should print nothing, whatever the TeX asks the console for", () => {
    const log = vi.spyOn(console, "log");
    evaluateKatex(TOY)("\\message{hi}", false);

    expect(log.mock.calls).toEqual([]);
  });

  it("should refuse a bundle that publishes no typesetter", () => {
    expect(() => evaluateKatex("var katex = {};")).toThrow(
      "the KaTeX bundle ran but published no renderToString function",
    );
    expect(() => evaluateKatex("var notKatex = 1;")).toThrow(RenderError);
  });

  it("should keep the bundle's globals apart from this process's", () => {
    const typeset = evaluateKatex(`
      var katex = { renderToString: function () { return typeof process + typeof require; } };
    `);

    expect(typeset("x", false)).toEqual("undefinedundefined");
  });
});

describe("fn:katexOnce", () => {
  it("should load the typesetter once however many boards ask for it", async () => {
    const load = vi.fn(async () => ({}) as Katex);
    const once = katexOnce(load);
    await Promise.all([once(), once(), once()]);

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("should refuse the board rather than degrade when KaTeX cannot load", async () => {
    // an equation is content, so unlike colour its absence stops the build
    const once = katexOnce(async () => {
      throw new RenderError("no cached KaTeX katex.min.js runtime");
    });

    await expect(once()).rejects.toEqual(
      new RenderError("no cached KaTeX katex.min.js runtime"),
    );
  });
});

describe("fn:typesetMath", () => {
  it("should write HTML and MathML onto a block and onto a run", async () => {
    const block = { type: "math", tex: "x^2" };
    const run = { kind: "math", text: "y" };
    await typesetMath(
      board([block, { type: "prose", text: ["a ", run] }]),
      await katex(),
    );

    expect(block).toEqual(
      expect.objectContaining({
        typeset: expect.stringMatching(/^<span class="katex-display">.*<math/),
      }),
    );
    expect(run).toEqual(
      expect.objectContaining({ typeset: expect.stringMatching(/^<span class="katex">.*<math/) }),
    );
  });

  it("should overwrite markup a data file wrote itself", async () => {
    // the field is inlined verbatim, so an authored value surviving would be
    // a way to write HTML into the page
    const forged = { type: "math", tex: "x", typeset: "<script>1</script>" };
    const unreadable = { type: "math", tex: 5, typeset: "<script>1</script>" };
    await typesetMath(board([forged, unreadable]), await katex());

    expect(forged.typeset).not.toContain("<script>");
    expect(unreadable.typeset).toBeUndefined();
  });

  it("should refuse TeX it cannot parse by JSON path, quoting KaTeX", async () => {
    const data = board([
      {
        type: "disclosure",
        summary: "s",
        blocks: [{ type: "prose", text: ["a ", { kind: "math", text: "\\frac{" }] }],
      },
    ]);

    await expect(typesetMath(data, await katex())).rejects.toThrow(
      /^sections\[0\]\.blocks\[0\]\.blocks\[0\]\.text\[1\]\.text: KaTeX cannot typeset this TeX: KaTeX parse error: /,
    );
  });

  it.each([
    ["\\href{https://x.test}{x}", "\\href"],
    ["\\url{https://x.test}", "\\url"],
    ["\\includegraphics{x.png}", "\\includegraphics"],
    ["\\htmlClass{evil}{y}", "\\htmlClass"],
  ])("should refuse %s by its path rather than draw it", async (tex, command) => {
    // the markup is inlined verbatim, so nothing in it may be author markup,
    // and a command KaTeX would draw as red literal text is a broken equation
    await expect(typesetMath(board([{ type: "math", tex }]), await katex())).rejects.toThrow(
      `sections[0].blocks[0].tex: KaTeX cannot typeset this TeX: ${command} is not allowed on a board`,
    );
  });

  it("should carry only Main and Math for a plain fraction", async () => {
    expect(await familiesFor("\\frac{a}{b}")).toEqual(["KaTeX_Main", "KaTeX_Math"]);
  });

  it("should add the AMS family for blackboard bold", async () => {
    expect(await familiesFor("\\mathbb{R}")).toContain("KaTeX_AMS");
  });

  it("should add the first size family for a sized delimiter", async () => {
    expect(await familiesFor("\\big(")).toContain("KaTeX_Size1");
  });

  it("should add the typewriter family for monospace", async () => {
    expect(await familiesFor("\\mathtt{x}")).toContain("KaTeX_Typewriter");
  });

  it("should carry every face of a kept family, as woff2 data and nothing else", async () => {
    const css = await typesetMath(board([{ type: "math", tex: "x" }]), await katex());
    const main = [...css.matchAll(/@font-face\{[^}]*font-family:KaTeX_Main;[^}]*\}/g)].map(
      ([face]) => face,
    );

    expect(main).toHaveLength(4);
    for (const face of main)
      expect(face).toMatch(/src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\) format\("woff2"\)\}$/);
    expect(css).not.toMatch(/url\(fonts\//);
  });

  it("should keep every rule that is not a face", async () => {
    const css = await typesetMath(board([{ type: "math", tex: "x" }]), await katex());

    expect(css).toContain(".katex .mathbb");
    expect(css).toContain(".katex-display{display:block");
  });
});
