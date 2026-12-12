/**
 * puts migrated scopes back to their backed-up bytes (D4): reverse commit order,
 * the scope root removed first, `lease.json` never restored, every restored file
 * re-hashed against the manifest, and a receipt of the result
 * @module
 */

import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  truncateSync,
} from "node:fs";
import { join, posix } from "node:path";

import { isFilesystemMetadata } from "../../../../scripts/state-codec.ts";
import {
  auxiliaryPaths,
  backupFile,
  scopeManifest,
  scopeOwnFiles,
  takeRunLock,
  verifyBackup,
  writeAtomic,
} from "./backup.ts";
import { ACTORS_LOCK, ACTORS_PATH, actorLinks, actorRefs, withActorsLock } from "./actors.ts";
import { materializeWrites, retainedPath, scopeRoot, sha256 } from "./plan.ts";
import { LeaseLost } from "./writer.ts";

import type { MigrationScope } from "./contract.ts";
import type { LeaseProvider } from "./apply.ts";
import type { BackupManifest, BackupVerdict } from "./backup.ts";
import type { MigrationPlan, PlanDependencies, PlannedScope } from "./plan.ts";
import type { GuardedFiles } from "./writer.ts";

/** a step of a scope's migration (D4), plus the run-wide backup steps */
export type Step = "backup" | "verify" | "actors" | "relocate" | "unrelocate" | "mark" | "retain" | "retire" | "commit" | "seal";

/** one `progress.jsonl` record */
export interface ProgressRecord {
  readonly scope: MigrationScope;
  readonly step: Step | "rollback";
  readonly phase: "begin" | "end";
  readonly at: string;
  /** on a stream's `commit` begin: the sha256 of the lease token the commit writes under, which state-write's checkpoints record as `lease_token_sha256` */
  readonly tokenSha256?: string;
}

/** where each scope stands according to `progress.jsonl` */
export type ScopeProgress = "pending" | "interrupted" | "rolled_back" | "sealed";

/**
 * reads the step journal
 * @param backupDir backup directory
 * @returns every record in order
 */
export function readProgress(backupDir: string): ProgressRecord[] {
  const path = join(backupDir, "progress.jsonl");

  if (!existsSync(path)) return [];

  const lines = readFileSync(path, "utf8").split("\n");

  // every record ends in a newline, so a crash mid-append leaves only the last line torn; earlier lines are whole
  return lines.flatMap((line, index) => {
    if (!line) return [];

    try {
      return [JSON.parse(line) as ProgressRecord];
    } catch (error) {
      if (index === lines.length - 1) return [];

      throw error;
    }
  });
}

/**
 * appends one record to the step journal
 * @param backupDir backup directory
 * @param record the record without its instant
 */
export function recordProgress(backupDir: string, record: Omit<ProgressRecord, "at">): void {
  const path = join(backupDir, "progress.jsonl");
  const text = existsSync(path) ? readFileSync(path) : undefined;

  // drop a record a crash tore mid-append, so the next record starts on its own line
  if (text?.length && text.at(-1) !== 0x0a) truncateSync(path, text.lastIndexOf(0x0a) + 1);

  appendFileSync(path, `${JSON.stringify({ ...record, at: new Date().toISOString() })}\n`);
}

/**
 * where a scope stands: sealed once `seal` ended, rolled back once a rollback ended after its last step began,
 * interrupted once any step began, otherwise pending
 * @param records the step journal
 * @param scope the scope
 * @returns its progress
 */
export function scopeProgress(records: readonly ProgressRecord[], scope: MigrationScope): ScopeProgress {
  // the run-wide steps journal under the global scope but are no part of its migration
  // moving a parked stream back is part of undoing it, not of its migration
  const own = records.filter((record) => record.scope === scope && !["backup", "verify", "actors", "unrelocate"].includes(record.step));
  const last = own.at(-1);

  if (!last) return "pending";
  if (last.step === "seal" && last.phase === "end") return "sealed";
  if (last.step === "rollback" && last.phase === "end") return "rolled_back";

  return "interrupted";
}

/**
 * the state-root-relative bytes a file holds, or undefined when absent
 * @param stateRoot absolute state root
 * @param path state-root-relative path
 * @returns hex sha256 or undefined
 */
export function currentHash(stateRoot: string, path: string): string | undefined {
  const absolute = join(stateRoot, path);

  return lstatSync(absolute, { throwIfNoEntry: false })?.isFile() ? sha256(readFileSync(absolute)) : undefined;
}

/**
 * returns one scope to its backed-up bytes: the root first, then every other
 * written, retained, or marker file, then every backed-up file except `lease.json`,
 * and removes checkpoints the migration's writes recorded
 * @param files guarded writer
 * @param backupDir backup directory
 * @param manifest verified manifest
 * @param plan the plan
 * @param scope the planned scope
 * @returns paths whose bytes still differ from the manifest
 */
export function resetScope(
  files: GuardedFiles,
  backupDir: string,
  manifest: BackupManifest,
  plan: MigrationPlan,
  scope: PlannedScope,
  discarded: readonly string[],
): string[] {
  const backed = new Map(scopeManifest(manifest, plan, scope.scope).map((file) => [file.path, file] as const));
  const root = scopeRoot(scope.scope);
  const written = [
    ...scope.writes.map(({ path }) => path).filter((path) => path === root),
    ...scope.writes.map(({ path }) => path).filter((path) => path !== root),
    ...auxiliaryPaths(scope),
  ];

  const restorable = [...backed.values()].filter(({ path }) => !path.endsWith("/lease.json") && path !== "lease.json");

  // a crash inside a file replacement strands its temporary sibling beside the target
  for (const path of strayTemporaries(files.stateRoot, [...written, ...restorable.map((file) => file.path)])) files.remove(path);

  // a writer that rolled its own files back may leave the folders it made, such as `legacy/`; removing prunes them
  for (const path of [...written, ...discarded])
    if (!backed.has(path) && (currentHash(files.stateRoot, path) !== undefined || emptyFolder(files.stateRoot, posix.dirname(path)))) files.remove(path);

  for (const file of restorable)
    if (currentHash(files.stateRoot, file.path) !== file.sha256)
      files.write(file.path, readFileSync(backupFile(backupDir, file.path)));

  return restorable.filter((file) => currentHash(files.stateRoot, file.path) !== file.sha256).map(({ path }) => path);
}

/**
 * the files of a scope that neither the backup holds nor the migration wrote, such as a
 * document or checkpoint a session added after the migration: restoring removes them, so
 * they are conflicts the user must discard. `lease.json`, `actors.mdcx` (reset on its own),
 * the actors lock, and a crashed replacement's temporaries are no such files
 * @param stateRoot absolute state root
 * @param manifest verified manifest
 * @param plan the plan
 * @param scope planned scope
 * @returns state-root-relative paths
 */
export function unplannedFiles(stateRoot: string, manifest: BackupManifest, plan: MigrationPlan, scope: PlannedScope): string[] {
  const known = new Set([
    ...scopeManifest(manifest, plan, scope.scope).map(({ path }) => path),
    ...scope.writes.map(({ path }) => path),
    ...auxiliaryPaths(scope),
  ]);
  const temporaries = new Set(strayTemporaries(stateRoot, [...known]));

  return scopeOwnFiles(stateRoot, scope).filter(
    (path) =>
      !known.has(path) &&
      !temporaries.has(path) &&
      posix.basename(path) !== "lease.json" &&
      path !== ACTORS_PATH &&
      !path.startsWith(`${ACTORS_LOCK}/`),
  );
}

/**
 * the backed-up files of a scope that a session changed after the migration: they exist and
 * differ from the backup, yet the migration neither wrote nor retained them, such as an edited
 * note or a recreated legacy document. Restoring overwrites them, so they are conflicts the user
 * must discard. `lease.json` is never restored and `actors.mdcx` is reset on its own
 * @param stateRoot absolute state root
 * @param manifest verified manifest
 * @param plan the plan
 * @param scope planned scope
 * @returns state-root-relative paths
 */
export function changedBackedFiles(stateRoot: string, manifest: BackupManifest, plan: MigrationPlan, scope: PlannedScope): string[] {
  const migrated = new Set([
    ...scope.writes.map(({ path }) => path),
    ...auxiliaryPaths(scope),
  ]);

  return scopeManifest(manifest, plan, scope.scope)
    .filter(({ path }) => !migrated.has(path) && posix.basename(path) !== "lease.json" && path !== ACTORS_PATH)
    .filter(({ path, sha256: backed }) => {
      const actual = currentHash(stateRoot, path);

      return actual !== undefined && actual !== backed;
    })
    .map(({ path }) => path);
}

/**
 * the temporary siblings a crashed file replacement leaves: `.<name>.migrate.<pid>` from the
 * guarded writer, `.<name>.backup.<random>` from replace-file.sh's copy fallback, and
 * `.state-write.<random>`, which state-write stages in the stream folder it writes under
 * @param stateRoot absolute state root
 * @param paths state-root-relative targets
 * @returns state-root-relative temporaries that exist
 */
function strayTemporaries(stateRoot: string, paths: readonly string[]): string[] {
  const folders = new Map<string, Set<string>>();

  for (const path of paths) folders.set(posix.dirname(path), (folders.get(posix.dirname(path)) ?? new Set()).add(posix.basename(path)));

  return [...folders].flatMap(([folder, names]) => {
    if (!lstatSync(join(stateRoot, folder), { throwIfNoEntry: false })?.isDirectory()) return [];

    return readdirSync(join(stateRoot, folder))
      .filter((entry) => {
        if (isFilesystemMetadata(entry)) return false;

        const temporary = /^\.(.+)\.(?:migrate|backup)\.[^.]+$/.exec(entry);

        if (/^\.state-write\.[A-Za-z0-9]+$/.test(entry)) return /^(?:works|archive)\/[^/]+$/.test(folder);

        return temporary !== null && names.has(temporary[1]!);
      })
      .map((entry) => posix.join(folder, entry));
  });
}

/**
 * tells whether a folder exists and holds nothing
 * @param stateRoot absolute state root
 * @param folder state-root-relative folder
 * @returns true for an empty folder
 */
function emptyFolder(stateRoot: string, folder: string): boolean {
  const absolute = join(stateRoot, folder);

  return lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory() === true && readdirSync(absolute).length === 0;
}

/**
 * whether a parked stream's folder sits in `archive/` now, by the step journal: a
 * `relocate` end moved it there and an `unrelocate` end moved it back; an unfinished
 * `relocate` is an atomic rename, so the one folder that exists says where it is
 * @param stateRoot absolute state root
 * @param records the step journal
 * @param scope planned scope
 * @returns true while the folder is relocated
 */
export function isRelocated(stateRoot: string, records: readonly ProgressRecord[], scope: PlannedScope): boolean {
  if (!scope.relocatedFrom) return false;

  const last = records.filter((record) => record.scope === scope.scope && (record.step === "relocate" || record.step === "unrelocate")).at(-1);

  if (!last) return false;
  if (last.step === "relocate" && last.phase === "begin") return existsSync(join(stateRoot, scope.scope));

  return last.step === "relocate" ? true : last.phase === "begin" && existsSync(join(stateRoot, scope.scope));
}

/**
 * moves a parked stream's archive folder back to its stream folder, journaled, removing an `archive/` it leaves empty
 * @param files guarded file access
 * @param backupDir backup directory holding the step journal
 * @param scope planned scope
 */
export function unrelocate(files: GuardedFiles, backupDir: string, scope: PlannedScope): void {
  const from = scope.relocatedFrom;

  if (!from || !isRelocated(files.stateRoot, readProgress(backupDir), scope)) return;

  files.guard();
  recordProgress(backupDir, { scope: scope.scope, step: "unrelocate", phase: "begin" });
  renameSync(join(files.stateRoot, scope.scope), join(files.stateRoot, from));

  const archive = join(files.stateRoot, "archive");

  if (readdirSync(archive).length === 0) rmdirSync(archive);
  recordProgress(backupDir, { scope: scope.scope, step: "unrelocate", phase: "end" });
}

/**
 * puts `actors.mdcx` back after every scope: the backed-up bytes, or no file when
 * the migration created it. state-write refuses both (it never drops an actor), so
 * this one step writes through the guarded writer under state-write's actors lock,
 * and only once no remaining document links an actor the reset drops
 * @param files guarded writer
 * @param backupDir backup directory
 * @param manifest verified manifest
 * @param options what the migration wrote and the user's overrides
 * @param options.planned hash of the actors.mdcx the migration wrote
 * @param options.discardChanges resets even an actors.mdcx changed since
 * @param options.breakLock removes an actors lock a killed restore left
 * @param options.lockTakerRunning whether a state-write or another migration runs; injected by tests
 * @returns issues that kept actors.mdcx from its backed-up state; empty when it matches
 */
export function resetActors(
  files: GuardedFiles,
  backupDir: string,
  manifest: BackupManifest,
  options: { readonly planned: string | undefined; readonly discardChanges?: boolean; readonly breakLock?: boolean; readonly lockTakerRunning?: () => boolean },
): string[] {
  const backed = manifest.files.find(({ path }) => path === ACTORS_PATH);
  const before = backed ? readFileSync(backupFile(backupDir, ACTORS_PATH)) : undefined;
  // a stream write may add an actor until the lock is held, so everything read from actors.mdcx is read under it
  const issues = withActorsLock(
    files.stateRoot,
    (): string[] => {
      const current = currentHash(files.stateRoot, ACTORS_PATH);

      if (current === backed?.sha256) return [];
      if (current !== options.planned && !options.discardChanges) return [`${ACTORS_PATH} changed since the migration wrote it`];

      const kept = new Set(before ? actorRefs(before.toString("utf8")) : []);
      const dropped = current === undefined ? [] : actorRefs(readFileSync(join(files.stateRoot, ACTORS_PATH), "utf8")).filter((ref) => !kept.has(ref));
      const linked = actorLinks(files.stateRoot, dropped);

      if (linked.length) return linked.map((link) => `${ACTORS_PATH} keeps its actors: ${link}`);

      if (before) files.write(ACTORS_PATH, before);
      else files.remove(ACTORS_PATH);

      return [];
    },
    {
      ...(options.breakLock !== undefined && { breakLock: options.breakLock }),
      ...(options.lockTakerRunning && { lockTakerRunning: options.lockTakerRunning }),
    },
  );

  return issues ?? [`${ACTORS_PATH} is locked by a running state-write: ${join(files.stateRoot, ACTORS_LOCK)}`];
}

export interface RestoreOptions {
  readonly backupDir: string;
  /** the manifest digest the user approved */
  readonly approve: string;
  /** guarded writer under the owning lease */
  readonly files: GuardedFiles;
  /** each stream's own lease, which restoring the stream needs */
  readonly leases: LeaseProvider;
  /** restores even over files changed since the migration wrote them */
  readonly discardChanges?: boolean;
  /** removes a run lock a dead run left; the user's call, never automatic */
  readonly breakLock?: boolean;
  /** whether a state-write or another migration runs, which keeps a broken actors lock; injected by tests */
  readonly lockTakerRunning?: () => boolean;
  readonly dependencies: Pick<PlanDependencies, "appendSweepEvent">;
}

/** how restore ended */
export type RestoreOutcome =
  | { readonly status: "restored"; readonly scopes: readonly MigrationScope[]; readonly receipt: string }
  /** every other scope restored; each skipped stream's lease could not be held, and `actors.mdcx` waits for a later restore */
  | {
      readonly status: "partial";
      readonly scopes: readonly MigrationScope[];
      readonly skipped: readonly { readonly scope: MigrationScope; readonly reason: string }[];
      readonly receipt: string;
    }
  | { readonly status: "invalid"; readonly issues: readonly string[] }
  | { readonly status: "approval_mismatch"; readonly expected: string }
  | { readonly status: "locked"; readonly issues: readonly string[] }
  | { readonly status: "conflict"; readonly conflicts: readonly string[] }
  | { readonly status: "mismatch"; readonly mismatches: readonly string[]; readonly receipt: string }
  | { readonly status: "lease_lost"; readonly detail: string };

/**
 * restores every scope the migration touched, in reverse commit order
 * @param options backup, approval, writer, and conflict policy
 * @returns the outcome; nothing is written unless the backup verifies, the approval matches, and no conflict stands
 */
export function restoreMigration(options: RestoreOptions): RestoreOutcome {
  const { backupDir, files } = options;
  const verdict = verifyBackup(backupDir, files.stateRoot);

  if (verdict.status === "invalid") return verdict;

  if (verdict.manifestDigest !== options.approve) return { status: "approval_mismatch", expected: verdict.manifestDigest };

  const lock = takeRunLock(backupDir, options.breakLock ?? false);

  if (lock.status === "locked") return lock;

  try {
    return restoreLocked(options, verdict);
  } finally {
    lock.release();
  }
}

/**
 * brings back the folders the root held before the migration that a reset pruned once they
 * emptied, inside the scopes restore reset only: a scope it did not touch stays as its owner
 * left it, so a stream retired since keeps no ghost folder
 * @param files guarded writer
 * @param manifest the backup manifest
 * @param restored the scopes this restore covers, including a parked stream a crashed restore already moved back
 */
function restoreFolders(files: GuardedFiles, manifest: BackupManifest, restored: readonly PlannedScope[]): void {
  const owners = restored.flatMap(({ scope, relocatedFrom }) => (relocatedFrom ? [scope, relocatedFrom] : [scope]));
  const owned = (folder: string): boolean =>
    owners.some((owner) => (owner === "" ? !/^(?:works|archive)(?:\/|$)/.test(folder) : folder === owner || folder.startsWith(`${owner}/`)));
  const missing = manifest.folders.filter((folder) => owned(folder) && !existsSync(join(files.stateRoot, folder)));

  if (!missing.length) return;

  files.guard();
  for (const folder of missing) mkdirSync(join(files.stateRoot, folder), { recursive: true });
}

/**
 * the restore run under the backup's run lock
 * @param options the restore options
 * @param verdict the verified backup
 * @returns the outcome
 */
function restoreLocked(options: RestoreOptions, verdict: Extract<BackupVerdict, { status: "verified" }>): RestoreOutcome {
  try {
    return restoreLeased(options, verdict);
  } finally {
    options.leases.release();
  }
}

/** a verified backup */
type VerifiedBackup = Extract<BackupVerdict, { status: "verified" }>;

/** a touched stream whose lease another session holds, and why */
type SkippedScope = { readonly scope: MigrationScope; readonly reason: string };

/**
 * restores every touched scope whose stream lease this run holds, skipping the others
 * @param options the restore options
 * @param verdict the verified backup
 * @returns the outcome
 */
function restoreLeased(options: RestoreOptions, verdict: VerifiedBackup): RestoreOutcome {
  const { backupDir, files } = options;
  const { plan } = verdict;
  const records = readProgress(backupDir);
  const { touched, skipped } = leasedScopes(options, plan, records);
  // a parked stream back in its stream folder was reset before it moved back (or never moved), so nothing is left to reset
  const resettable = touched.filter((scope) => !scope.relocatedFrom || isRelocated(files.stateRoot, records, scope));
  const unplanned = new Map(resettable.map((scope) => [scope.scope, unplannedFiles(files.stateRoot, verdict.manifest, plan, scope)] as const));
  const actorsWritten = records.some(({ step }) => step === "actors");
  const conflicts = restoreConflicts(options, verdict, { touched, resettable, unplanned, actorsWritten });

  if (conflicts.length && !options.discardChanges) return { status: "conflict", conflicts };

  const mismatches: string[] = [];

  try {
    for (const scope of resettable) {
      mismatches.push(...resetScope(files, backupDir, verdict.manifest, plan, scope, unplanned.get(scope.scope) ?? []));
      unrelocate(files, backupDir, scope);
    }

    restoreFolders(files, verdict.manifest, touched);

    // the pre-step ran before every scope, so it is undone after all of them; a skipped stream still links it, so it stays until a later restore
    if (actorsWritten && !skipped.length) mismatches.push(...resetActors(files, backupDir, verdict.manifest, {
        planned: plan.actorsDocument?.sha256,
        ...(options.discardChanges !== undefined && { discardChanges: options.discardChanges }),
        ...(options.breakLock !== undefined && { breakLock: options.breakLock }),
        ...(options.lockTakerRunning && { lockTakerRunning: options.lockTakerRunning }),
      }));
  } catch (error) {
    if (error instanceof LeaseLost) return { status: "lease_lost", detail: error.detail };

    throw error;
  }

  const receipt = writeRestoreReceipt(backupDir, { manifestDigest: verdict.manifestDigest, scopes: touched.map(({ scope }) => scope), skipped, discarded: conflicts, mismatches });

  if (mismatches.length) return { status: "mismatch", mismatches, receipt };

  return skipped.length
    ? { status: "partial", scopes: touched.map(({ scope }) => scope), skipped, receipt }
    : { status: "restored", scopes: touched.map(({ scope }) => scope), receipt };
}

/**
 * the scopes the migration touched, last first, split by whether this run holds each stream's lease
 * @param options the restore options
 * @param plan the backed-up plan
 * @param records the run's progress records
 * @returns the scopes to restore, and the streams skipped with why
 */
function leasedScopes(
  options: RestoreOptions,
  plan: MigrationPlan,
  records: ReturnType<typeof readProgress>,
): { touched: PlannedScope[]; skipped: SkippedScope[] } {
  const skipped: SkippedScope[] = [];
  // writing a stream back to legacy files is a write into it, so it needs that stream's own lease (D1)
  const touched = plan.scopes
    .filter(({ scope }) => scopeProgress(records, scope) !== "pending")
    .reverse()
    .filter((scope) => {
      const lease = scope.type === "stream" ? options.leases.lease(scope.scope as `works/${string}`) : undefined;

      if (lease?.status === "skipped") skipped.push({ scope: scope.scope, reason: lease.reason });

      return lease?.status !== "skipped";
    });

  return { touched, skipped };
}

/**
 * the files a restore would discard: written files changed since, unplanned files, changed backed files, and an amended actors.mdcx
 * @param options the restore options
 * @param verdict the verified backup
 * @param scopes the touched and resettable scopes, each resettable scope's unplanned files, and whether actors.mdcx was written
 * @returns the conflicting paths
 */
function restoreConflicts(
  options: RestoreOptions,
  verdict: VerifiedBackup,
  scopes: {
    readonly touched: readonly PlannedScope[];
    readonly resettable: readonly PlannedScope[];
    readonly unplanned: ReadonlyMap<MigrationScope, readonly string[]>;
    readonly actorsWritten: boolean;
  },
): string[] {
  const { files } = options;
  const { plan, manifest } = verdict;
  const { touched, resettable, unplanned, actorsWritten } = scopes;
  const written = touched.flatMap((scope) => {
    const planned = materializeWrites(plan, scope, manifest.planDigest, options.dependencies);
    const retained = scope.sources.flatMap((source) => {
      const path = retainedPath(scope.scope, source.path);

      return path ? [{ path, sha256: source.sha256 }] : [];
    });

    return [...planned, ...retained].flatMap(({ path, sha256: expected }) => {
      const actual = currentHash(files.stateRoot, path);

      return actual === undefined || actual === expected ? [] : [path];
    });
  });
  const actorsNow = currentHash(files.stateRoot, ACTORS_PATH);
  const actorsBacked = manifest.files.find(({ path }) => path === ACTORS_PATH)?.sha256;
  // actors.mdcx the migration wrote and someone then amended
  const actorsAmended = actorsWritten && actorsNow !== plan.actorsDocument?.sha256 && actorsNow !== actorsBacked;

  return [
    ...written,
    ...[...unplanned.values()].flat(),
    ...resettable.flatMap((scope) => changedBackedFiles(files.stateRoot, manifest, plan, scope)),
    ...(actorsAmended ? [ACTORS_PATH] : []),
  ];
}

/**
 * writes the restore's receipt into the backup
 * @param backupDir backup directory
 * @param record what the restore covered, skipped, discarded, and could not match
 * @returns the receipt path
 */
function writeRestoreReceipt(
  backupDir: string,
  record: {
    readonly manifestDigest: string;
    readonly scopes: readonly MigrationScope[];
    readonly skipped: readonly SkippedScope[];
    readonly discarded: readonly string[];
    readonly mismatches: readonly string[];
  },
): string {
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
  const receipt = join(backupDir, "receipts", `restore-${stamp}.json`);
  const { manifestDigest, scopes, skipped, discarded, mismatches } = record;

  mkdirSync(join(backupDir, "receipts"), { recursive: true });
  writeAtomic(
    receipt,
    `${JSON.stringify({ restoredAt: new Date().toISOString(), manifestDigest, scopes, skipped, discarded, mismatches }, null, 2)}\n`,
  );

  return receipt;
}
