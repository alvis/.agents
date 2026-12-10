import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CASE_TIMEOUT_MS, ensured, fresh, OWN, PREFIX } from "./qmd-index-test-support.ts";

import type { Call } from "./qmd-index-test-support.ts";

const CODE_PATTERN = "**/*.{ts,tsx,js,py,go,rs,sh,bash},**/scripts/!(*.*)";

describe("cmd:qmd-index", { timeout: CASE_TIMEOUT_MS }, () => {
  it("should prefix exactly five collections with the full state-key slug and run qmd from its cache root", () => {
    const sandbox = fresh();

    const run = sandbox.run("ensure");

    expect(run.code).toBe(0);
    expect(run.out.status).toBe("ready");
    expect(run.out.prefix).toBe(PREFIX);
    expect(sandbox.names(run).sort()).toEqual([...OWN].sort());
    const collections = sandbox.qmdState_().collections;
    expect(collections[`${PREFIX}-docs`]).toEqual({
      path: join(sandbox.cache, "qmd/trees", PREFIX),
      pattern: "README.md,docs/**/*.md",
    });
    expect(collections[`${PREFIX}-code`].pattern).toBe(CODE_PATTERN);
    expect(collections[`${PREFIX}-streams`]).toEqual({
      path: join(sandbox.stateRoot, "works"),
      pattern: "**/*.{md,mdcx}",
    });
    expect(collections[`${PREFIX}-history`].pattern).toBe(
      "journals.mdcx,journals/**/*.mdcx,archive/**/*.{md,mdcx}",
    );
    expect(collections[`${PREFIX}-memory`].pattern).toBe(
      "overview.mdcx,environment.mdcx,traps.mdcx,backlogs.mdcx,backlogs/**/*.mdcx",
    );
    expect(existsSync(join(sandbox.cache, "qmd/trees", PREFIX, "docs/guide.md"))).toBe(true);
    expect(sandbox.commands("collection").filter((c) => c.args[1] === "show")).toHaveLength(0);
    expect(sandbox.calls().filter((call) => call.cwd).every((call) => call.cwd === join(sandbox.cache, "qmd"))).toBe(true);
  });

  it("should pin every qmd call, and each embed line, to the global index so a .qmd/index.yml above the cache root is never used", async () => {
    const sandbox = fresh();
    mkdirSync(join(sandbox.home, ".qmd"));
    writeFileSync(join(sandbox.home, ".qmd/index.yml"), "collections: {}\n");

    const run = sandbox.run("ensure");

    expect(run.out.status).toBe("ready");
    await sandbox.waitFor(() => sandbox.embedsDone().length === OWN.length);
    const calls = sandbox.calls().filter((c) => c.cwd);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.pinned)).toBe(true);
    expect(sandbox.commands("embed").every((c) => (c as Call).pinned)).toBe(true);
  });

  it("should create the notion collection only when notion/ exists", () => {
    const sandbox = ensured();
    mkdirSync(join(sandbox.stateRoot, "notion"));
    writeFileSync(join(sandbox.stateRoot, "notion/page.md"), "# Page\n");

    const withNotion = sandbox.run("ensure");

    expect(sandbox.names(withNotion)).toContain(`${PREFIX}-notion`);
    expect(sandbox.qmdState_().contexts[`${PREFIX}-notion`]).toEqual(expect.any(String));

    rmSync(join(sandbox.stateRoot, "notion"), { recursive: true });
    expect(sandbox.names(sandbox.run("ensure"))).not.toContain(`${PREFIX}-notion`);
  });

  it("should change only its own six exact names and ignore similarly named foreign collections", () => {
    const sandbox = fresh();
    sandbox.seedForeign();
    sandbox.seedForeign(`${PREFIX}-types-docs`);

    const first = sandbox.run("ensure");
    const second = sandbox.run("ensure");

    for (const run of [first, second]) {
      expect(sandbox.names(run)).not.toContain(`${PREFIX}-types-docs`);
      expect(sandbox.names(run)).not.toContain("other-repo-docs");
    }
    expect(Object.keys(sandbox.qmdState_().collections)).toContain(`${PREFIX}-types-docs`);
    const touched = sandbox
      .edits()
      .map((c) => (c.args[1] === "add" ? c.args[c.args.indexOf("--name") + 1] : c.args[2]));
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.every((name) => OWN.includes(name) || name === `${PREFIX}-notion`)).toBe(true);
    const contexts = sandbox.commands("context").filter((c) => c.args[1] === "add");
    expect(contexts.every((c) => OWN.some((name) => c.args[2] === `qmd://${name}/`))).toBe(true);
  });

  it("should re-include an excluded collection and replace one whose pattern positively drifted", () => {
    const sandbox = ensured();
    sandbox.setQmdState((state) => {
      state.collections[`${PREFIX}-docs`].include = false;
      state.collections[`${PREFIX}-code`].pattern = "**/*.ts";
    });

    sandbox.run("ensure");

    const state = sandbox.qmdState_();
    expect(state.collections[`${PREFIX}-code`].pattern).toBe(CODE_PATTERN);
    expect(state.collections[`${PREFIX}-docs`].include).toBe(true);
    expect(state.contexts[`${PREFIX}-code`]).toBeTruthy();
  });

  it("should migrate a code collection that still has the pre-shell pattern, with a fresh context", () => {
    const sandbox = ensured();
    sandbox.setQmdState((state) => {
      state.collections[`${PREFIX}-code`].pattern = "**/*.{ts,tsx,js,py,go,rs}";
      state.contexts[`${PREFIX}-code`] = "old text";
    });
    const mark = sandbox.calls().length;

    sandbox.run("ensure");

    const state = sandbox.qmdState_();
    expect(state.collections[`${PREFIX}-code`].pattern).toBe(CODE_PATTERN);
    expect(state.contexts[`${PREFIX}-code`]).not.toBe("old text");
    const removed = sandbox.calls().slice(mark).filter((c) => c.args[0] === "collection" && c.args[1] === "remove");
    expect(removed.map((c) => c.args[2])).toEqual([`${PREFIX}-code`]);
  });

  it("should re-add a collection whose recorded folder no longer exists", () => {
    const sandbox = ensured();
    sandbox.setQmdState((state) => {
      state.collections[`${PREFIX}-docs`].path = join(sandbox.root, "removed");
    });
    const mark = sandbox.calls().length;

    const run = sandbox.run("ensure");

    expect(run.out.status).toBe("ready");
    const changed = sandbox.calls().slice(mark).filter((c) => c.args[0] === "collection" && ["add", "remove"].includes(c.args[1]));
    expect(changed.map((c) => [c.args[1], c.args[1] === "add" ? c.args[c.args.indexOf("--name") + 1] : c.args[2]])).toEqual([
      ["remove", `${PREFIX}-docs`],
      ["add", `${PREFIX}-docs`],
    ]);
  });

  it("should add a context only where the qmd:// entry is missing, whatever its text says", () => {
    const sandbox = ensured();
    sandbox.setQmdState((state) => {
      state.contexts[`${PREFIX}-docs`] = "hand-written text";
    });
    const mark = sandbox.calls().length;

    sandbox.run("ensure");

    expect(sandbox.qmdState_().contexts[`${PREFIX}-docs`]).toBe("hand-written text");
    expect(sandbox.calls().slice(mark).filter((c) => c.args[0] === "context" && c.args[1] === "add")).toHaveLength(0);
  });

  it("should re-add the context of a collection that ends a truncated context listing", () => {
    const sandbox = ensured();
    sandbox.interceptQmd("context", "list", `printf 'Configured Contexts\\n\\n${PREFIX}-docs'; exit 0`);
    const mark = sandbox.calls().length;

    sandbox.run("ensure");

    const added = sandbox.calls().slice(mark).filter((c) => c.args[0] === "context" && c.args[1] === "add");
    expect(added.map((c) => c.args[2])).toEqual(OWN.map((name) => `qmd://${name}/`));
  });

  it("should create every collection when qmd has no config file yet", () => {
    const sandbox = fresh();
    sandbox.interceptQmd("collection", "list", `"${join(sandbox.pkg, "bin/qmd")}" "$@"; status=$?; rm -f "${sandbox.configFile}"; exit $status`);

    const run = sandbox.run("ensure");

    expect(run.out.status).toBe("ready");
    expect(sandbox.names(run)).toEqual(OWN);
  });

  describe("when qmd collection add fails", () => {
    it("should report unavailable when the collection is still missing", () => {
      const sandbox = fresh();
      sandbox.interceptQmd("collection", "add", "echo refused >&2; exit 1");

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/collection add .* failed: refused/);
      expect(sandbox.commands("update")).toHaveLength(0);
    });

    it("should carry on when a concurrent run added the collection first", () => {
      const sandbox = fresh();
      sandbox.interceptQmd("collection", "add", `"${join(sandbox.pkg, "bin/qmd")}" "$@"; exit 1`);

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("ready");
      expect(sandbox.names(run)).toEqual(OWN);
    });
  });
});
