/**
 * the actors pre-step (option-E P3): the state root's `actors.mdcx` must hold the
 * owner and every actor the migrated documents link before any stream scope commits
 * @module
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bootstrapDocuments } from "../../../../scripts/state-bootstrap.ts";
import { decodeDocument, encodeDocument, isFilesystemMetadata } from "../../../../scripts/state-codec.ts";
import { SCHEMA_ID } from "../../../../scripts/state-model/scalars.ts";
import { UNRECORDED_ACTOR } from "./kinds/coverage.ts";

import type { ActorOutput } from "./contract.ts";

/** the state-root-relative actors document */
export const ACTORS_PATH = "actors.mdcx";

/** a pre-existing actors document the plan cannot extend */
export class ActorsInvalid extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActorsInvalid";
  }
}

/**
 * the actor refs an actors document holds
 * @param text `actors.mdcx` text
 * @returns its actor refs; empty when it does not decode
 */
export function actorRefs(text: string): string[] {
  const decoded = decodeDocument(text, "actors", ACTORS_PATH);

  return decoded.status === "decoded" ? decoded.document.blocks.flatMap((block) => ("type" in block ? [block.ref] : [])) : [];
}

/**
 * the MDCX documents that still link any of the given actors
 * @param stateRoot absolute state root
 * @param refs actor refs
 * @returns state-root-relative paths, each with the refs it links
 */
export function actorLinks(stateRoot: string, refs: readonly string[]): string[] {
  if (!refs.length) return [];

  const pattern = new RegExp(`actors\\.mdcx#(${refs.map((ref) => ref.replace(/[^a-z0-9-]/g, "")).join("|")})\\b`, "g");

  return readdirSync(stateRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".mdcx"))
    .map((entry) => join(entry.parentPath, entry.name).slice(stateRoot.length + 1))
    .filter((path) => path !== ACTORS_PATH && !isFilesystemMetadata(path))
    .flatMap((path) => {
      const linked = [...new Set([...readFileSync(join(stateRoot, path), "utf8").matchAll(pattern)].map(([, ref]) => ref))];

      return linked.length ? [`${path} links ${linked.join(", ")}`] : [];
    });
}

/** the lock state-write holds over an `actors.mdcx` check and replace */
export const ACTORS_LOCK = ".actors.mdcx.lock";

/** the file the migration leaves inside the actors lock it holds; state-write's own lock is an empty folder */
const MIGRATION_HOLDER = "migrate-state";

/** the commands that take the actors lock: state-write and this migration */
const LOCK_TAKERS = /(?:^|[\s/])(?:state-write|migrate-state(?:\.ts)?)(?:\s|$)/;

/**
 * whether a `ps -o pid=,ppid=,command=` listing shows a state-write or a migration other than
 * the given process and the processes that launched it
 * @param listing the process listing
 * @param self the asking process's pid
 * @returns true when one runs, or when the listing does not show the asking process, since a
 *   listing that cannot see this process cannot be trusted to see a writer either
 */
export function lockTakerListed(listing: string, self: number): boolean {
  const processes = listing.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);

    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3]! }] : [];
  });
  const parents = new Map(processes.map(({ pid, ppid }) => [pid, ppid]));
  const own = new Set<number>();

  if (!parents.has(self)) return true;

  for (let pid: number | undefined = self; pid && !own.has(pid); pid = parents.get(pid)) own.add(pid);

  return processes.some(({ pid, command }) => !own.has(pid) && LOCK_TAKERS.test(command));
}

/**
 * whether a process on this machine, other than this run and the processes that launched it,
 * is a state-write or a migration, either of which may hold the actors lock
 * @returns true when one runs, or when the process table cannot be read
 */
export function lockTakerRunning(): boolean {
  // `-ww` keeps a narrow terminal from cutting the command column short
  const listed = spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], { encoding: "utf8" });

  // an unreadable process table proves nothing is running, so the lock stays
  return listed.status !== 0 || lockTakerListed(listed.stdout, process.pid);
}

/**
 * the identity of an empty lock folder, or undefined when the path is absent, not a folder, or holds anything
 * @param lock the lock path
 * @returns the folder's inode with its birth and change times, since a filesystem may reuse an inode number at once
 */
function emptyLock(lock: string): string | undefined {
  try {
    const stats = statSync(lock, { bigint: true });

    return stats.isDirectory() && readdirSync(lock).length === 0 ? `${stats.ino}:${stats.birthtimeNs}:${stats.ctimeNs}` : undefined;
  } catch {
    return undefined;
  }
}

/** how a run treats an actors lock it finds */
export interface ActorsLockOptions {
  /** the user's `--break-lock`: removes a lock a killed migration run left first, while no state-write or other migration runs */
  readonly breakLock?: boolean;
  /** whether a state-write or another migration runs; injected by tests */
  readonly lockTakerRunning?: () => boolean;
}

/**
 * runs a body under state-write's actors lock, so no stream write interleaves with it; the
 * migration marks its hold with a file inside the lock, so a lock a killed restore left is
 * recognisably its own
 * @param stateRoot absolute state root
 * @param body the guarded work
 * @param options `breakLock` clears a lock the migration marked or an empty lock, either only while no state-write or other migration runs
 * @returns the body's result, or undefined when another write holds the lock
 */
export function withActorsLock<Result>(stateRoot: string, body: () => Result, options: ActorsLockOptions = {}): Result | undefined {
  const lock = join(stateRoot, ACTORS_LOCK);
  const holder = join(lock, MIGRATION_HOLDER);
  const { breakLock = false, lockTakerRunning: takerRunning = lockTakerRunning } = options;

  // a marked lock may belong to a migration that is still running, so it is broken only when none runs
  if (breakLock && existsSync(holder) && !takerRunning()) rmSync(lock, { recursive: true, force: true });

  // the user chose that --break-lock also clears an empty lock, which a run killed before marking it
  // leaves and which looks exactly like a live state-write's, when no state-write or migration runs;
  // the folder must be the same one before and after the process check, so a writer that took a new
  // lock meanwhile keeps it, and rmdir never removes a folder that gained contents; only this
  // machine's processes are visible, so a writer on another machine sharing the state root can
  // still lose its lock
  const empty = breakLock ? emptyLock(lock) : undefined;

  if (empty !== undefined && !takerRunning() && emptyLock(lock) === empty) {
    try {
      rmdirSync(lock);
    } catch {
      // a writer filled or replaced it; mkdir below reports the lock as held
    }
  }

  try {
    mkdirSync(lock);
  } catch {
    return undefined;
  }

  // a kill before this write leaves an empty lock, which only --break-lock with no writer running clears;
  // staging the marked lock under a temporary name and renaming it in would not close that gap safely,
  // because rename(2) replaces an empty target folder, which is exactly a live state-write lock
  writeFileSync(holder, String(process.pid));

  try {
    return body();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * the owner actor exactly as a first-use bootstrap writes it, so the two never drift
 * @returns the owner's actor node
 */
function ownerActor(): ActorOutput {
  const [actors] = bootstrapDocuments({ workId: "owner", writtenUnder: "0000000", timestamp: "1970-01-01T00:00:00Z" });
  const decoded = decodeDocument(actors!.content, "actors", ACTORS_PATH);

  if (decoded.status !== "decoded") throw new TypeError("the bootstrap actors document does not decode");

  return decoded.document.blocks.find((block) => "type" in block && block.ref === "owner") as ActorOutput;
}

/**
 * the actors document the migration needs: the existing one with the owner, the
 * unrecorded actor, and each linked actor appended when absent
 * @param existing current `actors.mdcx` text, or undefined when the root has none
 * @param linked actor nodes the migrated documents link
 * @param updated the plan clock (D8)
 * @returns the document to write, or undefined when the existing one already holds every actor
 * @throws {ActorsInvalid} when the existing document does not decode, since appending to it would drop what it holds
 */
export function actorsDocument(existing: string | undefined, linked: readonly ActorOutput[], updated: string): string | undefined {
  const decoded = existing === undefined ? undefined : decodeDocument(existing, "actors", ACTORS_PATH);

  if (decoded && decoded.status !== "decoded")
    throw new ActorsInvalid(`${ACTORS_PATH} does not decode: ${decoded.issues.map(({ message }) => message).join("; ")}`);

  const blocks = decoded?.document.blocks ?? [{ prose: "# Actors" }];
  const present = new Set(blocks.flatMap((block) => ("type" in block ? [block.ref] : [])));
  const needed = [ownerActor(), UNRECORDED_ACTOR, ...linked];
  const missing = [...new Map(needed.filter(({ ref }) => !present.has(ref)).map((actor) => [actor.ref, actor] as const)).values()];

  if (!missing.length) return undefined;

  return encodeDocument("actors", {
    attributes: { ...(decoded?.document.attributes ?? { schema: SCHEMA_ID }), updated },
    blocks: [...blocks, ...missing],
  } as Parameters<typeof encodeDocument<"actors">>[1]);
}
