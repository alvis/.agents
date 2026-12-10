import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CASE_TIMEOUT_MS, ensured, fresh, OWN, PREFIX } from "./qmd-index-test-support.ts";

import type { Sandbox } from "./qmd-index-test-support.ts";

/** the collection adds and removes logged after the given call count */
function editsSince(sandbox: Sandbox, mark: number): unknown[] {
  return sandbox.calls().slice(mark).filter((c) => c.args[0] === "collection" && ["add", "remove"].includes(c.args[1]));
}

describe("cmd:qmd-index", { timeout: CASE_TIMEOUT_MS }, () => {
  it.each([
    ["the home folder", {}, ".config/qmd"],
    ["XDG_CONFIG_HOME", { XDG_CONFIG_HOME: "xdg" }, "xdg/qmd"],
  ])("should fall back to %s for qmd's config, and to the home cache, when the qmd and XDG variables are empty", (_name, extra, config) => {
    const sandbox = fresh();
    const configHome = "XDG_CONFIG_HOME" in extra ? { XDG_CONFIG_HOME: join(sandbox.home, extra.XDG_CONFIG_HOME) } : { XDG_CONFIG_HOME: "" };

    const run = sandbox.run("ensure", { XDG_CACHE_HOME: "", INDEX_PATH: "", QMD_CONFIG_DIR: "", ...configHome });

    expect(run.out.status).toBe("ready");
    expect(sandbox.commands("createStore")[0]?.sdk).toEqual({
      args: undefined,
      dbPath: join(sandbox.cache, "qmd/index.sqlite"),
      configPath: join(sandbox.home, config, "index.yml"),
    });
    expect(new Set(sandbox.commands("--help").map((c) => c.cwd))).toEqual(new Set([join(sandbox.cache, "qmd")]));
  });

  it("should find the qmd package past PATH entries that hold no qmd, including an empty one", () => {
    const sandbox = ensured();
    const mark = sandbox.calls().length;

    const run = sandbox.run("ensure", { PATH: `:${sandbox.shim}:${sandbox.bin}:/usr/bin:/bin` });

    expect(run.out.status).toBe("ready");
    expect(sandbox.calls().slice(mark).filter((c) => c.args[0] === "update")).toHaveLength(1);
  });

  it("should update through the SDK with only this repository's collections, on the same index and config paths, unblocked by another repository's commands", () => {
    const sandbox = fresh();
    sandbox.seedForeign("other-repo-docs", { update: "git pull" });
    sandbox.seedForeign(`${PREFIX}-types-docs`, { processor: "./convert.sh" });

    const run = sandbox.run("ensure");

    expect(run.out.status).toBe("ready");
    const updates = sandbox.commands("update");
    expect(updates).toHaveLength(1);
    expect(updates[0].sdk?.update?.collections.sort()).toEqual([...OWN].sort());
    expect(updates[0].sdk?.options).toEqual({
      dbPath: join(sandbox.cache, "qmd/index.sqlite"),
      configPath: join(sandbox.home, ".config/qmd/index.yml"),
    });
    expect(sandbox.commands("update-cli")).toHaveLength(0);
  });

  describe("when the update cannot run", () => {
    it("should refuse to update and name each of our collections that has an update hook or a processor command", () => {
      const sandbox = ensured();
      sandbox.setQmdState((state) => {
        Object.assign(state.collections[`${PREFIX}-streams`], { update: "git pull" });
        Object.assign(state.collections[`${PREFIX}-memory`], { processor: "./convert.sh" });
      });
      const mark = sandbox.calls().length;

      const run = sandbox.run("ensure");

      expect(run.code).toBe(0);
      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toEqual(expect.stringContaining(`${PREFIX}-streams`));
      expect(run.out.reason).toEqual(expect.stringContaining(`${PREFIX}-memory`));
      expect(sandbox.calls().slice(mark).filter((c) => c.args[0] === "update")).toHaveLength(0);
      expect(editsSince(sandbox, mark)).toHaveLength(0);
    });

    it("should report unavailable when the qmd package has no SDK", () => {
      const sandbox = ensured();
      rmSync(join(sandbox.pkg, "dist/index.js"));

      const run = sandbox.run("ensure");

      expect(run.code).toBe(0);
      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/SDK not found/);
    });

    it("should report unavailable when node is not installed", () => {
      const sandbox = ensured();
      rmSync(join(sandbox.shim, "node"));

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/node is not installed/);
    });

    it("should report unavailable when the SDK update fails", () => {
      const sandbox = ensured();

      const { code, out } = sandbox.run("ensure", { FAKE_QMD_FAIL: "update" });

      expect(code).toBe(0);
      expect(out.status).toBe("unavailable");
      expect(out.reason).toMatch(/update failed/);
    });

    it("should report unavailable, and free the lock, when the update outlasts its timeout", () => {
      const sandbox = ensured();
      const mark = sandbox.calls().length;

      const timedOut = sandbox.run("ensure", { QMD_UPDATE_TIMEOUT_MS: "200", FAKE_UPDATE_HOLD: "5000" });
      const next = sandbox.run("ensure");

      expect(timedOut.out).toEqual({ status: "unavailable", mode: null, reason: expect.stringMatching(/^qmd update failed: timed out/) });
      expect(sandbox.calls().slice(mark).filter((c) => c.args[0] === "update-end")).toHaveLength(1);
      expect(next.out.status).toBe("ready");
    });

    it.each([
      ["prints only to stdout", "#!/bin/sh\necho 'update refused'\nexit 1\n", /^qmd update failed: update refused$/],
      ["prints nothing", "#!/bin/sh\nexit 1\n", /^qmd update failed: $/],
      ["cannot start", "#!/etc/hosts\n", /^qmd update failed: .*EACCES/],
    ])("should report unavailable with node's detail when node %s", (_name, script, reason) => {
      const sandbox = ensured();
      rmSync(join(sandbox.shim, "node"));
      writeFileSync(join(sandbox.shim, "node"), script, { mode: 0o755 });

      const { code, out } = sandbox.run("ensure");

      expect(code).toBe(0);
      expect(out.status).toBe("unavailable");
      expect(out.reason).toMatch(reason);
    });
  });
});
