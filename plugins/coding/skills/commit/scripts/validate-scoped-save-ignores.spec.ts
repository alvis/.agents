import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { Harness } from "./scoped-save-harness.ts";

describe("ignored directories in centralized jj workspaces", () => {
  it(
    "should save selected files with an unreadable ignored cache in the active workspace",
    () => {
      const fixture = new Harness("jj");
      const cache = join(fixture.repo, "cache");
      try {
        writeFileSync(join(dirname(cache), ".gitignore"), "cache/\n");
        mkdirSync(cache);
        writeFileSync(join(cache, "entry.txt"), "ignored cache\n");
        chmodSync(cache, 0o000);
        expect(() => readdirSync(cache)).toThrow(/EACCES/);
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
        expect(fixture.verify(manifest, preflight, saved).output).toMatchObject(
          { status: "pass", non_selected_preserved: true },
        );
      } finally {
        try {
          chmodSync(cache, 0o755);
        } finally {
          fixture.close();
        }
      }
    },
    // Real Git/jj subprocesses need the existing native integration budget.
    30_000,
  );
});

describe("ignore exceptions in centralized jj workspaces", () => {
  it.each(["negated", "tracked"] as const)(
    "should reject changes to an active workspace %s file after saving",
    (kind: "negated" | "tracked") => {
      const fixture = new Harness("jj", kind === "tracked");
      try {
        const root = fixture.repo;
        const retained = join(
          root,
          kind === "negated" ? "ignored/keep.txt" : "cache/entry.txt",
        );
        mkdirSync(dirname(retained), { recursive: true });
        writeFileSync(
          join(root, ".gitignore"),
          kind === "negated"
            ? "ignored/*\n!ignored/keep.txt\n"
            : "cache/\n",
        );
        writeFileSync(retained, "protected original\n");
        writeFileSync(join(fixture.repo, "src.txt"), "selected edit\n");
        writeFileSync(join(fixture.repo, "tests.txt"), "excluded edit\n");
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
        writeFileSync(retained, "changed after save\n");
        const verification = fixture.verify(manifest, preflight, saved, false);
        expect(verification.result.status).toBe(2);
        expect(verification.output.error).toMatch(
          /non.selected|excluded|preserv/i,
        );
      } finally {
        fixture.close();
      }
    },
    // Real Git/jj subprocesses need the existing native integration budget.
    30_000,
  );
});
