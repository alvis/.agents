import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { InstallationError } from "../../../scripts/installation/transaction.ts";
import { installManagedFiles } from "../../../scripts/installation.ts";
import { MarketplaceError, readMarketplace } from "../../../scripts/marketplace.ts";
import { discoverAgentTemplates, installAgents, main } from "./install_agents.ts";
import { MarketplaceRepoNotFoundError } from "./marketplace_repo.ts";

const script = resolve(import.meta.dirname, "install_agents.ts");

function temporaryDirectory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "install-opencode-")));
  onTestFinished(() => {
    rmSync(path, { force: true, recursive: true });
  });
  return path;
}

function write(root: string, relativePath: string, content: string): string {
  const path = join(root, relativePath);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  return path;
}

function memory(name: string): string {
  return `\n## Memory\n\nI retain durable facts in \`<state-root>/memories/${name}/MEMORY.mdcx\` following \`essential:templates/memory.md\`. Claims carry evidence and a last-verified date. I archive stale claims before 150 lines or 20KB, with detail in \`topics/<stable-area>/<specific-subject>.md\`.\n`;
}

function writeAgent(plugin: string, name: string, alias: boolean): void {
  const template = join(plugin, "agents", name);
  const meta = { name, description: "Test role. Preferably named Ava, Kit, or June when the main agent spawns this role.", requirements: { model: "capable", effort: "deliberate" } };
  write(template, "frontmatter/meta.json", JSON.stringify(meta));
  write(template, "frontmatter/claude.json", JSON.stringify({ maxTurns: 30, initialPrompt: "Wait for a task.", color: "green" }));
  write(template, "frontmatter/codex.json", "{}");
  write(template, "frontmatter/grok.json", "{}");
  write(template, "base.md", `# ${name}\n${alias ? "\nApply @essential:directions/lead.md.\n" : ""}${memory(name)}`);
}

/** a marketplace checkout: essential, coding on essential, and web on coding, each with one agent */
function marketplace(): string {
  const root = temporaryDirectory();
  const dependencies: Record<string, string[]> = { essential: [], coding: ["essential"], web: ["coding"] };
  write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins: Object.keys(dependencies).map((name) => ({ name, source: `./plugins/${name}` })) }));
  for (const [name, needs] of Object.entries(dependencies)) write(root, `plugins/${name}/.claude-plugin/plugin.json`, JSON.stringify({ name, dependencies: needs }));
  write(root, "plugins/essential/directions/lead.md", "Lead.\n");
  write(root, "plugins/essential/directions/GROK.md", "Bootstrap.\n");
  write(root, "plugins/essential/references/state-systems.md", "State.\n");
  writeAgent(join(root, "plugins/essential"), "first-agent", true);
  writeAgent(join(root, "plugins/coding"), "second-agent", false);
  writeAgent(join(root, "plugins/web"), "third-agent", false);
  return root;
}

/** the user's OpenCode config folder, kept empty, and a state home for the copy installer's receipts */
function isolatedConfig(): { readonly config: string; readonly stateHome: string } {
  const home = temporaryDirectory();
  const configHome = join(home, "xdg");
  mkdirSync(configHome);
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", configHome);
  vi.stubEnv("XDG_STATE_HOME", join(home, "state"));
  return { config: join(configHome, "opencode"), stateHome: join(home, "state") };
}

function listing(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .sort();
}

function install(root: string, destination: string, options: { plugins?: readonly string[]; repo?: string } = {}): { readonly count: number; readonly output: string } {
  const lines: string[] = [];
  const count = installAgents(join(root, "plugins/essential"), destination, { harness: "opencode", ...options, stdout: (text) => lines.push(text) });
  return { count, output: lines.join("") };
}

describe("fn:installAgents for opencode", () => {
  it("should refuse a marketplace that ships no agent templates and write nothing", () => {
    isolatedConfig();
    const root = marketplace();
    for (const plugin of ["essential", "coding", "web"]) rmSync(join(root, "plugins", plugin, "agents"), { force: true, recursive: true });
    const destination = join(temporaryDirectory(), "agents");

    expect(() => install(root, destination)).toThrow("no agent templates discovered");
    expect(existsSync(destination)).toBe(false);
  });

  it("should write only the agents and the receipt, citing the checkout's own essential plugin", () => {
    isolatedConfig();
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");

    expect(install(root, destination).count).toBe(3);
    expect(listing(destination)).toEqual([".essential/installation.json", "first-agent.md", "second-agent.md", "third-agent.md"]);
    expect(readFileSync(join(destination, "first-agent.md"), "utf8")).toContain(`Apply @${root}/plugins/essential/directions/lead.md.`);
    expect(readFileSync(join(destination, "first-agent.md"), "utf8")).not.toContain(destination);
  });

  it("should print the exact plugins entry, with options only when plugins were selected", () => {
    isolatedConfig();
    const root = marketplace();
    const all = install(root, join(temporaryDirectory(), "agents")).output;
    const selected = install(root, join(temporaryDirectory(), "agents"), { plugins: ["coding"] }).output;

    expect(all.split("\n").at(-2)).toBe(JSON.stringify({ package: `${root}/scripts/opencode` }));
    expect(selected.split("\n").at(-2)).toBe(JSON.stringify({ package: `${root}/scripts/opencode`, options: { plugins: ["coding"] } }));
    expect(all).toContain(`keep it in place and not in a folder a harness manages: ${root}`);
  });

  it("should install only the selected plugins and their dependencies", () => {
    isolatedConfig();
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");

    install(root, destination, { plugins: ["coding"] });

    expect(listing(destination)).toEqual([".essential/installation.json", "first-agent.md", "second-agent.md"]);
  });

  it("should refuse an unknown plugin before writing anything", () => {
    isolatedConfig();
    const destination = join(temporaryDirectory(), "agents");

    expect(() => install(marketplace(), destination, { plugins: ["nope"] })).toThrow(MarketplaceError);
    expect(existsSync(destination)).toBe(false);
  });

  it("should install from a named checkout when essential runs from a plugin cache", () => {
    isolatedConfig();
    const root = marketplace();
    const cache = join(temporaryDirectory(), "cache/essential/1.0.0");
    mkdirSync(cache, { recursive: true });
    const destination = join(temporaryDirectory(), "agents");
    const lines: string[] = [];

    installAgents(cache, destination, { harness: "opencode", repo: root, stdout: (text) => lines.push(text) });

    expect([listing(destination).length, lines.join("")]).toEqual([4, expect.stringContaining(`"package":"${root}/scripts/opencode"`)]);
  });

  it("should ask for a checkout, and write nothing, when essential runs from a plugin cache", () => {
    isolatedConfig();
    const cache = join(temporaryDirectory(), "cache/essential/1.0.0");
    mkdirSync(cache, { recursive: true });
    const destination = join(temporaryDirectory(), "agents");

    expect(() => installAgents(cache, destination, { harness: "opencode" })).toThrow(MarketplaceRepoNotFoundError);
    expect(existsSync(destination)).toBe(false);
  });

  it("should keep writing the support copies for a harness that reads them", () => {
    isolatedConfig();
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");

    installAgents(join(root, "plugins/essential"), destination, { harness: "claude", stdout: () => {} });

    expect(listing(destination)).toEqual([
      ".essential/directions/lead.md",
      ".essential/installation.json",
      ".essential/references/state-systems.md",
      "first-agent.md",
      "second-agent.md",
      "third-agent.md",
    ]);
  });

  it("should remove the support copies an earlier install recorded", () => {
    isolatedConfig();
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");
    installManagedFiles(destination, [
      { path: "first-agent.md", content: "old agent\n", kind: "agent" },
      { path: ".essential/references/state-systems.md", content: "old support\n", kind: "support" },
      { path: ".essential/directions/lead.md", content: "old lead\n", kind: "support" },
    ], { harness: "opencode" });

    install(root, destination);

    expect(listing(destination)).toEqual([".essential/installation.json", "first-agent.md", "second-agent.md", "third-agent.md"]);
  });

  it("should keep a support copy the user edited, as for every harness", () => {
    isolatedConfig();
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");
    installManagedFiles(destination, [{ path: ".essential/references/state-systems.md", content: "old support\n", kind: "support" }], { harness: "opencode" });
    writeFileSync(join(destination, ".essential/references/state-systems.md"), "edited by the user\n");

    install(root, destination);

    expect(readFileSync(join(destination, ".essential/references/state-systems.md"), "utf8")).toBe("edited by the user\n");
  });
});

/** runs the command in this process with its output captured; a call to process.exit ends it with that code */
function callMain(argv: readonly string[]): { readonly code: number | undefined; readonly stderr: string; readonly stdout: string } {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((text) => out.push(String(text)) > 0);
  vi.spyOn(process.stderr, "write").mockImplementation((text) => err.push(String(text)) > 0);
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Exit(code as number | undefined);
  });
  let code: number | undefined;
  try {
    code = main([...argv]);
  } catch (error) {
    if (!(error instanceof Exit)) throw error;
    code = error.code;
  }
  return { code, stderr: err.join(""), stdout: out.join("") };
}

describe("fn:installAgents refusing an earlier copy-based installation", () => {
  const hash = (path: string): string => createHash("sha256").update(path, "utf8").digest("hex");

  it.each([
    { case: "its adapter file", build: (config: string) => [write(config, "plugins/alvis-marketplace.js", "")] },
    { case: "its manifest", build: (config: string) => [write(config, "alvis/manifest.json", "{}")] },
    {
      case: "an adapter link whose target is gone",
      build: (config: string) => {
        mkdirSync(join(config, "plugins"), { recursive: true });
        symlinkSync(join(config, "nowhere"), join(config, "plugins/alvis-marketplace.js"));
        return [join(config, "plugins/alvis-marketplace.js")];
      },
    },
    {
      case: "a manifest with the files and the state folder it recorded",
      build: (config: string, stateHome: string) => {
        const state = join(stateHome, "alvis-opencode", hash(config));
        mkdirSync(state, { recursive: true });
        write(config, "alvis/manifest.json", JSON.stringify({ manager: "alvis-opencode", managed_paths: ["skills/old/SKILL.md", "commands/old.md"] }));
        write(config, "skills/old/SKILL.md", "");
        write(config, "commands/old.md", "");
        return [join(config, "alvis"), join(config, "skills/old"), join(config, "commands/old.md"), state];
      },
    },
  ])("should refuse before any write when $case remains, naming what to remove", ({ build }) => {
    const { config, stateHome } = isolatedConfig();
    const named = build(config, stateHome);
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");
    const error = (() => {
      try {
        install(root, destination);
      } catch (caught) {
        return caught as Error;
      }
      throw new Error("expected a refusal");
    })();

    expect([error instanceof InstallationError, named.every((path) => error.message.includes(path))]).toEqual([true, true]);
    expect(existsSync(destination)).toBe(false);
  });

  it("should refuse the default destination too and write nothing there", () => {
    const { config } = isolatedConfig();
    write(config, "plugins/alvis-marketplace.js", "");
    const root = marketplace();
    const result = callMain(["--harness", "opencode", "--plugin-root", join(root, "plugins/essential")]);

    expect([result.code, existsSync(join(config, "agents"))]).toEqual([2, false]);
  });

  it("should not refuse other harnesses because of a copy-based OpenCode installation", () => {
    const { config } = isolatedConfig();
    write(config, "plugins/alvis-marketplace.js", "");
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");

    expect(installAgents(join(root, "plugins/essential"), destination, { harness: "codex", stdout: () => {} })).toBe(3);
  });
});

class Exit extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

describe("fn:main for opencode", () => {
  it.each(["--help", "-h"])("should show the help, with the OpenCode options, for %s", (flag) => {
    const result = callMain([flag]);

    expect([result.code, result.stderr]).toEqual([0, ""]);
    expect(result.stdout).toContain("--repo REPO           opencode only: marketplace checkout");
    expect(result.stdout).toContain("--plugin PLUGIN       opencode only: plugin to install with its dependencies");
  });

  it("should install through every equals form and report success", () => {
    isolatedConfig();
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");
    const result = callMain([`--plugin-root=${join(root, "plugins/essential")}`, "--harness=opencode", `--destination=${destination}`, `--repo=${root}`, "--plugin=coding"]);

    expect([result.code, result.stderr, listing(destination)]).toEqual([0, "", [".essential/installation.json", "first-agent.md", "second-agent.md"]]);
  });

  it("should still grant a native harness its write access, which OpenCode never needs", () => {
    const home = temporaryDirectory();
    vi.stubEnv("HOME", home);
    vi.stubEnv("CODEX_HOME", join(home, ".codex"));
    const root = marketplace();
    const destination = join(home, "agents");
    const result = callMain(["--plugin-root", join(root, "plugins/essential"), "--harness", "codex", "--destination", destination]);

    expect([result.code, result.stdout]).toEqual([0, expect.stringMatching(/granted write access|grant write access by hand/)]);
  });

  it("should install through the spaced forms of the flags", () => {
    isolatedConfig();
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");
    const result = callMain(["--plugin-root", join(root, "plugins/essential"), "--harness", "opencode", "--destination", destination, "--repo", root, "--plugin", "coding"]);

    expect([result.code, listing(destination).length]).toEqual([0, 3]);
  });

  it.each([
    { case: "a --plugin-root with no value", argv: ["--plugin-root"], message: "argument --plugin-root: expected one argument" },
    { case: "a --harness with no value", argv: ["--harness"], message: "argument --harness: expected one argument" },
    { case: "an --include-marketplace with no value", argv: ["--include-marketplace"], message: "argument --include-marketplace: expected one argument" },
    { case: "an unknown harness", argv: ["--harness", "other"], message: "invalid choice: 'other'" },
    { case: "an unknown argument", argv: ["--bogus"], message: "unrecognized arguments: --bogus" },
    { case: "an empty --repo=", argv: ["--repo="], message: "argument --repo: expected one argument" },
    { case: "an empty --plugin=", argv: ["--plugin="], message: "argument --plugin: expected one argument" },
    { case: "an OpenCode option for another harness", argv: ["--harness", "claude", "--plugin", "web"], message: "arguments --repo and --plugin require --harness opencode" },
    { case: "--include-marketplace for OpenCode, in either form", argv: ["--harness", "opencode", "--include-marketplace", "one", "--include-marketplace=two"], message: "argument --include-marketplace does not apply to --harness opencode" },
  ])("should exit 2 with the usage for $case", ({ argv, message }) => {
    const result = callMain(argv);

    expect([result.code, result.stdout, result.stderr]).toEqual([2, "", expect.stringContaining(message)]);
    expect(result.stderr).toContain("usage: install_agents.ts");
  });

  it("should quote the rerun command's arguments that need it when asking for a checkout", () => {
    const cache = join(temporaryDirectory(), "plugin cache's/essential");
    mkdirSync(cache, { recursive: true });
    const result = callMain(["--harness", "opencode", "--plugin-root", cache]);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain(`--plugin-root '${cache.replaceAll("'", "'\\''")}' --repo '<marketplace-checkout>'`);
  });

  it("should exit 2 with the refusal when an earlier copy-based installation remains", () => {
    const { config } = isolatedConfig();
    write(config, "plugins/alvis-marketplace.js", "");
    const root = marketplace();
    const result = callMain(["--harness", "opencode", "--plugin-root", join(root, "plugins/essential"), "--destination", join(temporaryDirectory(), "agents")]);

    expect([result.code, result.stderr]).toEqual([2, expect.stringContaining("an earlier copy-based OpenCode installation blocks the repo-loaded plugin")]);
  });

  it("should exit 2 when the named checkout breaks a marketplace rule", () => {
    isolatedConfig();
    const root = marketplace();
    write(root, ".claude-plugin/marketplace.json", "{ not json");
    const result = callMain(["--harness", "opencode", "--repo", root, "--plugin-root", join(root, "plugins/essential")]);

    expect([result.code, result.stderr]).toEqual([2, expect.stringContaining("cannot parse marketplace manifest")]);
  });

  it("should exit 2 when a template cannot be stitched", () => {
    isolatedConfig();
    const root = marketplace();
    write(root, "plugins/coding/agents/second-agent/frontmatter/claude.json", JSON.stringify({ initialPrompt: "Wait." }));
    const result = callMain(["--harness", "opencode", "--plugin-root", join(root, "plugins/essential"), "--destination", join(temporaryDirectory(), "agents")]);

    expect([result.code, result.stderr]).toEqual([2, expect.stringContaining("agent second-agent requires a positive maxTurns")]);
  });

  it("should not hide a failure that is not the installer's own", () => {
    isolatedConfig();

    expect(() => callMain(["--harness", "opencode", "--plugin-root", join(temporaryDirectory(), "missing")])).toThrow("ENOENT");
  });
});

describe("fn:discoverAgentTemplates for opencode", () => {
  it("should refuse to discover without a marketplace checkout", () => {
    expect(() => discoverAgentTemplates("/anywhere", { harness: "opencode" })).toThrow("opencode discovery needs a marketplace checkout");
  });

  it("should discover the selected plugins' templates in owner order", () => {
    const root = marketplace();
    const found = discoverAgentTemplates(join(root, "plugins/essential"), { harness: "opencode", marketplace: readMarketplace(root), plugins: ["web"] });

    expect(found.map(({ owner, name }) => [owner, name])).toEqual([["coding", "second-agent"], ["essential", "first-agent"], ["web", "third-agent"]]);
  });
});

describe("installer command line for opencode", () => {
  function run(args: readonly string[], extraEnvironment: Record<string, string> = {}): { readonly exitCode: number; readonly stderr: string; readonly stdout: string } {
    const home = temporaryDirectory();
    const result = spawnSync("bun", ["run", script, ...args], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, "xdg"), XDG_STATE_HOME: join(home, "state"), ...extraEnvironment },
    });
    return { exitCode: result.status ?? 1, stderr: result.stderr, stdout: result.stdout };
  }

  it("should install from the checkout holding the running essential plugin, into the default OpenCode agent folder", () => {
    const root = marketplace();
    const home = temporaryDirectory();
    const result = run(["--harness", "opencode", "--plugin-root", join(root, "plugins/essential")], { HOME: home, XDG_CONFIG_HOME: join(home, "xdg") });

    expect([result.exitCode, result.stderr]).toEqual([0, ""]);
    expect(listing(join(home, "xdg/opencode/agents"))).toEqual([".essential/installation.json", "first-agent.md", "second-agent.md", "third-agent.md"]);
    expect(result.stdout).toContain(JSON.stringify({ package: `${root}/scripts/opencode` }));
  });

  it("should take --repo, --plugin and their equals forms together", () => {
    const root = marketplace();
    const destination = join(temporaryDirectory(), "agents");
    const cache = join(temporaryDirectory(), "cache");
    mkdirSync(cache);
    const result = run(["--harness=opencode", "--plugin-root", cache, `--repo=${root}`, "--plugin", "coding", "--plugin=web", "--destination", destination]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(JSON.stringify({ package: `${root}/scripts/opencode`, options: { plugins: ["coding", "web"] } }));
    expect(listing(destination)).toEqual([".essential/installation.json", "first-agent.md", "second-agent.md", "third-agent.md"]);
  });

  it.each([
    { case: "an empty --repo=", args: ["--repo="], message: "argument --repo: expected one argument" },
    { case: "an empty --plugin=", args: ["--plugin="], message: "argument --plugin: expected one argument" },
    { case: "a --repo with no value", args: ["--repo"], message: "argument --repo: expected one argument" },
    { case: "an unknown plugin name", args: ["--plugin", "nope"], message: 'plugin "nope" is not in marketplace fixture' },
    { case: "--include-marketplace", args: ["--include-marketplace", "other"], message: "argument --include-marketplace does not apply to --harness opencode" },
  ])("should exit 2 for $case", ({ args, message }) => {
    const root = marketplace();
    const result = run(["--harness", "opencode", "--plugin-root", join(root, "plugins/essential"), ...args]);

    expect([result.exitCode, result.stdout, result.stderr]).toEqual([2, "", expect.stringContaining(message)]);
  });

  it.each([
    { harness: "claude", args: ["--repo", "x"] },
    { harness: "codex", args: ["--plugin", "web"] },
    { harness: "grok", args: ["--repo=x", "--plugin=web"] },
  ])("should refuse --repo and --plugin for the $harness harness", ({ harness, args }) => {
    const result = run(["--harness", harness, ...args]);

    expect([result.exitCode, result.stderr]).toEqual([2, expect.stringContaining("arguments --repo and --plugin require --harness opencode")]);
  });

  it("should ask for a checkout with the exact rerun command when essential runs from a cache", () => {
    const cache = join(temporaryDirectory(), "cache/essential");
    mkdirSync(cache, { recursive: true });
    const result = run(["--harness", "opencode", "--plugin-root", cache]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(`rerun with the marketplace checkout: bash ${resolve(import.meta.dirname, "install.sh")} --harness opencode --plugin-root ${cache} --repo '<marketplace-checkout>'`);
  });

  it("should exit 2 and name the broken rule when the named checkout breaks one", () => {
    const root = marketplace();
    write(root, ".claude-plugin/marketplace.json", "{ not json");
    const result = run(["--harness", "opencode", "--repo", root]);

    expect([result.exitCode, result.stderr]).toEqual([2, expect.stringContaining("cannot parse marketplace manifest")]);
  });
});
