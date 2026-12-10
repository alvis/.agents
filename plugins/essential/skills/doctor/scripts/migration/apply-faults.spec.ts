import { describe, expect, it, vi } from "vitest";

import { stateLeases } from "./apply.ts";
import { verifyBackup } from "./backup.ts";
import { restoreMigration } from "./restore.ts";
import { applyLegacy as apply, Crash, fakeDependencies, heldHeartbeat, legacyReference as reference, plannedLegacy as planned, restoreLegacy as restore, snapshot, withoutLeases, withoutLiveState } from "./test-support.ts";
import { guardedFiles } from "./writer.ts";

import type { FaultPoint } from "./apply.ts";

// every guarded mutation spawns a replace-file shell and every stream write spawns state-write, so one run takes seconds
vi.setConfig({ testTimeout: 60_000 });

/**
 * a fault hook that throws {@link Crash} at a step's start in a scope
 * @param step the step
 * @param scope the scope
 * @returns the hook
 */
function crashAt(step: FaultPoint["step"], scope: string): (point: FaultPoint) => void {
  return (point) => {
    if (point.step === step && point.scope === scope && point.path === undefined) throw new Crash(step);
  };
}

/**
 * a fault hook failing the write of a scope's root mid-commit, which the scope's writer rolls back itself
 * @param root the scope's root document
 * @returns the hook
 */
function failedWrite(root: string): (point: FaultPoint) => void {
  return (point) => {
    if (point.step === "commit" && point.path === root) throw new Error("disk full");
  };
}

describe("fault injection", () => {
  // one case per resume branch: the backup redone, the backup kept, a stream committed then rolled back (the root removed first),
  // and a scope its own writer rolled back, through the stream transaction and the guarded commit; a crash at mark is apply-binding.spec's torn-journal
  // case and a crash at the global seal apply.spec's legacy/MIGRATION.json case
  it.each([
    ["a crash at backup, before the manifest", crashAt("backup", "")],
    ["a crash at verify, after the backup", crashAt("verify", "")],
    ["a crash at seal in a committed stream", crashAt("seal", "works/alpha")],
    ["a failed write mid-commit in a stream", failedWrite("works/alpha/state.mdcx")],
    ["a failed write mid-commit in the global scope", failedWrite("overview.mdcx")],
  ])("should resume to the uninterrupted bytes after %s", (_, fault) => {
    const expected = reference();
    const fixture = planned("run");

    try {
      apply(fixture, { fault });
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
    }

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(snapshot(fixture.root, withoutLiveState)).toEqual(expected);
  });

  // one case per restore branch: no manifest to restore from, no scope begun, actors.mdcx journaled but unwritten,
  // a stream half migrated (retained copies written, legacy files retired), and a scope its writer rolled back
  it.each([
    ["a crash at backup, which leaves no manifest to restore from", crashAt("backup", ""), "invalid"],
    ["a crash at verify, before any scope began", crashAt("verify", ""), "restored"],
    ["a crash at actors, before actors.mdcx was written", crashAt("actors", ""), "restored"],
    ["a crash at commit in a stream, its legacy files retired", crashAt("commit", "works/alpha"), "restored"],
    ["a failed write mid-commit in a stream", failedWrite("works/alpha/state.mdcx"), "restored"],
  ])("should restore the pristine bytes after %s", (_, fault, status) => {
    const fixture = planned("run");

    try {
      apply(fixture, { fault });
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
    }

    expect(restore(fixture)).toMatchObject({ status });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should restore the pristine bytes after a crash mid-restore and a second restore", () => {
    const fixture = planned("run");

    apply(fixture);
    const verdict = verifyBackup(fixture.backupDir, fixture.root);
    let writes = 0;
    const crashing = guardedFiles(fixture.root, heldHeartbeat, () => {
      writes += 1;

      // the third mutation lands after the first scope's root was removed
      if (writes === 3) throw new Crash("restore");
    });

    expect(() =>
      restoreMigration({
        backupDir: fixture.backupDir,
        approve: verdict.status === "verified" ? verdict.manifestDigest : "",
        files: crashing,
        leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
        dependencies: fakeDependencies,
      }),
    ).toThrow(Crash);
    expect(restore(fixture, true)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });
});
