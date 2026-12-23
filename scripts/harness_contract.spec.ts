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

/** every hook command a plugin registers in hooks.json, labelled by its file */
function registeredHookCommands(): readonly (readonly [string, string])[] {
  return plugins.flatMap((plugin) => {
    const path = join(repository, "plugins", plugin, "hooks/hooks.json");
    if (!existsSync(path)) return [];
    const { hooks } = JSON.parse(readFileSync(path, "utf8")) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    return Object.values(hooks).flatMap((entries) =>
      entries.flatMap((entry) =>
        entry.hooks.map(({ command }) => [`${plugin}/hooks/hooks.json`, command] as const),
      ),
    );
  });
}

/** every hook command a skill registers in its frontmatter, labelled by its file */
function skillHookCommands(): readonly (readonly [string, string])[] {
  return plugins.flatMap((plugin) => {
    const skills = join(repository, "plugins", plugin, "skills");
    if (!existsSync(skills)) return [];
    return readdirSync(skills).flatMap((skill) => {
      const path = join(skills, skill, "SKILL.md");
      if (!existsSync(path)) return [];
      const frontmatter = readFileSync(path, "utf8").split(/^---$/mu)[1] ?? "";
      return [...frontmatter.matchAll(/^\s+command: (.+)$/gmu)].map(
        ([, scalar]) =>
          [`${plugin}/skills/${skill}/SKILL.md`, JSON.parse(scalar!) as string] as const,
      );
    });
  });
}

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

describe("registered hook commands", () => {
  it.each([...registeredHookCommands(), ...skillHookCommands()])(
    "should register only a script call in %s: %s",
    (_file, command) => {
      expect(parseNativeHookCommand(command)).toBeDefined();
    },
  );

  it.each(plugins.filter((plugin) => existsSync(join(repository, "plugins", plugin, ".mcp.json"))))(
    "should nest no expansion in a default in %s/.mcp.json",
    (plugin) => {
      const servers = readFileSync(join(repository, "plugins", plugin, ".mcp.json"), "utf8");

      expect(servers).not.toMatch(/\$\{[^}]*\$\{/u);
    },
  );
});
