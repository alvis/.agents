import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

/**
 * a refused marketplace checkout or plugin selection
 *
 * `absent` means no usable catalog was found (unreadable or missing manifest, or one
 * that does not list essential); `invalid` means a catalog exists but breaks a rule
 */
export class MarketplaceError extends Error {
  readonly kind: "absent" | "invalid";

  constructor(
    message: string,
    kind: "absent" | "invalid" = "invalid",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MarketplaceError";
    this.kind = kind;
  }
}

/** a validated marketplace checkout */
export interface Marketplace {
  /** canonical checkout directory */
  readonly root: string;
  /** the marketplace's own name, which dependencies may cite */
  readonly name: string;
  /** plugin name to canonical plugin directory */
  readonly plugins: ReadonlyMap<string, string>;
}

type JsonRecord = Record<string, unknown>;

const marketplaceManifest = ".claude-plugin/marketplace.json";
const pluginManifest = ".claude-plugin/plugin.json";
// the plugin name grammar of ADR-2, which the resolver also enforces
const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// only a path that is not there says no catalog exists; any other failure is the checkout's to fix
function isMissing(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

function readJson(path: string, label: string, mayBeAbsent: boolean): JsonRecord {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new MarketplaceError(
      `cannot read ${label} ${path}: ${(error as Error).message}`,
      mayBeAbsent && isMissing(error) ? "absent" : "invalid",
      { cause: error },
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new MarketplaceError(
      `cannot parse ${label} ${path}: ${(error as Error).message}`,
      "invalid",
      { cause: error },
    );
  }
  if (!isRecord(value))
    throw new MarketplaceError(`${label} is not an object: ${path}`);
  return value;
}

function strictlyInside(root: string, target: string): boolean {
  const path = relative(root, target);
  return (
    path !== "" &&
    path !== ".." &&
    !path.startsWith(`..${sep}`) &&
    !path.startsWith(sep)
  );
}

/**
 * reads and validates a marketplace checkout
 *
 * the catalog at `.claude-plugin/marketplace.json` needs a kebab-case `name` and
 * unique kebab-case plugin names whose `source` is exactly `./plugins/<name>`; each source
 * must resolve strictly inside the checkout's `plugins` folder, hold a plugin manifest
 * naming the same plugin, and the catalog must list essential
 * @param repoRoot marketplace checkout directory
 * @returns the checkout's canonical root, name and plugin directories
 * @throws MarketplaceError on any broken rule
 */
export function readMarketplace(repoRoot: string): Marketplace {
  let root: string;
  try {
    root = realpathSync(resolve(repoRoot));
  } catch (error) {
    throw new MarketplaceError(
      `marketplace checkout is not readable: ${repoRoot}`,
      isMissing(error) ? "absent" : "invalid",
      { cause: error },
    );
  }
  const catalog = join(root, marketplaceManifest);
  const manifest = readJson(catalog, "marketplace manifest", true);
  const { name, plugins } = manifest;
  if (typeof name !== "string" || !kebab.test(name))
    throw new MarketplaceError(`marketplace manifest has no valid name: ${catalog}`);
  if (!Array.isArray(plugins))
    throw new MarketplaceError(`marketplace manifest has no plugin list: ${catalog}`);
  const entries = new Set<string>();
  for (const entry of plugins) {
    if (!isRecord(entry) || typeof entry.name !== "string" || !kebab.test(entry.name))
      throw new MarketplaceError(
        `marketplace manifest lists an invalid plugin entry: ${JSON.stringify(entry)}`,
      );
    if (entries.has(entry.name))
      throw new MarketplaceError(`marketplace manifest lists plugin ${entry.name} twice`);
    entries.add(entry.name);
    if (entry.source !== `./plugins/${entry.name}`)
      throw new MarketplaceError(
        `plugin ${entry.name} source must be ./plugins/${entry.name}, not ${JSON.stringify(entry.source)}: ${catalog}`,
      );
  }
  if (!entries.has("essential"))
    throw new MarketplaceError(
      `marketplace ${root} does not list essential at ./plugins/essential`,
      "absent",
    );
  let pluginsRoot: string;
  try {
    pluginsRoot = realpathSync(join(root, "plugins"));
  } catch (error) {
    throw new MarketplaceError(`marketplace ${root} has no plugins folder`, "invalid", {
      cause: error,
    });
  }
  const directories = new Map<string, string>();
  for (const entry of [...entries].sort()) {
    const source = join(root, "plugins", entry);
    let directory: string;
    try {
      directory = realpathSync(source);
    } catch (error) {
      throw new MarketplaceError(`plugin ${entry} source is absent: ${source}`, "invalid", {
        cause: error,
      });
    }
    if (!strictlyInside(pluginsRoot, directory) || !statSync(directory).isDirectory())
      throw new MarketplaceError(
        `plugin ${entry} source must be a folder inside ${pluginsRoot}: ${directory}`,
      );
    const identity = readJson(
      join(directory, pluginManifest),
      `plugin manifest of ${entry}`,
      false,
    );
    if (identity.name !== entry)
      throw new MarketplaceError(
        `plugin manifest names ${JSON.stringify(identity.name)} where marketplace ${name} lists ${entry}: ${join(directory, pluginManifest)}`,
      );
    directories.set(entry, directory);
  }
  return { root, name, plugins: directories };
}

// ADR-2: a string names a plugin of the same marketplace, an object may name another
function declaredDependencies(marketplace: Marketplace, name: string): string[] {
  const path = join(marketplace.plugins.get(name)!, pluginManifest);
  const { dependencies } = readJson(path, `plugin manifest of ${name}`, false);
  if (dependencies === undefined) return [];
  if (!Array.isArray(dependencies))
    throw new MarketplaceError(`plugin ${name} dependencies are not a list: ${path}`);
  return dependencies.map((entry: unknown) => {
    const dependency = typeof entry === "string" ? { name: entry } : entry;
    if (!isRecord(dependency) || typeof dependency.name !== "string")
      throw new MarketplaceError(
        `plugin ${name} declares an invalid dependency: ${JSON.stringify(entry)}`,
      );
    if (
      dependency.marketplace !== undefined &&
      dependency.marketplace !== marketplace.name
    )
      throw new MarketplaceError(
        `plugin ${name} depends on ${dependency.name} from marketplace ${JSON.stringify(dependency.marketplace)}, which a load from ${marketplace.name} cannot resolve`,
      );
    if (!marketplace.plugins.has(dependency.name))
      throw new MarketplaceError(
        `plugin ${name} depends on ${dependency.name}, which marketplace ${marketplace.name} does not list`,
      );
    return dependency.name;
  });
}

/**
 * selects plugins and everything they declare as dependencies
 *
 * essential is always selected. The order is dependency-first and deterministic: roots
 * are essential, then the requested names in the order given (every plugin by name when
 * none are requested), and each plugin follows its dependencies in declared order
 * @param marketplace a validated marketplace
 * @param requested plugin names to select; undefined selects every marketplace plugin
 * @returns the selected plugin names in load order
 * @throws MarketplaceError on an unknown name, an unknown dependency, or a dependency cycle
 */
export function selectMarketplacePlugins(
  marketplace: Marketplace,
  requested?: readonly string[],
): readonly string[] {
  for (const name of requested ?? [])
    if (!marketplace.plugins.has(name))
      throw new MarketplaceError(
        `plugin ${JSON.stringify(name)} is not in marketplace ${marketplace.name}; it lists ${[...marketplace.plugins.keys()].join(", ")}`,
      );
  const ordered: string[] = [];
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (name: string): void => {
    if (done.has(name)) return;
    const cycle = path.indexOf(name);
    if (cycle !== -1)
      throw new MarketplaceError(
        `plugin dependency cycle: ${[...path.slice(cycle), name].join(" -> ")}`,
      );
    path.push(name);
    for (const dependency of declaredDependencies(marketplace, name)) visit(dependency);
    path.pop();
    done.add(name);
    ordered.push(name);
  };
  for (const name of [
    "essential",
    ...(requested ?? [...marketplace.plugins.keys()]),
  ])
    visit(name);
  return ordered;
}
