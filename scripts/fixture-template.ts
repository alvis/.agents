// shares one prepared fixture tree per vitest run: the first test to ask builds it into the run's fixture cache (scripts/vitest-fixture-cache.ts), and every test copies it, so a fixture that costs real subprocess runs is built once per run rather than once per test. specs in any plugin import it as `#fixture-template`, an alias vitest.config.ts defines, so no plugin keeps a copy.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, inject } from "vitest";

/**
 * returns the prepared tree for key, building it on first use in this run
 * @param key name identifying the tree's shape, unique per distinct build
 * @param build fills an empty staging directory with the tree; the directory is renamed afterwards, so any absolute path the build records names a folder that no longer exists
 * @returns the cached tree's directory, never to be modified
 */
export function preparedTemplate(key: string, build: (directory: string) => void): string {
  const cache = inject("fixtureCache");
  if (cache === undefined) throw new Error("fixtureCache is not provided: vitest.config.ts must list scripts/vitest-fixture-cache.ts in globalSetup");
  const template = join(cache, key);
  if (existsSync(template)) return template;
  const staging = mkdtempSync(join(cache, `${key}.staging-`));
  build(staging);
  try {
    renameSync(staging, template);
  } catch (error) {
    // another spec file built the same tree first; keep its copy
    if (!existsSync(template)) throw error;
    rmSync(staging, { recursive: true, force: true });
  }

  return template;
}

/**
 * copies a prepared tree into an existing directory, keeping symlinks, modes, and timestamps
 * @param template the prepared tree
 * @param destination the directory receiving its contents
 */
export function copyTemplate(template: string, destination: string): void {
  const copied = spawnSync("cp", ["-RPp", `${template}/.`, destination], { encoding: "utf8" });
  expect(copied.status, copied.stderr).toBe(0);
}
