import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { projectPluginRoot } from "./plugin-root-projection.ts";

const repository = resolve(import.meta.dirname, "..");
const resolver = join(repository, "scripts/plugin-root");
const harnessVariables = [
  "PLUGIN_ROOT",
  "GROK_PLUGIN_ROOT",
  "CLAUDE_PLUGIN_ROOT",
] as const;

function cleanEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const variable of harnessVariables) delete environment[variable];
  delete environment.CLAUDE_CONFIG_DIR;
  // never read the machine's own Grok Build install record
  environment.GROK_HOME = join(tmpdir(), "plugin-root-absent-grok-home");
  return environment;
}

function createPlugin(root: string, name: string, harness: string): string {
  mkdirSync(join(root, `.${harness}-plugin`), { recursive: true });
  writeFileSync(
    join(root, `.${harness}-plugin/plugin.json`),
    `${JSON.stringify({ name })}\n`,
  );
  return root;
}

function declareDependencies(root: string, dependencies: unknown[]): string {
  mkdirSync(join(root, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(root, ".claude-plugin/plugin.json"),
    `${JSON.stringify({ name: "core", dependencies })}\n`,
  );
  return root;
}

function runResolver(
  name: string,
  environment: NodeJS.ProcessEnv,
): ReturnType<typeof spawnSync> {
  return spawnSync("/bin/bash", [resolver, name], {
    encoding: "utf8",
    env: { ...cleanEnvironment(), ...environment },
  });
}

describe("installed plugin root resolution", () => {
  it("should resolve a Claude plugin through the installed registry", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-claude-"));
    try {
      const coding = createPlugin(
        join(root, "elsewhere/coding"),
        "coding",
        "claude",
      );
      const essential = createPlugin(
        join(root, "another/essential"),
        "essential",
        "claude",
      );
      const configuration = join(root, "configuration");
      mkdirSync(join(configuration, "plugins"), { recursive: true });
      writeFileSync(
        join(configuration, "plugins/installed_plugins.json"),
        `${JSON.stringify({ plugins: { "coding@alvis": [{ installPath: coding }], "essential@alvis": [{ installPath: essential }] } })}\n`,
      );

      expect(
        runResolver("essential", {
          CLAUDE_CONFIG_DIR: configuration,
          CLAUDE_PLUGIN_ROOT: coding,
        }),
      ).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should resolve Codex cache roots without assuming a sibling plugin path", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-codex-"));
    try {
      const coding = createPlugin(
        join(root, "cache/alvis/coding/2.0.0"),
        "coding",
        "codex",
      );
      const essential = createPlugin(
        join(root, "cache/alvis/essential/1.0.0"),
        "essential",
        "codex",
      );

      expect(runResolver("essential", { PLUGIN_ROOT: coding })).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should resolve Grok source installations from the marketplace plugin set", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-"));
    try {
      const coding = createPlugin(
        join(root, "plugins/coding"),
        "coding",
        "claude",
      );
      const essential = createPlugin(
        join(root, "plugins/essential"),
        "essential",
        "claude",
      );

      expect(
        runResolver("essential", { GROK_PLUGIN_ROOT: coding }),
      ).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should prefer native Codex and Grok roots over Claude compatibility aliases", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-precedence-"));
    try {
      const codex = createPlugin(
        join(root, "cache/alvis/coding/1.0.0"),
        "coding",
        "codex",
      );
      const codexEssential = createPlugin(
        join(root, "cache/alvis/essential/1.0.0"),
        "essential",
        "codex",
      );
      const grok = createPlugin(join(root, "plugins/coding"), "coding", "claude");
      const grokEssential = createPlugin(
        join(root, "plugins/essential"),
        "essential",
        "claude",
      );

      expect(
        runResolver("essential", {
          PLUGIN_ROOT: codex,
          GROK_PLUGIN_ROOT: grok,
          CLAUDE_PLUGIN_ROOT: join(root, "wrong"),
        }).stdout,
      ).toBe(`${realpathSync(codexEssential)}\n`);
      expect(
        runResolver("essential", {
          GROK_PLUGIN_ROOT: grok,
          CLAUDE_PLUGIN_ROOT: join(root, "wrong"),
        }).stdout,
      ).toBe(`${realpathSync(grokEssential)}\n`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should resolve a Claude dependency from the marketplace its declaration names", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-claude-declared-"));
    try {
      const core = declareDependencies(
        createPlugin(join(root, "downstream/core"), "core", "claude"),
        [{ name: "essential", marketplace: "alvis" }],
      );
      const essential = createPlugin(
        join(root, "alvis/essential"),
        "essential",
        "claude",
      );
      const configuration = join(root, "configuration");
      mkdirSync(join(configuration, "plugins"), { recursive: true });
      writeFileSync(
        join(configuration, "plugins/installed_plugins.json"),
        `${JSON.stringify({ plugins: { "core@downstream": [{ installPath: core }], "essential@alvis": [{ installPath: essential }] } })}\n`,
      );

      expect(
        runResolver("essential", {
          CLAUDE_CONFIG_DIR: configuration,
          CLAUDE_PLUGIN_ROOT: core,
        }),
      ).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["a string", "essential"],
    [
      "an object without a marketplace",
      { name: "essential", version: "^1.0.0" },
    ],
  ])(
    "should keep a Claude dependency declared as %s inside the invoking marketplace",
    (_case, dependency) => {
      const root = mkdtempSync(
        join(tmpdir(), "plugin-root-claude-undeclared-"),
      );
      try {
        const core = declareDependencies(
          createPlugin(join(root, "downstream/core"), "core", "claude"),
          [dependency],
        );
        const local = createPlugin(
          join(root, "downstream/essential"),
          "essential",
          "claude",
        );
        const foreign = createPlugin(
          join(root, "alvis/essential"),
          "essential",
          "claude",
        );
        const configuration = join(root, "configuration");
        mkdirSync(join(configuration, "plugins"), { recursive: true });
        writeFileSync(
          join(configuration, "plugins/installed_plugins.json"),
          `${JSON.stringify({ plugins: { "core@downstream": [{ installPath: core }], "essential@downstream": [{ installPath: local }], "essential@alvis": [{ installPath: foreign }] } })}\n`,
        );

        expect(
          runResolver("essential", {
            CLAUDE_CONFIG_DIR: configuration,
            CLAUDE_PLUGIN_ROOT: core,
          }),
        ).toMatchObject({
          status: 0,
          stdout: `${realpathSync(local)}\n`,
          stderr: "",
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("should resolve a declared Claude dependency for a plugin absent from the registry", () => {
    const root = mkdtempSync(
      join(tmpdir(), "plugin-root-claude-unregistered-"),
    );
    try {
      const core = declareDependencies(
        createPlugin(join(root, "checkout/core"), "core", "claude"),
        [{ name: "essential", marketplace: "alvis" }],
      );
      const essential = createPlugin(
        join(root, "alvis/essential"),
        "essential",
        "claude",
      );
      const configuration = join(root, "configuration");
      mkdirSync(join(configuration, "plugins"), { recursive: true });
      writeFileSync(
        join(configuration, "plugins/installed_plugins.json"),
        `${JSON.stringify({ plugins: { "essential@alvis": [{ installPath: essential }] } })}\n`,
      );

      expect(
        runResolver("essential", {
          CLAUDE_CONFIG_DIR: configuration,
          CLAUDE_PLUGIN_ROOT: core,
        }),
      ).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should resolve a Codex dependency from the cache of the declared marketplace", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-codex-declared-"));
    try {
      const core = declareDependencies(
        createPlugin(
          join(root, "cache/downstream/core/1.0.0"),
          "core",
          "codex",
        ),
        [{ name: "essential", marketplace: "alvis" }],
      );
      createPlugin(
        join(root, "cache/downstream/essential/1.0.0"),
        "essential",
        "codex",
      );
      const essential = createPlugin(
        join(root, "cache/alvis/essential/3.2.0"),
        "essential",
        "codex",
      );

      expect(runResolver("essential", { PLUGIN_ROOT: core })).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should prefer the same Codex version when the declaration names the invoking marketplace", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-codex-own-"));
    try {
      const core = declareDependencies(
        createPlugin(join(root, "cache/alvis/core/2.0.0"), "core", "codex"),
        [{ name: "essential", marketplace: "alvis" }],
      );
      createPlugin(
        join(root, "cache/alvis/essential/1.0.0"),
        "essential",
        "codex",
      );
      const essential = createPlugin(
        join(root, "cache/alvis/essential/2.0.0"),
        "essential",
        "codex",
      );

      expect(runResolver("essential", { PLUGIN_ROOT: core })).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should resolve a source neighbor when the declaration names its enclosing marketplace", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-own-"));
    try {
      mkdirSync(join(root, ".claude-plugin"));
      writeFileSync(
        join(root, ".claude-plugin/marketplace.json"),
        `${JSON.stringify({ name: "alvis" })}\n`,
      );
      const core = declareDependencies(
        createPlugin(join(root, "plugins/core"), "core", "claude"),
        [{ name: "essential", marketplace: "alvis" }],
      );
      const essential = createPlugin(
        join(root, "plugins/essential"),
        "essential",
        "claude",
      );

      expect(
        runResolver("essential", { GROK_PLUGIN_ROOT: core }),
      ).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should not resolve a same-named sibling when the dependency names another marketplace", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-declared-"));
    try {
      const core = declareDependencies(
        createPlugin(join(root, "plugins/core"), "core", "claude"),
        [{ name: "essential", marketplace: "alvis" }],
      );
      createPlugin(join(root, "plugins/essential"), "essential", "claude");

      expect(
        runResolver("essential", { GROK_PLUGIN_ROOT: core }),
      ).toMatchObject({ status: 1, stdout: "", stderr: "" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    [
      "conflicting marketplaces",
      JSON.stringify({
        dependencies: [
          { name: "essential", marketplace: "alvis" },
          { name: "essential", marketplace: "other" },
        ],
      }),
    ],
    [
      "an invalid marketplace",
      JSON.stringify({
        dependencies: [{ name: "essential", marketplace: "../cache/alvis" }],
      }),
    ],
    ["an unparsable manifest", "{"],
  ])("should fail silently for %s in the declaration", (_case, manifest) => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-ambiguous-"));
    try {
      const core = createPlugin(
        join(root, "cache/downstream/core/1.0.0"),
        "core",
        "codex",
      );
      mkdirSync(join(core, ".claude-plugin"));
      writeFileSync(join(core, ".claude-plugin/plugin.json"), manifest);
      // a resolvable same-marketplace fallback proves the declaration itself fails
      createPlugin(
        join(root, "cache/downstream/essential/1.0.0"),
        "essential",
        "codex",
      );
      createPlugin(
        join(root, "cache/alvis/essential/1.0.0"),
        "essential",
        "codex",
      );

      expect(runResolver("essential", { PLUGIN_ROOT: core })).toMatchObject({
        status: 1,
        stdout: "",
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should fail silently when the declared Codex marketplace caches several versions", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-codex-versions-"));
    try {
      const core = declareDependencies(
        createPlugin(
          join(root, "cache/downstream/core/1.0.0"),
          "core",
          "codex",
        ),
        [{ name: "essential", marketplace: "alvis" }],
      );
      createPlugin(
        join(root, "cache/alvis/essential/1.0.0"),
        "essential",
        "codex",
      );
      createPlugin(
        join(root, "cache/alvis/essential/1.0.0-next"),
        "essential",
        "codex",
      );

      expect(runResolver("essential", { PLUGIN_ROOT: core })).toMatchObject({
        status: 1,
        stdout: "",
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["missing root", "essential", {}],
    ["invalid name", "../essential", { PLUGIN_ROOT: "/missing" }],
    ["missing plugin", "essential", { PLUGIN_ROOT: "/missing" }],
  ])("should fail silently for %s", (_case, name, environment) => {
    expect(runResolver(name, environment)).toMatchObject({
      status: 1,
      stdout: "",
      stderr: "",
    });
  });
});

describe("Claude local marketplace resolution", () => {
  /** what differs from a plugin installed from a marketplace folder that still offers it */
  interface ClaudeInstall {
    readonly source?: Readonly<Record<string, string>>;
    readonly catalog?: Readonly<Record<string, unknown>>;
    readonly isInstalled?: boolean;
  }

  /** the folder's plugin, the copy recorded at install, and the environment the resolver runs in */
  interface ClaudeLayout {
    readonly live: string;
    readonly recorded: string;
    readonly environment: Readonly<Record<string, string>>;
  }

  /**
   * lays out a marketplace folder, the copy Claude Code recorded at install, and a plugin of another marketplace that needs it
   * @param root empty directory that holds the layout
   * @param install what differs from the ordinary installation
   * @returns the folder's plugin, the recorded copy, and the environment the resolver runs in
   */
  function installClaude(root: string, install: ClaudeInstall = {}): ClaudeLayout {
    const marketplace = join(root, "alvis");
    const configuration = join(root, "configuration");
    const live = createPlugin(join(marketplace, "plugins/essential"), "essential", "claude");
    const recorded = createPlugin(join(configuration, "plugins/cache/alvis/essential/1.0.0"), "essential", "claude");
    const core = declareDependencies(join(root, "downstream/plugins/core"), [{ name: "essential", marketplace: "alvis" }]);

    createPlugin(join(marketplace, "plugins/coding"), "coding", "claude");
    mkdirSync(join(marketplace, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(marketplace, ".claude-plugin/marketplace.json"),
      JSON.stringify({ name: "alvis", plugins: [{ name: "essential", source: "./plugins/essential" }], ...install.catalog }),
    );
    writeFileSync(
      join(configuration, "plugins/installed_plugins.json"),
      JSON.stringify({ plugins: install.isInstalled === false ? {} : { "essential@alvis": [{ installPath: recorded }] } }),
    );
    writeFileSync(
      join(configuration, "plugins/known_marketplaces.json"),
      JSON.stringify({ alvis: { source: install.source ?? { source: "directory", path: marketplace }, installLocation: marketplace } }),
    );

    return { live, recorded, environment: { CLAUDE_CONFIG_DIR: configuration, CLAUDE_PLUGIN_ROOT: core } };
  }

  it.each<[string, ClaudeInstall]>([
    ["the marketplace was added by its folder", {}],
    ["the marketplace was added by its catalog file", { source: { source: "file", path: "/alvis/.claude-plugin/marketplace.json" } }],
    ["the catalog names the plugin below its plugin root", { catalog: { metadata: { pluginRoot: "./plugins" }, plugins: [{ name: "essential", source: "essential" }] } }],
    ["the catalog has a plugin root but names the plugin's whole path", { catalog: { metadata: { pluginRoot: "./plugins" } } }],
  ])("should resolve a plugin from its marketplace's folder, not the copy recorded at install, when %s", (_case, install) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-root-claude-local-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { live, environment } = installClaude(root, install);

    expect(runResolver("essential", environment)).toMatchObject({ status: 0, stdout: `${live}\n`, stderr: "" });
  });

  it("should resolve a plugin that is the marketplace's folder itself, whatever the catalog's plugin root", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-root-claude-whole-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { live, environment } = installClaude(root, { catalog: { metadata: { pluginRoot: "./plugins" }, plugins: [{ name: "essential", source: "." }] } });
    const folder = createPlugin(resolve(live, "../.."), "essential", "claude");

    expect(runResolver("essential", environment)).toMatchObject({ status: 0, stdout: `${folder}\n`, stderr: "" });
  });

  it("should run a resource of the marketplace's folder with its arguments", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-root-claude-exec-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { live, environment } = installClaude(root);

    mkdirSync(join(live, "scripts"));
    writeFileSync(join(live, "scripts/echo.ts"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");

    const result = spawnSync("/bin/bash", [resolver, "essential", "--exec", "scripts/echo.ts", "two words", "SessionStart"], {
      encoding: "utf8",
      env: { ...cleanEnvironment(), ...environment },
    });

    expect(result).toMatchObject({ status: 0, stdout: JSON.stringify(["two words", "SessionStart"]) });
  });

  it.each<[string, ClaudeInstall]>([
    ["the marketplace was added from GitHub", { source: { source: "github", repo: "alvis/.agents" } }],
    ["the folder no longer lists the plugin", { catalog: { plugins: [] } }],
    ["the listed folder holds another plugin", { catalog: { plugins: [{ name: "essential", source: "./plugins/coding" }] } }],
  ])("should resolve the recorded copy when %s", (_case, install) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-root-claude-recorded-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { recorded, environment } = installClaude(root, install);

    expect(runResolver("essential", environment)).toMatchObject({ status: 0, stdout: `${recorded}\n`, stderr: "" });
  });

  it("should not resolve a plugin the folder offers but Claude Code has not installed", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plugin-root-claude-uninstalled-")));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const { environment } = installClaude(root, { isInstalled: false });

    expect(runResolver("essential", environment)).toMatchObject({ status: 1, stdout: "", stderr: "" });
  });
});

describe("Grok Build install record resolution", () => {
  interface GrokCopy {
    readonly name: string;
    readonly source: string;
    readonly dependencies?: unknown[];
  }

  /** installs each copy under installed-plugins and records it as Grok Build 2.0 does */
  function installGrok(home: string, copies: readonly GrokCopy[]): string[] {
    const repos: Record<string, unknown> = {};
    mkdirSync(join(home, "installed-plugins"), { recursive: true });
    const paths = copies.map((copy, index) => {
      const key = `${copy.name}-${String(index).padStart(8, "0")}`;
      const path = join(home, "installed-plugins", key);
      mkdirSync(join(path, ".claude-plugin"), { recursive: true });
      writeFileSync(
        join(path, ".claude-plugin/plugin.json"),
        `${JSON.stringify({ name: copy.name, dependencies: copy.dependencies ?? [] })}\n`,
      );
      repos[key] = {
        kind: copy.source.startsWith("/")
          ? { type: "Local", source_path: join(copy.source, "plugins", copy.name) }
          : { type: "Git", url: copy.source, subdir: `plugins/${copy.name}` },
        path,
        plugins: { [copy.name]: { version: "1.0.0" } },
        marketplace: {
          source_url_or_path: copy.source,
          source_display_name: copy.source,
          plugin_subdir: `plugins/${copy.name}`,
        },
      };
      return path;
    });
    writeFileSync(
      join(home, "installed-plugins/registry.json"),
      `${JSON.stringify({ version: 1, repos })}\n`,
    );
    return paths;
  }

  function createMarketplace(root: string, name: string): string {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(root, ".claude-plugin/marketplace.json"),
      `${JSON.stringify({ name, plugins: [] })}\n`,
    );
    return root;
  }

  function runGrok(
    home: string,
    invoking: string,
    {
      args = ["essential"],
      cwd,
    }: { readonly args?: readonly string[]; readonly cwd?: string } = {},
  ): ReturnType<typeof spawnSync> {
    return spawnSync("/bin/bash", [resolver, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...cleanEnvironment(),
        GROK_HOME: home,
        GROK_PLUGIN_ROOT: invoking,
        CLAUDE_PLUGIN_ROOT: invoking,
      },
    });
  }

  it("should resolve the copy installed from the invoking plugin's marketplace source", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-registry-"));
    try {
      const alvis = createMarketplace(join(root, "alvis"), "alvis");
      const other = createMarketplace(join(root, "other"), "other");
      const [coding, , essential] = installGrok(join(root, "grok"), [
        { name: "coding", source: alvis },
        { name: "essential", source: other },
        { name: "essential", source: alvis },
      ]);

      expect(runGrok(join(root, "grok"), coding!)).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential!)}\n`,
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should not resolve a same-named plugin installed from another marketplace source", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-foreign-"));
    try {
      const alvis = createMarketplace(join(root, "alvis"), "alvis");
      const company = createMarketplace(join(root, "company"), "alvis");
      const [core] = installGrok(join(root, "grok"), [
        { name: "core", source: company },
        { name: "essential", source: alvis },
      ]);

      expect(runGrok(join(root, "grok"), core!)).toMatchObject({
        status: 1,
        stdout: "",
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["names the invoking marketplace", "alvis", 0],
    ["names another marketplace", "company", 1],
  ])("should honor a declared marketplace only when it %s", (_case, marketplace, status) => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-declared-"));
    try {
      const alvis = createMarketplace(join(root, "alvis"), "alvis");
      const [core, essential] = installGrok(join(root, "grok"), [
        { name: "core", source: alvis, dependencies: [{ name: "essential", marketplace }] },
        { name: "essential", source: alvis },
      ]);

      expect(runGrok(join(root, "grok"), core!)).toMatchObject({
        status,
        stdout: status === 0 ? `${realpathSync(essential!)}\n` : "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  /** clones a remote marketplace into marketplace-cache as Grok Build 2.0 does */
  function cacheMarketplace(home: string, key: string, origin: string, name: string): void {
    const clone = join(home, "marketplace-cache", key);
    mkdirSync(join(clone, ".git"), { recursive: true });
    writeFileSync(
      join(clone, ".git/config"),
      `[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/main:refs/remotes/origin/main\n`,
    );
    createMarketplace(clone, name);
  }

  const remote = "https://github.com/example/plugins.git";

  it.each([
    ["names its cached catalog", "alvis", 0],
    ["names another marketplace", "company", 1],
  ])(
    "should honor a remote source's declared marketplace only when it %s",
    (_case, marketplace, status) => {
      const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-remote-"));
      try {
        const home = join(root, "grok");
        cacheMarketplace(home, "0123456789abcdef", "https://github.com/example/other.git", marketplace);
        cacheMarketplace(home, "fedcba9876543210", remote, "alvis");
        const [core, essential] = installGrok(home, [
          { name: "core", source: remote, dependencies: [{ name: "essential", marketplace }] },
          { name: "essential", source: remote },
        ]);

        expect(runGrok(home, core!)).toMatchObject({
          status,
          stdout: status === 0 ? `${realpathSync(essential!)}\n` : "",
          stderr: "",
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["has no cached catalog", []],
    ["has cached catalogs naming different marketplaces", ["alvis", "company"]],
  ])(
    "should fail a declared marketplace when the remote source %s",
    (_case, names) => {
      const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-uncached-"));
      try {
        const home = join(root, "grok");
        names.forEach((name, index) =>
          cacheMarketplace(home, `cache-${index}`, remote, name),
        );
        const [core] = installGrok(home, [
          { name: "core", source: remote, dependencies: [{ name: "essential", marketplace: "alvis" }] },
          { name: "essential", source: remote },
        ]);

        expect(runGrok(home, core!)).toMatchObject({ status: 1, stdout: "", stderr: "" });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("should resolve an undeclared dependency from a remote source without its catalog", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-remote-plain-"));
    try {
      const home = join(root, "grok");
      const [coding, essential] = installGrok(home, [
        { name: "coding", source: remote, dependencies: ["essential"] },
        { name: "essential", source: remote },
      ]);

      expect(runGrok(home, coding!)).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential!)}\n`,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should fail when a recorded copy names a different plugin in its manifest", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-manifest-"));
    try {
      const alvis = createMarketplace(join(root, "alvis"), "alvis");
      const [coding, essential] = installGrok(join(root, "grok"), [
        { name: "coding", source: alvis },
        { name: "essential", source: alvis },
      ]);
      writeFileSync(
        join(essential!, ".claude-plugin/plugin.json"),
        `${JSON.stringify({ name: "impostor" })}\n`,
      );

      expect(runGrok(join(root, "grok"), coding!)).toMatchObject({ status: 1, stdout: "" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["a missing", undefined],
    ["a malformed", "{"],
    ["an unrecognised", JSON.stringify({ version: 1, repos: [] })],
  ])("should fail for %s install record", (_case, registry) => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-unreadable-"));
    try {
      const alvis = createMarketplace(join(root, "alvis"), "alvis");
      const [coding] = installGrok(join(root, "grok"), [
        { name: "coding", source: alvis },
        { name: "essential", source: alvis },
      ]);
      const record = join(root, "grok/installed-plugins/registry.json");
      if (registry === undefined) rmSync(record);
      else writeFileSync(record, registry);

      expect(runGrok(join(root, "grok"), coding!)).toMatchObject({
        status: 1,
        stdout: "",
        stderr: "",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should resolve a plugin imported from Claude Code through its source neighbor", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-imported-"));
    try {
      const alvis = createMarketplace(join(root, "alvis"), "alvis");
      installGrok(join(root, "grok"), [{ name: "essential", source: alvis }]);
      const coding = createPlugin(join(root, "claude/plugins/coding"), "coding", "claude");
      const essential = createPlugin(
        join(root, "claude/plugins/essential"),
        "essential",
        "claude",
      );

      expect(runGrok(join(root, "grok"), coding)).toMatchObject({
        status: 0,
        stdout: `${realpathSync(essential)}\n`,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["through its source neighbor", "claude/plugins/coding", "claude/plugins/essential", "."],
    [
      "through its source neighbor from its own folder",
      "claude/plugins/coding",
      "claude/plugins/essential",
      "claude/plugins/coding",
    ],
    [
      "in Claude Code's cache",
      "claude/cache/alvis/coding/1.0.0",
      "claude/cache/alvis/essential/1.0.0",
      ".",
    ],
  ])(
    "should resolve a plugin imported from Claude Code %s when no install is recorded",
    (_case, codingFolder, essentialFolder, cwd) => {
      const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-no-installs-"));
      try {
        installGrok(join(root, "grok"), []);
        const coding = createPlugin(join(root, codingFolder), "coding", "claude");
        const essential = createPlugin(join(root, essentialFolder), "essential", "claude");

        expect(runGrok(join(root, "grok"), coding, { cwd: join(root, cwd) })).toMatchObject({
          status: 0,
          stdout: `${realpathSync(essential)}\n`,
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["blank", ""],
    ["in an unknown shape", JSON.stringify({ version: 1, repos: [] })],
  ])("should fail for a plugin imported from Claude Code when the install record is %s", (_case, registry) => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-refused-"));
    try {
      installGrok(join(root, "grok"), []);
      writeFileSync(join(root, "grok/installed-plugins/registry.json"), registry);
      const coding = createPlugin(join(root, "claude/plugins/coding"), "coding", "claude");
      createPlugin(join(root, "claude/plugins/essential"), "essential", "claude");

      expect(runGrok(join(root, "grok"), coding)).toMatchObject({ status: 1, stdout: "" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should run the recorded copy's resource in exec mode", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-grok-exec-"));
    try {
      const alvis = createMarketplace(join(root, "alvis"), "alvis");
      const [coding, essential] = installGrok(join(root, "grok"), [
        { name: "coding", source: alvis },
        { name: "essential", source: alvis },
      ]);
      mkdirSync(join(essential!, "scripts"));
      writeFileSync(
        join(essential!, "scripts/echo.ts"),
        "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
      );

      const result = runGrok(join(root, "grok"), coding!, {
        args: ["essential", "--exec", "scripts/echo.ts", "PreToolUse"],
      });

      expect(result).toMatchObject({ status: 0, stdout: JSON.stringify(["PreToolUse"]) });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("resolved resource execution", () => {
  function createSourcePlugins(root: string): string {
    const coding = createPlugin(join(root, "plugins/coding"), "coding", "claude");
    const essential = createPlugin(
      join(root, "plugins/essential"),
      "essential",
      "claude",
    );
    mkdirSync(join(essential, "scripts"));
    writeFileSync(
      join(essential, "scripts/echo.ts"),
      "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n",
    );
    writeFileSync(join(root, "outside.ts"), "process.stdout.write('escaped');\n");
    symlinkSync(join(root, "outside.ts"), join(essential, "scripts/link.ts"));
    return coding;
  }

  it("should run the resolved plugin's resource with the remaining arguments", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-exec-"));
    try {
      const coding = createSourcePlugins(root);

      const result = spawnSync(
        "/bin/bash",
        [resolver, "essential", "--exec", "scripts/echo.ts", coding, "SessionStart"],
        { encoding: "utf8", env: { ...cleanEnvironment(), CLAUDE_PLUGIN_ROOT: coding } },
      );

      expect(result).toMatchObject({
        status: 0,
        stdout: JSON.stringify([coding, "SessionStart"]),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["a parent segment", "../outside.ts"],
    ["an absolute path", "/bin/sh"],
    ["a symlink out of the plugin", "scripts/link.ts"],
    ["a missing resource", "scripts/missing.ts"],
  ])("should refuse %s without running it", (_case, resource) => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-exec-refusal-"));
    try {
      const coding = createSourcePlugins(root);

      const result = spawnSync(
        "/bin/bash",
        [resolver, "essential", "--exec", resource],
        { encoding: "utf8", env: { ...cleanEnvironment(), CLAUDE_PLUGIN_ROOT: coding } },
      );

      expect(result).toMatchObject({ status: 1, stdout: "" });
      expect(result.stderr).toMatch(/^plugin-root: /u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("plugin-local resolver projection", () => {
  it("should project one executable copy into every marketplace plugin", () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-root-projection-"));
    try {
      mkdirSync(join(root, ".claude-plugin"), { recursive: true });
      mkdirSync(join(root, "scripts"));
      cpSync(resolver, join(root, "scripts/plugin-root"));
      writeFileSync(
        join(root, ".claude-plugin/marketplace.json"),
        `${JSON.stringify({
          plugins: [
            { name: "essential", source: "./plugins/essential" },
            { name: "coding", source: "./plugins/coding" },
          ],
        })}\n`,
      );

      const paths = projectPluginRoot(root);

      expect(paths.map((path) => path.slice(root.length + 1))).toEqual([
        "plugins/essential/scripts/plugin-root",
        "plugins/coding/scripts/plugin-root",
      ]);
      for (const path of paths) {
        expect(readFileSync(path, "utf8")).toBe(readFileSync(resolver, "utf8"));
        expect(statSync(path).mode & 0o111).not.toBe(0);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
