import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

const plugin = resolve(import.meta.dirname, "..");

/** free text carrying the characters that split or truncate an unquoted attribute value */
const FREE_TEXT = "Sample statement, with: a # mark";

/** typed values for placeholders whose slot a free sentence cannot fill */
const VALUES: Readonly<Record<string, string>> = {
  AREA: "correctness",
  REVIEWED_AT: "2026-12-06T09:00:00Z",
  STATE_REVISION: "7",
  TASK_LINK: "../state.mdcx#task-LFE",
  TASK_DEFINITION_HASH:
    "1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0",
  REVIEWER_CAPABILITY: "coding:review-code",
  PRIORITY: "P1",
  REVISION: "afc05d67",
  // a URL can carry a comma, its scheme colon, and a fragment mark inside the inline attribute map
  EVIDENCE_LOCATION: "https://ci.example.com/runs/4821,4822#step-3",
  REVIEWED_PATH: "plugins/coding/skills/review-code/SKILL.md",
  PREFIX: "corr",
  PRIORITY_DIGIT: "1",
  SEQ: "1",
};

/** the slice of Essential's state codec module this spec decodes through */
interface StateCodec {
  decodeDocument: (
    source: string,
    kind: string,
    path: string,
  ) =>
    | {
        status: "decoded";
        document: {
          attributes: unknown;
          blocks: readonly ({ attributes: unknown } | { prose: string })[];
        };
      }
    | { status: "invalid" };
}

/**
 * fills every `{{NAME}}` placeholder, using {@link FREE_TEXT} where no typed value is listed
 * @param source template source
 * @returns the filled document
 */
function fill(source: string): string {
  return source.replace(
    /\{\{([A-Z0-9_]+)\}\}/g,
    (_, name: string) => VALUES[name] ?? FREE_TEXT,
  );
}

/**
 * resolves Essential, a declared dependency, through this plugin's projection
 * @returns Essential's plugin root
 */
function essentialRoot(): string {
  return spawnSync(join(plugin, "scripts/plugin-root"), ["essential"], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: plugin },
  }).stdout.trim();
}

/**
 * checks a document through Essential's state codec command
 * @param path state-root-relative target path
 * @param source document source
 * @returns the codec's exit code and verdict
 */
function check(path: string, source: string): { exitCode: number | null; verdict: unknown } {
  const stateRoot = mkdtempSync(join(tmpdir(), "coding-state-template-"));
  onTestFinished(() => rmSync(stateRoot, { recursive: true, force: true }));
  const completed = spawnSync(
    join(essentialRoot(), "scripts/state-codec.ts"),
    ["check", path, "--state-root", stateRoot],
    { input: source, encoding: "utf8" },
  );

  return { exitCode: completed.status, verdict: JSON.parse(completed.stdout) as unknown };
}

/**
 * decodes a document through Essential's state codec module and collects every
 * string in its front matter and entity attributes
 * @param kind document kind
 * @param path state-root-relative target path
 * @param source document source
 * @returns the string leaves in document order, empty when the document is refused
 */
async function attributeStrings(kind: string, path: string, source: string): Promise<string[]> {
  const codec = (await import(join(essentialRoot(), "scripts/state-codec.ts"))) as StateCodec;
  const decoded = codec.decodeDocument(source, kind, path);
  const leaves = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(leaves)
        : [];

  return decoded.status === "decoded"
    ? [
        decoded.document.attributes,
        ...decoded.document.blocks.map((block) =>
          "attributes" in block ? block.attributes : undefined,
        ),
      ].flatMap(leaves)
    : [];
}

describe("review-code area template", () => {
  const target = "works/sample-work/reviews/correctness.mdcx";
  const filled = fill(
    readFileSync(join(plugin, "skills/review-code/templates/review.mdcx"), "utf8"),
  );

  it("should decode as a review-area document once its placeholders are filled", () => {
    expect({
      placeholders: /\{\{|\}\}/.test(filled),
      ...check(target, filled),
    }).toEqual({
      placeholders: false,
      exitCode: 0,
      verdict: expect.objectContaining({ status: "valid" }),
    });
  });

  it("should decode every free-text attribute and evidence locator back unchanged", async () => {
    const strings = await attributeStrings("review-area", target, filled);

    expect({
      freeText: new Set(strings.filter((value) => value.startsWith("Sample"))),
      locator: strings.includes(VALUES.EVIDENCE_LOCATION ?? ""),
    }).toEqual({ freeText: new Set([FREE_TEXT]), locator: true });
  });
});
