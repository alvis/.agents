import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { LEASE_LEDGER, stateLeases } from "./apply.ts";
import { BackupRefused, storePlan, verifyBackup } from "./backup.ts";
import { planMigration, sha256 } from "./plan.ts";
import { restoreMigration } from "./restore.ts";
import { verifyMigration } from "./verify.ts";
import { applyLegacy as apply, Crash, fakeDependencies, heldHeartbeat, legacyReference as reference, plannedLegacy as planned, PLANNED_AT, restoreLegacy as restore, snapshot, withoutLeases, withoutLiveState } from "./test-support.ts";
import { guardedFiles } from "./writer.ts";

import type { PlannedLegacy as Fixture } from "./test-support.ts";

// every guarded mutation spawns a replace-file shell and every stream write spawns state-write, so one run takes seconds
vi.setConfig({ testTimeout: 60_000 });

describe("backup binding", () => {
  /**
   * crashes an apply at a scope's mark step, leaving a resumable run
   * @param fixture the fixture
   */
  function interrupted(fixture: Fixture): void {
    expect(() =>
      apply(fixture, {
        fault: (point) => {
          if (point.step === "mark" && point.scope === "works/alpha" && point.path === undefined) throw new Crash("mark");
        },
      }),
    ).toThrow(Crash);
  }

  it("should refuse to resume against a state root the plan does not name", () => {
    const fixture = planned("binding-root");
    const copy = join(fixture.root, "..", "copy");

    interrupted(fixture);
    cpSync(fixture.root, copy, { recursive: true });
    const before = snapshot(copy);

    expect(apply(fixture, { stateRoot: copy, statesParent: join(copy, "..", "states-parent") })).toMatchObject({ status: "invalid" });
    expect(snapshot(copy)).toEqual(before);
  });

  it("should refuse a backup directory other than the one the plan names", () => {
    const fixture = planned("binding-backup");
    const moved = join(fixture.backupDir, "..", "moved");

    cpSync(fixture.backupDir, moved, { recursive: true });

    expect(apply(fixture, { backupDir: moved })).toMatchObject({ status: "invalid" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should refuse to store a plan in a backup directory that already holds one", () => {
    const fixture = planned("binding-replan");
    const plan = planMigration({ stateRoot: fixture.root, backupDir: fixture.backupDir, plannedAt: PLANNED_AT, dependencies: fakeDependencies });

    expect(() => storePlan(fixture.backupDir, plan)).toThrow(BackupRefused);
  });

  it("should refuse to restore or verify when plan.json no longer hashes to the manifest's plan digest", () => {
    const fixture = planned("binding-plan-digest");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    const approve = (verifyBackup(fixture.backupDir, fixture.root) as { manifestDigest: string }).manifestDigest;
    const planPath = join(fixture.backupDir, "plan.json");

    writeFileSync(planPath, JSON.stringify(JSON.parse(readFileSync(planPath, "utf8")), null, 2));
    const migrated = snapshot(fixture.root, withoutLeases);

    expect(
      restoreMigration({
        backupDir: fixture.backupDir,
        approve,
        files: guardedFiles(fixture.root, heldHeartbeat),
    leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
        dependencies: fakeDependencies,
      }),
    ).toMatchObject({ status: "invalid" });
    expect(verifyMigration({ stateRoot: fixture.root, backupDir: fixture.backupDir, dependencies: fakeDependencies })).toMatchObject({ status: "invalid" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(migrated);
  });

  it("should report a manifest that does not parse as invalid to resume, restore, and verify", () => {
    const fixture = planned("binding-torn-manifest");

    interrupted(fixture);
    const manifestPath = join(fixture.backupDir, "manifest.json");

    writeFileSync(manifestPath, readFileSync(manifestPath, "utf8").slice(0, 40));

    expect(apply(fixture)).toMatchObject({ status: "invalid" });
    expect(restore(fixture)).toMatchObject({ status: "invalid" });
    expect(verifyMigration({ stateRoot: fixture.root, backupDir: fixture.backupDir, dependencies: fakeDependencies })).toMatchObject({ status: "invalid" });
  });

  it("should refuse to roll back over files a session added after a crash, its checkpoints included, and remove and list them only when changes are discarded", () => {
    const fixture = planned("resume-unplanned");
    const checkpoints = "works/alpha/state/checkpoints";
    // a later session's checkpoint names its own lease token
    const added = ["works/alpha/state/review.mdcx", `${checkpoints}/${"a".repeat(64)}.json`];
    // recorded under the token the crashed commit began under, so the crashed run's own and no conflict
    const own = `${checkpoints}/${"b".repeat(64)}.json`;
    const checkpoint = (token: string): string => `${JSON.stringify({ lease_token_sha256: sha256(token) })}\n`;

    expect(() =>
      apply(fixture, {
        fault: (point) => {
          if (point.step === "commit" && point.scope === "works/alpha") throw new Crash("commit");
        },
      }),
    ).toThrow(Crash);
    mkdirSync(join(fixture.root, checkpoints), { recursive: true });
    writeFileSync(join(fixture.root, added[0]!), "added after the crash\n");
    writeFileSync(join(fixture.root, added[1]!), checkpoint("a later session's token"));
    writeFileSync(join(fixture.root, own), checkpoint(fixture.token));

    const refused = apply(fixture);

    expect(refused.status === "partial" && refused.scopes.find(({ scope }) => scope === "works/alpha")).toEqual({ scope: "works/alpha", status: "changed", detail: added });
    expect([...added, own].map((path) => existsSync(join(fixture.root, path)))).toEqual([true, true, true]);

    const discarded = apply(fixture, { discardChanges: true });

    expect(discarded).toMatchObject({ status: "applied" });
    expect(discarded.status === "applied" && discarded.scopes.find(({ scope }) => scope === "works/alpha")).toEqual({
      scope: "works/alpha",
      status: "committed",
      detail: added.map((path) => `discarded ${path}`),
    });
    expect([...added, own].map((path) => existsSync(join(fixture.root, path)))).toEqual([false, false, false]);
  });

  it("should refuse to roll back over a planned write a session amended between commit and seal, and reset and list it only when changes are discarded", () => {
    const fixture = planned("resume-amended");
    const root = "works/alpha/state.mdcx";

    expect(() =>
      apply(fixture, {
        fault: (point) => {
          if (point.step === "seal" && point.scope === "works/alpha") throw new Crash("seal");
        },
      }),
    ).toThrow(Crash);
    const committed = readFileSync(join(fixture.root, root), "utf8");
    const amended = `${committed}\nAmended by a later session.\n`;

    writeFileSync(join(fixture.root, root), amended);

    const refused = apply(fixture);

    expect(refused.status === "partial" && refused.scopes.find(({ scope }) => scope === "works/alpha")).toEqual({ scope: "works/alpha", status: "changed", detail: [root] });
    expect(readFileSync(join(fixture.root, root), "utf8")).toBe(amended);

    const discarded = apply(fixture, { discardChanges: true });

    expect(discarded.status === "applied" && discarded.scopes.find(({ scope }) => scope === "works/alpha")).toEqual({
      scope: "works/alpha",
      status: "committed",
      detail: [`discarded ${root}`],
    });
    expect(readFileSync(join(fixture.root, root), "utf8")).toBe(committed);
  });

  it("should resume past a torn last line in the step journal", () => {
    const expected = reference();
    // the reference run's scratch name, so the marker and sweep event cite the same backup path
    const fixture = planned("run");

    interrupted(fixture);
    appendFileSync(join(fixture.backupDir, "progress.jsonl"), '{"scope":"works/al');

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(snapshot(fixture.root, withoutLiveState)).toEqual(expected);
  });

  it("should skip a stream when the lease ledger does not parse", () => {
    const fixture = planned("binding-torn-ledger");
    const ledger = join(fixture.backupDir, LEASE_LEDGER);

    writeFileSync(ledger, '{"beta":');

    expect(stateLeases(fixture.root, new Map(), true, ledger).lease("works/beta")).toMatchObject({ status: "skipped" });
  });
});
