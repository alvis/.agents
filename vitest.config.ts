// the repository's only test configuration. it exists for two reasons. first,
// so that mock cleanup is a property of the runner rather than a line every
// spec has to remember: `coding:standards/testing` (TST-MOCK-10) bans
// hand-written `vi.restoreAllMocks()` and `mockRestore()` hooks, because a spec
// that forgets one leaks a live spy into the next file and the failure surfaces
// somewhere else entirely. second, so that specs load the same Bun versioned
// imports, such as `zod@4.6.7`, that the scripts load at runtime.
//
// there is no package.json and no node_modules here — vitest arrives through
// `bunx --bun vitest@^4.0.0 run`, the single command ci runs — so this file
// cannot import `defineConfig` from "vitest/config". a plain object is the
// whole contract.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

// matches a bare specifier pinned to a version, such as `zod@4.6.7` or
// `@google/genai@1`: the form Bun installs on first use.
const VERSIONED_SPECIFIER = /^(?:@[^/@]+\/)?[^/@]+@[^/]+$/;

// matches any bare package specifier, versioned or not, with or without a
// subpath.
const BARE_SPECIFIER = /^(?:@[^/@.][^/@]*\/)?[^/@.][^/@]*(?:@[^/]+)?(?:\/.*)?$/;

// the root directory of every package Bun installed for a test, so that the
// package's own imports, which Bun resolves from its declared dependencies,
// go through Bun as well.
const bunPackageRoots = new Set<string>();

function packageRootOf(file: string): string {
  let directory = dirname(file);
  while (!existsSync(join(directory, "package.json"))) {
    const parent = dirname(directory);
    if (parent === directory) return dirname(file);
    directory = parent;
  }
  return directory;
}

function isInsideBunPackage(importer: string): boolean {
  for (const root of bunPackageRoots) {
    if (importer.startsWith(`${root}/`)) return true;
  }
  return false;
}

export default {
  // Bun auto-installs a versioned import only when forced or when no
  // `node_modules` directory sits above the importing file. the root
  // `bunfig.toml` forces it for this runner, and every Essential entry point
  // forces it itself (plugins/essential/references/state-model.md#runtime).
  // vite's default cache directory is `node_modules/.vite` at the root, so the
  // cache lives in the OS temporary directory instead, leaving a script that
  // does not force auto-install runnable from the checkout.
  cacheDir: join(tmpdir(), "agents-vitest-cache"),
  plugins: [
    {
      // vite resolves imports itself and does not understand versioned
      // specifiers, so hand each one to Bun's resolver, which installs it on
      // first use, along with every bare import made from inside a package Bun
      // installed. a specifier Bun cannot resolve falls through to vite, which
      // keeps `vi.mock` of an uninstallable package working.
      name: "bun-versioned-imports",
      enforce: "pre",
      resolveId(id: string, importer?: string) {
        if (importer === undefined) return null;
        const handled =
          VERSIONED_SPECIFIER.test(id) ||
          (BARE_SPECIFIER.test(id) && isInsideBunPackage(importer));
        if (!handled) return null;
        try {
          const resolved = Bun.resolveSync(id, dirname(importer));
          if (!resolved.startsWith("node:")) {
            bunPackageRoots.add(packageRootOf(resolved));
          }
          return resolved;
        } catch {
          return null;
        }
      },
    },
  ],
  resolve: {
    alias: {
      // the one copy of the fixture-cache helpers, shared by specs in every
      // plugin without a relative path out of the plugin
      "#fixture-template": join(import.meta.dirname, "scripts/fixture-template.ts"),
    },
  },
  test: {
    // vitest's defaults plus jj's own directory: `jj run` keeps whole working
    // copies under `.jj/run/`, whose specs would otherwise run again.
    exclude: ["**/node_modules/**", "**/.git/**", "**/.jj/**"],
    // one temporary directory per run for fixtures too slow to build per test,
    // such as prepared git and jj repositories; specs read it with `inject`.
    globalSetup: ["scripts/vitest-fixture-cache.ts"],
    // return every `vi.spyOn` target to its original before each test. no spec
    // installs a spy at file scope, so nothing depends on one outliving the
    // test that made it.
    restoreMocks: true,
    // and clear every `vi.fn()` call log and implementation the same way.
    mockReset: true,
    // the same guarantee for the two stub families. no spec calls
    // `vi.stubGlobal` today — that setting is here so the first one cannot
    // leak into the next file.
    unstubGlobals: true,
    unstubEnvs: true,
  },
};
