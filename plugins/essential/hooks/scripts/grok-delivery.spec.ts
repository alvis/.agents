import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

const script = join(import.meta.dirname, "grok-delivery");

/** creates a plugin whose resolver prints its arguments, so a started runtime is visible */
function createPluginRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "grok delivery "));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  const resolver = join(root, "scripts/plugin-root");
  writeFileSync(resolver, "#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' \"$@\"\n");
  chmodSync(resolver, 0o755);
  return root;
}

/** runs the script as a harness does, with a tool result too large for a pipe to hold unread */
async function runDelivery(
  event: string,
  roots: Readonly<Record<string, string>>,
): Promise<{
  status: number | null;
  stdout: string;
  stderr: string;
  /** code of the error the harness gets when the script leaves its input unread */
  inputError?: string;
}> {
  const child = spawn(script, [event], {
    env: { PATH: process.env.PATH, ...roots },
  });
  const output = { stdout: "", stderr: "" };
  child.stdout.setEncoding("utf8").on("data", (text: string) => (output.stdout += text));
  child.stderr.setEncoding("utf8").on("data", (text: string) => (output.stderr += text));
  let inputError: string | undefined;
  child.stdin.on("error", (error: NodeJS.ErrnoException) => (inputError = error.code));
  child.stdin.end(JSON.stringify({ tool_response: "x".repeat(1_000_000) }));
  const status = await new Promise<number | null>((settle) => child.on("close", settle));
  return { status, ...output, inputError };
}

describe("cmd:grok-delivery", () => {
  it.each(["PostToolUse", "PostCompact"])(
    "should run the context runtime for %s under Grok Build",
    async (event) => {
      const root = createPluginRoot();

      const result = await runDelivery(event, {
        GROK_PLUGIN_ROOT: root,
        CLAUDE_PLUGIN_ROOT: root,
      });

      expect(result).toEqual({
        status: 0,
        stdout: `essential\n--exec\nscripts/domain-context.ts\n${root}\n${event}\nGROK\n`,
        stderr: "",
      });
    },
  );

  it.each([
    ["Claude Code", ["CLAUDE_PLUGIN_ROOT"]],
    ["Codex", ["PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT"]],
    ["Codex started from Grok Build", ["PLUGIN_ROOT", "GROK_PLUGIN_ROOT"]],
  ])("should take its input and start nothing under %s", async (_harness, variables) => {
    const root = createPluginRoot();

    const result = await runDelivery(
      "PostToolUse",
      Object.fromEntries(variables.map((variable) => [variable, root])),
    );

    expect(result).toEqual({ status: 0, stdout: "", stderr: "" });
  });
});
