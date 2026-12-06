import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  findSection,
  locator,
  metadataOf,
  normalizeLink,
  readLegacyMarkdown,
  sliceLines,
  toLegacyDocument,
} from "./legacy-markdown.ts";

const STREAM = "works/sample-work/state.md";

const read = (source: string, path = STREAM) => readLegacyMarkdown({ path, source });

describe("fn:toLegacyDocument", () => {
  it("should keep the exact bytes with their utf8 text and hex SHA-256", () => {
    const bytes = new TextEncoder().encode("# Title\n");

    const result = toLegacyDocument("overview.md", bytes);

    expect(result).toEqual({
      path: "overview.md",
      bytes,
      source: "# Title\n",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  });

  it("should hash identical bytes identically and different bytes differently", () => {
    const one = toLegacyDocument("a.md", new TextEncoder().encode("a"));
    const same = toLegacyDocument("b.md", new TextEncoder().encode("a"));
    const other = toLegacyDocument("a.md", new TextEncoder().encode("b"));

    expect(one.sha256).toBe(same.sha256);
    expect(one.sha256).not.toBe(other.sha256);
  });
});

describe("fn:locator", () => {
  it("should format a line span", () => {
    expect(locator({ start: 3, end: 7 })).toBe("L3-L7");
  });
});

describe("fn:normalizeLink", () => {
  it("should resolve a relative link against the document and rewrite a legacy state target to .mdcx", () => {
    expect(normalizeLink("works/sample-work/state/working.md", "../goal.md#success-criteria")).toEqual({
      href: "works/sample-work/goal.mdcx#success-criteria",
      path: "works/sample-work/goal.mdcx",
      anchor: "success-criteria",
      external: false,
    });
  });

  it("should keep a non-state target's extension", () => {
    expect(normalizeLink(STREAM, "artifacts/tasks/ABC01.md")).toEqual({
      href: "works/sample-work/artifacts/tasks/ABC01.md",
      path: "works/sample-work/artifacts/tasks/ABC01.md",
      external: false,
    });
  });

  it("should resolve an in-page anchor to the document itself", () => {
    expect(normalizeLink(STREAM, "#tasks").href).toBe("works/sample-work/state.mdcx#tasks");
  });

  it("should rewrite an archived stream's state targets", () => {
    expect(normalizeLink("archive/old-work/state.md", "goal.md").href).toBe(
      "archive/old-work/goal.mdcx",
    );
  });

  it.each([
    ["a URL", "https://example.com/a.md#x"],
    ["an absolute filesystem path", "/home/someone/notes.md"],
    ["a path escaping the state root", "../../../outside.md"],
    ["an empty destination", ""],
  ])("should leave %s unchanged and mark it external", (_, destination) => {
    const result = normalizeLink(STREAM, destination);

    expect(result.external).toBe(true);
    expect(result.href).toBe(destination);
  });
});

describe("fn:readLegacyMarkdown", () => {
  describe("sections", () => {
    const source = [
      "# Work state", // 1
      "", // 2
      "- State role: `root`", // 3
      "", // 4
      "## Status", // 5
      "", // 6
      "Working.", // 7
      "", // 8
      "### Detail", // 9
      "Deep.", // 10
      "", // 11
      "## Tasks", // 12
      "", // 13
    ].join("\n");

    it("should build the heading tree with heading paths and line spans", () => {
      const result = read(source);

      expect(
        result.sections.map(({ level, title, path, line, range, body }) => ({
          level,
          title,
          path,
          line,
          range,
          body,
        })),
      ).toEqual([
        { level: 1, title: "Work state", path: ["Work state"], line: 1, range: { start: 1, end: 12 }, body: { start: 3, end: 3 } },
        { level: 2, title: "Status", path: ["Work state", "Status"], line: 5, range: { start: 5, end: 10 }, body: { start: 7, end: 7 } },
        { level: 3, title: "Detail", path: ["Work state", "Status", "Detail"], line: 9, range: { start: 9, end: 10 }, body: { start: 10, end: 10 } },
        { level: 2, title: "Tasks", path: ["Work state", "Tasks"], line: 12, range: { start: 12, end: 12 }, body: undefined },
      ]);
    });

    it("should link each section's subsections as children", () => {
      const result = read(source);

      expect(result.sections[0]!.children.map((section) => section.title)).toEqual(["Status", "Tasks"]);
      expect(result.sections[1]!.children.map((section) => section.title)).toEqual(["Detail"]);
    });

    it("should find a section by title and slice its body", () => {
      const result = read(source);
      const status = findSection(result, "Status", 2)!;

      expect(sliceLines(result, status.body!)).toBe("Working.");
      expect(findSection(result, "Status", 3)).toBeUndefined();
    });

    it("should report content before the first heading as the lead", () => {
      expect(read("Loose line.\n\n# Title\n").lead).toEqual({ start: 1, end: 1 });
      expect(read("# Title\n").lead).toBeUndefined();
    });
  });

  describe("metadata", () => {
    it("should read the leading Key: value list with backticks stripped and raw kept", () => {
      const result = read(
        [
          "# Work state",
          "",
          "- State role: `root`",
          "- Charter: [goal.md](goal.md)",
          "- Blocked on: `a` and `b`",
          "- Research dir (not version-controlled): `/tmp/x`",
          "- Empty:",
        ].join("\n"),
      );

      expect(result.metadata.map(({ key, value, raw, line }) => ({ key, value, raw, line }))).toEqual([
        { key: "State role", value: "root", raw: "`root`", line: 3 },
        { key: "Charter", value: "[goal.md](goal.md)", raw: "[goal.md](goal.md)", line: 4 },
        { key: "Blocked on", value: "a and b", raw: "`a` and `b`", line: 5 },
        { key: "Research dir (not version-controlled)", value: "/tmp/x", raw: "`/tmp/x`", line: 6 },
        { key: "Empty", value: "", raw: "", line: 7 },
      ]);
      expect(metadataOf(result, "Charter")!.links.map((link) => link.href)).toEqual([
        "works/sample-work/goal.mdcx",
      ]);
    });

    it("should ignore lists after the first level-2 heading and items that are not Key: value", () => {
      const result = read(
        [
          "# Journal",
          "",
          "- 2026-01-02T03:04:05Z agent rev:1 status ABC: planned -> working",
          "- Owner: someone",
          "",
          "## Later",
          "",
          "- Phase: `working`",
        ].join("\n"),
      );

      expect(result.metadata.map((entry) => entry.key)).toEqual(["Owner"]);
    });

    it("should skip ordered lists", () => {
      expect(read("# T\n\n1. Key: value\n").metadata).toEqual([]);
    });
  });

  describe("tables", () => {
    const source = [
      "# Work state", // 1
      "", // 2
      "## Tasks", // 3
      "", // 4
      "| ID | Status | Evidence |", // 5
      "| --- | --- | --- |", // 6
      "| `ABC` | done | [log](artifacts/log.txt) and [goal](goal.md#sc-1) |", // 7
      "| ABC01 | a \\| b |", // 8
    ].join("\n");

    it("should read the header and rows as raw and plain cells keyed by header", () => {
      const [table] = read(source).tables;

      expect(table!.range).toEqual({ start: 5, end: 8 });
      expect(table!.path).toEqual(["Work state", "Tasks"]);
      expect(table!.header.map((cell) => cell.text)).toEqual(["ID", "Status", "Evidence"]);
      expect(table!.rows.map((row) => row.line)).toEqual([7, 8]);
      expect(table!.rows[0]!.values.get("ID")).toEqual({ raw: "`ABC`", text: "ABC", links: [] });
      expect(table!.rows[1]!.values.get("Status")!.text).toBe("a | b");
    });

    it("should pad a short row with empty cells", () => {
      const [table] = read(source).tables;

      expect(table!.rows[1]!.cells.map((cell) => cell.raw)).toEqual(["ABC01", "a \\| b", ""]);
    });

    it("should extract each cell's links normalized to the state root", () => {
      const [table] = read(source).tables;

      expect(table!.rows[0]!.values.get("Evidence")!.links.map(({ text, href }) => ({ text, href }))).toEqual([
        { text: "log", href: "works/sample-work/artifacts/log.txt" },
        { text: "goal", href: "works/sample-work/goal.mdcx#sc-1" },
      ]);
    });
  });

  describe("lists", () => {
    it("should read items with nested items, task marks, and the holding section", () => {
      const result = read(
        ["# Journal", "", "## Done", "", "- [x] first [s](state.md)", "  - child", "- second", "", "1. one"].join("\n"),
      );

      expect(result.lists).toHaveLength(2);
      expect(result.lists[0]).toMatchObject({
        range: { start: 5, end: 7 },
        path: ["Journal", "Done"],
        ordered: false,
        items: [
          { raw: "first [s](state.md)", text: "first s", checked: true, range: { start: 5, end: 6 }, items: [{ text: "child", items: [] }] },
          { raw: "second", text: "second", items: [] },
        ],
      });
      expect(result.lists[1]!.ordered).toBe(true);
    });
  });

  describe("links", () => {
    it("should collect every link in document order wherever it sits", () => {
      const result = read(
        [
          "# [Head](plan.md)",
          "",
          "Prose [abs](/abs/path.md) and <https://example.com>.",
          "",
          "> [quoted](decisions/one.md)",
          "",
          "| A |",
          "| --- |",
          "| [cell](state/working.md) |",
          "",
          "- [item](../other-work/state.md)",
        ].join("\n"),
      );

      expect(result.links.map(({ href, external, line }) => ({ href, external, line }))).toEqual([
        { href: "works/sample-work/plan.mdcx", external: false, line: 1 },
        { href: "/abs/path.md", external: true, line: 3 },
        { href: "https://example.com", external: true, line: 3 },
        { href: "works/sample-work/decisions/one.mdcx", external: false, line: 5 },
        { href: "works/sample-work/state/working.mdcx", external: false, line: 9 },
        { href: "works/other-work/state.mdcx", external: false, line: 11 },
      ]);
    });

    it("should not read a link inside code", () => {
      expect(read("# T\n\n`[x](y.md)`\n\n```\n[x](y.md)\n```\n").links).toEqual([]);
    });
  });

  describe("front matter", () => {
    it("should expose front matter and keep source line numbers", () => {
      const result = read("---\ntitle: Retro\n---\n# Retro\n\n- Key: v\n", "journals/essential/2026-01-01-x.md");

      expect(result.frontMatter).toEqual({ title: "Retro" });
      expect(result.sections[0]!.line).toBe(4);
      expect(result.metadata[0]!.line).toBe(6);
      expect(result.lead).toBeUndefined();
    });

    it("should omit front matter when there is none", () => {
      expect(read("# T\n").frontMatter).toBeUndefined();
    });
  });

  it("should read CRLF sources line by line", () => {
    expect(read("# T\r\n\r\n- Key: v\r\n").lines).toEqual(["# T", "", "- Key: v", ""]);
  });
});
