import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  Harness,
  identity,
  jsonText,
  validator,
} from "./scoped-save-harness.ts";

describe("centralized workspace saving", () => {
  // The file's first test pays the validator's cold start (Bun compiles its FFI
  // helper); on hosted macOS under the full suite that exceeded the 5s default
  // twice, so the raise lives on this test alone.
  it("should reject a repository without a network remote and a failed resolver", () => {
    const fixture = new Harness("linked-git");
    try {
      writeFileSync(join(fixture.repo, "src.txt"), "selected edit\n");
      const scope = fixture.scope(
        [["src.txt", "child-manifest:source"]],
        ["src.txt"],
      );
      fixture.git("remote", "remove", "origin");

      const unlocated = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
        },
        false,
      );

      expect(unlocated.result.status).toBe(2);
      expect(unlocated.output.error).toEqual(
        expect.stringContaining("state resolver failed"),
      );
      fixture.git("remote", "add", "origin", "git@github.com:Test/Repo.git");
      const failedResolver = join(realpathSync(fixture.root), "failed-resolver");
      writeFileSync(failedResolver, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const failed = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
          "--state-resolver": failedResolver,
        },
        false,
      );

      expect(failed.result.status).toBe(2);
      expect(failed.output.error).toEqual(
        expect.stringContaining("state resolver failed"),
      );
    } finally {
      fixture.close();
    }
  }, 30_000);

  it("should reject ignored jj publication paths", () => {
    const fixture = new Harness("jj");
    try {
      writeFileSync(join(fixture.repo, ".gitignore"), "ignored.txt\n");
      writeFileSync(join(fixture.repo, "ignored.txt"), "excluded by policy\n");
      const scope = fixture.scope(
        [["ignored.txt", "child-manifest:source"]],
        ["ignored.txt"],
      );

      const result = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
        },
        false,
      );

      expect(result.result.status).toBe(2);
      expect(result.output.error).toEqual(expect.stringContaining("ignored"));
    } finally {
      fixture.close();
    }
  });

  // real jj subprocesses exceed the default deadline during full-suite contention
  it("should reject a jj operation changed after manifest sealing", () => {
    const fixture = new Harness("jj");
    try {
      writeFileSync(join(fixture.repo, "src.txt"), "selected edit\n");
      const manifest = fixture.build(
        fixture.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
      );
      fixture.jj("describe", "-m", "feat: concurrent description");

      const result = fixture.preflight(manifest, false);

      expect(result.result.status).toBe(2);
      expect(result.output.error).toEqual(
        expect.stringContaining("identity changed after manifest sealing"),
      );
    } finally {
      fixture.close();
    }
  }, 30_000);

  it("should reject jj merges with multiple parents or unresolved conflicts", () => {
    const fixture = new Harness("jj");
    try {
      writeFileSync(join(fixture.repo, "src.txt"), "left version\n");
      fixture.jj("commit", "-m", "test: left branch");
      const left = fixture
        .jj("log", "--no-graph", "-r", "@-", "-T", "commit_id")
        .stdout.trim();
      fixture.jj("new", fixture.baseRev);
      writeFileSync(join(fixture.repo, "src.txt"), "right version\n");
      fixture.jj("commit", "-m", "test: right branch");
      const right = fixture
        .jj("log", "--no-graph", "-r", "@-", "-T", "commit_id")
        .stdout.trim();
      fixture.jj("new", left, right);
      const scope = fixture.scope(
        [["src.txt", "child-manifest:source"]],
        ["src.txt"],
      );

      const conflict = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
        },
        false,
      );

      expect(conflict.result.status).toBe(2);
      expect(conflict.output.error).toEqual(
        expect.stringContaining("unresolved conflicts"),
      );
      writeFileSync(join(fixture.repo, "src.txt"), "resolved merge\n");
      const resolvedScope = fixture.scope(
        [["src.txt", "child-manifest:source"]],
        ["src.txt"],
      );
      const multiparent = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": resolvedScope,
        },
        false,
      );

      expect(multiparent.result.status).toBe(2);
      expect(multiparent.output.error).toEqual(
        expect.stringContaining(
          "cannot capture complete jj working-copy identity",
        ),
      );
    } finally {
      fixture.close();
    }
  }, 30_000);

  it("should reject physical files omitted by jj snapshot policy", () => {
    const fixture = new Harness("jj");
    try {
      fixture.jj("config", "set", "--repo", "snapshot.auto-track", "none()");
      writeFileSync(join(fixture.repo, "new.txt"), "not snapshotted\n");
      const scope = fixture.scope(
        [["new.txt", "child-manifest:new-source"]],
        ["new.txt"],
      );

      const result = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
        },
        false,
      );

      expect(result.result.status).toBe(2);
      expect(result.output.error).toEqual(
        expect.stringMatching(/snapshot|physical|omitted/),
      );
      expect(readFileSync(join(fixture.repo, "new.txt"), "utf8")).toBe(
        "not snapshotted\n",
      );
    } finally {
      fixture.close();
    }
  });

  it("should reject excluded jj source changes after preflight", () => {
    const fixture = new Harness("jj");
    try {
      writeFileSync(join(fixture.repo, "src.txt"), "selected edit\n");
      writeFileSync(join(fixture.repo, "developer.txt"), "excluded edit\n");
      const manifest = fixture.build(
        fixture.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
      );
      const preflight = fixture.preflight(manifest).output;
      fixture.jj("split", "-m", "feat: save workspace scope", "src.txt");
      const saved = fixture
        .jj(
          "log",
          "--ignore-working-copy",
          "--no-graph",
          "-r",
          "@-",
          "-T",
          "commit_id",
        )
        .stdout.trim();
      writeFileSync(join(fixture.repo, "developer.txt"), "excluded changed\n");

      const result = fixture.verify(manifest, preflight, saved, false);

      expect(result.result.status).toBe(2);
      expect(result.output.error).toEqual(
        expect.stringMatching(/non.selected|excluded|preserv/),
      );
      expect(readFileSync(join(fixture.repo, "developer.txt"), "utf8")).toBe(
        "excluded changed\n",
      );
    } finally {
      fixture.close();
    }
  }, 30_000);

  it("should reject a fabricated local work root and mismatched work identity", () => {
    const fixture = new Harness("linked-git");
    try {
      writeFileSync(join(fixture.repo, "src.txt"), "selected edit\n");
      const scope = fixture.scope(
        [["src.txt", "child-manifest:source"]],
        ["src.txt"],
      );
      const localRoot = join(fixture.repo, "works/scoped-save");
      mkdirSync(localRoot, { recursive: true });

      const wrongRoot = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": localRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
        },
        false,
      );

      expect({
        code: wrongRoot.result.status,
        status: wrongRoot.output.status,
      }).toEqual({ code: 2, status: "blocked_scope" });
      expect(wrongRoot.output.error).toEqual(
        expect.stringMatching(/work.root|resolver/i),
      );
      const request = JSON.parse(readFileSync(scope, "utf8"));
      writeFileSync(
        scope,
        JSON.stringify({ ...request, work_id: "another-work" }),
      );
      const wrongId = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
        },
        false,
      );

      expect({
        code: wrongId.result.status,
        status: wrongId.output.status,
      }).toEqual({ code: 2, status: "blocked_scope" });
      expect(wrongId.output.error).toEqual(
        expect.stringMatching(/work.root|work.id|resolver/i),
      );
    } finally {
      fixture.close();
    }
  });

  it("should reject central artifact traversal and symlink outputs without touching their targets", () => {
    const fixture = new Harness("linked-git");
    try {
      writeFileSync(join(fixture.repo, "src.txt"), "selected edit\n");
      const scope = fixture.scope(
        [["src.txt", "child-manifest:source"]],
        ["src.txt"],
      );
      const request = JSON.parse(readFileSync(scope, "utf8"));
      writeFileSync(
        scope,
        JSON.stringify({
          ...request,
          generated_file_manifests: [
            "artifacts/children/nested/../coding.json",
          ],
        }),
      );

      const traversal = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
        },
        false,
      );

      expect({
        code: traversal.result.status,
        status: traversal.output.status,
      }).toEqual({ code: 2, status: "blocked_scope" });
      expect(traversal.output.error).toEqual(
        expect.stringContaining("not lexically normalized"),
      );
      writeFileSync(scope, JSON.stringify(request));
      const target = join(fixture.root, "outside");
      mkdirSync(target);
      writeFileSync(join(target, "sentinel"), "untouched\n");
      symlinkSync(
        target,
        join(fixture.workRoot, "artifacts/history/save-manifests"),
      );
      const symlink = fixture.helper(
        "build",
        {
          "--repo": fixture.repo,
          "--work-root": fixture.workRoot,
          "--base-rev": fixture.baseRev,
          "--scope": scope,
        },
        false,
      );

      expect({
        code: symlink.result.status,
        status: symlink.output.status,
      }).toEqual({ code: 2, status: "blocked_scope" });
      expect(symlink.output.error).toEqual(
        expect.stringContaining(
          "cannot open safe artifacts directory component",
        ),
      );
      expect(readFileSync(join(target, "sentinel"), "utf8")).toBe(
        "untouched\n",
      );
    } finally {
      fixture.close();
    }
  });

  it("should reject stale central producer receipts and a different source workspace", () => {
    const fixture = new Harness("linked-git");
    try {
      writeFileSync(join(fixture.repo, "src.txt"), "selected edit\n");
      const manifest = fixture.build(
        fixture.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
      );
      const wrongSource = fixture.helper(
        "preflight",
        {
          "--repo": fixture.primaryRepo,
          "--manifest": jsonText(manifest, "manifest_path"),
          "--manifest-sha256": jsonText(manifest, "manifest_sha256"),
        },
        false,
      );
      expect({
        code: wrongSource.result.status,
        status: wrongSource.output.status,
      }).toEqual({ code: 2, status: "blocked_scope" });
      const receipt = join(fixture.workRoot, "artifacts/children/coding.json");
      writeFileSync(receipt, `${readFileSync(receipt, "utf8")} `);

      const stale = fixture.preflight(manifest, false);

      expect({
        code: stale.result.status,
        status: stale.output.status,
      }).toEqual({ code: 2, status: "blocked_scope" });
      expect(stale.output.error).toEqual(expect.stringContaining("receipt"));
    } finally {
      fixture.close();
    }
  });

  it.each(["jj", "jj-uncolocated"] as const)("should save a %s workspace against its own parent without changing the primary checkout", (workspace) => {
    const fixture = new Harness(workspace);
    try {
      writeFileSync(
        join(fixture.primaryRepo, "developer.txt"),
        "primary staged\n",
      );
      const staged = spawnSync(
        "git",
        ["-C", fixture.primaryRepo, "add", "developer.txt"],
        { encoding: "utf8" },
      );
      expect(staged.status, staged.stderr).toBe(0);
      writeFileSync(
        join(fixture.primaryRepo, "developer.txt"),
        "primary unstaged\n",
      );
      const primary = {
        head: spawnSync(
          "git",
          ["-C", fixture.primaryRepo, "rev-parse", "HEAD"],
          { encoding: "utf8" },
        ).stdout.trim(),
        index: readFileSync(join(fixture.primaryRepo, ".git/index")),
        bytes: readFileSync(join(fixture.primaryRepo, "developer.txt")),
      };
      expect(primary.head).not.toBe(fixture.baseRev);
      writeFileSync(join(fixture.repo, "src.txt"), "selected jj edit\n");
      chmodSync(join(fixture.repo, "src.txt"), 0o755);
      unlinkSync(join(fixture.repo, "tests.txt"));
      writeFileSync(join(fixture.repo, "developer.txt"), "excluded jj edit\n");
      const excluded = readFileSync(join(fixture.repo, "developer.txt"));

      const manifest = fixture.build(
        fixture.scope(
          [
            ["src.txt", "child-manifest:source"],
            ["tests.txt", "child-manifest:deleted-test"],
          ],
          ["src.txt", "tests.txt"],
        ),
      );
      const preflight = fixture.preflight(manifest).output;
      fixture.jj(
        "split",
        "-m",
        "feat: save workspace scope",
        "src.txt",
        "tests.txt",
      );
      const saved = fixture
        .jj(
          "log",
          "--ignore-working-copy",
          "--no-graph",
          "-r",
          "@-",
          "-T",
          "commit_id",
        )
        .stdout.trim();
      const verified = fixture.verify(manifest, preflight, saved).output;

      expect(verified).toMatchObject({
        status: "pass",
        non_selected_preserved: true,
      });
      expect({
        head: spawnSync(
          "git",
          ["-C", fixture.primaryRepo, "rev-parse", "HEAD"],
          { encoding: "utf8" },
        ).stdout.trim(),
        index: readFileSync(join(fixture.primaryRepo, ".git/index")),
        bytes: readFileSync(join(fixture.primaryRepo, "developer.txt")),
      }).toEqual(primary);
      expect(readFileSync(join(fixture.repo, "developer.txt"))).toEqual(
        excluded,
      );
      expect(fixture.jj("file", "show", "-r", saved, "src.txt").stdout).toBe(
        "selected jj edit\n",
      );
    } finally {
      fixture.close();
    }
  }, 30_000);

  it("should save a linked Git scope while preserving primary and excluded source changes", () => {
    const fixture = new Harness("linked-git");
    try {
      writeFileSync(
        join(fixture.primaryRepo, "developer.txt"),
        "primary staged\n",
      );
      const staged = spawnSync(
        "git",
        ["-C", fixture.primaryRepo, "add", "developer.txt"],
        { encoding: "utf8" },
      );
      expect(staged.status, staged.stderr).toBe(0);
      writeFileSync(
        join(fixture.primaryRepo, "developer.txt"),
        "primary unstaged\n",
      );
      const primary = {
        head: spawnSync(
          "git",
          ["-C", fixture.primaryRepo, "rev-parse", "HEAD"],
          { encoding: "utf8" },
        ).stdout.trim(),
        index: readFileSync(join(fixture.primaryRepo, ".git/index")),
        bytes: readFileSync(join(fixture.primaryRepo, "developer.txt")),
      };
      writeFileSync(join(fixture.repo, "src.txt"), "selected edit\n");
      writeFileSync(join(fixture.repo, "developer.txt"), "source staged\n");
      fixture.git("add", "developer.txt");
      writeFileSync(join(fixture.repo, "developer.txt"), "source unstaged\n");
      const excluded = {
        staged: fixture.git("show", ":developer.txt").stdout,
        bytes: readFileSync(join(fixture.repo, "developer.txt")),
      };

      const manifest = fixture.build(
        fixture.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
      );
      const preflight = fixture.preflight(manifest).output;
      const saved = fixture.commitSelected(
        preflight,
        "feat: save linked scope",
      );
      const verified = fixture.verify(manifest, preflight, saved).output;

      expect(verified).toMatchObject({
        status: "pass",
        non_selected_preserved: true,
      });
      expect({
        head: spawnSync(
          "git",
          ["-C", fixture.primaryRepo, "rev-parse", "HEAD"],
          { encoding: "utf8" },
        ).stdout.trim(),
        index: readFileSync(join(fixture.primaryRepo, ".git/index")),
        bytes: readFileSync(join(fixture.primaryRepo, "developer.txt")),
      }).toEqual(primary);
      expect({
        staged: fixture.git("show", ":developer.txt").stdout,
        bytes: readFileSync(join(fixture.repo, "developer.txt")),
      }).toEqual(excluded);
      expect(fixture.git("show", `${saved}:src.txt`).stdout).toBe(
        "selected edit\n",
      );
    } finally {
      fixture.close();
    }
  }, 30_000);
});
