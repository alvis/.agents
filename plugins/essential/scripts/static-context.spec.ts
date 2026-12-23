import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { renderStaticContext } from "./static-context.ts";

/** a plugin folder holding one payload, removed when the calling test finishes */
function pluginFolder(): string {
  const root = mkdtempSync(join(tmpdir(), "static context "));

  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "hooks"));
  writeFileSync(join(root, "hooks/MAINAGENT.md"), "marker={{PLUGIN_DIR}}\n");

  return root;
}

describe("fn:renderStaticContext", () => {
  it("should render the payload as jq printed it for a starting session", () => {
    const root = pluginFolder();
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
    const root = pluginFolder();
    const result = renderStaticContext({
      root,
      event: "SessionStart",
      payloadName: "MAINAGENT",
      input: JSON.stringify({ source: "resume" }),
    });

    expect(result).toBe("");
  });
});
