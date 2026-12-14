import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { renderStaticContext } from "./static-context.ts";

describe("fn:renderStaticContext", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "static context "));
    mkdirSync(join(root, "hooks"));
    writeFileSync(join(root, "hooks/MAINAGENT.md"), "marker={{PLUGIN_DIR}}\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("should render the payload as jq printed it for a starting session", () => {
    const expected = `{\n  "hookSpecificOutput": {\n    "hookEventName": "SessionStart",\n    "additionalContext": "marker=${root}\\n"\n  }\n}\n`;

    const result = renderStaticContext({
      root,
      event: "SessionStart",
      payloadName: "MAINAGENT",
      input: JSON.stringify({ source: "startup" }),
    });

    expect(result).toBe(expected);
  });

  it("should keep a resumed session's context without output", () => {
    const result = renderStaticContext({
      root,
      event: "SessionStart",
      payloadName: "MAINAGENT",
      input: JSON.stringify({ source: "resume" }),
    });

    expect(result).toBe("");
  });
});
