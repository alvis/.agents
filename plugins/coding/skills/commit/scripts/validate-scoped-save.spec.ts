import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it, onTestFinished } from "vitest";

import {
  Harness,
  buildUsage,
  canonicalJson,
  cli,
  jsonText,
  sha,
  stateResolver,
  validator,
} from "./scoped-save-harness.ts";

import type { Json } from "./scoped-save-harness.ts";

/**
 * creates a repository fixture that is removed when the current test finishes
 * @returns the harness that drives the fixture
 */
function createHarness(): Harness {
  const harness = new Harness();
  onTestFinished(() => harness.close());
  return harness;
}

describe("path-scoped lifecycle saving", () => {
  // This test alone drives the full build→preflight→save→verify chain of real
  // bun and git subprocesses. It is the one in this file observed exceeding the
  // default budget on hosted macOS, so the raise lives on this test alone and
  // genuine hangs elsewhere still fail fast.
  it("should preserve unrelated index and worktree in a real path-limited save", () => {
    const h = createHarness();
    const selected = [
      "src.txt",
      "tests.txt",
      "docs/architecture/README.md",
      "docs/design/README.md",
    ];
    for (const path of selected)
      writeFileSync(
        join(h.repo, path),
        readFileSync(join(h.repo, path), "utf8") + "lifecycle edit\n",
      );
    chmodSync(join(h.repo, "src.txt"), 0o755);
    writeFileSync(join(h.repo, "developer.txt"), "developer staged\n");
    h.git("add", "developer.txt");
    const staged = h.git("show", ":developer.txt").stdout;
    writeFileSync(
      join(h.repo, "developer.txt"),
      "developer unstaged after staged\n",
    );
    const worktree = readFileSync(join(h.repo, "developer.txt"));
    const manifest = h.build(
      h.scope(
        selected.map((path) => [path, `child-manifest:${path}`]),
        selected,
      ),
    );
    const sealed = JSON.parse(readFileSync(manifest.manifest_path, "utf8"));
    expect(sealed.schema).toBe("state-scoped-save/v1");
    expect(
      new Set(sealed.publication_paths.map(({ path }: Json) => path)),
    ).toEqual(new Set(selected));
    expect(
      sealed.selected_paths.find(({ path }: Json) => path === "src.txt").mode,
    ).toBe("100755");
    expect(sealed.excluded_dirty_paths.map(({ path }: Json) => path)).toEqual([
      "developer.txt",
    ]);
    const preflight = h.preflight(manifest).output;
    expect(
      JSON.parse(readFileSync(preflight.snapshot_path, "utf8")).schema,
    ).toBe("state-scoped-save-preflight/v1");
    const saved = h.commitSelected(preflight, "feat: save lifecycle scope");
    expect(h.git("show", ":developer.txt").stdout).toBe(staged);
    expect(readFileSync(join(h.repo, "developer.txt"))).toEqual(worktree);
    const verified = h.verify(manifest, preflight, saved).output;
    expect(verified).toMatchObject({
      status: "pass",
      non_selected_preserved: true,
    });
    expect(JSON.parse(readFileSync(verified.receipt_path, "utf8")).schema).toBe(
      "state-scoped-save-result/v1",
    );
    expect(h.verify(manifest, preflight, saved).output.receipt_path).toBe(
      verified.receipt_path,
    );
  }, 30_000);

  it("should seal a scope when ~/.agents is a symlink", () => {
    const linked = new Harness("primary", false, true);
    try {
      writeFileSync(join(linked.repo, "src.txt"), "source edit\n");
      const manifest = linked.build(linked.scope([["src.txt", "child-manifest:src.txt"]], ["src.txt"]));
      expect(JSON.parse(readFileSync(manifest.manifest_path, "utf8")).schema).toBe("state-scoped-save/v1");
    } finally {
      linked.close();
    }
  });

  it("should record and save both sides of an exact rename", () => {
    const h = createHarness();
    h.git("mv", "src.txt", "renamed-src.txt");
    const manifest = h.build(
      h.scope(
        [
          ["src.txt", "child-manifest:rename-source"],
          ["renamed-src.txt", "child-manifest:rename-destination"],
        ],
        ["src.txt", "renamed-src.txt"],
      ),
    );
    const entries = Object.fromEntries(
      JSON.parse(
        readFileSync(manifest.manifest_path, "utf8"),
      ).selected_paths.map((entry: Json) => [entry.path, entry]),
    );
    expect(entries["src.txt"]).toMatchObject({ state: "deleted" });
    expect(entries["src.txt"].status).toContain("role=source");
    expect(entries["renamed-src.txt"]).toMatchObject({ state: "file" });
    expect(entries["renamed-src.txt"].status).toContain("role=destination");
    const preflight = h.preflight(manifest).output;
    expect(
      h.verify(
        manifest,
        preflight,
        h.commitSelected(preflight, "refactor: rename source"),
      ).output.non_selected_preserved,
    ).toBe(true);
  });

  it("should reject selected bytes changed after sealing", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const manifest = h.build(
      h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
    );
    writeFileSync(join(h.repo, "src.txt"), "changed after review\n");
    const blocked = h.preflight(manifest, false);
    expect(blocked.result.status).toBe(2);
    expect(blocked.output).toMatchObject({ status: "blocked_scope" });
    expect(blocked.output.error).toContain("stale");
  });

  it.each([
    [
      "duplicate JSON keys",
      (raw: Buffer) =>
        Buffer.from(
          raw
            .toString()
            .replace('"base_rev":', '"base_rev":"duplicate","base_rev":'),
        ),
      "duplicate JSON key",
    ],
    [
      "unknown manifest fields",
      (raw: Buffer) => {
        const value = JSON.parse(raw.toString());
        value.unexpected = true;
        return Buffer.from(canonicalJson(value));
      },
      "unknown=['unexpected']",
    ],
  ])(
    "should reject %s even under a matching filename hash",
    (_name, mutate, error) => {
      const h = createHarness();
      writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
      const manifest = h.build(
        h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
      );
      const raw = mutate(readFileSync(manifest.manifest_path));
      const digest = sha(raw);
      const path = join(dirname(manifest.manifest_path), `${digest}.json`);
      writeFileSync(path, raw);
      const blocked = h.helper(
        "preflight",
        { "--repo": h.repo, "--manifest": path, "--manifest-sha256": digest },
        false,
      );
      expect(blocked.result.status).toBe(2);
      expect(blocked.output.error).toContain(error);
    },
  );

  it("should reject snapshot mutation", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const manifest = h.build(
      h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
    );
    const preflight = h.preflight(manifest).output;
    const saved = h.commitSelected(preflight, "feat: save source");
    chmodSync(preflight.snapshot_path, 0o644);
    writeFileSync(
      preflight.snapshot_path,
      Buffer.concat([readFileSync(preflight.snapshot_path), Buffer.from(" ")]),
    );
    const blocked = h.verify(manifest, preflight, saved, false);
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain("snapshot");
  });

  it("should reject an intervening plain Git commit", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const manifest = h.build(
      h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
    );
    const preflight = h.preflight(manifest).output;
    const saved = h.commitSelected(preflight, "feat: save source");
    writeFileSync(join(h.repo, "developer.txt"), "concurrent commit\n");
    h.git("add", "developer.txt");
    h.git("commit", "-m", "chore: concurrent developer commit");
    const blocked = h.verify(manifest, preflight, saved, false);
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain("current HEAD no longer equals");
  });

  it("should reject lexical traversal in every CLI artifact path before access", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const scope = h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]);
    const escaped = (path: string) =>
      `${dirname(path)}/nested/../${path.split("/").at(-1)}`;
    let blocked = h.helper(
      "build",
      {
        "--repo": h.repo,
        "--work-root": h.workRoot,
        "--base-rev": h.baseRev,
        "--scope": escaped(scope),
      },
      false,
    );
    expect(blocked.output.error).toContain(
      "--scope contains lexical traversal",
    );
    const manifest = h.build(scope);
    blocked = h.helper(
      "preflight",
      {
        "--repo": h.repo,
        "--manifest": escaped(manifest.manifest_path),
        "--manifest-sha256": manifest.manifest_sha256,
      },
      false,
    );
    expect(blocked.output.error).toContain(
      "--manifest contains lexical traversal",
    );
    const preflight = h.preflight(manifest).output;
    const saved = h.commitSelected(preflight, "feat: save source");
    blocked = h.helper(
      "verify",
      {
        "--repo": h.repo,
        "--manifest": manifest.manifest_path,
        "--manifest-sha256": manifest.manifest_sha256,
        "--snapshot": escaped(preflight.snapshot_path),
        "--snapshot-sha256": preflight.snapshot_sha256,
        "--saved-rev": saved,
      },
      false,
    );
    expect(blocked.output.error).toContain(
      "--snapshot contains lexical traversal",
    );
  });

  it("should reject traversal in generated artifact pointers", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const scope = h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]);
    const request = JSON.parse(readFileSync(scope, "utf8"));
    request.generated_file_manifests = [
      "artifacts/children/nested/../coding.json",
    ];
    writeFileSync(scope, JSON.stringify(request));
    const blocked = h.helper(
      "build",
      {
        "--repo": h.repo,
        "--work-root": h.workRoot,
        "--base-rev": h.baseRev,
        "--scope": scope,
      },
      false,
    );
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain("not lexically normalized");
  });

  it.each([
    ["--assume-unchanged", "--no-assume-unchanged"],
    ["--skip-worktree", "--no-skip-worktree"],
  ])("should reject ambiguous index flag %s", (flag, clearFlag) => {
    const h = createHarness();
    writeFileSync(
      join(h.repo, "src.txt"),
      `lifecycle edit hidden by ${flag}\n`,
    );
    h.git("update-index", flag, "src.txt");
    const scope = h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]);
    const blocked = h.helper(
      "build",
      {
        "--repo": h.repo,
        "--work-root": h.workRoot,
        "--base-rev": h.baseRev,
        "--scope": scope,
      },
      false,
    );
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain(
      "index flag makes scoped proof ambiguous",
    );
    h.git("update-index", clearFlag, "src.txt");
  });

  it("should reject mode changes hidden by core.filemode=false", () => {
    const h = createHarness();
    chmodSync(join(h.repo, "src.txt"), 0o755);
    h.git("config", "core.filemode", "false");
    const scope = h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]);
    const blocked = h.helper(
      "build",
      {
        "--repo": h.repo,
        "--work-root": h.workRoot,
        "--base-rev": h.baseRev,
        "--scope": scope,
      },
      false,
    );
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain("core.filemode=false");
    expect(blocked.output.error).toContain("preservation ambiguous");
  });

  it("should reject history changes after manifest sealing", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const manifest = h.build(
      h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
    );
    writeFileSync(join(h.repo, "developer.txt"), "history writer\n");
    h.git("add", "developer.txt");
    h.git("commit", "-q", "-m", "chore: concurrent history writer");
    const blocked = h.preflight(manifest, false);
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain(
      "HEAD changed after scoped manifest sealing",
    );
  });

  it("should reject producer receipt mutation after sealing", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const manifest = h.build(
      h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
    );
    const receiptPath = join(h.workRoot, "artifacts/children/coding.json");
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    receipt.producer = "coding:mutated-after-seal";
    writeFileSync(receiptPath, canonicalJson(receipt));
    const blocked = h.preflight(manifest, false);
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain("bindings changed after sealing");
  });

  it("should reject producer omission from publication scope", () => {
    const h = createHarness();
    for (const relative of ["src.txt", "tests.txt"])
      writeFileSync(join(h.repo, relative), "lifecycle edit\n");
    const scope = h.scope(
      [
        ["src.txt", "child-manifest:source"],
        ["tests.txt", "child-manifest:tests"],
      ],
      ["src.txt", "tests.txt"],
    );
    const receiptPath = join(h.workRoot, "artifacts/children/coding.json");
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    receipt.generated_files = receipt.generated_files.filter(
      ({ path }: Json) => path === "src.txt",
    );
    writeFileSync(receiptPath, canonicalJson(receipt));
    const blocked = h.helper(
      "build",
      {
        "--repo": h.repo,
        "--work-root": h.workRoot,
        "--base-rev": h.baseRev,
        "--scope": scope,
      },
      false,
    );
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain(
      "generated_files must equal publication scope exactly",
    );
    expect(blocked.output.error).toContain("tests.txt");
  });

  it("should recover the exact preflight head, index, worktree, and status", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    writeFileSync(join(h.repo, "developer.txt"), "developer staged\n");
    h.git("add", "developer.txt");
    writeFileSync(join(h.repo, "developer.txt"), "developer unstaged\n");
    const manifest = h.build(
      h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
    );
    const preflight = h.preflight(manifest).output;
    let indexPath = h.git("rev-parse", "--git-path", "index").stdout.trim();
    if (!indexPath.startsWith("/")) indexPath = join(h.repo, indexPath);
    const indexBefore = readFileSync(indexPath);
    const statusBefore = h.git(
      "status",
      "--porcelain=v2",
      "-z",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ).stdout;
    const srcBefore = readFileSync(join(h.repo, "src.txt"));
    const developerBefore = readFileSync(join(h.repo, "developer.txt"));
    const oldHead = h.git("rev-parse", "HEAD").stdout.trim();
    h.git("commit", "-q", "-a", "-m", "feat: faulty save captures extra path");
    const saved = h.git("rev-parse", "HEAD").stdout.trim();
    const failed = h.verify(manifest, preflight, saved, false);
    expect(failed.result.status).toBe(2);
    expect(failed.output.error).toContain("dirty path set changed");
    const recovered = h.helper("recover", {
      "--repo": h.repo,
      "--manifest": jsonText(manifest, "manifest_path"),
      "--manifest-sha256": jsonText(manifest, "manifest_sha256"),
      "--snapshot": jsonText(preflight, "snapshot_path"),
      "--snapshot-sha256": jsonText(preflight, "snapshot_sha256"),
      "--failed-head": saved,
    }).output;
    expect(recovered.status).toBe("recovered");
    expect(
      JSON.parse(readFileSync(recovered.receipt_path, "utf8")).schema,
    ).toBe("state-scoped-save-recovery/v1");
    expect(h.git("rev-parse", "HEAD").stdout.trim()).toBe(oldHead);
    expect(readFileSync(indexPath)).toEqual(indexBefore);
    expect(readFileSync(join(h.repo, "src.txt"))).toEqual(srcBefore);
    expect(readFileSync(join(h.repo, "developer.txt"))).toEqual(
      developerBefore,
    );
    expect(
      h.git(
        "status",
        "--porcelain=v2",
        "-z",
        "--untracked-files=all",
        "--ignore-submodules=none",
      ).stdout,
    ).toBe(statusBefore);
  });

  it("should block selected clean filters before history mutation", () => {
    const h = createHarness();
    h.git("config", "filter.upper.clean", "tr '[:lower:]' '[:upper:]'");
    h.git("config", "filter.upper.smudge", "cat");
    writeFileSync(join(h.repo, ".gitattributes"), "src.txt filter=upper\n");
    h.git("add", ".gitattributes");
    h.git("commit", "-q", "-m", "chore: configure clean filter");
    h.baseRev = h.git("rev-parse", "HEAD").stdout.trim();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const manifest = h.build(
      h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]),
    );
    const head = h.git("rev-parse", "HEAD").stdout.trim();
    const blocked = h.preflight(manifest, false);
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain("Git clean transform");
    expect(h.git("rev-parse", "HEAD").stdout.trim()).toBe(head);
  });

  it.each(["-١", "-۱۲", "-.٥", "-०.५"])(
    "should accept Unicode decimal negative value %s before downstream validation",
    (value) => {
      const completed = cli([
        "build",
        "--repo",
        value,
        "--work-root=/missing",
        "--base-rev=HEAD",
        "--scope=/missing",
        `--state-resolver=${stateResolver}`,
      ]);
      expect(completed.status).toBe(1);
      expect(completed.stdout).toBe("");
      expect(completed.stderr).toContain(
        `ENOENT: no such file or directory, lstat '${value}'`,
      );
      expect(completed.stderr).toContain(`path: "${value}"`);
      expect(completed.stderr).toContain("at repositoryIdentity (");
    },
  );

  it.each(["-1x", "-1."])(
    "should reject near-negative value %s as a missing option argument",
    (value) => {
      const completed = cli(["build", "--repo", value]);
      expect(completed.status).toBe(2);
      expect(completed.stdout).toBe("");
      expect(completed.stderr).toBe(
        `${buildUsage}\nvalidate_scoped_save.ts build: error: argument --repo: expected one argument\n`,
      );
    },
  );

  it("should honor subcommand help before required-option validation", () => {
    const completed = cli(["build", "--repo", "/missing", "--help"]);
    expect(completed.status).toBe(0);
    expect(completed.stderr).toBe("");
    expect(completed.stdout).toContain(buildUsage);
    expect(completed.stdout).toContain("--scope SCOPE");
  });

  it("should treat root -- as ending options before help", () => {
    const completed = cli(["--", "--help"]);
    expect(completed.status).toBe(2);
    expect(completed.stdout).toBe("");
    expect(completed.stderr).toContain(
      "argument command: invalid choice: '--help'",
    );
  });

  it("should treat subcommand -- and later help as positional unknowns after missing requirements", () => {
    const completed = cli(["build", "--repo=/missing", "--", "--help"]);
    expect(completed.status).toBe(2);
    expect(completed.stdout).toBe("");
    expect(completed.stderr).toContain(
      "the following arguments are required: --state-resolver, --work-root, --base-rev, --scope",
    );
  });

  it("should reject a symlink ancestor without writing through it", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const scope = h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]);
    const attacker = join(h.root, "attacker");
    mkdirSync(attacker);
    const history = join(h.workRoot, "artifacts/history");
    symlinkSync(attacker, join(history, "save-manifests"));
    const blocked = h.helper(
      "build",
      {
        "--repo": h.repo,
        "--work-root": h.workRoot,
        "--base-rev": h.baseRev,
        "--scope": scope,
      },
      false,
    );
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain(
      "cannot open safe artifacts directory component: save-manifests",
    );
    expect(readFileSync(scope, "utf8")).toContain(
      "state-scoped-save-request/v1",
    );
    expect(readdirSync(attacker)).toEqual([]);
  });

  it("should keep descriptor-relative immutable writes after an ancestor swap", () => {
    const h = createHarness();
    const trustedAncestor = join(h.root, "trusted-ancestor");
    const movedAncestor = join(h.root, "opened-ancestor");
    const attackerAncestor = join(h.root, "attacker-ancestor");
    const attackerArtifacts = join(attackerAncestor, "artifacts");
    const raw = Buffer.from('{"trusted":true}\n');
    mkdirSync(join(trustedAncestor, "artifacts"), { recursive: true });
    mkdirSync(attackerArtifacts, { recursive: true });
    const exercise = `
import { fstatSync, renameSync, statSync, symlinkSync } from "node:fs";
import { withSecureDirectory, writeOrVerifyImmutable, readImmutable } from ${JSON.stringify(pathToFileURL(validator).href)};

const root = ${JSON.stringify(h.root)};
const trustedAncestor = ${JSON.stringify(trustedAncestor)};
const movedAncestor = ${JSON.stringify(movedAncestor)};
const attackerAncestor = ${JSON.stringify(attackerAncestor)};
const raw = Buffer.from(${JSON.stringify(raw.toString("base64"))}, "base64");

const identities = withSecureDirectory(
  root,
  ["trusted-ancestor", "artifacts"],
  false,
  (directory) => {
    const openedDirectory = fstatSync(directory.descriptor);
    renameSync(trustedAncestor, movedAncestor);
    symlinkSync(attackerAncestor, trustedAncestor);
    writeOrVerifyImmutable(directory, "manifest.json", raw);
    writeOrVerifyImmutable(directory, "snapshot.json", raw);
    writeOrVerifyImmutable(directory, "pathspec", raw, 0o400);
    writeOrVerifyImmutable(directory, "index.backup", raw, 0o400);
    const readBack = [
      "manifest.json",
      "snapshot.json",
      "pathspec",
      "index.backup",
    ].map((name) => Buffer.from(readImmutable(directory, name)).toString("base64"));
    const retainedDirectory = statSync(movedAncestor + "/artifacts");
    return [
      openedDirectory.dev + ":" + openedDirectory.ino,
      retainedDirectory.dev + ":" + retainedDirectory.ino,
      ...readBack,
    ];
  },
);
process.stdout.write(identities.join("\\n"));
`;
    const destinations = [
      ["manifest.json", 0o444],
      ["snapshot.json", 0o444],
      ["pathspec", 0o400],
      ["index.backup", 0o400],
    ] as const;

    const exercised = spawnSync("bun", ["--eval", exercise], {
      encoding: "utf8",
    });

    const [openedIdentity, retainedIdentity, ...readBack] = exercised.stdout
      .trimEnd()
      .split("\n");
    expect(exercised.status, exercised.stderr).toBe(0);
    expect(retainedIdentity).toBe(openedIdentity);
    expect(readBack).toEqual(Array(4).fill(raw.toString("base64")));
    for (const [name, mode] of destinations) {
      const destination = join(movedAncestor, "artifacts", name);
      expect(readFileSync(destination)).toEqual(raw);
      expect(statSync(destination).mode & 0o777).toBe(mode);
      expect(() => statSync(join(attackerArtifacts, name))).toThrow();
    }
  });

  it("should reject an immutable symlink leaf without writing its target", () => {
    const h = createHarness();
    writeFileSync(join(h.repo, "src.txt"), "lifecycle edit\n");
    const scope = h.scope([["src.txt", "child-manifest:source"]], ["src.txt"]);
    const manifest = h.build(scope);
    const raw = readFileSync(manifest.manifest_path);
    const mode = statSync(manifest.manifest_path).mode & 0o777;
    const attacker = join(h.root, "attacker-leaf");
    unlinkSync(manifest.manifest_path);
    symlinkSync(attacker, manifest.manifest_path);
    const blocked = h.helper(
      "build",
      {
        "--repo": h.repo,
        "--work-root": h.workRoot,
        "--base-rev": h.baseRev,
        "--scope": scope,
      },
      false,
    );
    expect(blocked.result.status).toBe(2);
    expect(blocked.output.error).toContain("immutable artifacts collision");
    expect(() => statSync(attacker)).toThrow();
    expect(readFileSync(scope)).not.toEqual(raw);
    expect(mode).toBe(0o444);
  });
});
