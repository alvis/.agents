import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { main, sectionTagIssues, targetFiles } from "./check_section_tags.ts";

const tagged = `---
name: sample
description: "Sample."
---

# Sample

<purpose>
Own one outcome.
</purpose>

## Inputs

<inputs>
- A target path.

<IMPORTANT>
Never write outside the target.
</IMPORTANT>

\`\`\`text
## not a heading
<unbalanced>
\`\`\`

### Optional flags

- \`--dry-run\` reports without writing.
</inputs>
`;

/**
 * writes fixture files under a fresh temporary root.
 * @param files relative path to content
 * @returns the temporary root
 */
function fixtureTree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "section-tags-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("fn:sectionTagIssues", () => {
  it("should accept tagged sections with nested guardrails, subsections, and fenced tag-like lines", () => {
    expect(sectionTagIssues("SKILL.md", tagged)).toEqual([]);
  });

  it("should report the first line of each untagged run", () => {
    const source = "# T\n\nLead one.\nLead two.\n\n## A\n\n- item\n";

    expect(sectionTagIssues("SKILL.md", source).map(({ line }) => line)).toEqual([3, 8]);
  });

  it("should report an untagged fence opener as content", () => {
    expect(
      sectionTagIssues("SKILL.md", "# T\n\n```bash\nls\n```\n").map(({ line }) => line),
    ).toEqual([3]);
  });

  it("should report a tag left open across a section heading and keep checking after it", () => {
    const source = "## A\n\n<a>\nx\n\n## B\n\n<b>\ny\n</b>\n";

    expect(sectionTagIssues("x.md", source).map(({ line }) => line)).toEqual([3]);
  });

  it("should allow a tag to span lower-level subsection headings", () => {
    expect(sectionTagIssues("x.md", "## A\n\n<a>\n### A1\n\nx\n</a>\n")).toEqual([]);
  });

  it("should report a mismatched close and an unclosed tag", () => {
    const source = "<a>\n<b>\nx\n</a>\n";

    expect(sectionTagIssues("x.md", source).map(({ line }) => line)).toEqual([4, 1, 2]);
  });

  it("should report a close tag with nothing open", () => {
    expect(sectionTagIssues("x.md", "</a>\n").map(({ line }) => line)).toEqual([1]);
  });

  it("should check an unterminated frontmatter fence as body content", () => {
    expect(sectionTagIssues("x.md", "---\nname: x\n").map(({ line }) => line)).toEqual([1]);
  });

  it("should report a guardrail or report tag standing in for a section tag", () => {
    const source = "## A\n\n<report>\nx\n</report>\n\n## B\n\n<IMPORTANT>\ny\n</IMPORTANT>\n";

    expect(sectionTagIssues("x.md", source).map(({ line }) => line)).toEqual([3, 9]);
  });

  it("should skip tilde fences until a closer at least as long without an info string", () => {
    const source = "<a>\n~~~~text\n</a>\n~~~ not a close\n~~~\n~~~~~\n</a>\n";

    expect(sectionTagIssues("x.md", source)).toEqual([]);
  });

  it("should treat a backtick line with a backtick in its info string as inline code", () => {
    const source = "<a>\n```js``` inline\n</a>\n\nloose\n";

    expect(sectionTagIssues("x.md", source).map(({ line }) => line)).toEqual([5]);
  });

  it("should read CRLF line endings", () => {
    expect(sectionTagIssues("x.md", "<a>\r\nx\r\n</a>\r\nloose\r\n")).toEqual([
      expect.objectContaining({ line: 4 }),
    ]);
  });

  it("should ignore indented and inline tags as block boundaries", () => {
    expect(
      sectionTagIssues("x.md", "<a>\n  <b>\nUse `<state-root>` here.\n</a>\n"),
    ).toEqual([]);
  });
});

describe("fn:targetFiles", () => {
  it("should select skill entry points, directions, and agent bodies only", () => {
    const root = fixtureTree({
      "p/skills/s/SKILL.md": "",
      "p/skills/s/directions/run.md": "",
      "p/skills/s/directions/nested/deep/step.md": "",
      "p/skills/s/node_modules/x/directions/skip.md": "",
      "p/skills/s/references/table.md": "",
      "p/directions/WORKFLOW.md": "",
      "p/agents/role/base.md": "",
      "p/templates/base.md": "",
      "p/.cache/directions/skip.md": "",
    });
    try {
      expect(targetFiles([root]).map((path) => path.slice(root.length + 1))).toEqual([
        "p/agents/role/base.md",
        "p/directions/WORKFLOW.md",
        "p/skills/s/SKILL.md",
        "p/skills/s/directions/nested/deep/step.md",
        "p/skills/s/directions/run.md",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should ignore a directions directory above the scanned root", () => {
    const root = fixtureTree({
      "directions/repo/p/references/table.md": "",
      "directions/repo/p/directions/run.md": "",
    });
    try {
      expect(
        targetFiles([join(root, "directions/repo/p")]).map((path) => path.slice(root.length + 1)),
      ).toEqual(["directions/repo/p/directions/run.md"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should select directions below a plugin root when scanning a directions subdirectory", () => {
    const root = fixtureTree({
      "directions/p/.claude-plugin/plugin.json": "{}",
      "directions/p/skills/s/directions/nested/run.md": "",
    });
    try {
      expect(
        targetFiles([join(root, "directions/p/skills/s/directions/nested")]).map((path) =>
          path.slice(root.length + 1),
        ),
      ).toEqual(["directions/p/skills/s/directions/nested/run.md"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should select an agent body when scanning its agent directory", () => {
    const root = fixtureTree({ "p/agents/role/base.md": "", "p/agents/role/frontmatter/meta.md": "" });
    try {
      expect(targetFiles([join(root, "p/agents/role")])).toEqual([join(root, "p/agents/role/base.md")]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should select a named file by its given path", () => {
    const root = fixtureTree({ "p/directions/run.md": "" });
    try {
      expect(targetFiles([join(root, "p/directions/run.md")])).toEqual([
        join(root, "p/directions/run.md"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("cmd:check_section_tags", () => {
  it("should exit 2 without paths", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    expect(main([])).toBe(2);
  });

  it("should exit 1 and print each issue when a target is untagged", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const root = fixtureTree({ "p/directions/run.md": "# Run\n\nDo it.\n" });
    try {
      expect(main([root])).toBe(1);
      expect(write.mock.calls.map(([text]) => String(text).split(": ")[0])).toEqual([
        `${join(root, "p/directions/run.md")}:3`,
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should exit 0 when every target is tagged", () => {
    const root = fixtureTree({ "p/skills/s/SKILL.md": tagged });
    try {
      expect(main([root])).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
