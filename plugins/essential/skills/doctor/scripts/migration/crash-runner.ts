/**
 * test seam: runs one apply or restore over a parked fixture and kills its own process
 * at the nth matching mutation, so a crash leaves exactly what a dead process leaves
 * (an in-process throw would be caught: state-write's transaction and the guarded
 * commit both treat a thrown write as a failed one and roll it back)
 *
 * usage: bun --install=force crash-runner.ts <json { fixture, run, scope, step?, operation?, nth }>
 * @module
 */

import { join } from "node:path";

import { stateContractRevision } from "../../../../scripts/state-bootstrap.ts";
import { applyMigration, stateLeases } from "./apply.ts";
import { verifyBackup } from "./backup.ts";
import { registry } from "./kinds/index.ts";
import { appendSweepEvent } from "./kinds/journal.ts";
import { unexplainedFacts } from "./parity.ts";
import { restoreMigration } from "./restore.ts";
import { guardedFiles } from "./writer.ts";

import type { FaultPoint } from "./apply.ts";
import type { PlanDependencies } from "./plan.ts";
import type { ParkedFixture } from "./test-support.ts";
import type { FileMutation, Heartbeat } from "./writer.ts";

// this module runs as its own process, where vitest does not resolve, so the parked fixture's runs live here rather than in test-support

/** the real kinds, parity, and sweep journal */
export const realDependencies: PlanDependencies = { registry, parity: unexplainedFacts, appendSweepEvent, contractRevision: stateContractRevision() };

/**
 * an owning-lease heartbeat that always holds: runs that test recovery rather than lease loss use it, because a
 * `state-lease heartbeat` shell before every mutation doubles a run; the fixture's real lease outlives a run by its 1800 s TTL
 * @returns ok
 */
export const heldHeartbeat: Heartbeat = () => ({ status: "ok" });

/** the parked fixture's scopes: its live stream, its parked stream's archive scope, and the global scope */
const PARKED_SCOPES = ["works/lantern-index", "archive/harbor-sketch", ""] as const;

/**
 * the parked-fixture scope a state-root-relative path belongs to
 * @param path state-root-relative path
 * @returns the scope; the global scope for root files
 */
function parkedScopeOf(path: string): (typeof PARKED_SCOPES)[number] {
  return PARKED_SCOPES.find((scope) => scope !== "" && path.startsWith(`${scope}/`)) ?? "";
}

/**
 * applies the stored plan with the owner token, acquiring the other streams' leases
 * @param fixture the fixture
 * @param fault optional crash hook
 * @param breakLock removes the run lock a killed run left
 * @returns the outcome
 */
export function applyParked(fixture: ParkedFixture, fault?: (point: FaultPoint) => void, breakLock = false): ReturnType<typeof applyMigration> {
  return applyMigration({
    stateRoot: fixture.root,
    backupDir: fixture.backupDir,
    approve: fixture.digest,
    statesParent: join(fixture.root, "..", "states-parent"),
    session: {
      heartbeat: heldHeartbeat,
      owner: { workDirectory: fixture.ownerDirectory, token: fixture.token },
      leases: stateLeases(fixture.root, new Map([["lantern-index", fixture.token]]), true),
    },
    dependencies: realDependencies,
    breakLock,
    ...(fault && { fault }),
  });
}

/**
 * restores with the backup's own manifest digest
 * @param fixture the fixture
 * @param fault optional crash hook on each file mutation
 * @param breakLock removes the run lock a killed run left
 * @returns the outcome
 */
export function restoreParked(fixture: ParkedFixture, fault?: (mutation: FileMutation) => void, breakLock = false): ReturnType<typeof restoreMigration> {
  const verdict = verifyBackup(fixture.backupDir, fixture.root);

  return restoreMigration({
    backupDir: fixture.backupDir,
    approve: verdict.status === "verified" ? verdict.manifestDigest : "",
    files: guardedFiles(fixture.root, heldHeartbeat, fault),
    leases: stateLeases(fixture.root, new Map([["lantern-index", fixture.token]]), true),
    dependencies: realDependencies,
    breakLock,
    // the killed run is gone, but other specs' migrations show in this machine's process table and would keep its actors lock
    lockTakerRunning: () => false,
  });
}


/** where the child kills itself */
export interface CrashSelector {
  readonly run: "apply" | "restore";
  readonly scope: string;
  readonly step?: FaultPoint["step"];
  readonly operation?: FileMutation["operation"];
  /** the state-root-relative file the mutation targets */
  readonly path?: string;
  /** one-based ordinal among the matching mutations */
  readonly nth: number;
}

/**
 * whether an apply fault point is a mutation the selector counts
 * @param selector the selector
 * @param point the point
 * @returns true when it counts
 */
function selectsPoint(selector: Omit<CrashSelector, "nth" | "run">, point: FaultPoint): boolean {
  return (
    point.path !== undefined &&
    point.scope === selector.scope &&
    (selector.step === undefined || point.step === selector.step) &&
    (selector.operation === undefined || point.operation === selector.operation) &&
    (selector.path === undefined || point.path === selector.path)
  );
}

/**
 * whether a restore mutation is one the selector counts
 * @param selector the selector
 * @param mutation the mutation
 * @returns true when it counts
 */
function selectsMutation(selector: Omit<CrashSelector, "nth" | "run">, mutation: FileMutation): boolean {
  return (
    parkedScopeOf(mutation.path) === selector.scope &&
    (selector.operation === undefined || mutation.operation === selector.operation) &&
    (selector.path === undefined || mutation.path === selector.path)
  );
}

if (import.meta.main) {
  const { fixture, ...selector } = JSON.parse(process.argv[2]!) as CrashSelector & { readonly fixture: ParkedFixture };
  let seen = 0;
  const die = (): void => {
    if (++seen === selector.nth) process.kill(process.pid, "SIGKILL");
  };

  if (selector.run === "apply") applyParked(fixture, (point) => (selectsPoint(selector, point) ? die() : undefined));
  else restoreParked(fixture, (mutation) => (selectsMutation(selector, mutation) ? die() : undefined));
}
