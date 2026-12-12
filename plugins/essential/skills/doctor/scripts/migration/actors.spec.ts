import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { bootstrapDocuments } from "../../../../scripts/state-bootstrap.ts";
import { actorRefs, lockTakerListed } from "./actors.ts";
import { sha256 } from "./plan.ts";
import { resetActors } from "./restore.ts";
import { applyLegacy as apply, plannedLegacy as planned, PLANNED_AT, restoreLegacy as restore, scratch, snapshot, withoutLeases } from "./test-support.ts";
import { guardedFiles } from "./writer.ts";

// every guarded mutation spawns a replace-file shell and every stream write spawns state-write, so one run takes seconds
vi.setConfig({ testTimeout: 60_000 });

/** an `actors.mdcx` holding only the owner, as a first-use bootstrap writes it */
const OWNER_ONLY = bootstrapDocuments({ workId: "alpha", writtenUnder: "0000000", timestamp: PLANNED_AT })[0]!.content;

describe("actors pre-step", () => {
  it("should keep an actors.mdcx a stream amended after the migration wrote it", () => {
    const root = join(scratch("actors-amended"), "state");
    const written = OWNER_ONLY;
    const amended = `${OWNER_ONLY}\n`;

    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "actors.mdcx"), amended);

    const issues = resetActors(guardedFiles(root, () => ({ status: "ok" })), join(root, "..", "backup"), { schema: "essential.state-migration-backup/v1", stateRoot: root, planDigest: "", createdAt: PLANNED_AT, files: [], folders: [] }, {
      planned: sha256(written),
    });

    expect(issues).toEqual([expect.stringContaining("changed since the migration wrote it")]);
    expect(readFileSync(join(root, "actors.mdcx"), "utf8")).toBe(amended);
  });

  it.each([
    ["the migration marked while no state-write or migration runs", true, false, []],
    ["the migration marked while a state-write or migration runs", true, true, [expect.stringContaining("is locked by a running state-write")]],
    ["is empty while no state-write or migration runs", false, false, []],
    ["is empty while a state-write or migration runs", false, true, [expect.stringContaining("is locked by a running state-write")]],
  ])("should break an actors lock that %s only when the user breaks locks", (_, marked, running, broken) => {
    const root = join(scratch(`actors-lock-${String(marked)}-${String(running)}`), "state");
    const reset = (breakLock: boolean): string[] =>
      resetActors(guardedFiles(root, () => ({ status: "ok" })), join(root, "..", "backup"), { schema: "essential.state-migration-backup/v1", stateRoot: root, planDigest: "", createdAt: PLANNED_AT, files: [], folders: [] }, {
        planned: undefined,
        breakLock,
        lockTakerRunning: () => running,
      });

    mkdirSync(join(root, ".actors.mdcx.lock"), { recursive: true });
    if (marked) writeFileSync(join(root, ".actors.mdcx.lock/migrate-state"), "4242");

    expect(reset(false)).toEqual([expect.stringContaining("is locked by a running state-write")]);
    expect(reset(true)).toEqual(broken);
  });

  it("should keep an empty actors lock a writer replaced while the processes were checked", () => {
    const root = join(scratch("actors-lock-replaced"), "state");
    const lock = join(root, ".actors.mdcx.lock");

    mkdirSync(lock, { recursive: true });

    expect(
      resetActors(guardedFiles(root, () => ({ status: "ok" })), join(root, "..", "backup"), { schema: "essential.state-migration-backup/v1", stateRoot: root, planDigest: "", createdAt: PLANNED_AT, files: [], folders: [] }, {
        planned: undefined,
        breakLock: true,
        // the state-write that held the lock ends and a new one takes a fresh lock before the check returns
        lockTakerRunning: () => {
          rmdirSync(lock);
          mkdirSync(lock);

          return false;
        },
      }),
    ).toEqual([expect.stringContaining("is locked by a running state-write")]);
    expect(existsSync(lock)).toBe(true);
  });

  it.each([
    ["a state-write run by bash", "  300     1 /bin/bash /plugins/essential/scripts/state-write --work-id lantern-index", true],
    ["a migration run by bun", "  300     1 bun /plugins/essential/skills/doctor/scripts/migrate-state restore --state-dir /s", true],
    ["a migration run from its source", "  300     1 bun run /plugins/essential/skills/doctor/scripts/migrate-state.ts apply", true],
    ["only an unrelated spec", "  300     1 node /node_modules/vitest/forks.js migrate-state.spec.ts", false],
    ["only the asking run and the migration that launched it", "  90     1 bun /plugins/essential/skills/doctor/scripts/migrate-state restore", false],
  ])("should tell from a process listing whether %s may hold the actors lock", (_, line, running) => {
    const listing = ["    1     0 /sbin/launchd", "   90     1 zsh", "  100    90 bun /x/migrate-state.ts restore", line].join("\n");

    expect(lockTakerListed(listing, 100)).toBe(running);
  });

  it("should treat a process listing that does not show the asking run as a writer running", () => {
    expect(lockTakerListed("    1     0 /sbin/launchd\n", 100)).toBe(true);
    expect(lockTakerListed("", 100)).toBe(true);
  });

  it("should never break an unmarked actors lock that holds another tool's file", () => {
    const root = join(scratch("actors-lock-foreign"), "state");

    mkdirSync(join(root, ".actors.mdcx.lock"), { recursive: true });
    writeFileSync(join(root, ".actors.mdcx.lock/holder"), "another tool");

    expect(
      resetActors(guardedFiles(root, () => ({ status: "ok" })), join(root, "..", "backup"), { schema: "essential.state-migration-backup/v1", stateRoot: root, planDigest: "", createdAt: PLANNED_AT, files: [], folders: [] }, {
        planned: undefined,
        breakLock: true,
        lockTakerRunning: () => false,
      }),
    ).toEqual([expect.stringContaining("is locked by a running state-write")]);
  });

  it("should create actors.mdcx with the owner and the unrecorded actor, and remove it on restore", () => {
    const fixture = planned("run");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(actorRefs(readFileSync(join(fixture.root, "actors.mdcx"), "utf8"))).toEqual(["owner", "unrecorded"]);

    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect(existsSync(join(fixture.root, "actors.mdcx"))).toBe(false);
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should extend an existing actors.mdcx and restore its earlier bytes", () => {
    const fixture = planned("run-actors", (root) => writeFileSync(join(root, "actors.mdcx"), OWNER_ONLY));

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(actorRefs(readFileSync(join(fixture.root, "actors.mdcx"), "utf8"))).toEqual(["owner", "unrecorded"]);

    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect(readFileSync(join(fixture.root, "actors.mdcx"), "utf8")).toBe(OWNER_ONLY);
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should keep the actors a document written after the migration still links", () => {
    const fixture = planned("run");

    apply(fixture);
    // a stream the migration never touched, so the file is no restore conflict
    mkdirSync(join(fixture.root, "works/gamma"));
    writeFileSync(join(fixture.root, "works/gamma/notes.mdcx"), "[approver](../../actors.mdcx#unrecorded)\n");
    // a sidecar of that document, whose bytes would name the actor were they read as text
    writeFileSync(join(fixture.root, "works/gamma/._notes.mdcx"), "[approver](../../actors.mdcx#unrecorded)\n");

    const result = restore(fixture);

    expect(result).toMatchObject({ status: "mismatch", mismatches: [expect.stringContaining("works/gamma/notes.mdcx links unrecorded")] });
    expect(actorRefs(readFileSync(join(fixture.root, "actors.mdcx"), "utf8"))).toEqual(["owner", "unrecorded"]);
  });
});
