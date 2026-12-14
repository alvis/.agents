import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** an effective plugin entry reported by Grok inspection */
export interface GrokPlugin {
  readonly name: string;
  /** where the entry is configured, such as `user` or `project`, when reported */
  readonly scope?: string;
  readonly path: string;
  readonly enabled: boolean;
  /** whether Grok trusts the plugin */
  readonly trusted: boolean;
}

/** invalid Grok inventory or unreadable enabled plugin context */
export class GrokPluginError extends Error {}

/**
 * reads the effective plugin inventory from Grok in the current directory
 * @returns validated plugin identities, paths, enablement and trust
 */
export function readGrokPlugins(): GrokPlugin[] {
  const executable = grokExecutable();
  if (executable === undefined)
    throw new GrokPluginError(
      "cannot inspect Grok plugins: the grok command is not on PATH",
    );
  let completed: Bun.SyncSubprocess<"pipe", "pipe">;
  try {
    completed = Bun.spawnSync([executable, "inspect", "--json"], {
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    throw new GrokPluginError(
      `cannot inspect Grok plugins: ${(error as Error).message}`,
      { cause: error },
    );
  }
  if (completed.exitCode !== 0)
    throw new GrokPluginError(
      `cannot inspect Grok plugins: ${completed.stderr.toString().trim() || completed.stdout.toString().trim() || `exit ${completed.exitCode}`}`,
    );
  let inspected: unknown;
  try {
    inspected = JSON.parse(completed.stdout.toString());
  } catch (error) {
    throw new GrokPluginError(
      `invalid JSON from grok inspect: ${(error as Error).message}`,
      { cause: error },
    );
  }
  if (!isRecord(inspected) || !Array.isArray(inspected.plugins))
    throw new GrokPluginError(
      "grok inspect --json did not return a plugins list",
    );

  return inspected.plugins.map(toGrokPlugin);
}

/**
 * validates one `plugins[]` entry of `grok inspect --json`, shaped
 * `{name, scope, path, enabled, trusted, provides}`; `provides` is not read
 * @param plugin raw inspect entry
 * @returns the validated entry
 */
function toGrokPlugin(plugin: unknown): GrokPlugin {
  if (
    !isRecord(plugin) ||
    typeof plugin.name !== "string" ||
    !/^[A-Za-z0-9._-]+$/.test(plugin.name) ||
    typeof plugin.path !== "string" ||
    typeof plugin.enabled !== "boolean" ||
    typeof plugin.trusted !== "boolean" ||
    (plugin.scope !== undefined && typeof plugin.scope !== "string")
  )
    throw new GrokPluginError("invalid plugin record from grok inspect");

  return {
    name: plugin.name,
    ...(plugin.scope === undefined ? {} : { scope: plugin.scope }),
    path: plugin.path,
    enabled: plugin.enabled,
    trusted: plugin.trusted,
  };
}

/** a plugin copy recorded in Grok's install registry */
export interface GrokInstall {
  /** the installed copy's directory, as the registry records it */
  readonly path: string;
  /** names of the plugins the copy provides */
  readonly plugins: readonly string[];
  /** the marketplace's source URL or path, which tells marketplaces apart; absent for a direct install */
  readonly marketplace?: string;
  /** the marketplace's display name, which two sources can share */
  readonly marketplaceName?: string;
}

/**
 * reads Grok's install registry, `${GROK_HOME:-~/.grok}/installed-plugins/registry.json`
 * @returns every recorded copy, or undefined when no readable version 1 registry exists
 */
export function readGrokInstalls(): GrokInstall[] | undefined {
  let registry: unknown;
  try {
    registry = JSON.parse(
      readFileSync(
        join(grokHome(), "installed-plugins", "registry.json"),
        "utf8",
      ),
    );
  } catch {
    return undefined;
  }
  if (!isRecord(registry) || registry.version !== 1 || !isRecord(registry.repos))
    return undefined;

  return Object.values(registry.repos).flatMap((repo) => {
    if (!isRecord(repo) || typeof repo.path !== "string") return [];
    const marketplace = isRecord(repo.marketplace) ? repo.marketplace : {};
    const source = marketplace.source_url_or_path;
    const name = marketplace.source_display_name;
    return [
      {
        path: repo.path,
        plugins: isRecord(repo.plugins)
          ? Object.keys(repo.plugins).filter((plugin) =>
              /^[A-Za-z0-9._-]+$/.test(plugin),
            )
          : [],
        ...(typeof source === "string" && source !== ""
          ? { marketplace: source }
          : {}),
        ...(typeof name === "string" && name !== ""
          ? { marketplaceName: name }
          : {}),
      },
    ];
  });
}

/**
 * reads the plugins Grok installed from the same marketplace source as a given
 * plugin, without the grok command, from Grok's install registry and the
 * `[plugins]` lists of the user's and the project's `config.toml`
 * @param ownRoot root of the installed plugin whose marketplace is read
 * @param cwd directory whose project configuration applies
 * @returns enabled plugins from that source, or undefined when the root is not
 *   a Grok install, as for a plugin Grok loads from Claude Code
 */
export function readGrokRegistryPlugins(
  ownRoot: string,
  cwd: string = process.cwd(),
): GrokPlugin[] | undefined {
  const installs = readGrokInstalls();
  if (installs === undefined) return undefined;
  const own = realpathSync(ownRoot);
  const marketplace = installs.find(
    (install) => canonical(install.path) === own,
  )?.marketplace;
  if (marketplace === undefined) return undefined;
  // a project's `enabled` list turns on only the plugins kept in that repository, never one the user installed, so only the user's list enables an install; every file's `disabled` list applies, trusted folder or not, and wins
  const { enabled } = configuredPlugins(join(grokHome(), "config.toml"));
  const disabled = new Set(
    [join(grokHome(), "config.toml"), ...projectConfigPaths(cwd)].flatMap(
      (path) => [...configuredPlugins(path).disabled],
    ),
  );

  // `grok plugin install` stops before installing unless trust is granted, and Grok records no trust beside an install, so every registry install is trusted
  return installs
    .filter((install) => install.marketplace === marketplace)
    .flatMap(({ path, plugins }) =>
      plugins.map((name) => ({
        name,
        path,
        enabled:
          canonical(path) === own ||
          (enabled.has(name) && !disabled.has(name)),
        trusted: true,
      })),
    );
}

/** a project's `.grok/config.toml` in the directory itself and at its repository root */
function projectConfigPaths(cwd: string): string[] {
  const own = join(cwd, ".grok", "config.toml");
  for (let directory = cwd; ; directory = dirname(directory)) {
    if (existsSync(join(directory, ".git"))) {
      const root = join(directory, ".grok", "config.toml");
      return root === own ? [own] : [own, root];
    }
    if (dirname(directory) === directory) return [own];
  }
}

/** the names a Grok `config.toml` turns on and off; a scoped ID counts by its last segment */
function configuredPlugins(path: string): {
  enabled: ReadonlySet<string>;
  disabled: ReadonlySet<string>;
} {
  let plugins: unknown;
  try {
    plugins = (Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>)
      .plugins;
  } catch {
    plugins = undefined;
  }
  const names = (value: unknown): ReadonlySet<string> =>
    new Set(
      (Array.isArray(value) ? value : [])
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.split("/").at(-1)!),
    );
  return {
    enabled: names(isRecord(plugins) ? plugins.enabled : undefined),
    disabled: names(isRecord(plugins) ? plugins.disabled : undefined),
  };
}

function grokHome(): string {
  return process.env.GROK_HOME || join(homedir(), ".grok");
}

function canonical(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * finds the grok command on PATH, else where Grok's installer puts it: the
 * installer links `$GROK_HOME/bin/grok` to the downloaded build and
 * `~/.local/bin/grok` to that link, and puts `~/.local/bin` on PATH only
 * through a shell profile that a process started outside that shell has not read
 * @returns the command's path, or undefined when Grok is not installed
 */
export function grokExecutable(): string | undefined {
  return (
    Bun.which("grok") ??
    [join(grokHome(), "bin", "grok"), join(homedir(), ".local", "bin", "grok")].find(
      (candidate) => Bun.which(candidate) !== null,
    )
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
