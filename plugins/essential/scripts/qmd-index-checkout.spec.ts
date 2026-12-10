import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { CASE_TIMEOUT_MS, ensured, fresh, OWN, PREFIX } from "./qmd-index-test-support.ts";

import type { Sandbox } from "./qmd-index-test-support.ts";

describe("cmd:qmd-index", { timeout: CASE_TIMEOUT_MS }, () => {
  it("should give the same collections from a second checkout of the repository", () => {
    const sandbox = ensured();
    const other = join(sandbox.root, "second");
    expect(spawnSync("git", ["clone", "-q", sandbox.repo, other]).status).toBe(0);
    spawnSync("git", ["-C", other, "remote", "set-url", "origin", "https://github.com/alvis/.agents.git"]);
    spawnSync("git", ["-C", other, "update-ref", "refs/remotes/origin/main", sandbox.git("rev-parse", "HEAD")]);
    spawnSync("git", ["-C", other, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    const mark = sandbox.calls().length;

    const second = sandbox.run("ensure", {}, other);

    expect(sandbox.names(second).sort()).toEqual([...OWN].sort());
    expect(sandbox.calls().slice(mark).filter((c) => c.args[0] === "collection" && c.args[1] === "add")).toHaveLength(0);
  });

  it("should export through jj's own git root with --ignore-working-copy when the resolver says jj", () => {
    const sandbox = fresh();
    const jjLog = join(sandbox.root, "jj.log");
    writeFileSync(
      join(sandbox.bin, "jj"),
      `#!/bin/sh\necho "$@" >> ${jjLog}\necho ${join(sandbox.repo, ".git")}\n`,
      { mode: 0o755 },
    );
    const stub = sandbox.stubbed({
      status: "resolved",
      vcs: "jj",
      state_key: "github.com/alvis/.agents",
      state_root: sandbox.stateRoot,
      durable_root: join(sandbox.root, "jj-workspace"),
    });
    mkdirSync(join(sandbox.root, "jj-workspace"));

    const run = sandbox.run("ensure", {}, sandbox.repo, stub);

    expect(run.out.status).toBe("ready");
    expect(readFileSync(jjLog, "utf8").trim()).toBe("--ignore-working-copy git root");
    expect(existsSync(join(sandbox.trees, PREFIX, "docs/guide.md"))).toBe(true);
  });

  it("should refuse an unrelated parent repository when git's toplevel differs from the resolved checkout", () => {
    const sandbox = fresh();
    const nested = join(sandbox.repo, "src");
    const stub = sandbox.stubbed({
      status: "resolved",
      vcs: "git",
      state_key: "github.com/alvis/.agents",
      state_root: sandbox.stateRoot,
      durable_root: nested,
    });

    const run = sandbox.run("ensure", {}, nested, stub);

    expect(run.code).toBe(0);
    expect(run.out.status).toBe("unavailable");
    expect(run.out.reason).toMatch(/differs from the resolved checkout/);
    expect(existsSync(join(sandbox.trees, PREFIX))).toBe(false);
    expect(sandbox.edits()).toHaveLength(0);
  });

  describe("when the checkout cannot be identified", () => {
    it("should report unavailable when the resolver prints no JSON", () => {
      const sandbox = fresh();
      const stub = sandbox.stubbed({});
      writeFileSync(join(dirname(stub), "resolve-state-workspace"), "#!/bin/sh\necho not json\n", { mode: 0o755 });

      const run = sandbox.run("ensure", {}, sandbox.repo, stub);

      expect(run.code).toBe(0);
      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/resolver/);
      expect(sandbox.calls()).toHaveLength(0);
    });

    it.each([
      ["a failed status without an error", { status: "remote_required" }, /remote_required/],
      ["a resolved answer without the state identity", { status: "resolved", vcs: "git", state_key: "github.com/alvis/.agents" }, /omitted/],
      ["a state key with no letters or digits", { status: "resolved", vcs: "git", state_key: "/./", state_root: "/s", durable_root: "/d" }, /empty prefix/],
    ])("should report unavailable for %s and run no qmd", (_name, answer, reason) => {
      const sandbox = fresh();

      const run = sandbox.run("ensure", {}, sandbox.repo, sandbox.stubbed(answer));

      expect(run.code).toBe(0);
      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(reason);
      expect(sandbox.calls()).toHaveLength(0);
    });

    it.each([
      ["jj finds no git repository behind the workspace", "jj", /jj reports no git/],
      ["the resolved git checkout is not a worktree", "git", /not inside a git worktree/],
    ])("should report unavailable and export nothing when %s", (_name, vcs, reason) => {
      const sandbox = fresh();
      writeFileSync(join(sandbox.bin, "jj"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const outside = join(sandbox.root, "outside");
      mkdirSync(outside);
      const stub = sandbox.stubbed({
        status: "resolved",
        vcs,
        state_key: "github.com/alvis/.agents",
        state_root: sandbox.stateRoot,
        durable_root: outside,
      });

      const run = sandbox.run("ensure", {}, outside, stub);

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(reason);
      expect(existsSync(join(sandbox.trees, PREFIX))).toBe(false);
    });
  });

  it("should export again only when the default branch moves", () => {
    const sandbox = fresh();
    const tree = join(sandbox.trees, PREFIX);
    const first = sandbox.run("ensure");
    writeFileSync(join(tree, "marker"), "kept while the export stands");

    const unchanged = sandbox.run("ensure");
    expect(unchanged.out.sha).toBe(first.out.sha);
    expect(existsSync(join(tree, "marker"))).toBe(true);

    // a local commit that origin/HEAD has not reached is not exported
    sandbox.commitFile("docs/local.md", "# Local\n");
    sandbox.run("ensure");
    expect(existsSync(join(tree, "docs/local.md"))).toBe(false);
    expect(existsSync(join(tree, "marker"))).toBe(true);

    const moved = sandbox.publishHead();
    const after = sandbox.run("ensure");
    expect(after.out.sha).toBe(moved);
    expect(moved).not.toBe(first.out.sha);
    expect(existsSync(join(tree, "docs/local.md"))).toBe(true);
    expect(existsSync(join(tree, "marker"))).toBe(false);
    expect(sandbox.commands("update")).toHaveLength(4);
  });

  it("should remove leftover staging directories while holding the lock", () => {
    const sandbox = ensured();
    mkdirSync(join(sandbox.trees, `${PREFIX}.staging-99999`), { recursive: true });
    writeFileSync(join(sandbox.trees, `${PREFIX}.staging-99999.tar`), "x");

    sandbox.run("ensure");

    expect(readdirSync(sandbox.trees).filter((entry) => entry.includes(".staging-"))).toEqual([]);
  });

  describe("when the checkout cannot be exported", () => {
    it.each([
      ["git archive", "git", (sandbox: Sandbox) => `for a; do [ "$a" = archive ] && { echo refused >&2; exit 1; }; done\nexec "${realpathSync(join(sandbox.shim, "git"))}" "$@"`],
      ["tar", "tar", () => "echo refused >&2; exit 1"],
    ])("should report unavailable and leave no staging behind when %s fails", (_name, tool, body) => {
      const sandbox = fresh();
      writeFileSync(join(sandbox.bin, tool), `#!/bin/sh\n${body(sandbox)}\n`, { mode: 0o755 });

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/failed: refused/);
      expect(readdirSync(sandbox.trees).filter((entry) => entry.startsWith(PREFIX))).toEqual([]);
      expect(sandbox.edits()).toHaveLength(0);
    });

    it("should report unavailable when origin/HEAD is not set, and never fetch", () => {
      const sandbox = fresh();
      sandbox.git("symbolic-ref", "--delete", "refs/remotes/origin/HEAD");

      const { code, out } = sandbox.run("ensure");

      expect(code).toBe(0);
      expect(out.status).toBe("unavailable");
      expect(out.reason).toMatch(/origin\/HEAD/);
    });

    it("should report unavailable when the repository has no network remote", () => {
      const sandbox = fresh();
      sandbox.git("remote", "remove", "origin");

      const { code, out } = sandbox.run("ensure");

      expect(code).toBe(0);
      expect(out.status).toBe("unavailable");
    });

    it("should report an unexpected failure as unavailable when the lock cannot be created", () => {
      const sandbox = fresh();
      const stub = sandbox.stubbed({
        status: "resolved",
        vcs: "git",
        state_key: "a".repeat(300),
        state_root: sandbox.stateRoot,
        durable_root: sandbox.repo,
      });

      const run = sandbox.run("ensure", {}, sandbox.repo, stub);

      expect(run.code).toBe(0);
      expect(run.out).toEqual({ status: "unavailable", mode: null, reason: expect.stringMatching(/^unexpected failure: /) });
    });
  });
});
