import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { nativePayloadCommand } from "./harness_contract.ts";

interface DeliveryParams {
  readonly event: string;
  readonly audience: string;
  readonly input: string;
  readonly rootVariable: string;
  readonly compatibilityAlias: boolean;
  readonly suppress: boolean;
}

const harnessEnvironments = [
  {
    harness: "claude",
    rootVariable: "CLAUDE_PLUGIN_ROOT",
    compatibilityAlias: false,
  },
  { harness: "codex", rootVariable: "PLUGIN_ROOT", compatibilityAlias: false },
  {
    harness: "codex with compatibility alias",
    rootVariable: "PLUGIN_ROOT",
    compatibilityAlias: true,
  },
  {
    harness: "grok",
    rootVariable: "GROK_PLUGIN_ROOT",
    compatibilityAlias: false,
  },
] as const;

describe("fn:nativePayloadCommand", () => {
  it.each(harnessEnvironments)(
    "should deliver startup main context under $harness",
    ({ rootVariable, compatibilityAlias }) => {
      assertDelivery({
        event: "SessionStart",
        audience: "MAINAGENT",
        input: JSON.stringify({ source: "startup" }),
        rootVariable,
        compatibilityAlias,
        suppress: false,
      });
    },
  );

  it.each([
    { source: "clear", suppress: false },
    { source: "resume", suppress: true },
    { source: "compact", suppress: true },
  ])(
    "should apply the $source session source to main context",
    ({ source, suppress }) => {
      assertDelivery({
        event: "SessionStart",
        audience: "MAINAGENT",
        input: JSON.stringify({ source }),
        rootVariable: "PLUGIN_ROOT",
        compatibilityAlias: false,
        suppress,
      });
    },
  );

  it.each([
    '{"source":"future"}',
    '{"source":["resume"]}',
    "null",
    "[]",
    '{"source":"resume"}\n{}',
    "{",
    "",
  ])(
    "should retain startup context for unknown or malformed input %s",
    (input) => {
      assertDelivery({
        event: "SessionStart",
        audience: "MAINAGENT",
        input,
        rootVariable: "PLUGIN_ROOT",
        compatibilityAlias: false,
        suppress: false,
      });
    },
  );

  it("should preserve child context when the parent source is resume", () => {
    assertDelivery({
      event: "SubagentStart",
      audience: "SUBAGENT",
      input: JSON.stringify({ source: "resume" }),
      rootVariable: "PLUGIN_ROOT",
      compatibilityAlias: false,
      suppress: false,
    });
  });

  it("should reject a missing plugin root without output", () => {
    const result = spawnSync(
      "bash",
      ["-c", nativePayloadCommand("SessionStart", "ALLAGENT")],
      {
        encoding: "utf8",
        input: JSON.stringify({ source: "startup" }),
        env: { PATH: process.env.PATH },
      },
    );

    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });
});

function assertDelivery(params: DeliveryParams): void {
  const { event, audience, input, rootVariable, compatibilityAlias, suppress } =
    params;
  const root = mkdtempSync(join(tmpdir(), "native context "));
  try {
    // a source-shaped essential plugin carrying the resolver and the static runtime
    const pluginRoot = join(root, "plugins/essential");
    mkdirSync(join(pluginRoot, "hooks"), { recursive: true });
    mkdirSync(join(pluginRoot, "scripts"), { recursive: true });
    mkdirSync(join(pluginRoot, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(pluginRoot, ".claude-plugin/plugin.json"),
      JSON.stringify({ name: "essential" }),
    );
    const repository = resolve(import.meta.dirname, "..");
    copyFileSync(
      join(repository, "scripts/plugin-root"),
      join(pluginRoot, "scripts/plugin-root"),
    );
    chmodSync(join(pluginRoot, "scripts/plugin-root"), 0o755);
    copyFileSync(
      join(repository, "plugins/essential/scripts/static-context.ts"),
      join(pluginRoot, "scripts/static-context.ts"),
    );
    writeFileSync(
      join(pluginRoot, `hooks/${audience}.md`),
      "marker={{PLUGIN_DIR}}\n",
    );
    const result = spawnSync(
      "bash",
      ["-c", nativePayloadCommand(event, audience)],
      {
        encoding: "utf8",
        input,
        env: {
          PATH: process.env.PATH,
          HOME: join(root, "empty home"),
          // Grok Build sets its compatibility alias to the same root
          CLAUDE_PLUGIN_ROOT: compatibilityAlias
            ? join(root, "wrong compatibility root")
            : rootVariable === "GROK_PLUGIN_ROOT"
              ? pluginRoot
              : undefined,
          [rootVariable]: pluginRoot,
        },
      },
    );
    expect(result.status, result.stderr).toBe(0);

    expect(result.stdout === "" ? [] : [JSON.parse(result.stdout)]).toEqual(
      suppress
        ? []
        : [
            {
              hookSpecificOutput: {
                hookEventName: event,
                additionalContext: `marker=${pluginRoot}\n`,
              },
            },
          ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
