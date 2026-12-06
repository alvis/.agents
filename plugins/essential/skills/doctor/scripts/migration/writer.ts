/**
 * guarded file mutations for the migration: every write and removal first
 * heartbeats the owning lease and stops on its loss; archive and global scopes
 * commit through {@link guardedCommit}, which checks the staged set with the
 * layer-1 graph and invariants before writing children first and the root last (D1)
 * @module
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
  checkInvariants,
  loadStateGraph,
  scopeFiles,
} from "../../../../scripts/state-codec.ts";

import type { StateIssue } from "../../../../scripts/state-codec.ts";
import type { MigrationScope } from "./contract.ts";

const SCRIPTS = resolve(import.meta.dirname, "../../../../scripts");

/** the owning lease's answer to a heartbeat */
export type HeartbeatResult =
  | { readonly status: "ok" }
  | { readonly status: "lease_lost"; readonly detail: string };

/** extends the owning lease; called before every mutation */
export type Heartbeat = () => HeartbeatResult;

/** a mutation the fault hook can interrupt */
export interface FileMutation {
  readonly operation: "write" | "remove";
  /** state-root-relative path */
  readonly path: string;
}

/** thrown when the owning lease is lost; nothing after it is written */
export class LeaseLost extends Error {
  constructor(readonly detail: string) {
    super(`owning lease lost: ${detail}`);
    this.name = "LeaseLost";
  }
}

/** writes and removes state-root files under the owning lease */
export interface GuardedFiles {
  readonly stateRoot: string;
  /** heartbeats the owning lease, then replaces the file with `replace-file.sh` semantics */
  write(path: string, content: string | Uint8Array): void;
  /** heartbeats the owning lease, then removes the file and the folders it leaves empty */
  remove(path: string): void;
  /** heartbeats the owning lease; throws {@link LeaseLost} on failure */
  guard(): void;
}

/**
 * the heartbeat of a real lease through `state-lease heartbeat`
 * @param workDirectory absolute work directory holding the lease
 * @param token plaintext lease token
 * @returns a heartbeat mapping any non-zero exit to lease loss
 */
export function leaseHeartbeat(workDirectory: string, token: string): Heartbeat {
  return () => {
    const completed = spawnSync(
      join(SCRIPTS, "state-lease"),
      ["heartbeat", "--work-dir", workDirectory, "--token", token],
      { encoding: "utf8" },
    );

    return completed.status === 0
      ? { status: "ok" }
      : {
          status: "lease_lost",
          detail: `${completed.stdout}${completed.stderr}`.trim() || "heartbeat failed",
        };
  };
}

/**
 * the state of a work directory's lease, read without mutating it
 * @param workDirectory absolute work directory
 * @returns `free`, `expired`, `foreign` (live, someone else's), or `corrupt`, as `state-lease status` reports
 */
export function leaseStatus(workDirectory: string): string {
  const completed = spawnSync(join(SCRIPTS, "state-lease"), ["status", "--work-dir", workDirectory], { encoding: "utf8" });

  try {
    return String((JSON.parse(completed.stdout) as { status?: unknown }).status);
  } catch {
    return "corrupt";
  }
}

/**
 * why a parked stream must not move now: a session holds its lease, which the move would
 * carry into `archive/` from under it (the plan blocks this too; this catches a lease taken since)
 * @param stateRoot absolute state root
 * @param scope planned scope
 * @returns the reason, or undefined when the folder is not waiting to move or no live lease holds it
 */
export function parkedLeaseIssue(stateRoot: string, scope: { readonly scope: string; readonly relocatedFrom?: string }): string | undefined {
  const from = scope.relocatedFrom;

  if (!from || !existsSync(join(stateRoot, from)) || existsSync(join(stateRoot, scope.scope))) return undefined;

  const status = leaseStatus(join(stateRoot, from));

  return status === "free" || status === "expired" ? undefined : `${from} is parked but its lease is ${status}; it moves only while no session holds it`;
}

/**
 * builds the guarded file writer
 * @param stateRoot absolute state root
 * @param heartbeat owning-lease heartbeat
 * @param fault test seam called after the heartbeat and before the mutation; a throw aborts it
 * @returns the writer
 */
export function guardedFiles(
  stateRoot: string,
  heartbeat: Heartbeat,
  fault: (mutation: FileMutation) => void = () => undefined,
): GuardedFiles {
  const guard = (): void => {
    const result = heartbeat();

    if (result.status === "lease_lost") throw new LeaseLost(result.detail);
  };

  return {
    stateRoot,
    guard,
    write(path, content) {
      guard();
      fault({ operation: "write", path });
      replaceFile(join(stateRoot, path), content);
    },
    remove(path) {
      guard();
      fault({ operation: "remove", path });
      rmSync(join(stateRoot, path), { force: true });
      pruneEmpty(stateRoot, dirname(path));
    },
  };
}

/**
 * writes bytes through a sibling temporary file moved over the target by `replace-file.sh`
 * @param target absolute target path
 * @param content bytes or utf8 text
 */
function replaceFile(target: string, content: string | Uint8Array): void {
  mkdirSync(dirname(target), { recursive: true });

  const temp = join(dirname(target), `.${basename(target)}.migrate.${process.pid}`);

  writeFileSync(temp, content);

  const completed = spawnSync(
    "bash",
    ["-c", 'source "$1" && replace_file "$2" "$3"', "replace-file", join(SCRIPTS, "replace-file.sh"), temp, target],
    { encoding: "utf8" },
  );

  if (completed.status !== 0) {
    rmSync(temp, { force: true });
    throw new Error(`could not replace ${target}: ${completed.stderr.trim()}`);
  }
}

/**
 * removes empty folders from a state-root-relative folder upwards, stopping below the
 * scope folder: `works/<id>`, `archive/<id>`, `works/` and `archive/` always stay, so a
 * crash mid-reset never erases where a stream lives (only `unrelocate` moves those)
 * @param stateRoot absolute state root
 * @param folder state-root-relative folder
 */
function pruneEmpty(stateRoot: string, folder: string): void {
  const boundary = /^(?:works|archive)(?:\/[^/]+)?(?=\/|$)/.exec(folder)?.[0] ?? "";

  for (let current = folder; current !== "." && current !== "" && current !== boundary; current = dirname(current)) {
    const absolute = join(stateRoot, current);

    if (!lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory() || readdirSync(absolute).length) return;

    rmdirSync(absolute);
  }
}

/**
 * checks a staged set overlaid on a scope with the layer-1 graph and invariants
 * @param stateRoot absolute state root
 * @param scope archive or global scope
 * @param documents staged path → content
 * @returns every issue; empty when the set may be committed
 */
export function checkScope(
  stateRoot: string,
  scope: MigrationScope,
  documents: ReadonlyMap<string, string>,
): readonly StateIssue[] {
  const entries = [...new Set([...scopeFiles(stateRoot, scope).entries, ...documents.keys()])];
  const graph = loadStateGraph(stateRoot, entries, { staged: documents });

  return graph.issues.length ? graph.issues : checkInvariants(graph);
}

/** how a guarded commit ended */
export type GuardedCommitOutcome =
  | { readonly status: "committed"; readonly written: readonly string[] }
  | { readonly status: "invalid"; readonly issues: readonly StateIssue[] };

/**
 * commits an archive or global scope: checks first, then writes in the given order, the root last
 * @param files guarded writer
 * @param scope archive or global scope
 * @param writes path and content in write order
 * @returns the outcome; a failed write throws after the paths written so far are on disk
 */
export function guardedCommit(
  files: GuardedFiles,
  scope: MigrationScope,
  writes: readonly { readonly path: string; readonly content: string }[],
): GuardedCommitOutcome {
  const documents = new Map(writes.map(({ path, content }) => [path, content] as const));
  const issues = checkScope(files.stateRoot, scope, documents);

  if (issues.length) return { status: "invalid", issues };

  for (const { path, content } of writes) files.write(path, content);

  return { status: "committed", written: writes.map(({ path }) => path) };
}
