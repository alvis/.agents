import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const module = join(import.meta.dirname, "grok.ts");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function temporaryRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "grok-")));
  roots.push(root);
  return root;
}

function writeExecutable(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

interface Sandbox {
  readonly root: string;
  readonly home: string;
  readonly grokHome: string;
  /** PATH for the call; an empty folder unless a test sets one */
  path: string;
}

// gives each test its own PATH, HOME and GROK_HOME so lookups never reach a real Grok install
function sandbox(): Sandbox {
  const root = temporaryRoot();
  mkdirSync(join(root, "empty-bin"), { recursive: true });
  return { root, home: join(root, "home"), grokHome: join(root, "grok"), path: join(root, "empty-bin") };
}

// Bun resolves commands, the home folder and a child's environment from the
// process's starting environment, so each call runs in its own Bun process
function call(box: Sandbox, expression: string): { value?: unknown; error?: string } {
  const result = spawnSync(
    process.execPath,
    ["-e", `import * as grok from ${JSON.stringify(module)};\ntry { process.stdout.write(JSON.stringify({ value: ${expression} ?? null })); } catch (error) { process.stdout.write(JSON.stringify({ error: \`\${error.constructor.name}: \${error.message}\` })); }`],
    { cwd: box.root, encoding: "utf8", env: { PATH: box.path, HOME: box.home, GROK_HOME: box.grokHome } },
  );
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as { value?: unknown; error?: string };
}

function writeRegistry(
  grokHome: string,
  copies: ReadonlyArray<readonly [string, string, string, string]>,
): void {
  mkdirSync(join(grokHome, "installed-plugins"), { recursive: true });
  writeFileSync(
    join(grokHome, "installed-plugins/registry.json"),
    JSON.stringify({
      version: 1,
      repos: Object.fromEntries(
        copies.map(([name, path, source, display]) => {
          mkdirSync(path, { recursive: true });
          return [
            path.split("/").at(-1)!,
            {
              kind: { type: "Local", source_path: join(source, "plugins", name) },
              path,
              plugins: { [name]: { version: "1.0.0" } },
              marketplace: {
                source_url_or_path: source,
                source_display_name: display,
                plugin_subdir: `plugins/${name}`,
              },
            },
          ];
        }),
      ),
    }),
  );
}

describe("fn:grokExecutable", () => {
  it("should prefer grok on PATH", () => {
    const box = sandbox();
    writeExecutable(join(box.root, "bin/grok"), "#!/bin/sh\n");
    writeExecutable(join(box.grokHome, "bin/grok"), "#!/bin/sh\n");
    box.path = join(box.root, "bin");

    expect(call(box, "grok.grokExecutable()")).toEqual({ value: join(box.root, "bin/grok") });
  });

  it("should fall back to the installer's GROK_HOME link, then its ~/.local/bin link", () => {
    const box = sandbox();
    writeExecutable(join(box.home, ".local/bin/grok"), "#!/bin/sh\n");

    expect(call(box, "grok.grokExecutable()")).toEqual({ value: join(box.home, ".local/bin/grok") });

    writeExecutable(join(box.grokHome, "bin/grok"), "#!/bin/sh\n");

    expect(call(box, "grok.grokExecutable()")).toEqual({ value: join(box.grokHome, "bin/grok") });
  });

  it("should report no command when Grok is not installed", () => {
    expect(call(sandbox(), "grok.grokExecutable()")).toEqual({ value: null });
  });
});

describe("fn:readGrokPlugins", () => {
  function inspecting(plugins: unknown[]): Sandbox {
    const box = sandbox();
    const inspection = join(box.root, "inspect.json");
    writeFileSync(inspection, JSON.stringify({ plugins }));
    writeExecutable(
      join(box.grokHome, "bin/grok"),
      `#!/bin/sh\n[ "$*" = "inspect --json" ] || exit 64\n/bin/cat '${inspection}'\n`,
    );
    return box;
  }

  it("should return each entry's enablement and trust as Grok 2.0 reports them", () => {
    const box = inspecting([
      { name: "essential", scope: "user", path: "/plugins/essential", enabled: true, trusted: true, provides: {} },
      { name: "local", scope: "project", path: "/plugins/local", enabled: true, trusted: false, provides: {} },
    ]);

    expect(call(box, "grok.readGrokPlugins()")).toEqual({ value: [
      { name: "essential", scope: "user", path: "/plugins/essential", enabled: true, trusted: true },
      { name: "local", scope: "project", path: "/plugins/local", enabled: true, trusted: false },
    ] });
  });

  it("should reject an entry that omits trust", () => {
    const box = inspecting([
      { name: "essential", scope: "user", path: "/plugins/essential", enabled: true },
    ]);

    expect(call(box, "grok.readGrokPlugins()")).toEqual({
      error: "GrokPluginError: invalid plugin record from grok inspect",
    });
  });
});

describe("fn:readGrokInstalls", () => {
  it("should read each recorded copy with its marketplace source and display name", () => {
    const box = sandbox();
    const copy = join(box.grokHome, "installed-plugins/coding-8b1d4019");
    writeRegistry(box.grokHome, [["coding", copy, "https://example.com/team/plugins.git", "plugins"]]);

    expect(call(box, "grok.readGrokInstalls()")).toEqual({ value: [
      {
        path: copy,
        plugins: ["coding"],
        marketplace: "https://example.com/team/plugins.git",
        marketplaceName: "plugins",
      },
    ] });
  });

  it("should report no registry when Grok has installed nothing", () => {
    expect(call(sandbox(), "grok.readGrokInstalls()")).toEqual({ value: null });
  });
});

describe("fn:readGrokRegistryPlugins", () => {
  function installed(): { box: Sandbox; copy: (name: string) => string } {
    const box = sandbox();
    const copy = (name: string): string => join(box.grokHome, "installed-plugins", `${name}-0a1b2c3d`);
    const main = join(box.root, "marketplaces/main");
    writeRegistry(box.grokHome, [
      ["essential", copy("essential"), main, "main"],
      ["coding", copy("coding"), main, "main"],
      ["muted", copy("muted"), main, "main"],
      ["shared", copy("shared"), main, "main"],
      ["projected", copy("projected"), main, "main"],
      ["twin", copy("twin"), join(box.root, "elsewhere/main"), "main"],
    ]);
    writeFileSync(
      join(box.grokHome, "config.toml"),
      '[plugins]\nenabled = ["essential", "coding", "muted", "user/0a1b2c3d/shared", "twin"]\ndisabled = ["muted"]\n',
    );
    return { box, copy };
  }

  it("should list trusted installs from the same marketplace source, enabled by the user's lists", () => {
    const { box, copy } = installed();

    expect(call(box, `grok.readGrokRegistryPlugins(${JSON.stringify(copy("essential"))}, ${JSON.stringify(box.root)})`)).toEqual({ value: [
      { name: "essential", path: copy("essential"), enabled: true, trusted: true },
      { name: "coding", path: copy("coding"), enabled: true, trusted: true },
      { name: "muted", path: copy("muted"), enabled: false, trusted: true },
      { name: "shared", path: copy("shared"), enabled: true, trusted: true },
      { name: "projected", path: copy("projected"), enabled: false, trusted: true },
    ] });
  });

  it("should apply a project's disabled lists but never its enabled lists", () => {
    const { box, copy } = installed();
    const repository = join(box.root, "repository");
    const cwd = join(repository, "packages/app");
    mkdirSync(join(repository, ".git"), { recursive: true });
    mkdirSync(join(repository, ".grok"), { recursive: true });
    mkdirSync(join(cwd, ".grok"), { recursive: true });
    writeFileSync(join(repository, ".grok/config.toml"), '[plugins]\ndisabled = ["coding"]\nenabled = ["projected"]\n');
    writeFileSync(join(cwd, ".grok/config.toml"), '[plugins]\ndisabled = ["shared"]\n');

    const { value } = call(box, `grok.readGrokRegistryPlugins(${JSON.stringify(copy("essential"))}, ${JSON.stringify(cwd)})`);

    expect((value as Array<{ name: string; enabled: boolean }>).filter((plugin) => plugin.enabled).map((plugin) => plugin.name)).toEqual(["essential"]);
  });

  it("should report no registry install for a root Grok did not install", () => {
    const { box } = installed();
    mkdirSync(join(box.root, "claude/essential"), { recursive: true });

    expect(call(box, `grok.readGrokRegistryPlugins(${JSON.stringify(join(box.root, "claude/essential"))}, ${JSON.stringify(box.root)})`)).toEqual({ value: null });
  });
});
