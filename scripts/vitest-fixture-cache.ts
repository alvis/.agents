// provides `fixtureCache`, one temporary directory per vitest run, so specs can build an expensive fixture (a prepared git or jj repository) once per run and copy it per test instead of rebuilding it in every test.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    fixtureCache: string;
  }
}

/**
 * creates the run's fixture cache and provides its path to every spec
 * @param project the vitest project receiving the provided value
 * @returns teardown removing the cache, tolerating its absence
 */
export default function setup(project: TestProject): () => void {
  const cache = realpathSync(mkdtempSync(join(tmpdir(), "vitest-fixture-cache-")));
  project.provide("fixtureCache", cache);

  return () => rmSync(cache, { recursive: true, force: true });
}
