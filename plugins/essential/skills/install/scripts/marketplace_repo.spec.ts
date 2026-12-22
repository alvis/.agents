import {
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

import { MarketplaceError } from "../../../scripts/marketplace.ts";
import {
  MarketplaceRepoNotFoundError,
  resolveMarketplaceRepo,
} from "./marketplace_repo.ts";

function temporaryDirectory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "marketplace-repo-")));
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

/** a source checkout holding essential and web */
function checkout(): string {
  const root = temporaryDirectory();
  write(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins: ["essential", "web"].map((name) => ({ name, source: `./plugins/${name}` })) }));
  for (const name of ["essential", "web"]) write(root, `plugins/${name}/.claude-plugin/plugin.json`, JSON.stringify({ name }));
  return root;
}

describe("fn:resolveMarketplaceRepo", () => {
  it("should validate and return an explicit checkout whatever the essential plugin's own location", () => {
    const root = checkout();
    const cache = temporaryDirectory();

    expect(resolveMarketplaceRepo(cache, root)).toMatchObject({ root, name: "fixture" });
  });

  it("should return the checkout that holds the running essential plugin", () => {
    const root = checkout();

    expect(resolveMarketplaceRepo(join(root, "plugins/essential"))).toMatchObject({ root, name: "fixture" });
  });

  it("should resolve a link to the essential plugin before looking for its checkout", () => {
    const root = checkout();
    const link = join(temporaryDirectory(), "essential-link");
    symlinkSync(join(root, "plugins/essential"), link);

    expect(resolveMarketplaceRepo(link)).toMatchObject({ root });
  });

  it("should let an explicit checkout's own broken rule surface as a marketplace refusal, not a rerun hint", () => {
    const root = checkout();
    write(root, ".claude-plugin/marketplace.json", "{ not json");

    expect(() => resolveMarketplaceRepo(join(root, "plugins/essential"), root)).toThrow(expect.objectContaining({ name: "MarketplaceError" }));
  });

  it("should refuse a plugin cache with a message that asks for an explicit checkout", () => {
    const cache = join(temporaryDirectory(), "cache/marketplace/essential/1.0.0");
    mkdirSync(cache, { recursive: true });

    expect(() => resolveMarketplaceRepo(cache)).toThrow(expect.objectContaining({
      name: "MarketplaceRepoNotFoundError",
      kind: "absent",
      message: `${cache} is not a source checkout: its parent folder is not plugins`,
    }));
  });

  it("should call a plugins folder with no catalog above it not a source checkout and keep the cause", () => {
    const root = temporaryDirectory();
    mkdirSync(join(root, "plugins/essential"), { recursive: true });

    expect(() => resolveMarketplaceRepo(join(root, "plugins/essential"))).toThrow(expect.objectContaining({
      name: "MarketplaceRepoNotFoundError",
      message: expect.stringContaining("is not a source checkout: cannot read marketplace manifest"),
      cause: expect.any(MarketplaceError),
    }));
  });

  it("should leave a catalog that breaks a rule to the user, never as a rerun hint", () => {
    const root = checkout();
    write(root, ".claude-plugin/marketplace.json", "{ not json");

    expect(() => resolveMarketplaceRepo(join(root, "plugins/essential"))).toThrow(expect.objectContaining({ name: "MarketplaceError", kind: "invalid" }));
  });

  it("should refuse a plugin folder that is not the marketplace's essential plugin", () => {
    const root = checkout();

    expect(() => resolveMarketplaceRepo(join(root, "plugins/web"))).toThrow(new MarketplaceRepoNotFoundError(`${join(root, "plugins/web")} is not the essential plugin of marketplace ${root}`));
  });
});
