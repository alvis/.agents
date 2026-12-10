// the validator harness shared by the validate-scoped-save specs, which are split by behavior group so vitest runs them in parallel.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { expect } from "vitest";

import { copyTemplate, preparedTemplate } from "#fixture-template";

import type { SpawnSyncReturns } from "node:child_process";

export const validator = join(import.meta.dirname, "validate_scoped_save.ts");
export const stateResolver = resolve(
  import.meta.dirname,
  "../../../../essential/scripts/resolve-state-workspace",
);
export const buildUsage =
  "usage: validate_scoped_save.ts build [-h] --repo REPO --work-root WORK_ROOT\n" +
  "                                     --base-rev BASE_REV --scope SCOPE --state-resolver STATE_RESOLVER";

export type Json = Record<string, unknown>;

export function jsonText(record: Json, key: string): string {
  const value = record[key];
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}
export function sha(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
export function canonicalJson(value: unknown): string {
  const ordered = (item: unknown): unknown =>
    Array.isArray(item)
      ? item.map(ordered)
      : item !== null && typeof item === "object"
        ? Object.fromEntries(
            Object.entries(item)
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([key, nested]) => [key, ordered(nested)]),
          )
        : item;
  return `${JSON.stringify(ordered(value))}\n`;
}
export function cli(args: string[]): SpawnSyncReturns<string> {
  return spawnSync("bun", ["run", validator, ...args], { encoding: "utf8" });
}

export type Workspace = "primary" | "linked-git" | "jj" | "jj-uncolocated";

export const stateRootPath = ".agents/states/github.com/test/repo";

export const identity = {
  name: "Scoped Save Test",
  email: "scoped-save@example.test",
};

export function run(
  command: string,
  args: string[],
  options: { cwd?: string; home?: string } = {},
): SpawnSyncReturns<string> {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    cwd: options.cwd,
    env:
      options.home === undefined
        ? process.env
        : { ...process.env, HOME: options.home },
  });
  expect(result.status, result.stderr).toBe(0);
  return result;
}

/**
 * builds a fixture tree under root: the target repository, its work root under
 * HOME, and the linked workspace when one is requested
 * @param root empty directory receiving the fixture
 * @param workspace the active workspace kind
 * @param trackedCache whether the base commit tracks cache/entry.txt
 * @param linkedAgents whether ~/.agents is a symlink into a dotfiles tree
 */
export function prepareFixture(
  root: string,
  workspace: Workspace,
  trackedCache: boolean,
  linkedAgents: boolean,
): void {
  const home = join(root, "home");
  const repo = join(root, "target");
  const git = (...args: string[]): SpawnSyncReturns<string> =>
    run("git", ["-C", repo, ...args]);
  const jj = (...args: string[]): SpawnSyncReturns<string> =>
    run(
      "jj",
      [
        "-R",
        join(root, "linked"),
        "--no-pager",
        "--color=never",
        "--config",
        `user.name=${identity.name}`,
        "--config",
        `user.email=${identity.email}`,
        ...args,
      ],
      { cwd: join(root, "linked"), home },
    );
  mkdirSync(repo);
  git("init", "-q");
  git("config", "user.name", identity.name);
  git("config", "user.email", identity.email);
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  git("config", "core.filemode", "true");
  git("remote", "add", "origin", "git@github.com:Test/Repo.git");
  const files: Record<string, string> = {
    "src.txt": "source base\n",
    "tests.txt": "test base\n",
    "docs/architecture/README.md": "architecture base\n",
    "docs/design/README.md": "design base\n",
    "developer.txt": "developer base\n",
  };
  if (trackedCache) files["cache/entry.txt"] = "tracked cache base\n";
  for (const [relative, content] of Object.entries(files)) {
    const path = join(repo, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  git("add", ".");
  git("commit", "-q", "-m", "chore: initialize target");
  let baseRev = git("rev-parse", "HEAD").stdout.trim();
  if (linkedAgents) {
    // a dotfiles setup keeps ~/.agents elsewhere behind a symlink, relative so
    // the prepared tree survives being copied
    mkdirSync(join(root, "dotfiles/agents"), { recursive: true });
    mkdirSync(home);
    symlinkSync("../dotfiles/agents", join(home, ".agents"));
  }
  mkdirSync(join(home, stateRootPath, "works/scoped-save"), {
    recursive: true,
  });
  if (workspace === "linked-git") {
    git("worktree", "add", "-q", "-b", "feat/scoped-save", join(root, "linked"));
  } else if (workspace === "jj" || workspace === "jj-uncolocated") {
    run("jj", ["git", "init", "--colocate", repo], { home });
    run(
      "jj",
      [
        "-R",
        repo,
        "--config",
        `git.colocate=${workspace === "jj"}`,
        "workspace",
        "add",
        "--name",
        "scoped-save",
        // jj 0.48 bases a revision-less workspace on revsets.workspace-add,
        // which is root() here, so pin it to the primary's parent.
        "--revision",
        "@-",
        join(root, "linked"),
      ],
      { home },
    );
    if (trackedCache)
      expect(
        jj("file", "list", "-r", "@-").stdout.split("\n"),
        "the linked workspace must start on a parent that tracks cache/entry.txt",
      ).toContain("cache/entry.txt");
    writeFileSync(join(root, "linked/tests.txt"), "workspace parent\n");
    jj("commit", "-m", "test: establish workspace parent");
    baseRev = jj("log", "--no-graph", "-r", "@-", "-T", "commit_id").stdout.trim();
  }
  writeFileSync(join(root, "base-rev"), baseRev);
}


export class Harness {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "scoped-save-")));
  // Work state lives under HOME, outside every checkout, so each fixture owns one.
  readonly home = join(this.root, "home");
  readonly stateRoot = join(this.home, stateRootPath);
  readonly workRoot = join(this.stateRoot, "works/scoped-save");
  readonly primaryRepo = join(this.root, "target");
  readonly repo: string;
  baseRev: string;

  constructor(
    workspace: Workspace = "primary",
    trackedCache = false,
    linkedAgents = false,
  ) {
    const template = preparedTemplate(
      `scoped-save-${workspace}-${trackedCache}-${linkedAgents}`,
      (directory) =>
        prepareFixture(directory, workspace, trackedCache, linkedAgents),
    );
    copyTemplate(template, this.root);
    this.repo =
      workspace === "primary" ? this.primaryRepo : join(this.root, "linked");
    // a Git worktree records absolute links, so point the copy's at itself
    if (workspace === "linked-git" || workspace === "jj")
      run("git", ["-C", this.primaryRepo, "worktree", "repair", this.repo]);
    this.baseRev = readFileSync(join(this.root, "base-rev"), "utf8");
  }

  close(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
  git(...args: string[]): SpawnSyncReturns<string> {
    const result = spawnSync("git", ["-C", this.repo, ...args], {
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    return result;
  }
  gitUnchecked(...args: string[]): SpawnSyncReturns<string> {
    return spawnSync("git", ["-C", this.repo, ...args], { encoding: "utf8" });
  }
  jj(...args: string[]): SpawnSyncReturns<string> {
    const result = spawnSync(
      "jj",
      [
        "-R",
        this.repo,
        "--no-pager",
        "--color=never",
        "--config",
        "user.name=Scoped Save Test",
        "--config",
        "user.email=scoped-save@example.test",
        ...args,
      ],
      {
        encoding: "utf8",
        cwd: this.repo,
        // jj keeps per-repo settings under HOME, so it shares the validator's.
        env: { ...process.env, HOME: this.home },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    return result;
  }
  helper(
    action: string,
    values: Record<string, string>,
    check = true,
  ): { result: SpawnSyncReturns<string>; output: Json } {
    const args = [
      action,
      "--state-resolver",
      stateResolver,
      ...Object.entries(values).flatMap(([key, value]) => [key, value]),
    ];
    const result = spawnSync("bun", ["run", validator, ...args], {
      encoding: "utf8",
      env: { ...process.env, HOME: this.home },
    });
    if (check)
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const output = JSON.parse(result.stdout) as Json;
    return { result, output };
  }
  scope(publication: [string, string][], selected: string[]): string {
    const scope = join(this.workRoot, "artifacts/history/scope-request.json");
    mkdirSync(dirname(scope), { recursive: true });
    const receipt = join(this.workRoot, "artifacts/children/coding.json");
    mkdirSync(dirname(receipt), { recursive: true });
    const generated_files = publication.map(([path]) => {
      const absolute = join(this.repo, path);
      try {
        const stat = lstatSync(absolute);
        if (stat.isSymbolicLink())
          return {
            path,
            state: "symlink",
            sha256: sha(readlinkSync(absolute)),
            mode: "120000",
          };
        return {
          path,
          state: "file",
          sha256: sha(readFileSync(absolute)),
          mode: stat.mode & 0o111 ? "100755" : "100644",
        };
      } catch {
        return { path, state: "deleted", sha256: null, mode: null };
      }
    });
    writeFileSync(
      receipt,
      canonicalJson({
        schema: "state-generated-files/v1",
        producer: "coding:test-fixture",
        base_rev: this.baseRev,
        generated_files,
      }),
    );
    writeFileSync(
      scope,
      JSON.stringify({
        schema: "state-scoped-save-request/v1",
        work_id: "scoped-save",
        scope_complete: true,
        publication_paths: publication.map(([path, origin]) => ({
          path,
          origin,
        })),
        selected_paths: selected,
        generated_file_manifests: [
          "works/scoped-save/artifacts/children/coding.json",
        ],
      }),
    );
    return scope;
  }
  build(scope: string): Json {
    return this.helper("build", {
      "--repo": this.repo,
      "--work-root": this.workRoot,
      "--base-rev": this.baseRev,
      "--scope": scope,
    }).output;
  }
  preflight(
    manifest: Json,
    check = true,
  ): {
    result: SpawnSyncReturns<string>;
    output: Json;
  } {
    return this.helper(
      "preflight",
      {
        "--repo": this.repo,
        "--manifest": jsonText(manifest, "manifest_path"),
        "--manifest-sha256": jsonText(manifest, "manifest_sha256"),
      },
      check,
    );
  }
  commitSelected(preflight: Json, message: string): string {
    this.git(
      "commit",
      "--only",
      `--pathspec-from-file=${preflight.literal_pathspec_file}`,
      "--pathspec-file-nul",
      "-m",
      message,
    );
    return this.git("rev-parse", "HEAD").stdout.trim();
  }
  verify(
    manifest: Json,
    preflight: Json,
    saved: string,
    check = true,
  ): {
    result: SpawnSyncReturns<string>;
    output: Json;
  } {
    return this.helper(
      "verify",
      {
        "--repo": this.repo,
        "--manifest": jsonText(manifest, "manifest_path"),
        "--manifest-sha256": jsonText(manifest, "manifest_sha256"),
        "--snapshot": jsonText(preflight, "snapshot_path"),
        "--snapshot-sha256": jsonText(preflight, "snapshot_sha256"),
        "--saved-rev": saved,
      },
      check,
    );
  }
}
