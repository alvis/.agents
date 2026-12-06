import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { checkDocument, decodeAnyDocument, kindForPath } from "./state-codec.ts";
import { createStateTree, WORK } from "./state-codec/test-support.ts";

import type { AnyDecodedDocument } from "./state-codec.ts";

const templates = resolve(import.meta.dirname, "../templates/state");

/** where each state template's document lands */
const TARGETS: Readonly<Record<string, string>> = {
  "backlogs/backlog.mdcx": "backlogs/backlog-13-sample-finding.mdcx",
  "decisions/decision.mdcx": `works/${WORK}/decisions/sample-call.mdcx`,
  "journals/retrospective.mdcx": `journals/essential/2026-12-06-${WORK}.mdcx`,
};

/** typed values for placeholders whose slot a free sentence cannot fill */
const VALUES: Readonly<Record<string, string>> = {
  NUMBER: "13",
  FOUND: "2026-12-06T09:00:00Z",
  CREATED: "2026-12-06T09:00:00Z",
  COMPLETED: "2026-12-06T09:00:00Z",
  STARTED: "2026-12-01",
  WORK_ID: WORK,
  DOMAIN: "essential",
  SOURCE_WORK_ID: WORK,
  STATUS: "accepted",
  EFFECTIVE_DATE: "2026-12-06",
};

/** free text carrying the characters that split or truncate an unquoted attribute value */
const FREE_TEXT = "Sample statement, with: a # mark";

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
 * collects every string in the decoded front matter and entity attributes
 * @param document decoded document
 * @returns the string leaves in document order
 */
function attributeStrings(document: AnyDecodedDocument): string[] {
  const leaves = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(leaves)
        : [];

  return [
    document.attributes,
    ...document.blocks.map((block) =>
      "attributes" in block ? block.attributes : undefined,
    ),
  ].flatMap(leaves);
}

/** every `.mdcx` template under templates/state, as a path relative to it */
const shipped = readdirSync(templates, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".mdcx"))
  .map((path) => relative(templates, join(templates, path)))
  .sort();

describe("essential state templates", () => {
  it("should map every shipped template to its state location", () => {
    expect(shipped).toEqual(Object.keys(TARGETS).sort());
  });

  it.each(shipped)("should decode %s once its placeholders are filled", (path) => {
    const tree = createStateTree();
    const filled = fill(readFileSync(join(templates, path), "utf8"));

    const verdict = checkDocument(TARGETS[path] ?? path, filled, {
      stateRoot: tree.root,
    });

    expect({ placeholders: /\{\{|\}\}/.test(filled), verdict }).toEqual({
      placeholders: false,
      verdict: expect.objectContaining({ status: "valid" }),
    });
  });

  it.each(shipped)("should decode every free-text attribute of %s back unchanged", (path) => {
    const target = TARGETS[path] ?? path;
    const kind = kindForPath(target);
    const decoded = kind
      ? decodeAnyDocument(fill(readFileSync(join(templates, path), "utf8")), kind, target)
      : undefined;
    const freeText =
      decoded?.status === "decoded"
        ? attributeStrings(decoded.document).filter((value) =>
            value.startsWith("Sample"),
          )
        : [];

    expect(freeText).not.toEqual([]);
    expect(new Set(freeText)).toEqual(new Set([FREE_TEXT]));
  });
});
