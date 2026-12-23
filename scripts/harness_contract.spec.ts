import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  nativeDeliveryCommand,
  nativeDomainPayloadCommand,
  nativePayloadCommand,
  nativeScriptCommand,
  nativeSkillScriptCommand,
  parseNativeHookCommand,
  renderNativeHookCommand,
} from "./harness_contract.ts";

const repository = resolve(import.meta.dirname, "..");
const plugins = readdirSync(join(repository, "plugins"));

describe("fn:parseNativeHookCommand", () => {
  it.each([
    ["a domain runtime call", nativeDomainPayloadCommand("SessionStart", "ALLAGENT")],
    ["a delivery call", nativeDeliveryCommand("PostToolUse")],
    ["a static runtime call", nativePayloadCommand("SubagentStart", "SUBAGENT")],
    ["a fail-closed script", nativeScriptCommand("state-guard", { failClosed: true })],
    ["a script with a plugin path", nativeScriptCommand("stop-first", { pluginPaths: ["hooks/STOP.md"] })],
    ["a skill script", nativeSkillScriptCommand("commit", "pre-commit-hook.sh")],
  ])("should recover %s from its own command", (_label, command) => {
    const parsed = parseNativeHookCommand(command);

    expect(parsed && renderNativeHookCommand(parsed)).toBe(command);
  });

  it("should describe the essential runtime call the domain command makes", () => {
    expect(parseNativeHookCommand(nativeDomainPayloadCommand("UserPromptSubmit", "MAINAGENT"))).toEqual({
      failClosed: false,
      script: "scripts/plugin-root",
      arguments: [
        { word: "essential" },
        { word: "--exec" },
        { word: "scripts/domain-context.ts" },
        { pluginPath: "" },
        { word: "UserPromptSubmit" },
        { word: "MAINAGENT" },
        { word: "--enroll" },
      ],
    });
  });

  it.each([
    ["a nested default", '"${PLUGIN_ROOT:-${GROK_PLUGIN_ROOT}}/hooks/scripts/approve-plan"'],
    ["a nested default inside the guard", '[ -x "${A:-${B}}/hooks/scripts/state-guard" ] || exit 2; "${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/scripts/state-guard"'],
    ["a guard for another script", '[ -x "${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/scripts/approve-plan" ] || exit 2; "${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/scripts/state-guard"'],
    ["the process id", '"${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/scripts/approve-plan" $$'],
    ["a pipe", '"${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/scripts/approve-plan" | cat'],
    ["a fallback after the script", '"${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/scripts/state-guard" || exit 2'],
    ["a local variable", 'root="${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}"; "$root/hooks/scripts/approve-plan"'],
    ["sed and jq rendering", 'sed "s|x|y|g" "${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/ALLAGENT.md" | jq -Rs .'],
    ["a jq lifecycle check", 'jq -e . >/dev/null; "${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/scripts/approve-plan"'],
    ["a path that leaves the plugin root", '"${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/../other/hooks/scripts/approve-plan"'],
    ["a braced variable argument", '"${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}/hooks/scripts/approve-plan" ${HOME}'],
  ])("should refuse %s", (_label, command) => {
    expect(parseNativeHookCommand(command)).toBeUndefined();
  });
});

describe("registered MCP servers", () => {
  it.each(plugins.filter((plugin) => existsSync(join(repository, "plugins", plugin, ".mcp.json"))))(
    "should nest no expansion in a default in %s/.mcp.json",
    (plugin) => {
      const servers = readFileSync(join(repository, "plugins", plugin, ".mcp.json"), "utf8");

      expect(servers).not.toMatch(/\$\{[^}]*\$\{/u);
    },
  );
});
