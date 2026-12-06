import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { bootstrapDocuments } from "../../../../scripts/state-bootstrap.ts";
import { sha256 } from "./plan.ts";
import { stateWriter } from "../../../../scripts/state-transaction.ts";
import { actorRefs, lockTakerListed } from "./actors.ts";
import { applyMigration, LEASE_LEDGER, stateLeases } from "./apply.ts";
import { BackupRefused, manifestDigest, RUN_LOCK, storePlan, takeRunLock, verifyBackup } from "./backup.ts";
import { planMigration } from "./plan.ts";
import { resetActors, restoreMigration } from "./restore.ts";
import { verifyMigration } from "./verify.ts";
import {
  fakeDependencies,
  fakeRegistry,
  lease,
  leaseHeartbeat,
  legacyFixture,
  PLANNED_AT,
  scratch,
  snapshot,
  withoutLeases,
  withoutLiveState,
} from "./test-support.ts";
import { guardedFiles } from "./writer.ts";

import type { ApplyOptions, ApplySession, FaultPoint } from "./apply.ts";
import type { LegacyFixture } from "./test-support.ts";
import type { Heartbeat } from "./writer.ts";

// every guarded mutation spawns a lease heartbeat and a replace-file shell, and every stream write spawns state-write, so one run takes seconds
vi.setConfig({ testTimeout: 60_000 });

type Fixture = LegacyFixture & { readonly digest: string; readonly pristine: Record<string, string> };

/**
 * builds the fixture and stores its plan
 * @param name scratch name
 * @param edit changes the legacy root before planning
 * @returns the fixture, its plan digest, and its pristine snapshot
 */
function planned(name: string, edit: (root: string) => void = () => undefined): Fixture {
  const fixture = legacyFixture(scratch(name));

  edit(fixture.root);
  const plan = planMigration({ stateRoot: fixture.root, backupDir: fixture.backupDir, plannedAt: PLANNED_AT, dependencies: fakeDependencies });

  return { ...fixture, digest: storePlan(fixture.backupDir, plan), pristine: snapshot(fixture.root, withoutLeases) };
}

/**
 * runs apply with the real owner lease and stream tokens
 * @param fixture the fixture
 * @param overrides option and session overrides
 * @returns the outcome
 */
function apply(fixture: Fixture, overrides: Partial<ApplyOptions & ApplySession> = {}): ReturnType<typeof applyMigration> {
  const { heartbeat, owner, leases, ...options } = overrides;

  return applyMigration({
    stateRoot: fixture.root,
    backupDir: fixture.backupDir,
    approve: fixture.digest,
    statesParent: join(fixture.root, "..", "states-parent"),
    session: {
      heartbeat: heartbeat ?? leaseHeartbeat(fixture.ownerDirectory, fixture.token),
      owner: owner ?? { workDirectory: fixture.ownerDirectory, token: fixture.token },
      leases: leases ?? stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
    },
    dependencies: fakeDependencies,
    ...options,
  });
}

/**
 * restores with the backup's own manifest digest
 * @param fixture the fixture
 * @param discardChanges whether to override conflicts
 * @returns the outcome
 */
function restore(fixture: Fixture, discardChanges = false): ReturnType<typeof restoreMigration> {
  const verdict = verifyBackup(fixture.backupDir, fixture.root);
  const approve = verdict.status === "verified" ? verdict.manifestDigest : "";

  return restoreMigration({
    backupDir: fixture.backupDir,
    approve,
    files: guardedFiles(fixture.root, leaseHeartbeat(fixture.ownerDirectory, fixture.token)),
    leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
    discardChanges,
    dependencies: fakeDependencies,
  });
}

/** thrown by a fault hook to simulate a crash */
class Crash extends Error {}

const reference = (() => {
  let cached: Record<string, string> | undefined;

  return (): Record<string, string> => {
    if (!cached) {
      const fixture = planned("run");

      expect(apply(fixture)).toMatchObject({ status: "applied" });
      cached = snapshot(fixture.root, withoutLiveState);
    }

    return cached;
  };
})();

describe("fn:applyMigration", () => {
  it("should commit every scope, retire the legacy files, and append one sweep event per stream", () => {
    const fixture = planned("run");

    const result = apply(fixture);
    const journal = readFileSync(join(fixture.root, "works/alpha/state/journal.mdcx"), "utf8");
    const root = readFileSync(join(fixture.root, "works/alpha/state.mdcx"), "utf8");
    const evidence = `ev-sweep-${fixture.digest.slice(0, 12)}`;
    const tree = snapshot(fixture.root, withoutLiveState);

    expect(result).toMatchObject({ status: "applied" });
    expect(Object.keys(tree).filter((path) => /\.md$/.test(path) && !path.includes("/artifacts/"))).toEqual([]);
    expect(tree).toHaveProperty(["works/beta/artifacts/legacy-state/._goal.md"]);
    expect(tree).toHaveProperty(["overview.mdcx"]);
    expect(journal.match(/eventType: sweep/g)).toHaveLength(1);
    expect(journal).toContain(`../state.mdcx#${evidence}`);
    expect(root).toContain(`#${evidence}`);
    expect(root).toContain(fixture.digest);
  });

  it("should mark the global scope in legacy/MIGRATION.json while migrating it and seal the marker on commit", () => {
    const fixture = planned("run");
    const marker = (): unknown => JSON.parse(readFileSync(join(fixture.root, "legacy/MIGRATION.json"), "utf8"));

    expect(() =>
      apply(fixture, {
        fault: (point) => {
          if (point.step === "seal" && point.scope === "") throw new Crash("seal");
        },
      }),
    ).toThrow(Crash);
    expect(marker()).toEqual(expect.objectContaining({ status: "migrating", planDigest: fixture.digest }));

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(marker()).toEqual(expect.objectContaining({ status: "committed", planDigest: fixture.digest }));
  });

  it("should report a legacy state document left at the state root after the global scope sealed", () => {
    const fixture = planned("run");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    writeFileSync(join(fixture.root, "overview.md"), "# Overview\n");

    const verified = verifyMigration({ stateRoot: fixture.root, backupDir: fixture.backupDir, dependencies: fakeDependencies });

    expect(verified).toMatchObject({ status: "issues" });
    expect(verified.status === "issues" && verified.scopes.find(({ scope }) => scope === "")).toMatchObject({ progress: "sealed", legacy: ["overview.md"] });
  });

  it("should refuse a wrong digest without mutating anything", () => {
    const fixture = planned("approval");

    const result = apply(fixture, { approve: "0".repeat(64) });

    expect(result).toMatchObject({ status: "approval_mismatch" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should refuse when the state changed after the plan", () => {
    const fixture = planned("changed");

    writeFileSync(join(fixture.root, "works/beta/goal.md"), "{}");
    const before = snapshot(fixture.root, withoutLeases);

    const result = apply(fixture);

    expect(result).toMatchObject({ status: "state_changed" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(before);
  });

  it("should refuse a backup directory inside the state root or the states folder", () => {
    const fixture = planned("location");

    const inRoot = apply(fixture, { backupDir: join(fixture.root, "backup") });
    const inStates = apply(fixture, { statesParent: join(fixture.root, "..") });

    expect(inRoot).toMatchObject({ status: "invalid" });
    expect(inStates).toMatchObject({ status: "invalid" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should refuse a backup tampered with before verification without mutating the state", () => {
    const fixture = planned("tamper-apply");
    const tamper = (point: FaultPoint): void => {
      if (point.step === "verify") writeFileSync(join(fixture.backupDir, "files/works/alpha/goal.md"), "tampered");
    };

    const result = apply(fixture, { fault: tamper });

    expect(result).toMatchObject({ status: "invalid" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should skip a stream under a foreign live lease and block the global scope", () => {
    const fixture = planned("foreign");

    lease("acquire", "--work-dir", join(fixture.root, "works/beta"), "--session", "someone-else", "--capability", "pm");
    const result = apply(fixture);

    expect(result).toMatchObject({
      status: "partial",
      scopes: [
        { scope: "works/alpha", status: "committed" },
        { scope: "works/beta", status: "skipped", detail: ["contended"] },
        { scope: "", status: "blocked", detail: ["works/beta"] },
      ],
    });
  });

  it("should report a sealed stream committed on a rerun, whoever holds its lease now", () => {
    const fixture = planned("sealed-foreign");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    lease("acquire", "--work-dir", join(fixture.root, "works/beta"), "--session", "someone-else", "--capability", "pm");

    expect(apply(fixture)).toMatchObject({ status: "applied", scopes: expect.arrayContaining([{ scope: "works/beta", status: "committed" }]) });
  });

  it("should renew the stream leases a crashed run recorded instead of contending with them", () => {
    const fixture = planned("ledger");
    const ledger = join(fixture.backupDir, LEASE_LEDGER);
    // a run killed after acquiring beta's lease never releases it
    const crashed = stateLeases(fixture.root, new Map(), true, ledger).lease("works/beta");

    const result = apply(fixture, { leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true, ledger) });

    expect(crashed).toMatchObject({ status: "held", acquired: true });
    expect(result).toMatchObject({ status: "applied" });
    expect(JSON.parse(readFileSync(ledger, "utf8"))).toEqual({});
  });

  it("should leave no folder a stream writer made before a later write failed", () => {
    // an unowned note becomes a history document in a `legacy/` folder the stream has not got yet
    const fixture = planned("writer-folders", (root) => writeFileSync(join(root, "works/beta/notes.md"), "# Notes\n\nShelf order.\n"));
    const folders = (root: string): string[] =>
      readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
        .filter((folder) => folder.startsWith("works/beta") && !folder.includes("checkpoints"))
        .sort();
    const before = folders(fixture.root);
    let made = false;
    // state-write makes a target's folder; the transaction's own rollback removes the file but not the folder
    const streamWriter: typeof stateWriter = (workDirectory, token, options) => {
      const base = stateWriter(workDirectory, token, options);

      if (!workDirectory.endsWith("works/beta")) return base;

      return (operation) => {
        // the transaction's own rollback removals and restores still go through
        if (made && !("remove" in operation) && !("restore" in operation)) return { status: "failed", detail: `injected failure at ${operation.path}` };

        const result = base(operation);

        made = operation.path.includes("/legacy/");

        return result;
      };
    };

    const result = apply(fixture, { streamWriter });

    expect(made).toBe(true);
    expect(result).toMatchObject({ status: "rolled_back", scopes: expect.arrayContaining([{ scope: "works/beta", status: "rolled_back", detail: expect.any(Array) }]) });
    expect(folders(fixture.root)).toEqual(before);
  });

  it("should stop on a lost owner lease and write nothing after it", () => {
    const fixture = planned("lease-lost");
    const real = leaseHeartbeat(fixture.ownerDirectory, fixture.token);
    let calls = 0;
    let atLoss: Record<string, string> = {};
    // the fifth heartbeat falls inside the first stream's retain step
    const heartbeat: Heartbeat = () => {
      calls += 1;

      if (calls < 5) return real();

      atLoss = snapshot(fixture.root, withoutLeases);

      return { status: "lease_lost", detail: "expired" };
    };

    const result = apply(fixture, { heartbeat });

    expect(result).toMatchObject({ status: "lease_lost" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(atLoss);
  });
});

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

  it("should refuse a manifest digest the backup does not have", () => {
    const fixture = planned("restore-approval");

    apply(fixture);
    const before = snapshot(fixture.root, withoutLeases);
    const result = restoreMigration({
      backupDir: fixture.backupDir,
      approve: manifestDigest({ files: [] }),
      files: guardedFiles(fixture.root, leaseHeartbeat(fixture.ownerDirectory, fixture.token)),
    leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
      dependencies: fakeDependencies,
    });

    expect(result).toMatchObject({ status: "approval_mismatch" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(before);
  });
});

/** an `actors.mdcx` holding only the owner, as a first-use bootstrap writes it */
const OWNER_ONLY = bootstrapDocuments({ workId: "alpha", writtenUnder: "0000000", timestamp: PLANNED_AT })[0]!.content;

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
        files: guardedFiles(fixture.root, leaseHeartbeat(fixture.ownerDirectory, fixture.token)),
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
      files: guardedFiles(fixture.root, leaseHeartbeat(fixture.ownerDirectory, fixture.token)),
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

describe("fn:planMigration", () => {
  it.each([
    ["a root whose only legacy state document no kind migrates", "", "overview.md", (root: string) => writeFileSync(join(root, "overview.md"), "# Overview\n")],
    ["a stream holding a legacy state document no kind migrates", "works/alpha", "works/alpha/plan.md", (root: string) => writeFileSync(join(root, "works/alpha/plan.md"), "# Plan\n")],
  ])("should block and name %s instead of planning nothing to migrate", (_, scope, path, edit) => {
    const root = scope ? legacyFixture(scratch("unsupported-state")).root : join(scratch("unsupported-state-only"), "state");

    mkdirSync(root, { recursive: true });
    edit(root);
    const plan = planMigration({
      stateRoot: root,
      backupDir: join(root, "..", "backup"),
      plannedAt: PLANNED_AT,
      dependencies: { ...fakeDependencies, registry: { stream: fakeRegistry.stream, charter: fakeRegistry.charter, journal: fakeRegistry.journal } },
    });

    expect(plan.scopes.find((entry) => entry.scope === scope)?.verdict).toEqual({ status: "blocked", reason: "unsupported_state", issues: [expect.stringContaining(path)] });
  });
});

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

    const result = restore(fixture);

    expect(result).toMatchObject({ status: "mismatch", mismatches: [expect.stringContaining("works/gamma/notes.mdcx links unrecorded")] });
    expect(actorRefs(readFileSync(join(fixture.root, "actors.mdcx"), "utf8"))).toEqual(["owner", "unrecorded"]);
  });
});

const STEPS = ["backup", "verify", "actors", "mark", "retain", "retire", "commit", "seal"] as const;
const RUN_WIDE: readonly string[] = ["backup", "verify", "actors"];
const SCOPES = [
  { scope: "works/alpha", root: "works/alpha/state.mdcx" },
  { scope: "", root: "overview.mdcx" },
] as const;

describe("fault injection", () => {
  const cases = SCOPES.flatMap(({ scope, root }) => [
    ...STEPS.filter((step) => scope === "" || !RUN_WIDE.includes(step)).map((step) => ({
      name: `a crash at ${step} in scope "${scope}"`,
      fault: (point: FaultPoint): void => {
        if (point.step === step && point.scope === scope && point.path === undefined) throw new Crash(step);
      },
    })),
    {
      name: `a failed write mid-commit in scope "${scope}"`,
      fault: (point: FaultPoint): void => {
        if (point.step === "commit" && point.path === root) throw new Error("disk full");
      },
    },
  ]);

  it.each(cases)("should resume to the uninterrupted bytes after $name", ({ fault }: { readonly fault: (point: FaultPoint) => void }) => {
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

  it.each(cases)("should restore the pristine bytes after $name", ({ name, fault }: { readonly name: string; readonly fault: (point: FaultPoint) => void }) => {
    const fixture = planned("run");

    try {
      apply(fixture, { fault });
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
    }

    // a crash at the backup step leaves no manifest to restore from, and nothing changed
    expect(restore(fixture)).toMatchObject({ status: name === 'a crash at backup in scope ""' ? "invalid" : "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should restore the pristine bytes after a crash mid-restore and a second restore", () => {
    const fixture = planned("run");

    apply(fixture);
    const verdict = verifyBackup(fixture.backupDir, fixture.root);
    let writes = 0;
    const crashing = guardedFiles(fixture.root, leaseHeartbeat(fixture.ownerDirectory, fixture.token), () => {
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
