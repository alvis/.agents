import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ensureAscii,
  openCodeAgentPermissions,
  OpenCodePolicyError,
} from "./opencode_policy.ts";
import { stitchOpenCodeAgentDefinition } from "./stitch_agent.ts";

import type { PermissionRule } from "./opencode_policy.ts";

const repositoryRoot = resolve(import.meta.dirname, "../../../../..");
const checkout = "/work/marketplace";

const fencedAgents = [
  { name: "code-quality-critic", plugin: "coding" },
  { name: "aesthetic-evaluator", plugin: "web" },
] as const;

type Hooks = Record<string, unknown>;

function templateDirectory(plugin: string, name: string): string {
  return resolve(repositoryRoot, "plugins", plugin, "agents", name);
}

/** the Claude hooks a fenced reviewer's template carries, which the fence is derived from */
function hooksOf(plugin: string, name: string): Hooks {
  const claude = JSON.parse(readFileSync(resolve(templateDirectory(plugin, name), "frontmatter/claude.json"), "utf8")) as { hooks: Hooks };
  return claude.hooks;
}

function pattern(glob: string): RegExp {
  return new RegExp(`^${glob.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
}

/** OpenCode's rule: the last rule whose action and resource globs both match decides, and an unmatched request is allowed */
function decide(rules: readonly PermissionRule[], action: string, resource: string): string {
  const match = rules.findLast((rule) => pattern(rule.action).test(action) && pattern(rule.resource).test(resource));
  return match?.effect ?? "allow";
}

describe.each(fencedAgents)("fn:openCodeAgentPermissions for $name", ({ name, plugin }) => {
  it("should open with the deny-all base and allow external_directory only on the checkout's plugins and the agent's memory", () => {
    const rules = openCodeAgentPermissions(name, hooksOf(plugin, name), checkout)!;

    expect(rules[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
    expect(rules.filter((rule) => rule.action === "external_directory" && rule.effect === "allow").map((rule) => rule.resource).sort()).toEqual([
      `${checkout}/plugins/*`,
      "~/.agents/states/*/memories/" + name + "/*",
    ].sort());
    expect(rules.filter((rule) => rule.resource === `${checkout}/plugins/*`)).toEqual([{ action: "external_directory", resource: `${checkout}/plugins/*`, effect: "allow" }]);
  });

  it("should write the stitched agent with that one plugins allow, in an ASCII-only file", () => {
    const file = stitchOpenCodeAgentDefinition(templateDirectory(plugin, name), { marketplaceRoot: repositoryRoot });

    expect(file.match(new RegExp(`resource: "${repositoryRoot}/plugins/\\*"`, "g"))).toHaveLength(1);
    expect(file.split("\n---\n")[0]).toMatch(/^[\x20-\x7e\n]*$/);
  });
});

describe("fn:openCodeAgentPermissions", () => {
  const { name, plugin } = fencedAgents[0];
  const rules = openCodeAgentPermissions(name, hooksOf(plugin, name), checkout)!;
  const memory = `~/.agents/states/project/memories/${name}`;

  it.each([
    { action: "read", resource: "/project/src/a.ts", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "context7_query", resource: "*", effect: "allow" },
    { action: "state_state_read", resource: "*", effect: "allow" },
    { action: "read", resource: "/project/.env", effect: "ask" },
    { action: "read", resource: "/project/.env.local", effect: "ask" },
    { action: "read", resource: "/project/.env.example", effect: "allow" },
    { action: "write", resource: "/project/src/a.ts", effect: "deny" },
    { action: "shell", resource: "ls", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
    { action: "state_state_write", resource: "*", effect: "deny" },
  ])("should decide $action on $resource as $effect", ({ action, resource, effect }) => {
    expect(decide(rules, action, resource)).toBe(effect);
  });

  it.each([
    { resource: "/project/src/a.ts", effect: "deny" },
    { resource: `${checkout}/plugins/coding/skills/x.md`, effect: "deny" },
    { resource: `${memory}/MEMORY.mdcx`, effect: "allow" },
    { resource: `${memory}/topics/area/subject.md`, effect: "allow" },
    { resource: `${memory}/../../works/w/x.md`, effect: "deny" },
    { resource: `${memory}/./x.md`, effect: "deny" },
    { resource: `${memory}//x.md`, effect: "deny" },
    { resource: `${memory}/..`, effect: "deny" },
    { resource: "~/.agents/states/project/memories/someone-else/MEMORY.mdcx", effect: "deny" },
    { resource: `~/.agents/states/project/works/w/memories/${name}/x.md`, effect: "deny" },
    { resource: `~/.agents/states/project/archive/a/memories/${name}/x.md`, effect: "deny" },
    { resource: `~/.agents/states/project/journals/j/memories/${name}/x.md`, effect: "deny" },
    { resource: `~/.agents/states/project/backlogs/b/memories/${name}/x.md`, effect: "deny" },
    { resource: `~/.agents/states/project/notion/n/memories/${name}/x.md`, effect: "deny" },
    { resource: `~/.agents/states/project/memories/shared/memories/${name}/x.md`, effect: "deny" },
  ])("should keep edit on $resource as $effect and no wider than the agent's own memory folder", ({ resource, effect }) => {
    expect(decide(rules, "edit", resource)).toBe(effect);
  });

  it.each([
    { resource: `${checkout}/plugins/coding/skills/pr/SKILL.md`, effect: "allow" },
    { resource: `${checkout}/scripts/opencode/index.js`, effect: "deny" },
    { resource: "/etc/passwd", effect: "deny" },
    { resource: `${checkout}/plugins/../../etc/passwd`, effect: "deny" },
    { resource: `${checkout}-other/plugins/x.md`, effect: "deny" },
    { resource: `${memory}/MEMORY.mdcx`, effect: "allow" },
    { resource: `${memory}/../../works/w/x.md`, effect: "deny" },
  ])("should decide external_directory on $resource as $effect", ({ resource, effect }) => {
    expect(decide(rules, "external_directory", resource)).toBe(effect);
  });

  it("should give the same fence when the hooks are spelled with their keys in another order", () => {
    const reversed = JSON.parse(JSON.stringify(hooksOf(plugin, name), (_, value: unknown) => (value !== null && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value))) as Hooks;

    expect(openCodeAgentPermissions(name, reversed, checkout)).toEqual(rules);
  });

  it("should refuse hooks that differ from the reviewed fence", () => {
    const changed = structuredClone(hooksOf(plugin, name)) as { PreToolUse: { hooks: { command: string }[] }[] };
    changed.PreToolUse[0]!.hooks[0]!.command += "\n# loosened";

    expect(() => openCodeAgentPermissions(name, changed, checkout)).toThrow(new OpenCodePolicyError(`changed security-sensitive hooks for agent ${name}`));
  });

  it("should refuse a hook set that cannot be rendered the way the reviewed one was", () => {
    expect(() => openCodeAgentPermissions(name, { PreToolUse: undefined }, checkout)).toThrow(`changed security-sensitive hooks for agent ${name}`);
  });

  it.each(["*", "?", "[", "]", "{", "}", "\n", "\r"])("should refuse a checkout path holding %j, which would widen the allow", (character) => {
    expect(() => openCodeAgentPermissions(name, hooksOf(plugin, name), `/work/mar${character}ket`)).toThrow(OpenCodePolicyError);
  });

  it("should keep a checkout path with spaces and non-ASCII characters intact in the allow", () => {
    const rule = openCodeAgentPermissions(name, hooksOf(plugin, name), "/work/my market é")!.find((candidate) => candidate.effect === "allow" && candidate.action === "external_directory");

    expect(rule?.resource).toBe("/work/my market é/plugins/*");
  });

  it.each([undefined, null])("should project no fence for an agent whose hooks are %s", (hooks) => {
    expect(openCodeAgentPermissions("test-runner", hooks, checkout)).toBeUndefined();
  });

  it.each([
    { case: "an agent with no reviewed fence", name: "test-runner", hooks: { PreToolUse: [] } },
    { case: "hooks that are a list", name: "code-quality-critic", hooks: [] },
    { case: "hooks that are text", name: "code-quality-critic", hooks: "deny" },
  ])("should refuse $case", ({ name: agent, hooks }) => {
    expect(() => openCodeAgentPermissions(agent, hooks, checkout)).toThrow(new OpenCodePolicyError(`unsupported security-sensitive hooks for agent ${agent}`));
  });
});

describe("fn:ensureAscii", () => {
  it("should leave ASCII alone and escape other characters as lowercase code units", () => {
    expect(ensureAscii('plain "text"')).toBe('plain "text"');
    expect(ensureAscii("é ✓ 😀")).toBe("\\u00e9 \\u2713 \\ud83d\\ude00");
  });
});
