import { describe, expect, it } from "vitest";

import { malformed } from "../test-support.ts";
import { formatCodeBlocks, runFormatter } from "./format.ts";

import type { FormatOutcome, FormatTools, FormatterSpec } from "./format.ts";
import type { Block, PageData } from "./types.ts";

/**
 * builds the tools of a machine, recording what it was asked, so a spec never needs this one
 * @param installed the commands found on its path
 * @param run what each of them answers
 * @returns the tools, with every probe and every warning they heard
 */
function toolsWith(
  installed: string[],
  run: (spec: FormatterSpec, code: string) => FormatOutcome = (_, code) => ({
    formatted: code.replaceAll("  ", " "),
  }),
): FormatTools & { asked: string[]; warnings: string[] } {
  const asked: string[] = [];
  const warnings: string[] = [];

  return {
    asked,
    warnings,
    has: (command) => {
      asked.push(command);

      return installed.includes(command);
    },
    run,
    warn: (message) => warnings.push(message),
  };
}

/**
 * wraps blocks as a board
 * @param blocks the blocks the board's one section holds
 * @returns the board
 */
function board(blocks: Block[]): PageData {
  return { sections: [{ blocks }] } as PageData;
}

describe("fn:runFormatter", () => {
  it("should return what the filter wrote", () => {
    expect(runFormatter({ command: "cat", args: [] }, "a\nb\n")).toStrictEqual({
      formatted: "a\nb\n",
    });
  });

  it("should decline rather than erase when the tool exits non-zero", () => {
    // `rustfmt` resolves on PATH through `rustup` on a machine with no toolchain
    // and fails on every input, so presence on PATH cannot be the whole probe
    expect(
      runFormatter({ command: "false", args: [] }, "fn main() {}"),
    ).toStrictEqual({ declined: "false is installed but refused the source" });
  });

  it("should decline a command that does not exist at all", () => {
    expect(
      runFormatter({ command: "no-such-formatter", args: [] }, "x"),
    ).toStrictEqual({ declined: "no-such-formatter could not be run" });
  });

  it("should decline empty output rather than take it", () => {
    expect(runFormatter({ command: "true", args: [] }, "x")).toStrictEqual({
      declined: "true wrote nothing",
    });
  });

  it("should decline output that lost words the author wrote", () => {
    // a tool can stop halfway, print the prefix it managed and still exit 0;
    // taking that fragment replaces the excerpt with a part of itself, and
    // every selection then anchors onto code the board never shows
    expect(
      runFormatter(
        { command: "sed", args: ["-n", "1p"] },
        "const alpha = 1;\nconst beta = 2;\n",
      ),
    ).toStrictEqual({
      declined: "sed exited 0 but dropped 3 words of the excerpt",
    });
  });

  it("should count a single lost word in the singular", () => {
    expect(
      runFormatter({ command: "sed", args: ["-n", "1p"] }, "alpha\nbeta\n"),
    ).toStrictEqual({
      declined: "sed exited 0 but dropped 1 word of the excerpt",
    });
  });

  it("should take output whose words were only re-cased", () => {
    // `sql-formatter` upper-cases keywords, which is a formatting decision
    // rather than a change to what the author wrote
    expect(
      runFormatter({ command: "tr", args: ["a-z", "A-Z"] }, "select 1"),
    ).toStrictEqual({ formatted: "SELECT 1" });
  });

  it("should kill a formatter that never finishes", () => {
    // without this the build waits forever on one wedged third-party binary,
    // with nothing drawn and nothing said
    expect(
      runFormatter({ command: "sleep", args: ["2"] }, "x", 100),
    ).toStrictEqual({
      declined: "sleep did not finish within 0.1s and was killed",
    });
  });

  it("should decline bytes that are not valid UTF-8", () => {
    expect(
      runFormatter(
        { command: "bash", args: ["-c", "cat > /dev/null; printf '\\377'"] },
        "x",
      ),
    ).toStrictEqual({
      declined: "bash returned bytes that are not valid UTF-8",
    });
  });

  it("should keep a replacement character the author wrote themselves", () => {
    expect(runFormatter({ command: "cat", args: [] }, "a \uFFFD b")).toStrictEqual({
      formatted: "a \uFFFD b",
    });
  });
});

describe("fn:formatCodeBlocks", () => {
  it("should rewrite the excerpt the renderer will read", () => {
    const data = board([
      { type: "code", language: "typescript", code: "const  a  = 1;" },
    ]);
    formatCodeBlocks(data, toolsWith(["prettier"]));

    expect((data.sections[0].blocks[0] as { code: string }).code).toBe(
      "const a = 1;",
    );
  });

  it("should pass through a language only Object.prototype answers to", () => {
    // the walk hands this an author-supplied name, so a plain lookup table
    // reads a function back for `constructor` and crashes with a raw
    // TypeError where an unknown language should pass through in silence
    const tools = toolsWith([]);
    const data = board([
      { type: "code", language: "constructor", code: "x  y" },
    ]);
    formatCodeBlocks(data, tools);

    expect((data.sections[0].blocks[0] as { code: string }).code).toBe("x  y");
    expect(tools.warnings).toStrictEqual([]);
    expect(tools.asked).toStrictEqual([]);
  });

  it("should probe once a run rather than once a block", () => {
    const tools = toolsWith(["prettier"]);
    formatCodeBlocks(
      board([
        { type: "code", language: "typescript", code: "a  b" },
        { type: "code", language: "typescript", code: "c  d" },
        { type: "code", language: "json", code: "{  }" },
      ]),
      tools,
    );

    expect(tools.asked).toStrictEqual(["prettier", "prettier"]);
  });

  it("should reach a panel of a pair, which is half of every comparison", () => {
    const data = board([
      {
        type: "codepair",
        panels: [
          { language: "typescript", code: "a  b" },
          { language: "typescript", code: "c  d" },
        ],
      },
    ]);
    formatCodeBlocks(data, toolsWith(["prettier"]));
    const { panels } = data.sections[0].blocks[0] as {
      panels: { code: string }[];
    };

    expect(panels.map(({ code }) => code)).toStrictEqual(["a b", "c d"]);
  });

  it("should reach an excerpt behind a disclosure", () => {
    const data = board([
      {
        type: "disclosure",
        summary: "Why",
        blocks: [{ type: "code", language: "typescript", code: "a  b" }],
      },
    ]);
    formatCodeBlocks(data, toolsWith(["prettier"]));
    const { blocks } = data.sections[0].blocks[0] as { blocks: { code: string }[] };

    expect(blocks[0]?.code).toBe("a b");
  });

  it("should reach an excerpt held by a variant", () => {
    const data = board([
      {
        type: "variants",
        items: [
          { label: "A", blocks: [{ type: "prose", text: "x" }] },
          { label: "B", blocks: [{ type: "code", language: "typescript", code: "a  b" }] },
        ],
      },
    ]);
    formatCodeBlocks(data, toolsWith(["prettier"]));
    const { items } = data.sections[0].blocks[0] as {
      items: { blocks: { code: string }[] }[];
    };

    expect(items[1]?.blocks[0]?.code).toBe("a b");
  });

  it("should leave the excerpt alone and say so once when nothing is installed", () => {
    const tools = toolsWith([]);
    const data = board([
      { type: "code", language: "rust", code: "fn  main() {}" },
      { type: "code", language: "rust", code: "fn  other() {}" },
    ]);
    formatCodeBlocks(data, tools);

    expect((data.sections[0].blocks[0] as { code: string }).code).toBe(
      "fn  main() {}",
    );
    expect(tools.warnings).toHaveLength(1);
    expect(tools.warnings[0]).toBe(
      "rust: 2 excerpts left unformatted because none of rustfmt is installed (first at sections[0].blocks[0])",
    );
  });

  it("should say why an excerpt was left alone, and leave it alone", () => {
    // a formatter that hangs, truncates, or writes bytes that are not UTF-8 is
    // still never allowed to fail the build: it costs one line on stderr and
    // the author's own text, which is exactly what a missing formatter costs
    const tools = toolsWith(["rustfmt"], () => ({
      declined: "rustfmt did not finish within 60s and was killed",
    }));
    const data = board([{ type: "code", language: "rust", code: "fn  m(){}" }]);
    formatCodeBlocks(data, tools);

    expect((data.sections[0].blocks[0] as { code: string }).code).toBe(
      "fn  m(){}",
    );
    expect(tools.warnings).toStrictEqual([
      "rust: 1 excerpt left unformatted because rustfmt did not finish within 60s and was killed (first at sections[0].blocks[0])",
    ]);
  });

  it("should leave a malformed excerpt for the renderer to refuse by path", () => {
    const tools = toolsWith(["prettier"]);
    const data = board([
      malformed({ type: "code", code: "a  b" }),
      malformed({ type: "code", language: "typescript" }),
    ]);

    expect(() => formatCodeBlocks(data, tools)).not.toThrow();
    expect(tools.warnings).toStrictEqual([]);
  });

  it("should not leave a trailing newline the formatter added", () => {
    const data = board([{ type: "code", language: "json", code: "{}" }]);
    formatCodeBlocks(data, toolsWith(["prettier"], () => ({ formatted: "{}\n" })));

    expect((data.sections[0].blocks[0] as { code: string }).code).toBe("{}");
  });
});
