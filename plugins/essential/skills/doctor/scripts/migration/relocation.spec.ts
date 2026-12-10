import { existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { planMigration } from "./plan.ts";
import {
  Crash,
  applyParked as apply,
  lease,
  parkedFixture as planned,
  PLANNED_AT,
  realDependencies,
  restoreParked as restore,
  snapshot,
  withoutLeases,
} from "./test-support.ts";

// every guarded mutation spawns a replace-file shell and every stream write spawns state-write, so one run takes seconds
vi.setConfig({ testTimeout: 120_000 });

describe("parked stream relocation", () => {
  it("should move a parked stream into the archive and restore it to its stream folder byte for byte", () => {
    const fixture = planned("relocation");

    const applied = apply(fixture);

    expect(applied).toMatchObject({ status: "applied" });
    expect(existsSync(join(fixture.root, "works/harbor-sketch"))).toBe(false);
    expect(existsSync(join(fixture.root, "archive/harbor-sketch/state.mdcx"))).toBe(true);
    expect(existsSync(join(fixture.root, "archive/harbor-sketch/artifacts/legacy-state/state.md"))).toBe(true);

    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect(existsSync(join(fixture.root, "archive"))).toBe(false);
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  // a crash at a later archive step rolls back what the rollback-crash case below rolls back twice
  it("should resume and then restore byte for byte after a crash at relocate, before the parked stream moved", () => {
    const fixture = planned("relocation-fault");

    expect(() =>
      apply(fixture, (point) => {
        if (point.step === "relocate" && point.scope === "archive/harbor-sketch" && point.path === undefined) throw new Crash("relocate");
      }),
    ).toThrow(Crash);
    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(existsSync(join(fixture.root, "archive/harbor-sketch/state.mdcx"))).toBe(true);
    expect(existsSync(join(fixture.root, "works/harbor-sketch"))).toBe(false);

    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should restore byte for byte straight after a crash at retain, once the parked stream has moved", () => {
    const fixture = planned("relocation-crash-restore");

    expect(() =>
      apply(fixture, (point) => {
        if (point.step === "retain" && point.scope === "archive/harbor-sketch") throw new Crash("retain");
      }),
    ).toThrow(Crash);
    expect(existsSync(join(fixture.root, "archive/harbor-sketch"))).toBe(true);

    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should restore the parked stream byte for byte after a restore crashed between its removals and its write-backs", () => {
    const fixture = planned("relocation-reset-crash");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(() =>
      restore(fixture, (mutation) => {
        if (mutation.operation === "write" && mutation.path.startsWith("archive/harbor-sketch/")) throw new Crash("write-back");
      }),
    ).toThrow(Crash);

    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should resume and then restore byte for byte after a rollback crashed between its removals and its write-backs", () => {
    const fixture = planned("relocation-rollback-crash");

    expect(() =>
      apply(fixture, (point) => {
        if (point.step === "commit" && point.scope === "archive/harbor-sketch" && point.path === undefined) throw new Crash("commit");
      }),
    ).toThrow(Crash);
    expect(() =>
      apply(fixture, (point) => {
        if (point.step === "rollback" && point.operation === "write" && point.scope === "archive/harbor-sketch") throw new Crash("rollback write-back");
      }),
    ).toThrow(Crash);

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(existsSync(join(fixture.root, "archive/harbor-sketch/state.mdcx"))).toBe(true);
    expect(restore(fixture)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should block a parked stream a live lease holds at plan time, and skip it at apply when leased after the backup", () => {
    const fixture = planned("relocation-leased");

    // a resume skips the fresh-plan check, which would otherwise report the new lease as a changed state
    expect(() =>
      apply(fixture, (point) => {
        if (point.step === "mark" && point.scope === "works/lantern-index" && point.path === undefined) throw new Crash("mark");
      }),
    ).toThrow(Crash);
    lease("acquire", "--work-dir", join(fixture.root, "works/harbor-sketch"), "--session", "someone-else", "--capability", "pm");

    expect(
      planMigration({ stateRoot: fixture.root, backupDir: join(fixture.root, "..", "replan"), plannedAt: PLANNED_AT, dependencies: realDependencies }).scopes.find(
        ({ scope }) => scope === "archive/harbor-sketch",
      ),
    ).toMatchObject({ verdict: { status: "blocked", reason: "leased" } });
    expect(apply(fixture)).toMatchObject({ scopes: expect.arrayContaining([expect.objectContaining({ scope: "archive/harbor-sketch", status: "skipped" })]) });
    expect(existsSync(join(fixture.root, "works/harbor-sketch/lease.json"))).toBe(true);
    expect(existsSync(join(fixture.root, "archive/harbor-sketch"))).toBe(false);
  });
});
