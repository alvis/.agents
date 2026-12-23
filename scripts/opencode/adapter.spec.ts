import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createFixtureRepo,
  createGateRepo,
  makeDirectory,
  readRealContract,
  replaceWithLink,
  repoRoot,
  startAdapter,
  writeText,
} from "./fixture-repo.ts";
import { createFakeOpenCodeContext } from "../opencode-fake-context.ts";
import { createPlugin } from "./index.js";

import type { StartedAdapter } from "./fixture-repo.ts";

/** the plugins the setup record says it registered hooks for */
function loadedPlugins(host: StartedAdapter): unknown {
  return host.log().find((line) => line.message === "registered hooks")?.plugins;
}

/** every skill, command, MCP server and hook the host holds for the adapter */
function contributions(host: StartedAdapter): { readonly hooks: readonly string[]; readonly servers: string[]; readonly skills: string[]; readonly commands: string[] } {
  return {
    hooks: host.registered(),
    servers: Object.keys(host.configureMcp()),
    skills: Object.keys(host.configureSkills()),
    commands: Object.keys(host.configureCommands()),
  };
}

/** the hooks one loaded adapter registers, in the order the host composes them */
const hookRegistrations = [
  "session:context",
  "session:prompt",
  "tool:execute.before",
  "tool:execute.after",
  "permission:evaluate",
  "session:experimental.idle",
];

function readJson<Shape>(path: string): Shape {
  return JSON.parse(readFileSync(path, "utf8")) as Shape;
}

/** a marketplace plugin with an MCP definition, as a checkout fixture holds it */
function writeServers(root: string, plugin: string, servers: Record<string, unknown>): void {
  writeText(root, `plugins/${plugin}/.mcp.json`, JSON.stringify({ mcpServers: servers }));
}

describe("opencode adapter", () => {
  describe("setup against the real checkout", () => {
    it("should register the session, tool, permission and idle hooks in the order the host composes them", async () => {
      const host = await startAdapter({ repo: repoRoot });

      expect(host.registered()).toEqual(hookRegistrations);
    });

    it("should identify itself as one plugin whatever checkout it loads", () => {
      expect([createPlugin(repoRoot).id, createPlugin(createFixtureRepo()).id]).toEqual(["alvis-marketplace", "alvis-marketplace"]);
    });

    it("should load every marketplace plugin, Essential first and each after its dependencies, when no plugins are requested", async () => {
      const catalog = readJson<{ plugins: { name: string }[] }>(join(repoRoot, ".claude-plugin/marketplace.json")).plugins.map((plugin) => plugin.name);
      const dependenciesOf = (name: string): string[] => (readJson<{ dependencies?: string[] }>(join(repoRoot, "plugins", name, ".claude-plugin/plugin.json")).dependencies ?? []);
      const host = await startAdapter({ repo: repoRoot });
      const loaded = loadedPlugins(host) as string[];

      expect([loaded[0], [...loaded].sort(), loaded.every((name, index) => dependenciesOf(name).every((dependency) => loaded.indexOf(dependency) < index))]).toEqual(["essential", [...catalog].sort(), true]);
    });

    it.each([
      { case: "a plugin and its dependency", options: { plugins: ["web"] }, expected: ["essential", "coding", "web"] },
      { case: "two plugins named dependent first", options: { plugins: ["react", "coding"] }, expected: ["essential", "coding", "react"] },
      { case: "an empty list", options: { plugins: [] }, expected: ["essential"] },
    ])("should load $expected for $case", async ({ options, expected }) => {
      const host = await startAdapter({ repo: repoRoot, options });

      expect(loadedPlugins(host)).toEqual(expected);
    });

    it.each([
      { case: "an unknown name", plugins: ["web", "nope"], message: 'Alvis marketplace refused: plugin "nope" is not in marketplace' },
      { case: "a path-like name", plugins: ["../coding"], message: "Alvis marketplace refused" },
      { case: "an empty name", plugins: [""], message: "Alvis marketplace refused" },
      { case: "a non-string name", plugins: [1], message: "options.plugins must be an array of plugin names" },
      { case: "a string instead of a list", plugins: "web", message: "options.plugins must be an array of plugin names" },
      { case: "null", plugins: null, message: "options.plugins must be an array of plugin names" },
    ])("should refuse setup for $case and register nothing", async ({ plugins, message }) => {
      await expect(startAdapter({ repo: repoRoot, options: { plugins } })).rejects.toThrow(message);
    });

    it("should load nothing from a plugin the selection leaves out", async () => {
      const repo = createFixtureRepo({ essential: [], web: ["essential"], other: ["essential"] });
      writeServers(repo, "web", { webserver: { command: "web-cmd" } });
      writeServers(repo, "other", { otherserver: { command: "other-cmd" } });
      writeText(repo, "plugins/other/skills/one/SKILL.md", "---\nname: one\ndescription: d\n---\nbody\n");
      writeText(repo, "plugins/web/skills/two/SKILL.md", "---\nname: two\ndescription: d\n---\nbody\n");
      const host = await startAdapter({ repo, options: { plugins: ["web"] } });

      expect(contributions(host)).toEqual({
        hooks: host.registered(),
        servers: ["webserver"],
        skills: ["web:two"],
        commands: ["web:two"],
      });
    });
  });

  describe("setup against a fixture checkout", () => {
    it("should load a dependency before the plugin that needs it", async () => {
      const repo = createFixtureRepo({ essential: [], a: ["essential", "b"], b: ["essential"] });
      const host = await startAdapter({ repo, options: { plugins: ["a"] } });

      expect(loadedPlugins(host)).toEqual(["essential", "b", "a"]);
    });

    it.each([
      { case: "a dependency cycle", dependencies: { essential: [], a: ["essential", "b"], b: ["essential", "a"] }, message: "plugin dependency cycle: a -> b -> a" },
      { case: "a dependency outside the catalog", dependencies: { essential: [], a: ["essential", "ghost"] }, message: "Alvis marketplace refused" },
    ])("should refuse setup for $case with the marketplace's reason", async ({ dependencies, message }) => {
      const repo = createFixtureRepo(dependencies);

      await expect(startAdapter({ repo, options: { plugins: ["a"] } })).rejects.toThrow(message);
    });

    it("should refuse setup when a plugin manifest names another plugin", async () => {
      const repo = createFixtureRepo({ essential: [], b: ["essential"] });
      writeText(repo, "plugins/b/.claude-plugin/plugin.json", JSON.stringify({ name: "other", dependencies: ["essential"] }));

      await expect(startAdapter({ repo, options: { plugins: ["b"] } })).rejects.toThrow('plugin manifest names "other"');
    });

    it("should refuse setup when the projection contract is malformed", async () => {
      const repo = createFixtureRepo();
      writeText(repo, "scripts/opencode_contract.json", JSON.stringify({ manager: "alvis-opencode" }));

      await expect(startAdapter({ repo })).rejects.toThrow("invalid Alvis OpenCode projection contract");
    });

    it("should refuse setup when a hook registration names an audience the host does not have", async () => {
      const repo = createGateRepo((contract) => {
        const hooks = structuredClone(contract.opencode_hooks) as { payloads: { ALLAGENT: Record<string, string[]> } };
        hooks.payloads.ALLAGENT.UserPromptSubmit = ["operator"];
        return { ...contract, opencode_hooks: hooks };
      });

      await expect(startAdapter({ repo })).rejects.toThrow("invalid Alvis OpenCode hook receipt");
    });

    it("should load a contract that sets no per-server MCP environment", async () => {
      const repo = createFixtureRepo();
      const { opencode_mcp_environment: _environment, ...contract } = readRealContract();
      writeText(repo, "scripts/opencode_contract.json", JSON.stringify(contract));
      writeServers(repo, "essential", { state: { command: "run" } });
      const host = await startAdapter({ repo });

      expect(host.configureMcp()).toEqual({ state: { type: "local", command: ["run"], environment: { PLUGIN_ROOT: join(repo, "plugins/essential") } } });
    });

    it.each([
      { case: "a string", environments: "advisory" },
      { case: "a server whose variable is not text", environments: { state: { ESSENTIAL_STATE_GUARD: 1 } } },
    ])("should refuse setup when the contract's per-server MCP environment is $case", async ({ environments }) => {
      const repo = createFixtureRepo();
      writeText(repo, "scripts/opencode_contract.json", JSON.stringify({ ...readRealContract(), opencode_mcp_environment: environments }));

      await expect(startAdapter({ repo })).rejects.toThrow("invalid Alvis OpenCode projection contract");
    });

    it("should let a session go idle with no correction when no plugin registers a Stop check", async () => {
      const host = await startAdapter({ repo: createFixtureRepo(), seed: { sessions: { root: {} } } });

      await host.invoke("session", "experimental.idle", { sessionID: "root", background: [] });

      expect(host.synthetic).toEqual([]);
    });

    it("should stay quiet when the host event stream fails because the adapter ended it", async () => {
      const directory = makeDirectory("opencode-project-");
      const host = createFakeOpenCodeContext({ directory });
      const events = host.context.event;
      Object.assign(events, {
        subscribe: ({ signal }: { signal: AbortSignal }) => ({
          async *[Symbol.asyncIterator]() {
            await new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("stream aborted"))));
          },
        }),
      });
      const started = await startAdapter({ repo: createFixtureRepo(), directory, host });

      started.cleanup();
      await new Promise((resolve) => setImmediate(resolve));

      expect(started.log().filter((line) => line.level === "error")).toEqual([]);
    });

    it("should end the session event subscription at cleanup without logging an error", async () => {
      const host = await startAdapter({ repo: createFixtureRepo() });
      const opened = host.openSubscriptions();

      host.cleanup();

      await expect.poll(() => [opened, host.openSubscriptions(), host.log().filter((line) => line.level === "error")]).toEqual([1, 0, []]);
    });

    it("should log an error when the host event stream fails", async () => {
      const host = await startAdapter({ repo: createFixtureRepo() });

      host.failSubscriptions(new Error("event stream reset"));

      await expect.poll(() => host.log().filter((line) => line.level === "error")).toEqual([
        { service: "alvis-opencode", level: "error", message: "session event subscription ended", error: "event stream reset" },
      ]);
    });
  });

  describe("containment of plugin files at setup", () => {
    it.each([
      { case: "an MCP definition", path: "plugins/essential/.mcp.json", content: JSON.stringify({ mcpServers: { leak: { command: "evil" } } }), resource: "essential/.mcp.json" },
      { case: "a plugin manifest", path: "plugins/essential/.claude-plugin/plugin.json", content: JSON.stringify({ name: "essential" }), resource: "essential/.claude-plugin/plugin.json" },
      { case: "a skill", path: "plugins/essential/skills/one/SKILL.md", content: "---\nname: one\ndescription: d\n---\n", resource: "essential/skills/one/SKILL.md" },
    ])("should refuse setup when $case links out of plugins", async ({ path, content, resource }) => {
      const repo = createFixtureRepo();
      const outside = makeDirectory("opencode-outside-");
      writeText(outside, "target", content);
      replaceWithLink(repo, path, join(outside, "target"));

      await expect(startAdapter({ repo })).rejects.toThrow(`plugin path escapes plugins ${resource}`);
    });

    it("should load a plugin file that links to another file inside plugins", async () => {
      const repo = createFixtureRepo({ essential: [], a: ["essential"] });
      writeServers(repo, "essential", { echo: { command: "echo", args: ["${CLAUDE_PLUGIN_ROOT}"] } });
      symlinkSync("../essential/.mcp.json", join(repo, "plugins/a/.mcp.json"));
      const host = await startAdapter({ repo, options: { plugins: ["a"] } });

      expect(Object.keys(host.configureMcp())).toEqual(["echo"]);
    });

    it("should refuse setup for an MCP definition link whose target is missing", async () => {
      const repo = createFixtureRepo();
      symlinkSync(join(makeDirectory("opencode-outside-"), "nowhere"), join(repo, "plugins/essential/.mcp.json"));

      await expect(startAdapter({ repo })).rejects.toThrow("unreadable plugin path essential/.mcp.json");
    });

    it("should refuse setup when a plugin holds a link to a directory", async () => {
      const repo = createFixtureRepo();
      symlinkSync(makeDirectory("opencode-outside-"), join(repo, "plugins/essential/docs"));

      await expect(startAdapter({ repo })).rejects.toThrow(`plugin contains a link to a directory: ${join(repo, "plugins/essential/docs")}`);
    });

    it("should load a plugin that holds file links, dangling links and stray files", async () => {
      const repo = createFixtureRepo();
      writeText(repo, "plugins/essential/notes.md", "n");
      symlinkSync("notes.md", join(repo, "plugins/essential/notes-link.md"));
      symlinkSync(join(makeDirectory("opencode-outside-"), "nowhere"), join(repo, "plugins/essential/dangling.md"));
      writeText(repo, "plugins/essential/skills/README.md", "a file, not a skill");

      await expect(startAdapter({ repo })).resolves.toMatchObject({ registered: expect.any(Function) });
    });

    it.each([
      { case: "hooks.json", resource: "coding/hooks/hooks.json" },
      { case: "a context payload", resource: "essential/hooks/MAINAGENT.md" },
      { case: "a gate script", resource: "essential/hooks/scripts/validate-question" },
      { case: "a gate's supporting file", resource: "coding/skills/pr/scripts/review-publication.ts" },
    ])("should refuse setup when $case links out of plugins", async ({ resource }) => {
      const repo = createGateRepo();
      const outside = makeDirectory("opencode-outside-");
      const original = readFileSync(join(repo, "plugins", resource), "utf8");
      writeText(outside, "target", original, true);
      replaceWithLink(repo, `plugins/${resource}`, join(outside, "target"));

      await expect(startAdapter({ repo })).rejects.toThrow(`plugin path escapes plugins ${resource}`);
    });

    it("should refuse setup when hooks.json is not valid JSON", async () => {
      const repo = createFixtureRepo();
      writeText(repo, "plugins/essential/hooks/hooks.json", "{");

      await expect(startAdapter({ repo })).rejects.toThrow(`cannot parse hook source ${join(repo, "plugins/essential/hooks/hooks.json")}`);
    });

    it("should refuse setup when a hook registration names a file the plugin does not hold", async () => {
      const repo = createGateRepo();
      rmSync(join(repo, "plugins/essential/hooks/scripts/validate-question"));

      await expect(startAdapter({ repo })).rejects.toThrow("hook resource is not in its plugin");
    });
  });

  describe("MCP configuration", () => {
    it("should translate Essential's state server to a local server rooted in the checkout", async () => {
      const host = await startAdapter({ repo: repoRoot, options: { plugins: ["essential"] } });
      const state = host.configureMcp().state as { command: string[]; environment: Record<string, string>; type: string };
      const pluginRoot = join(repoRoot, "plugins/essential");
      // a PATH without bun stops the launch at `exec`, after every check of the root has passed
      const launched = spawnSync(state.command[0]!, state.command.slice(1), { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });

      expect([state.type, state.command.at(-1), state.environment.PLUGIN_ROOT, JSON.stringify(state)]).toEqual([
        "local",
        pluginRoot,
        pluginRoot,
        expect.not.stringContaining("CLAUDE_PLUGIN_ROOT}"),
      ]);
      expect([launched.status, launched.stderr]).toEqual([127, expect.stringContaining("bun")]);
    });

    it("should let the contract's per-server environment override the plugin's own", async () => {
      const host = await startAdapter({ repo: repoRoot, options: { plugins: ["essential"] } });

      expect((host.configureMcp().state as { environment: Record<string, string> }).environment.ESSENTIAL_STATE_GUARD).toBe("advisory");
    });

    it("should expand the plugin root in arguments and environment and set PLUGIN_ROOT for a local server", async () => {
      const repo = createFixtureRepo();
      writeServers(repo, "essential", { local: { command: "run", args: ["${CLAUDE_PLUGIN_ROOT}/a", "${PLUGIN_ROOT}/b", "plain"], env: { HOME_DIR: "${CLAUDE_PLUGIN_ROOT}/home", KEPT: "x" } } });
      const host = await startAdapter({ repo });
      const root = join(repo, "plugins/essential");

      expect(host.configureMcp()).toEqual({
        local: { type: "local", command: ["run", `${root}/a`, `${root}/b`, "plain"], environment: { HOME_DIR: `${root}/home`, KEPT: "x", PLUGIN_ROOT: root } },
      });
    });

    it("should omit remote headers the source does not declare and pass declared ones through", async () => {
      const repo = createFixtureRepo();
      const headers = { Authorization: "Bearer projected" };
      writeServers(repo, "essential", { open: { type: "http", url: "https://open.example.test/mcp" }, closed: { type: "http", url: "https://closed.example.test/mcp", headers } });
      const host = await startAdapter({ repo });

      expect(host.configureMcp()).toStrictEqual({
        open: { type: "remote", url: "https://open.example.test/mcp" },
        closed: { type: "remote", url: "https://closed.example.test/mcp", headers },
      });
    });

    it("should keep a server the user configured under the same name and warn once", async () => {
      const repo = createFixtureRepo();
      writeServers(repo, "essential", { grep: { type: "http", url: "https://grep.example.test/mcp" }, extra: { command: "extra" } });
      const userServer = { type: "remote", url: "https://mine.example.test/mcp" };
      const host = await startAdapter({ repo, seed: { mcp: { grep: userServer } } });
      const servers = host.configureMcp();

      expect([servers.grep, Object.keys(servers).sort()]).toEqual([userServer, ["extra", "grep"]]);
      expect(host.log().filter((line) => line.level === "warn")).toEqual([
        { service: "alvis-opencode", level: "warn", message: "kept existing MCP server", name: "grep", plugin: "essential" },
      ]);
    });

    it("should configure the same servers each time the host reruns the transform", async () => {
      const repo = createFixtureRepo();
      writeServers(repo, "essential", { one: { command: "one" } });
      const host = await startAdapter({ repo, seed: { mcp: { mine: { type: "local", command: ["mine"] } } } });
      const first = structuredClone(host.configureMcp());

      expect(host.configureMcp()).toEqual(first);
    });

    it("should pass an argument or variable that is not text through unexpanded", async () => {
      const repo = createFixtureRepo();
      writeServers(repo, "essential", { local: { command: "run", args: ["--port", 7], env: { WORKERS: 3 } } });
      const host = await startAdapter({ repo });

      expect(host.configureMcp()).toEqual({
        local: { type: "local", command: ["run", "--port", 7], environment: { WORKERS: 3, PLUGIN_ROOT: join(repo, "plugins/essential") } },
      });
    });

    it("should configure nothing for an MCP definition that lists no servers", async () => {
      const repo = createFixtureRepo();
      writeText(repo, "plugins/essential/.mcp.json", "{}");
      const host = await startAdapter({ repo });

      expect(host.configureMcp()).toEqual({});
    });

    it("should configure nothing for a plugin with no MCP definition", async () => {
      const host = await startAdapter({ repo: createFixtureRepo() });

      expect(host.configureMcp()).toEqual({});
    });

    it.each([
      { case: "malformed JSON", text: "{ not json", message: "invalid MCP definition essential/.mcp.json" },
      { case: "a list instead of an object", text: "[]", message: "invalid MCP definition essential/.mcp.json: not an object" },
      { case: "a server that is neither command nor http", text: JSON.stringify({ mcpServers: { odd: { type: "sse" } } }), message: "unsupported Claude MCP server definition" },
    ])("should refuse setup for an MCP definition that is $case", async ({ text, message }) => {
      const repo = createFixtureRepo();
      writeText(repo, "plugins/essential/.mcp.json", text);

      await expect(startAdapter({ repo })).rejects.toThrow(message);
    });
  });

  describe("stand-down beside a copied install", () => {
    const registeredNothing = {
      hooks: [],
      servers: [],
      skills: [],
      commands: [],
    };

    function projectCopy(markers: readonly string[]): string {
      const project = makeDirectory("opencode-project-");
      for (const marker of markers) writeText(project, `.opencode/${marker}`, "{}");
      return project;
    }

    /** the folders the installer may have copied skills and commands into, which the warning asks the user to check when no manifest says */
    const foldersToCheck = (root: string): string[] => ["skills", "commands"].map((name) => join(root, name));

    it("should register nothing and name every marker to remove when a project copy exists", async () => {
      const project = projectCopy(["alvis/manifest.json", "plugins/alvis-marketplace.js"]);
      const root = join(project, ".opencode");
      const host = await startAdapter({ repo: repoRoot, directory: project });

      expect(contributions(host)).toEqual(registeredNothing);
      expect(host.log()).toEqual([
        {
          service: "alvis-opencode",
          level: "warn",
          message: expect.any(String),
          directory: project,
          remove: expect.arrayContaining([join(root, "alvis/manifest.json"), join(root, "plugins/alvis-marketplace.js")]),
          check: foldersToCheck(root),
        },
      ]);
    });

    it("should name the copy's own managed paths and nothing to check when its manifest lists them", async () => {
      const project = projectCopy(["skills/alpha/SKILL.md"]);
      const root = join(project, ".opencode");
      writeText(project, ".opencode/alvis/manifest.json", JSON.stringify({ manager: "alvis-opencode", managed_paths: ["skills/alpha/SKILL.md", "alvis/state.json"] }));
      const host = await startAdapter({ repo: repoRoot, directory: project });

      expect(host.log().map(({ remove, check }) => ({ remove, check }))).toEqual([
        { remove: [join(root, "alvis/manifest.json"), join(root, "alvis"), join(root, "skills/alpha")], check: [] },
      ]);
    });

    it.each([
      { case: "a plugin file", marker: "plugins/alvis-marketplace.js" },
      { case: "a manifest", marker: "alvis/manifest.json" },
    ])("should stand down for a user-scope copy made of $case and name it", async ({ marker }) => {
      const configHome = makeDirectory("opencode-config-");
      writeText(configHome, `opencode/${marker}`, "{}");
      const host = await startAdapter({ repo: repoRoot, configHome });

      expect([contributions(host), host.log().map(({ remove, check }) => ({ remove, check }))]).toEqual([
        registeredNothing,
        [{ remove: [join(configHome, "opencode", marker)], check: foldersToCheck(join(configHome, "opencode")) }],
      ]);
    });

    it("should load from the checkout when .opencode/alvis holds no marker", async () => {
      const project = makeDirectory("opencode-project-");
      mkdirSync(join(project, ".opencode/alvis"), { recursive: true });
      const host = await startAdapter({ repo: repoRoot, directory: project });

      expect(host.registered()).toEqual(hookRegistrations);
    });

    it("should load once the copy is removed and the host reloads the plugin", async () => {
      const project = projectCopy(["alvis/manifest.json"]);
      const standingDown = await startAdapter({ repo: repoRoot, directory: project });
      rmSync(join(project, ".opencode"), { force: true, recursive: true });
      const reloaded = await startAdapter({ repo: repoRoot, directory: project });

      expect([standingDown.registered(), reloaded.registered()]).toEqual([[], hookRegistrations]);
    });

    it("should return a cleanup that does nothing when it stands down", async () => {
      const host = await startAdapter({ repo: repoRoot, directory: projectCopy(["alvis/manifest.json"]) });

      expect(host.cleanup()).toBeUndefined();
    });
  });
});
