import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { isFilesystemMetadata } from "../../../../scripts/state-codec.ts";
import { APPLE_DOUBLE } from "../../../../scripts/state-codec/test-support.ts";
import { stateWriter } from "../../../../scripts/state-transaction.ts";
import { stateLeases } from "./apply.ts";
import { manifestDigest, RUN_LOCK, takeRunLock, verifyBackup } from "./backup.ts";
import { restoreMigration } from "./restore.ts";
import { applyLegacy as apply, fakeDependencies, heldHeartbeat, lease, plannedLegacy as planned, restoreLegacy as restore, scratch, snapshot, withoutLeases } from "./test-support.ts";
import { guardedFiles } from "./writer.ts";

// every guarded mutation spawns a replace-file shell and every stream write spawns state-write, so one run takes seconds
vi.setConfig({ testTimeout: 60_000 });

describe("fn:restoreMigration", () => {
  it("should refuse a tampered backup without mutating the state", () => {
    const fixture = planned("tamper-restore");

    apply(fixture);
    const before = snapshot(fixture.root, withoutLeases);
    writeFileSync(join(fixture.backupDir, "files/works/alpha/goal.md"), "tampered");

    const result = restore(fixture);

    expect(result).toMatchObject({ status: "invalid" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(before);
  });

  it("should refuse over an edited migration-written file unless changes are discarded", () => {
    const fixture = planned("conflict");

    apply(fixture);
    writeFileSync(join(fixture.root, "works/alpha/goal.mdcx"), "edited");
    const before = snapshot(fixture.root, withoutLeases);

    const refused = restore(fixture);
    const refusedTree = snapshot(fixture.root, withoutLeases);
    const discarded = restore(fixture, true);

    expect(refused).toMatchObject({ status: "conflict", conflicts: ["works/alpha/goal.mdcx"] });
    expect(refusedTree).toEqual(before);
    expect(discarded).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should refuse over files a session added to a migrated scope, and remove and list them only when changes are discarded", () => {
    const fixture = planned("unplanned-files");
    const added = ["works/alpha/state/review.mdcx", `works/alpha/state/checkpoints/${"a".repeat(64)}.json`];

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    for (const path of added) {
      mkdirSync(join(fixture.root, path, ".."), { recursive: true });
      writeFileSync(join(fixture.root, path), "added after the migration\n");
    }
    const migrated = snapshot(fixture.root, withoutLeases);

    expect(restore(fixture)).toEqual({ status: "conflict", conflicts: expect.arrayContaining(added) });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(migrated);

    const result = restore(fixture, true);

    expect(result).toMatchObject({ status: "restored" });
    expect(JSON.parse(readFileSync((result as { receipt: string }).receipt, "utf8"))).toMatchObject({ discarded: expect.arrayContaining(added) });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should refuse over backed-up files a session changed after the migration, and reset and list them only when changes are discarded", () => {
    const fixture = planned("changed-backed-files", (root) => writeFileSync(join(root, "works/alpha/notes.txt"), "before the migration\n"));
    const changed = ["works/alpha/notes.txt", "works/alpha/state.md"];

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    writeFileSync(join(fixture.root, "works/alpha/notes.txt"), "edited after the migration\n");
    writeFileSync(join(fixture.root, "works/alpha/state.md"), "recreated after the migration\n");
    const migrated = snapshot(fixture.root, withoutLeases);

    expect(restore(fixture)).toEqual({ status: "conflict", conflicts: expect.arrayContaining(changed) });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(migrated);

    const result = restore(fixture, true);

    expect(result).toMatchObject({ status: "restored" });
    expect(JSON.parse(readFileSync((result as { receipt: string }).receipt, "utf8"))).toMatchObject({ discarded: expect.arrayContaining(changed) });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should keep the empty folders the root held before the migration filled them", () => {
    const fixture = planned("run", (root) => {
      mkdirSync(join(root, "legacy"));
      mkdirSync(join(root, "works/alpha/artifacts"), { recursive: true });
    });

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect([readdirSync(join(fixture.root, "legacy")), readdirSync(join(fixture.root, "works/alpha/artifacts"))]).toEqual([[], []]);
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should recreate folders only inside the scopes it restores", () => {
    const fixture = planned("restore-folders-scoped", (root) => mkdirSync(join(root, "works/beta/artifacts"), { recursive: true }));

    lease("acquire", "--work-dir", join(fixture.root, "works/beta"), "--session", "someone-else", "--capability", "pm");
    expect(apply(fixture)).toMatchObject({ status: "partial" });
    // the runtime retires the stream the migration never touched
    mkdirSync(join(fixture.root, "archive"), { recursive: true });
    renameSync(join(fixture.root, "works/beta"), join(fixture.root, "archive/beta"));

    expect(restore(fixture)).toMatchObject({ status: "restored", scopes: ["works/alpha"] });
    expect(existsSync(join(fixture.root, "works/beta"))).toBe(false);
  });

  it("should remove the temporaries a crashed file replacement or state-write left", () => {
    const fixture = planned("stray-temporaries");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    writeFileSync(join(fixture.root, "works/alpha/.state.mdcx.migrate.4242"), "partial");
    writeFileSync(join(fixture.root, "works/alpha/.state.md.backup.Ab12Cd"), "partial");
    writeFileSync(join(fixture.root, "works/alpha/.state-write.AbC123"), "partial");

    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should back up no AppleDouble sidecar and restore beside the ones macOS wrote after the migration, leaving them in place", () => {
    const fixture = planned("sidecars");
    const sidecars = ["works/alpha/._goal.mdcx", "works/alpha/._legacy", "works/alpha/legacy/._state.mdcx", "works/alpha/._.state.mdcx.migrate.4242", "._overview.mdcx"];
    const withoutSidecars = (path: string): boolean => withoutLeases(path) || isFilesystemMetadata(path);

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    mkdirSync(join(fixture.root, "works/alpha/legacy"), { recursive: true });
    for (const path of sidecars) writeFileSync(join(fixture.root, path), APPLE_DOUBLE);

    const backup = verifyBackup(fixture.backupDir, fixture.root);

    expect(backup.status === "verified" && [...backup.manifest.files.map(({ path }) => path), ...backup.manifest.folders].filter(isFilesystemMetadata)).toEqual([]);
    expect(restore(fixture)).toMatchObject({ status: "restored" });
    for (const path of [...sidecars, "works/beta/._goal.md", "works/._beta"]) expect(existsSync(join(fixture.root, path)), path).toBe(true);
    expect(snapshot(fixture.root, withoutSidecars)).toEqual(Object.fromEntries(Object.entries(fixture.pristine).filter(([path]) => !isFilesystemMetadata(path))));
  });

  it("should refuse a manifest digest the backup does not have", () => {
    const fixture = planned("restore-approval");

    apply(fixture);
    const before = snapshot(fixture.root, withoutLeases);
    const result = restoreMigration({
      backupDir: fixture.backupDir,
      approve: manifestDigest({ files: [] }),
      files: guardedFiles(fixture.root, heldHeartbeat),
    leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
      dependencies: fakeDependencies,
    });

    expect(result).toMatchObject({ status: "approval_mismatch" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(before);
  });
});

describe("stream leases", () => {
  const beta = (root: string): Record<string, string> => snapshot(join(root, "works/beta"), withoutLeases);

  it("should skip a stream whose passed token no longer holds its lease without touching it", () => {
    const fixture = planned("stale-token");
    const before = beta(fixture.root);

    lease("acquire", "--work-dir", join(fixture.root, "works/beta"), "--session", "someone-else", "--capability", "pm");
    const result = apply(fixture, { leases: stateLeases(fixture.root, new Map([["alpha", fixture.token], ["beta", "0123456789abcdef"]]), false) });

    expect(result).toMatchObject({
      status: "partial",
      scopes: [
        { scope: "works/alpha", status: "committed" },
        { scope: "works/beta", status: "skipped", detail: ["lease_refused"] },
        { scope: "", status: "blocked" },
      ],
    });
    expect(beta(fixture.root)).toEqual(before);
  });

  it("should report a stream lease lost mid-commit against that stream and go on with the others", () => {
    const fixture = planned("stream-lease-lost");
    const streamWriter: typeof stateWriter = (workDirectory, token, options) => (operation) =>
      workDirectory.endsWith("works/beta") ? { status: "lease_lost", detail: "taken over" } : stateWriter(workDirectory, token, options)(operation);

    expect(apply(fixture, { streamWriter })).toMatchObject({
      status: "partial",
      scopes: [
        { scope: "works/alpha", status: "committed" },
        { scope: "works/beta", status: "lease_lost" },
        { scope: "", status: "blocked" },
      ],
    });
  });

  it("should skip restoring a stream whose lease another session holds", () => {
    const fixture = planned("restore-leased");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    lease("acquire", "--work-dir", join(fixture.root, "works/beta"), "--session", "someone-else", "--capability", "pm");
    const migrated = beta(fixture.root);

    expect(restore(fixture)).toMatchObject({ status: "partial", skipped: [{ scope: "works/beta", reason: "contended" }] });
    expect(beta(fixture.root)).toEqual(migrated);
    expect(snapshot(join(fixture.root, "works/alpha"), withoutLeases)).toEqual(
      Object.fromEntries(Object.entries(fixture.pristine).flatMap(([path, hash]) => (path.startsWith("works/alpha/") ? [[path.slice("works/alpha/".length), hash]] : []))),
    );
  });
});

describe("run lock", () => {
  it("should refuse an apply or a restore while the backup's run lock is held, and break it only when asked", () => {
    const fixture = planned("run-lock");
    const lock = join(fixture.backupDir, RUN_LOCK);

    mkdirSync(lock);

    expect(apply(fixture)).toMatchObject({ status: "locked" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
    expect(apply(fixture, { breakLock: true })).toMatchObject({ status: "applied" });
    expect(existsSync(lock)).toBe(false);

    mkdirSync(lock);
    const migrated = snapshot(fixture.root, withoutLeases);
    const restoring = {
      backupDir: fixture.backupDir,
      approve: (verifyBackup(fixture.backupDir, fixture.root) as { manifestDigest: string }).manifestDigest,
      files: guardedFiles(fixture.root, heldHeartbeat),
    leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
      dependencies: fakeDependencies,
    };

    expect(restoreMigration(restoring)).toMatchObject({ status: "locked" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(migrated);
    expect(restoreMigration({ ...restoring, breakLock: true })).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should leave a lock another run took after breaking it when a hung run releases its own", () => {
    const backupDir = scratch("run-lock-release");

    mkdirSync(backupDir, { recursive: true });
    const hung = takeRunLock(backupDir, false);
    const next = takeRunLock(backupDir, true);

    expect([hung.status, next.status]).toEqual(["held", "held"]);
    (hung as { release: () => void }).release();
    expect(takeRunLock(backupDir, false)).toMatchObject({ status: "locked" });
    (next as { release: () => void }).release();
    expect(existsSync(join(backupDir, RUN_LOCK))).toBe(false);
  });
});
