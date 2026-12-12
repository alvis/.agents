/**
 * the external, hashed backup a migration runs against (D2): exact bytes of every
 * file each migrated scope may change, a manifest of their hashes, and the plan
 * @module
 */

import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

import { isFilesystemMetadata, scopeFiles } from "../../../../scripts/state-codec.ts";
import { z } from "zod@4.6.7";
import { ACTORS_PATH } from "./actors.ts";
import {
  beforeRelocation,
  canonicalJson,
  markerPath,
  relocationsOf,
  reportOf,
  retainedPath,
  sha256,
} from "./plan.ts";

import type { MigrationScope } from "./contract.ts";
import type { MigrationPlan, PlannedScope } from "./plan.ts";

/** one backed-up file */
export interface BackupFile {
  /** state-root-relative path */
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

/** `manifest.json` */
export interface BackupManifest {
  readonly schema: "essential.state-migration-backup/v1";
  readonly stateRoot: string;
  readonly planDigest: string;
  readonly createdAt: string;
  readonly files: readonly BackupFile[];
  /** every folder the root held, so restore brings back one the migration filled and the reset emptied away */
  readonly folders: readonly string[];
}

/** the result of re-hashing a backup against its manifest and its plan */
export type BackupVerdict =
  | {
      readonly status: "verified";
      readonly manifest: BackupManifest;
      readonly manifestDigest: string;
      /** the stored plan, whose bytes hash to `manifest.planDigest` */
      readonly plan: MigrationPlan;
    }
  | { readonly status: "invalid"; readonly issues: readonly string[] };

/** a stored plan read back, or why it cannot be */
export type StoredPlan =
  | { readonly status: "loaded"; readonly plan: MigrationPlan; readonly digest: string }
  | { readonly status: "invalid"; readonly issues: readonly string[] };

/** a backup location the migration refuses */
export class BackupRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupRefused";
  }
}

const MANIFEST_SCHEMA = "essential.state-migration-backup/v1";

const MANIFEST = z.object({
  schema: z.literal(MANIFEST_SCHEMA),
  stateRoot: z.string(),
  planDigest: z.string(),
  createdAt: z.string(),
  files: z.array(z.object({ path: z.string(), size: z.number(), sha256: z.string() })),
  folders: z.array(z.string()),
});

/** scope-relative folders that hold native artifacts the migration never changes */
const UNTOUCHED = ["artifacts/", "spec/"];

/**
 * the default states parent, by the resolver's convention
 * @returns absolute `~/.agents/states`
 */
export function defaultStatesParent(): string {
  return join(homedir(), ".agents", "states");
}

/**
 * resolves a path through the symlinks of its deepest existing ancestor
 * @param path absolute or relative path
 * @returns absolute real path
 */
function realish(path: string): string {
  const absolute = resolve(path);

  if (existsSync(absolute)) return realpathSync(absolute);

  const parent = dirname(absolute);

  return parent === absolute ? absolute : join(realish(parent), relative(parent, absolute));
}

/**
 * tells whether a path lies inside (or is) a folder
 * @param path absolute path
 * @param folder absolute folder
 * @returns true when inside
 */
function inside(path: string, folder: string): boolean {
  const rel = relative(folder, path);

  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * refuses a backup directory inside the live states folder or the target root (D2)
 * @param backupDir requested backup directory
 * @param stateRoot target state root
 * @param statesParent the states folder, injectable for tests
 */
export function assertBackupLocation(
  backupDir: string,
  stateRoot: string,
  statesParent: string = defaultStatesParent(),
): void {
  const backup = realish(backupDir);

  for (const [folder, name] of [
    [realish(statesParent), "the states folder"],
    [realish(stateRoot), "the target state root"],
  ] as const)
    if (inside(backup, folder)) throw new BackupRefused(`backup directory ${backup} is inside ${name} ${folder}`);
}

/**
 * every regular file under a folder, filesystem metadata aside
 * @param stateRoot absolute state root
 * @param folder state-root-relative folder
 * @returns state-root-relative paths
 */
function filesUnder(stateRoot: string, folder: string): string[] {
  const absolute = join(stateRoot, folder);

  if (!lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory()) return [];

  return readdirSync(absolute, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => posix.join(folder, relative(absolute, join(entry.parentPath, entry.name)).split(sep).join("/")))
    .filter((path) => !isFilesystemMetadata(path));
}

/**
 * the paths the migration writes in a scope beside its documents: the marker and retained copies
 * @param scope planned scope
 * @returns state-root-relative paths
 */
export function auxiliaryPaths(scope: PlannedScope): string[] {
  return [
    markerPath(scope.scope),
    ...scope.sources.flatMap(({ path }) => {
      const retained = retainedPath(scope.scope, path);

      return retained ? [retained] : [];
    }),
  ];
}

/**
 * the existing files a scope's backup covers: every file of the scope outside
 * `artifacts/` and `spec/`, its closure sources, and any file at a path the migration writes
 * @param stateRoot absolute state root
 * @param scope planned scope
 * @returns sorted state-root-relative paths
 */
export function scopeBackupPaths(stateRoot: string, scope: PlannedScope): string[] {
  const own = scopeOwnFiles(stateRoot, scope);
  const written = [...scope.writes.map(({ path }) => path), ...auxiliaryPaths(scope)].filter((path) =>
    lstatSync(join(stateRoot, path), { throwIfNoEntry: false })?.isFile(),
  );

  return [...new Set([...own, ...scope.sources.map(({ path }) => path), ...written])].sort();
}

/**
 * the files a scope owns: for the global scope every root file outside the stream and
 * archive folders, otherwise every file of the scope folder outside `artifacts/` and `spec/`
 * @param stateRoot absolute state root
 * @param scope planned scope
 * @returns state-root-relative paths, in plan coordinates
 */
export function scopeOwnFiles(stateRoot: string, scope: PlannedScope): string[] {
  if (scope.scope === "") {
    const { entries, unrecognized } = scopeFiles(stateRoot, "");

    return [...entries, ...unrecognized];
  }

  return relocatedFiles(stateRoot, scope).filter((path) => !UNTOUCHED.some((folder) => path.startsWith(`${scope.scope}/${folder}`)));
}

/**
 * the files of a scope in plan coordinates: a parked stream not yet moved is listed from its stream folder
 * @param stateRoot absolute state root
 * @param scope planned scope
 * @returns state-root-relative paths
 */
function relocatedFiles(stateRoot: string, scope: PlannedScope): string[] {
  const from = scope.relocatedFrom;

  if (!from || lstatSync(join(stateRoot, scope.scope), { throwIfNoEntry: false })) return filesUnder(stateRoot, scope.scope);

  return filesUnder(stateRoot, from).map((path) => `${scope.scope}${path.slice(from.length)}`);
}

/**
 * where a plan path sits on disk now: in place, or in the stream folder a parked stream has not yet left
 * @param stateRoot absolute state root
 * @param plan the plan
 * @param path state-root-relative path in plan coordinates
 * @returns the state-root-relative path to read
 */
export function onDisk(stateRoot: string, plan: Pick<MigrationPlan, "scopes">, path: string): string {
  if (lstatSync(join(stateRoot, path), { throwIfNoEntry: false })) return path;

  return beforeRelocation(relocationsOf(plan), path);
}

/**
 * the backup path of a state-root-relative file
 * @param backupDir backup directory
 * @param path state-root-relative path
 * @returns absolute path under `files/`
 */
export function backupFile(backupDir: string, path: string): string {
  return join(backupDir, "files", path);
}

/**
 * the digest restore approves
 * @param manifest the manifest
 * @returns sha256 of the canonical `files`
 */
export function manifestDigest(manifest: Pick<BackupManifest, "files">): string {
  return sha256(canonicalJson(manifest.files));
}

/**
 * replaces a backup-directory file through a sibling temporary file, so a crash leaves the old bytes or the new, never a torn file
 * @param path absolute target
 * @param content utf8 text
 * @param mode file mode for a new file
 */
export function writeAtomic(path: string, content: string, mode?: number): void {
  const temp = join(dirname(path), `.${posix.basename(path)}.${process.pid}.tmp`);

  writeFileSync(temp, content, mode === undefined ? undefined : { mode });
  renameSync(temp, path);
}

/**
 * reads a JSON file
 * @param path absolute path
 * @returns the parsed value, or why it cannot be read
 */
export function readJson(path: string): { readonly value: unknown } | { readonly issue: string } {
  if (!existsSync(path)) return { issue: `${path} is missing` };

  try {
    return { value: JSON.parse(readFileSync(path, "utf8")) as unknown };
  } catch (error) {
    return { issue: `${path} does not parse: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** the backup directory's run lock, a folder holding the holder's pid and nonce */
export const RUN_LOCK = ".run.lock";

/** the run lock, held or refused */
export type RunLock =
  | { readonly status: "held"; readonly release: () => void }
  | { readonly status: "locked"; readonly issues: readonly string[] };

/**
 * takes the backup directory's exclusive run lock for one apply or restore: `mkdir` fails
 * when the folder exists, so two runs over one backup never interleave their steps or share
 * its lease ledger. A lock left behind is never taken over automatically, because a run that
 * only looks dead (hung on a network filesystem) still holds leases and writes, and a pid
 * check cannot tell (pids are reused, and the run may live on another host); only the user,
 * through `breakLock`, may break it
 * @param backupDir backup directory
 * @param breakLock removes an existing lock first
 * @returns the held lock and its release, or the refusal naming the holder
 */
export function takeRunLock(backupDir: string, breakLock: boolean): RunLock {
  const path = join(backupDir, RUN_LOCK);

  if (breakLock) rmSync(path, { recursive: true, force: true });

  try {
    mkdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

    const holder = readJson(join(path, "pid.json"));
    const pid = "issue" in holder ? undefined : (holder.value as { readonly pid?: unknown } | null)?.pid;

    return {
      status: "locked",
      issues: [`${path} is held by ${pid === undefined ? "an unknown process" : `pid ${String(pid)}`}; once no apply or restore runs on this backup, pass --break-lock`],
    };
  }

  // the nonce tells this run's lock from one a later run took after the user broke it
  const nonce = randomUUID();

  writeFileSync(join(path, "pid.json"), JSON.stringify({ pid: process.pid, nonce }));

  return {
    status: "held",
    release: () => {
      const holder = readJson(join(path, "pid.json"));

      if (!("issue" in holder) && (holder.value as { readonly nonce?: unknown } | null)?.nonce === nonce) rmSync(path, { recursive: true, force: true });
    },
  };
}

/**
 * writes the plan and its report into a backup directory no plan or backup used before
 * @param backupDir backup directory
 * @param plan the plan
 * @returns the plan digest; `plan.json` holds exactly the canonical JSON it hashes
 * @throws {BackupRefused} when the directory already holds a plan or a manifest, whose run a new plan would orphan
 */
export function storePlan(backupDir: string, plan: MigrationPlan): string {
  const used = ["plan.json", "manifest.json"].filter((name) => existsSync(join(backupDir, name)));

  if (used.length) throw new BackupRefused(`${backupDir} already holds ${used.join(" and ")}; plan into a new backup directory`);

  const text = canonicalJson(plan);

  mkdirSync(backupDir, { recursive: true });
  writeAtomic(join(backupDir, "plan.json"), text);
  writeAtomic(join(backupDir, "report.json"), `${JSON.stringify(reportOf(plan), null, 2)}\n`);

  return sha256(text);
}

/**
 * reads the stored plan
 * @param backupDir backup directory
 * @returns the plan and the digest of its stored bytes, or why it cannot be read
 */
export function loadPlan(backupDir: string): StoredPlan {
  const path = join(backupDir, "plan.json");

  if (!existsSync(path)) return { status: "invalid", issues: [`${path} is missing; run plan first`] };

  const text = readFileSync(path, "utf8");

  try {
    return { status: "loaded", plan: JSON.parse(text) as MigrationPlan, digest: sha256(text) };
  } catch (error) {
    return { status: "invalid", issues: [`${path} does not parse: ${error instanceof Error ? error.message : String(error)}`] };
  }
}

/**
 * where a plan disagrees with the state root and backup directory a command names, so
 * no command acts on one root with another root's plan or backup
 * @param plan the stored plan
 * @param stateRoot the state root the command names
 * @param backupDir the backup directory the command names
 * @returns every disagreement; empty when both match
 */
export function bindingIssues(plan: Pick<MigrationPlan, "stateRoot" | "backupDir">, stateRoot: string, backupDir: string): string[] {
  return [
    ...(resolve(stateRoot) === plan.stateRoot ? [] : [`the plan belongs to state root ${plan.stateRoot}, not ${resolve(stateRoot)}`]),
    ...(resolve(backupDir) === plan.backupDir ? [] : [`the plan names backup directory ${plan.backupDir}, not ${resolve(backupDir)}`]),
  ];
}

/**
 * copies every file the ready scopes may change into the backup and writes the manifest
 * @param options state root, backup directory, plan, digest, and clock
 * @param options.stateRoot absolute state root
 * @param options.backupDir backup directory
 * @param options.plan the approved plan
 * @param options.planDigest its digest
 * @param options.createdAt instant recorded in the manifest
 * @returns the manifest
 */
export function createBackup(options: {
  readonly stateRoot: string;
  readonly backupDir: string;
  readonly plan: MigrationPlan;
  readonly planDigest: string;
  readonly createdAt: string;
}): BackupManifest {
  const { stateRoot, backupDir } = options;
  const paths = [
    ...new Set([
      ...options.plan.scopes
        .filter(({ verdict }) => verdict.status === "ready")
        .flatMap((scope) => scopeBackupPaths(stateRoot, scope)),
      // the actors pre-step replaces this document whichever scopes are ready
      ...(options.plan.actorsDocument?.before === undefined ? [] : [ACTORS_PATH]),
    ]),
  ].sort();
  const files = paths.map((path): BackupFile => {
    const bytes = readFileSync(join(stateRoot, onDisk(stateRoot, options.plan, path)));
    const target = backupFile(backupDir, path);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);

    return { path, size: bytes.length, sha256: sha256(bytes) };
  });
  const manifest: BackupManifest = {
    schema: MANIFEST_SCHEMA,
    stateRoot,
    planDigest: options.planDigest,
    createdAt: options.createdAt,
    files,
    folders: foldersOf(stateRoot),
  };

  writeAtomic(join(backupDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  return manifest;
}

/**
 * every real folder under a state root, the state-write actors lock and filesystem metadata aside
 * @param stateRoot absolute state root
 * @returns sorted state-root-relative folders
 */
function foldersOf(stateRoot: string): string[] {
  return readdirSync(stateRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => relative(stateRoot, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter((folder) => !folder.split("/").includes(".actors.mdcx.lock") && !isFilesystemMetadata(folder))
    .sort();
}

/**
 * checks a backup before anything acts on it: the manifest parses, `plan.json` hashes to
 * the manifest's plan digest (the approved manifest digest covers only the files, so this
 * binds the plan restore and verify follow), plan and manifest name this state root and
 * backup directory, and every backed-up file re-hashes to its manifest entry
 * @param backupDir backup directory
 * @param stateRoot the state root the command names
 * @returns the verified manifest, its digest, and the plan, or every issue
 */
export function verifyBackup(backupDir: string, stateRoot: string): BackupVerdict {
  const path = join(backupDir, "manifest.json");
  const read = readJson(path);

  if ("issue" in read) return { status: "invalid", issues: [read.issue] };

  const parsed = MANIFEST.safeParse(read.value);

  if (!parsed.success) return { status: "invalid", issues: parsed.error.issues.map((issue) => `${path} ${issue.path.join(".")}: ${issue.message}`) };

  const manifest: BackupManifest = parsed.data;
  const stored = loadPlan(backupDir);

  if (stored.status === "invalid") return stored;
  if (stored.digest !== manifest.planDigest)
    return { status: "invalid", issues: [`${backupDir}/plan.json is not the plan ${manifest.planDigest} this backup was made for`] };

  const binding = [
    ...bindingIssues(stored.plan, stateRoot, backupDir),
    ...(manifest.stateRoot === stored.plan.stateRoot ? [] : [`the manifest belongs to state root ${manifest.stateRoot}`]),
  ];

  if (binding.length) return { status: "invalid", issues: binding };

  const issues = manifest.files.flatMap((file) => {
    const absolute = backupFile(backupDir, file.path);

    if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) return [`${file.path} is missing from the backup`];

    return sha256(readFileSync(absolute)) === file.sha256 ? [] : [`${file.path} does not match its manifest hash`];
  });

  return issues.length
    ? { status: "invalid", issues }
    : { status: "verified", manifest, manifestDigest: manifestDigest(manifest), plan: stored.plan };
}

/**
 * the backed-up files of one scope
 * @param manifest the manifest
 * @param plan the plan
 * @param scope the scope
 * @returns its manifest entries
 */
export function scopeManifest(
  manifest: BackupManifest,
  plan: MigrationPlan,
  scope: MigrationScope,
): BackupFile[] {
  const claimed = new Set(
    plan.scopes
      .filter((entry) => entry.scope !== "")
      .flatMap((entry) => [...entry.sources.map(({ path }) => path), ...entry.writes.map(({ path }) => path)]),
  );
  const planned = plan.scopes.find((entry) => entry.scope === scope);
  const own = new Set([
    ...(planned?.sources.map(({ path }) => path) ?? []),
    ...(planned?.writes.map(({ path }) => path) ?? []),
  ]);

  return manifest.files.filter(({ path }) =>
    scope === ""
      ? // the actors pre-step owns actors.mdcx: committed streams link the actors it added, so no scope reset may drop them
        !/^(?:works|archive)\//.test(path) && !claimed.has(path) && path !== ACTORS_PATH
      : path.startsWith(`${scope}/`) || own.has(path),
  );
}
