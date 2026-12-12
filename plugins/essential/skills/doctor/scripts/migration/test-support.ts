import { spawnSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { decodeDocument, encodeDocument, kindForPath } from "../../../../scripts/state-codec.ts";
import { StateRoot, stream } from "../test-support.ts";
import { applyMigration, stateLeases } from "./apply.ts";
import { heldHeartbeat, realDependencies } from "./crash-runner.ts";
import { storePlan, verifyBackup } from "./backup.ts";
import { appendSweepEvent } from "./kinds/journal.ts";
import { CONTRACT_REVISION, FIXTURE_ROOT } from "./kinds/test-support.ts";
import { planMigration, sha256 } from "./plan.ts";
import { restoreMigration } from "./restore.ts";
import { guardedFiles, leaseHeartbeat } from "./writer.ts";

import type { DocumentKind } from "../../../../scripts/state-model.ts";
import type { ApplyOptions, ApplySession } from "./apply.ts";
import type { CrashSelector } from "./crash-runner.ts";
import type { KindMigration } from "./contract.ts";
import type { MigrationRegistry, PlanDependencies } from "./plan.ts";

const LEASE = resolve(import.meta.dirname, "../../../../scripts/state-lease");

/** a fixed plan clock (D8) */
export const PLANNED_AT = "2026-01-02T03:04:05Z";

const NO_FACTS = { ids: [], statuses: [], edges: [], evidence: [], links: [] };

/**
 * a fake kind migration: the legacy file holds the typed input as JSON
 * @param kind document kind
 * @returns the fake
 */
function fakeKind<Kind extends DocumentKind>(kind: Kind): KindMigration<Kind> {
  return {
    kind,
    convert: (document) => ({ status: "converted", kind, input: JSON.parse(document.source), residue: [] }),
    legacyFacts: () => NO_FACTS,
    convertedFacts: () => NO_FACTS,
  };
}

/** fake registry over the kinds the fixtures use */
export const fakeRegistry: MigrationRegistry = {
  stream: fakeKind("stream"),
  charter: fakeKind("charter"),
  journal: fakeKind("journal"),
  overview: fakeKind("overview"),
};

/** injected helpers with fake converters, a parity check that passes, and the real sweep appender */
export const fakeDependencies: PlanDependencies = {
  registry: fakeRegistry,
  parity: () => [],
  appendSweepEvent,
  contractRevision: CONTRACT_REVISION,
};

/**
 * every regular file under a folder with its bytes' sha256
 * @param root absolute folder
 * @param skip predicate on relative paths to leave out
 * @returns relative path → sha256
 */
export function snapshot(root: string, skip: (path: string) => boolean = () => false): Record<string, string> {
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
      .filter((path) => !skip(path))
      .sort()
      .map((path) => [path, sha256(readFileSync(join(root, path)))]),
  );
}

/** leaves out live lease files */
export const withoutLeases = (path: string): boolean => path.endsWith("lease.json");

/** leaves out live lease files and session checkpoints, which carry run-specific identities */
export const withoutLiveState = (path: string): boolean =>
  withoutLeases(path) || path.includes("/state/checkpoints/");

/**
 * runs one state-lease verb
 * @param args verb and flags
 * @returns parsed JSON output
 */
export function lease(...args: readonly string[]): Record<string, unknown> {
  const completed = spawnSync(LEASE, args, { encoding: "utf8" });

  return JSON.parse(completed.stdout) as Record<string, unknown>;
}

/** a legacy state root at fixed paths, with the owner's lease held */
export interface LegacyFixture {
  readonly root: string;
  readonly backupDir: string;
  /** the owner stream's token */
  readonly token: string;
  readonly ownerDirectory: string;
}

/**
 * converts every `.mdcx` under a root into a legacy `.md` holding its typed input as JSON
 * @param root absolute state root
 */
function legacify(root: string): void {
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".mdcx")) continue;

    const absolute = join(entry.parentPath, entry.name);
    const path = absolute.slice(root.length + 1);
    const kind = kindForPath(path)!;
    const decoded = decodeDocument(readFileSync(absolute, "utf8"), kind, path);

    if (decoded.status !== "decoded") throw new Error(`fixture ${path} is invalid`);

    writeFileSync(absolute.replace(/\.mdcx$/, ".md"), JSON.stringify(decoded.document));
    rmSync(absolute);
  }
}

/**
 * builds a two-stream legacy state root plus AppleDouble sidecars of a file and a folder that
 * every step must leave in place, at fixed locations, so independent runs produce identical bytes
 * @param base absolute folder reused across runs
 * @returns the fixture
 */
export function legacyFixture(base: string): LegacyFixture {
  rmSync(base, { recursive: true, force: true });
  mkdirSync(base, { recursive: true });

  const state = new StateRoot();
  const statusAt = ["2026-01-01T00:00:00Z"];

  stream(state, "alpha", { statusAt });
  stream(state, "beta", { statusAt });
  state.overview({ alpha: {}, beta: {} });
  legacify(state.root);
  state.file("works/beta/._goal.md", Buffer.from([0, 5, 22, 7]));
  state.file("works/._beta", Buffer.from([0, 5, 22, 7]));

  const root = join(realpathSync(base), "state");

  renameSync(state.root, root);
  mkdirSync(state.root);

  const ownerDirectory = join(root, "works/alpha");
  const acquired = lease("acquire", "--work-dir", ownerDirectory, "--capability", "essential:doctor");

  return { root, backupDir: join(realpathSync(base), "backup"), token: String(acquired.token), ownerDirectory };
}

/**
 * a fresh scratch folder under the system temp directory
 * @param name stable name, so reruns reuse the same absolute paths
 * @returns absolute path
 */
export function scratch(name: string): string {
  const path = join(realpathSync(tmpdir()), `migrate-state-spec-${process.pid}`, name);

  if (lstatSync(path, { throwIfNoEntry: false })) rmSync(path, { recursive: true, force: true });

  return path;
}

export { leaseHeartbeat };
export { applyParked, heldHeartbeat, realDependencies, restoreParked } from "./crash-runner.ts";

/** thrown by a fault hook to simulate a crash */
export class Crash extends Error {}

/** a legacy fixture with its plan stored */
export type PlannedLegacy = LegacyFixture & { readonly digest: string; readonly pristine: Record<string, string> };

/**
 * builds the legacy fixture and stores its plan
 * @param name scratch name
 * @param edit changes the legacy root before planning
 * @returns the fixture, its plan digest, and its pristine snapshot
 */
export function plannedLegacy(name: string, edit: (root: string) => void = () => undefined): PlannedLegacy {
  const fixture = legacyFixture(scratch(name));

  edit(fixture.root);
  const plan = planMigration({ stateRoot: fixture.root, backupDir: fixture.backupDir, plannedAt: PLANNED_AT, dependencies: fakeDependencies });

  return { ...fixture, digest: storePlan(fixture.backupDir, plan), pristine: snapshot(fixture.root, withoutLeases) };
}

/**
 * runs apply over a legacy fixture with the owner's stream token, acquiring the other stream's lease
 * @param fixture the fixture
 * @param overrides option and session overrides
 * @returns the outcome
 */
export function applyLegacy(fixture: PlannedLegacy, overrides: Partial<ApplyOptions & ApplySession> = {}): ReturnType<typeof applyMigration> {
  const { heartbeat, owner, leases, ...options } = overrides;

  return applyMigration({
    stateRoot: fixture.root,
    backupDir: fixture.backupDir,
    approve: fixture.digest,
    statesParent: join(fixture.root, "..", "states-parent"),
    session: {
      heartbeat: heartbeat ?? heldHeartbeat,
      owner: owner ?? { workDirectory: fixture.ownerDirectory, token: fixture.token },
      leases: leases ?? stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
    },
    dependencies: fakeDependencies,
    ...options,
  });
}

/**
 * restores a legacy fixture with the backup's own manifest digest
 * @param fixture the fixture
 * @param discardChanges whether to override conflicts
 * @returns the outcome
 */
export function restoreLegacy(fixture: PlannedLegacy, discardChanges = false): ReturnType<typeof restoreMigration> {
  const verdict = verifyBackup(fixture.backupDir, fixture.root);

  return restoreMigration({
    backupDir: fixture.backupDir,
    approve: verdict.status === "verified" ? verdict.manifestDigest : "",
    files: guardedFiles(fixture.root, heldHeartbeat),
    leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true),
    discardChanges,
    dependencies: fakeDependencies,
  });
}

/**
 * the tree an uninterrupted apply of the `run` legacy fixture leaves, live state aside; built once per test file
 * @returns relative path to sha256
 */
export const legacyReference = (() => {
  let cached: Record<string, string> | undefined;

  return (): Record<string, string> => {
    if (!cached) {
      const fixture = plannedLegacy("run");
      const outcome = applyLegacy(fixture);

      if (outcome.status !== "applied") throw new Error(`the reference apply ended ${outcome.status}`);
      cached = snapshot(fixture.root, withoutLiveState);
    }

    return cached;
  };
})();

/**
 * the synthetic legacy root, whose `harbor-sketch` stream is parked, planned with the owner lease on `lantern-index`
 * @param name scratch name
 * @returns paths, the owner token, the plan digest, and the pristine snapshot
 */
export function parkedFixture(name: string) {
  const base = scratch(name);
  const root = join(base, "state");
  const backupDir = join(base, "backup");

  cpSync(FIXTURE_ROOT, root, { recursive: true });
  // a lane with no state file blocks the global scope, which these cases need committed
  rmSync(join(root, "works/lantern-lane"), { recursive: true });
  writeFileSync(
    join(root, "actors.mdcx"),
    encodeDocument("actors", {
      attributes: { schema: "essential.state/v1", updated: PLANNED_AT },
      blocks: [
        {
          type: "actor",
          ref: "unrecorded",
          attributes: { party: "unknown", name: "Unrecorded legacy actor" },
          body: "Stands in for actors legacy files did not name.",
        },
      ],
    }),
  );
  mkdirSync(backupDir, { recursive: true });

  const ownerDirectory = join(root, "works/lantern-index");
  const token = String(lease("acquire", "--work-dir", ownerDirectory, "--capability", "essential:doctor").token);
  const plan = planMigration({ stateRoot: root, backupDir, plannedAt: PLANNED_AT, dependencies: realDependencies });

  return { root, backupDir, ownerDirectory, token, digest: storePlan(backupDir, plan), pristine: snapshot(root, withoutLeases) };
}

export type ParkedFixture = ReturnType<typeof parkedFixture>;

/**
 * a fault hook that throws {@link Crash} at the nth point a predicate accepts
 * @param accepts selects the counted points
 * @param nth one-based ordinal of the point to crash at
 * @returns the hook
 */
export function crashOn<Point>(accepts: (point: Point) => boolean, nth: number): (point: Point) => void {
  let seen = 0;

  return (point) => {
    if (accepts(point) && ++seen === nth) throw new Crash(`crash at point ${nth}`);
  };
}

/**
 * runs an apply or restore over the fixture in a child process that kills itself at the selected mutation
 * @param fixture the fixture
 * @param selector where to crash
 * @returns the signal that ended the child; `SIGKILL` once it crashed where selected
 */
export function crashChild(fixture: ParkedFixture, selector: CrashSelector): NodeJS.Signals | null {
  const completed = spawnSync(process.execPath, [join(import.meta.dirname, "crash-runner.ts"), JSON.stringify({ fixture, ...selector })], {
    encoding: "utf8",
  });

  return completed.signal;
}
