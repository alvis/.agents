import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import type { Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

// $HOME first: Bun's homedir() skips it, which would send a caller-provided environment to the
// real home
function homeDirectory(): string {
  return process.env.HOME ?? homedir();
}

function expandUser(value: string): string {
  return value.startsWith("~") ? `${homeDirectory()}${value.slice(1)}` : value;
}

/** where OpenCode keeps its user configuration: XDG_CONFIG_HOME (an empty one is unset), else the home config folder */
export function openCodeConfigDirectory(): string {
  return resolve(
    expandUser(
      process.env.XDG_CONFIG_HOME || join(homeDirectory(), ".config"),
    ),
    "opencode",
  );
}

/** stand-in for a checkout the caller does not know */
export const unknownCheckout = "<marketplace-checkout>";

/** a copy-based OpenCode installation found under one OpenCode config root */
export interface CopiedOpenCodeInstall {
  /** the OpenCode config root it occupies: the user config folder or a project's `.opencode` */
  readonly root: string;
  /** every path to remove, once each, the folders and files it owns first */
  readonly paths: readonly string[];
  /** folders that may hold more copies, named only when no manifest says what was copied */
  readonly unlisted: readonly string[];
}

// the copy-based installer's own names, restated here because a plugin never imports repo scripts
// (AGENTS.md): its adapter file, its manifest, and its manager names (`manager` of
// scripts/opencode_contract.json, then the earlier `-v1` one), which also name its state folder
const adapterPath = "plugins/alvis-marketplace.js";
const manifestPath = "alvis/manifest.json";
const copyManagers = ["alvis-opencode", "alvis-opencode-v1"] as const;
// `agents` is left out: the current installer fills it, and a copied agent there surfaces as an install conflict
const copyFolders = ["skills", "commands"] as const;

// a path that cannot be inspected might be a copy, so only a path that is not there counts as absent
function lstatOrUndefined(path: string): { stats?: Stats; present: boolean } {
  try {
    const stats = lstatSync(path, { throwIfNoEntry: false });
    return { stats, present: stats !== undefined };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return { present: code !== "ENOENT" && code !== "ENOTDIR" };
  }
}

/**
 * the copy installer's state folders: `<state home>/<manager>/<sha256 of the config root>`
 *
 * it hashed the user config root with symlinks resolved, and a project's `.opencode` as the
 * resolved project folder plus `.opencode`, so both spellings of the root are tried. Only a root
 * whose manifest was just read gets here, so both paths exist and resolve
 */
function stateFolders(manager: string, root: string): readonly string[] {
  const stateHome = resolve(
    expandUser(
      process.env.XDG_STATE_HOME ?? join(homeDirectory(), ".local", "state"),
    ),
  );
  return [
    ...new Set([
      realpathSync(root),
      join(realpathSync(dirname(root)), basename(root)),
    ]),
  ].map((key) =>
    join(
      stateHome,
      manager,
      createHash("sha256").update(key, "utf8").digest("hex"),
    ),
  );
}

/** the smallest path that removes a managed file with the artefact owning it, or undefined for an unsafe path */
function removalUnit(entry: string): string | undefined {
  if (isAbsolute(entry) || /[\\\0]/.test(entry)) return undefined;
  const parts = entry.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.includes("..")) return undefined;
  if (parts[0] === "alvis") return "alvis";
  // a lone top-level name would name a whole folder of the user's own skills, commands or agents
  if (parts.length < 2) return undefined;
  if (parts[0] === "skills") return `skills/${parts[1]}`;
  return parts.join("/");
}

/** the manifest's managed paths when it is a regular file of one of the copy installer's managers */
function managedUnits(root: string): readonly string[] | undefined {
  const path = join(root, manifestPath);
  if (lstatOrUndefined(path).stats?.isFile() !== true) return undefined;
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    !(copyManagers as readonly unknown[]).includes(
      (manifest as Record<string, unknown>).manager,
    )
  )
    return undefined;
  const managed = (manifest as Record<string, unknown>).managed_paths;
  return (Array.isArray(managed) ? managed : []).flatMap((entry: unknown) => {
    const unit = typeof entry === "string" ? removalUnit(entry) : undefined;
    return unit === undefined ? [] : [unit];
  });
}

/**
 * finds copy-based OpenCode installations, which register the same plugin id as the
 * repo-loaded plugin, so OpenCode refuses the second one
 *
 * a root holds a copy when its adapter file or manifest exists, or an installer state folder
 * exists beside a manifest of the copy installer. The manifest's managed paths name every
 * folder and file to remove; without a readable manifest only the two markers are listed
 * and the folders that may hold copies are named. A path that cannot be inspected counts as
 * present, so an unreadable root is never reported clean. Nothing is read beyond the manifest
 * @param roots OpenCode config roots to check, such as the user config folder and a project's `.opencode`
 * @returns one entry per root holding a copy, in the order given
 */
export function findCopiedOpenCodeInstalls(
  roots: readonly string[],
): readonly CopiedOpenCodeInstall[] {
  return [...new Set(roots.map((root) => resolve(root)))].flatMap((root) => {
    const markers = [adapterPath, manifestPath].filter(
      (marker) => lstatOrUndefined(join(root, marker)).present,
    );
    const units = managedUnits(root);
    if (markers.length === 0 && units === undefined) return [];
    const found = new Set(markers.map((marker) => join(root, marker)));
    if (units !== undefined) {
      found.add(join(root, "alvis"));
      for (const unit of [...new Set(units)].sort())
        if (lstatOrUndefined(join(root, unit)).present)
          found.add(join(root, unit));
      for (const manager of copyManagers)
        for (const state of stateFolders(manager, root))
          if (lstatOrUndefined(state).present) found.add(state);
    }
    return [
      {
        root,
        paths: [...found],
        unlisted:
          units === undefined ? copyFolders.map((name) => join(root, name)) : [],
      },
    ];
  });
}

/**
 * words a refusal for copy-based installations, one path per line
 * @param installs findings from findCopiedOpenCodeInstalls
 * @returns the lines to show the user, empty when nothing was found
 */
export function describeCopiedOpenCodeInstalls(
  installs: readonly CopiedOpenCodeInstall[],
): string {
  return installs
    .flatMap(({ paths, unlisted }) => [
      ...paths.map((path) => `  ${path}`),
      ...(unlisted.length > 0
        ? [
            `  no manifest lists what was copied, so also check ${unlisted.join(", ")} for copies of its skills and commands`,
          ]
        : []),
    ])
    .join("\n");
}

/**
 * renders the `plugins` entry of opencode.json that loads the marketplace from a checkout
 * @param checkout marketplace checkout directory
 * @param plugins plugins the user selected; none leaves out the options and loads every plugin
 * @returns the entry as one line of JSON
 */
export function openCodePluginEntry(
  checkout: string,
  plugins: readonly string[] = [],
): string {
  return JSON.stringify({
    package: join(checkout, "scripts", "opencode"),
    ...(plugins.length > 0 ? { options: { plugins } } : {}),
  });
}
