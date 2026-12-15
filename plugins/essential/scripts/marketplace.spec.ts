import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import {
  MarketplaceError,
  readMarketplace,
  selectMarketplacePlugins,
} from "./marketplace.ts";

/** a plugin's manifest dependencies as the checkout fixture writes them; undefined omits the field */
type Dependencies = readonly unknown[] | undefined;

function temporaryDirectory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "marketplace-")));
  onTestFinished(() => {
    rmSync(path, { force: true, recursive: true });
  });
  return path;
}

function write(root: string, relativePath: string, content: string): void {
  const path = join(root, relativePath);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

/**
 * writes a marketplace checkout: its catalog and one manifest per plugin
 * @param plugins each plugin's name with the dependencies its manifest declares
 * @param name the marketplace's own name
 * @returns the checkout directory
 */
function checkout(
  plugins: Readonly<Record<string, Dependencies>> = { essential: [] },
  name = "fixture",
): string {
  const root = temporaryDirectory();
  write(
    root,
    ".claude-plugin/marketplace.json",
    JSON.stringify({
      name,
      plugins: Object.keys(plugins).map((entry) => ({
        name: entry,
        source: `./plugins/${entry}`,
      })),
    }),
  );
  for (const [entry, dependencies] of Object.entries(plugins))
    write(
      root,
      `plugins/${entry}/.claude-plugin/plugin.json`,
      JSON.stringify({
        name: entry,
        ...(dependencies === undefined ? {} : { dependencies }),
      }),
    );
  return root;
}

function refusal(action: () => unknown): MarketplaceError {
  try {
    action();
  } catch (error) {
    if (error instanceof MarketplaceError) return error;
    throw error;
  }
  throw new Error("expected a MarketplaceError");
}

describe("fn:readMarketplace", () => {
  it("should return the canonical root, the name and each plugin's directory in name order", () => {
    const root = checkout({ web: ["essential"], essential: [], coding: ["essential"] });
    const link = join(temporaryDirectory(), "link");
    symlinkSync(root, link);

    expect(readMarketplace(link)).toEqual({
      root,
      name: "fixture",
      plugins: new Map([
        ["coding", join(root, "plugins/coding")],
        ["essential", join(root, "plugins/essential")],
        ["web", join(root, "plugins/web")],
      ]),
    });
  });

  it.each([
    {
      case: "has no catalog",
      mutate: (root: string) => rmSync(join(root, ".claude-plugin"), { recursive: true }),
      kind: "absent",
      message: "cannot read marketplace manifest",
    },
    {
      case: "has a file where the catalog folder should be",
      mutate: (root: string) => {
        rmSync(join(root, ".claude-plugin"), { recursive: true });
        writeFileSync(join(root, ".claude-plugin"), "");
      },
      kind: "absent",
      message: "cannot read marketplace manifest",
    },
    {
      case: "has a catalog with a syntax error",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", "{ not json"),
      kind: "invalid",
      message: "cannot parse marketplace manifest",
    },
    {
      case: "has a catalog that is not an object",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", "[]"),
      kind: "invalid",
      message: "marketplace manifest is not an object",
    },
    {
      case: "has a catalog with no name",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", JSON.stringify({ plugins: [] })),
      kind: "invalid",
      message: "marketplace manifest has no valid name",
    },
    {
      case: "has a catalog name that is not kebab-case",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "Not Kebab", plugins: [] })),
      kind: "invalid",
      message: "marketplace manifest has no valid name",
    },
    {
      case: "has a catalog with no plugin list",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture" })),
      kind: "invalid",
      message: "marketplace manifest has no plugin list",
    },
    {
      case: "lists an entry that is not an object",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins: ["essential"] })),
      kind: "invalid",
      message: "marketplace manifest lists an invalid plugin entry",
    },
    {
      case: "lists a plugin name that is not kebab-case",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins: [{ name: "Essential", source: "./plugins/Essential" }] })),
      kind: "invalid",
      message: "marketplace manifest lists an invalid plugin entry",
    },
    {
      case: "lists a plugin twice",
      mutate: (root: string) => {
        const entry = { name: "essential", source: "./plugins/essential" };
        write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins: [entry, entry] }));
      },
      kind: "invalid",
      message: "marketplace manifest lists plugin essential twice",
    },
    {
      case: "lists a plugin source that is not ./plugins/<name>",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins: [{ name: "essential", source: "./elsewhere/essential" }] })),
      kind: "invalid",
      message: 'plugin essential source must be ./plugins/essential, not "./elsewhere/essential"',
    },
    {
      case: "lists a plugin with no source",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins: [{ name: "essential" }] })),
      kind: "invalid",
      message: "plugin essential source must be ./plugins/essential, not undefined",
    },
    {
      case: "does not list essential",
      mutate: (root: string) => write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins: [{ name: "other", source: "./plugins/other" }] })),
      kind: "absent",
      message: "does not list essential at ./plugins/essential",
    },
    {
      case: "has no plugins folder",
      mutate: (root: string) => rmSync(join(root, "plugins"), { recursive: true }),
      kind: "invalid",
      message: "has no plugins folder",
    },
    {
      case: "lists a plugin whose folder is missing",
      mutate: (root: string) => rmSync(join(root, "plugins/essential"), { recursive: true }),
      kind: "invalid",
      message: "plugin essential source is absent",
    },
    {
      case: "lists a plugin whose folder is a file",
      mutate: (root: string) => {
        rmSync(join(root, "plugins/essential"), { recursive: true });
        writeFileSync(join(root, "plugins/essential"), "");
      },
      kind: "invalid",
      message: "plugin essential source must be a folder inside",
    },
    {
      case: "lists a plugin whose folder links outside plugins",
      mutate: (root: string) => {
        const outside = temporaryDirectory();
        write(outside, ".claude-plugin/plugin.json", JSON.stringify({ name: "essential" }));
        rmSync(join(root, "plugins/essential"), { recursive: true });
        symlinkSync(outside, join(root, "plugins/essential"));
      },
      kind: "invalid",
      message: "plugin essential source must be a folder inside",
    },
    {
      case: "lists a plugin with no manifest",
      mutate: (root: string) => rmSync(join(root, "plugins/essential/.claude-plugin"), { recursive: true }),
      kind: "invalid",
      message: "cannot read plugin manifest of essential",
    },
    {
      case: "lists a plugin whose manifest names another plugin",
      mutate: (root: string) => write(root, "plugins/essential/.claude-plugin/plugin.json", JSON.stringify({ name: "other" })),
      kind: "invalid",
      message: 'plugin manifest names "other" where marketplace fixture lists essential',
    },
  ])("should refuse a checkout that $case as $kind", ({ mutate, kind, message }) => {
    const root = checkout();
    mutate(root);
    const error = refusal(() => readMarketplace(root));

    expect([error.kind, error.message]).toEqual([kind, expect.stringContaining(message)]);
  });

  it("should call an unreadable catalog invalid rather than absent", () => {
    const root = checkout();
    const catalog = join(root, ".claude-plugin/marketplace.json");
    chmodSync(catalog, 0o000);
    onTestFinished(() => {
      chmodSync(catalog, 0o644);
    });
    const error = refusal(() => readMarketplace(root));

    expect([error.kind, error.message]).toEqual(["invalid", expect.stringContaining("cannot read marketplace manifest")]);
  });

  it.each([
    { case: "does not exist", path: () => join(temporaryDirectory(), "missing"), kind: "absent" },
    { case: "lies under a file", path: () => {
      const root = temporaryDirectory();
      writeFileSync(join(root, "file"), "");
      return join(root, "file/checkout");
    }, kind: "absent" },
  ])("should treat a checkout path that $case as absent", ({ path, kind }) => {
    const error = refusal(() => readMarketplace(path()));

    expect([error.kind, error.message]).toEqual([kind, expect.stringContaining("marketplace checkout is not readable")]);
  });

  it("should call a checkout path it cannot traverse invalid rather than absent", () => {
    const root = temporaryDirectory();
    const folder = join(root, "closed");
    mkdirSync(join(folder, "inner"), { recursive: true });
    chmodSync(folder, 0o000);
    onTestFinished(() => {
      chmodSync(folder, 0o755);
    });

    expect(refusal(() => readMarketplace(join(folder, "inner"))).kind).toBe("invalid");
  });

  it("should keep a plugin manifest's missing file invalid even though the catalog's missing file is absent", () => {
    const root = checkout({ essential: [], other: [] });
    rmSync(join(root, "plugins/other/.claude-plugin/plugin.json"));

    expect(refusal(() => readMarketplace(root)).kind).toBe("invalid");
  });

  it("should carry the underlying failure as the cause of a refusal", () => {
    const root = checkout();
    write(root, ".claude-plugin/marketplace.json", "{ not json");

    expect(refusal(() => readMarketplace(root)).cause).toBeInstanceOf(SyntaxError);
  });
});

describe("fn:selectMarketplacePlugins", () => {
  const plugins = {
    essential: [],
    coding: ["essential"],
    web: ["essential", "coding"],
    react: [{ name: "coding", marketplace: "fixture" }, "web"],
    solo: ["essential"],
  };

  it("should select essential and then every plugin dependency-first when none is requested", () => {
    expect(selectMarketplacePlugins(readMarketplace(checkout(plugins)))).toEqual(["essential", "coding", "web", "react", "solo"]);
  });

  it("should select only essential for an empty request, which differs from no request", () => {
    const marketplace = readMarketplace(checkout(plugins));

    expect([selectMarketplacePlugins(marketplace, []), selectMarketplacePlugins(marketplace).length]).toEqual([["essential"], 5]);
  });

  it("should follow the requested order with dependencies first and each plugin once", () => {
    const marketplace = readMarketplace(checkout(plugins));

    expect(selectMarketplacePlugins(marketplace, ["solo", "react", "coding"])).toEqual(["essential", "solo", "coding", "web", "react"]);
  });

  it("should accept a string dependency, an object dependency and one naming its own marketplace", () => {
    const marketplace = readMarketplace(checkout({ essential: [], a: ["essential", { name: "b" }, { name: "c", marketplace: "fixture" }], b: [], c: undefined }));

    expect(selectMarketplacePlugins(marketplace, ["a"])).toEqual(["essential", "b", "c", "a"]);
  });

  it.each([
    { case: "an unknown requested plugin", plugins: { essential: [] }, requested: ["nope"], message: 'plugin "nope" is not in marketplace fixture; it lists essential' },
    { case: "a plugin depending on one the marketplace does not list", plugins: { essential: [], a: ["ghost"] }, requested: ["a"], message: "plugin a depends on ghost, which marketplace fixture does not list" },
    { case: "a dependency from a foreign marketplace", plugins: { essential: [], a: [{ name: "essential", marketplace: "other" }] }, requested: ["a"], message: 'plugin a depends on essential from marketplace "other", which a load from fixture cannot resolve' },
    { case: "a dependency cycle", plugins: { essential: [], a: ["b"], b: ["c"], c: ["a"] }, requested: ["a"], message: "plugin dependency cycle: a -> b -> c -> a" },
    { case: "a plugin depending on itself", plugins: { essential: [], a: ["a"] }, requested: ["a"], message: "plugin dependency cycle: a -> a" },
    { case: "a dependency list that is not a list", plugins: { essential: [], a: "essential" as unknown as readonly unknown[] }, requested: ["a"], message: "plugin a dependencies are not a list" },
    { case: "a dependency that is a number", plugins: { essential: [], a: [3] }, requested: ["a"], message: "plugin a declares an invalid dependency: 3" },
    { case: "a dependency object with no name", plugins: { essential: [], a: [{ marketplace: "fixture" }] }, requested: ["a"], message: "plugin a declares an invalid dependency" },
  ])("should refuse $case and name it", ({ plugins: catalog, requested, message }) => {
    const marketplace = readMarketplace(checkout(catalog));
    const error = refusal(() => selectMarketplacePlugins(marketplace, requested));

    expect([error.kind, error.message]).toEqual(["invalid", expect.stringContaining(message)]);
  });
});
