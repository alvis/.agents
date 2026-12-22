#!/usr/bin/env -S bun --install=force
/**
 * the one implementation of the work-stream lease. `SessionLeases` serves the stream tool in process; as a command, `stream-lease.ts <ensure|acquire|heartbeat|release|status|takeover> --work-dir DIR ...` serves `state-lease`, which only runs it. Both read and write `lease.json` through the same code, so the two can never disagree about the record, the takeover guard, or a corrupt file.
 *
 * `lease.json` stores the token's SHA-256 digest only, so possessing the file never confers the lease. A live lease is never replaced, except that a restarted stream tool gets its own session's back once the process that held it is gone and its heartbeat is stale. An expired one of another session yields only to `takeover`. The caller journals either as a `lease` event. Every mutation of a lease that already exists runs under the takeover guard, so a renewal can never overwrite a takeover.
 */

import { createHash, randomBytes } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { replaceFile } from "./replace-file.ts";

import type { LeaseAccess, LeaseGrant } from "./update.ts";

/** seconds after which a takeover guard is a crashed takeover's and may be cleared: no guarded section outlasts a few file operations, so a minute is far past any live holder */
export const GUARD_SECONDS = 60;

/** the lifetime of a lease in seconds: long enough to span a working turn, short enough that a crashed session frees the stream */
export const TTL_SECONDS = 1800;

/** the age in seconds at which a write renews the heartbeat: half of `GUARD_SECONDS`, so a holder that keeps writing never looks stale to a restart check, while one call's many files renew the lease once */
export const HEARTBEAT_SECONDS = GUARD_SECONDS / 2;

/** how long a renewal waits for a busy guard, in milliseconds: the guard is held for a few file operations, so a second spans many holders */
const GUARD_WAIT_MS = 1000;

/** what `lease.json` records of a lease; the file keeps only the token's digest, so possessing the file never confers the lease */
export interface LeaseRecord {
  readonly work_id: string;
  readonly owner_session: string;
  readonly owner_capability: string;
  readonly host: string;
  /** the process that acquired the lease; a heartbeat never changes it */
  readonly pid: number;
  /** the stream tool's own pid, written only when the tool acquires or takes over; a lease without it was taken by the command line and is never reclaimed as a restart */
  readonly server_pid?: number;
  readonly token_sha256: string;
  readonly acquired_at: string;
  readonly acquired_epoch: number;
  readonly heartbeat_at: string;
  readonly heartbeat_epoch: number;
  readonly expires_at: string;
  readonly expires_at_epoch: number;
  readonly ttl_seconds: number;
  readonly state_revision?: number;
}

/** the lease as the file stands */
export type LeaseFile =
  | { readonly kind: "free" }
  | { readonly kind: "corrupt" }
  | { readonly kind: "present"; readonly record: LeaseRecord; readonly expired: boolean };

/** why a takeover was allowed: the lease had expired, its same-session holder restarted, or its file was unreadable for a whole lifetime */
export type TakeoverKind = "expired" | "restart" | "corrupt";

/** how an ensure, renew, or release ended; a refusal names the holder so the reply can say what to do next */
export type LeaseOutcome =
  | {
      readonly status: "held";
      readonly record: LeaseRecord;
      readonly acquired: boolean;
      /** set by a takeover: why it was allowed */
      readonly kind?: TakeoverKind;
      /** the lease a takeover replaced */
      readonly previous?: LeaseRecord;
      /** the unreadable file a takeover replaced: its hash and size, never its bytes */
      readonly replaced?: { readonly sha256: string; readonly size: number };
    }
  | { readonly status: "released"; readonly held: boolean }
  | { readonly status: "foreign"; readonly record: LeaseRecord; readonly expired: boolean }
  | { readonly status: "orphaned"; readonly record: LeaseRecord; readonly expired: boolean }
  | { readonly status: "expired"; readonly record: LeaseRecord }
  | { readonly status: "free" }
  | { readonly status: "corrupt"; /** the file changed within the last lease lifetime, so a holder may still be writing it */ readonly recent?: boolean }
  | { readonly status: "unsafe"; readonly detail: string }
  | { readonly status: "busy" };

/**
 * formats an instant as the state files do
 * @param date the instant
 * @returns an ISO-8601 UTC instant without milliseconds
 */
export function isoSeconds(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * the leases one session holds: the plaintext tokens live here and nowhere else, so no reply, log, or file the tool writes can carry one
 */
export class SessionLeases {
  readonly #tokens = new Map<string, string>();
  readonly #clock: () => Date;
  readonly #ttl: number;
  readonly #server: boolean;

  /**
   * starts an empty holder
   * @param owner the runtime session id the lease file names as its owner
   * @param capability the capability the lease file names
   * @param clock the time source
   * @param ttl the lifetime a written lease grants, in seconds
   * @param server whether this holder is the stream tool's own long-lived process: only it records a restart-reclaimable pid, and it never blocks its event loop on a busy guard
   */
  constructor(
    readonly owner: string,
    readonly capability: string,
    clock: () => Date = () => new Date(),
    ttl: number = TTL_SECONDS,
    server = false,
  ) {
    this.#clock = clock;
    this.#ttl = ttl;
    this.#server = server;
  }

  /**
   * reads the lease file of a stream
   * @param work absolute work directory
   * @returns free, corrupt, or the record with whether it has expired
   */
  inspect(work: string): LeaseFile | { readonly kind: "unsafe"; readonly detail: string } {
    const path = join(work, "lease.json");
    const unsafe = unsafeReason(work, path);

    if (unsafe !== undefined) return { kind: "unsafe", detail: unsafe };

    const source = readText(path);

    if (source === undefined) return { kind: "free" };

    const record = parseRecord(source);

    return record === undefined ? { kind: "corrupt" } : { kind: "present", record, expired: this.#epoch() >= record.expires_at_epoch };
  }

  /**
   * whether this session holds the token of the lease on file
   * @param workId the stream
   * @param record the lease on file
   * @returns true when the held token hashes to the file's digest
   */
  owns(workId: string, record: LeaseRecord): boolean {
    const token = this.#tokens.get(workId);

    return token !== undefined && digest(token) === record.token_sha256;
  }

  /**
   * adopts a token a caller presents, as the command line does, so the same checks judge it
   * @param workId the stream
   * @param token the plaintext token
   */
  adopt(workId: string, token: string): void {
    this.#tokens.set(workId, token);
  }

  /**
   * hands out the token of a lease this holder just acquired, for the one command that prints it once
   * @param workId the stream
   * @returns the token, or undefined when none is held
   */
  reveal(workId: string): string | undefined {
    return this.#tokens.get(workId);
  }

  /**
   * acquires a free lease, renews one this session holds, reviving it when it expired, or takes back this session's own when the stream tool that held it is gone; never replaces another session's. The caller journals a returned `previous`.
   * @param work absolute work directory
   * @param workId the stream
   * @param stateRevision the state revision the lease records, kept from the file when absent
   * @returns how it ended
   */
  ensure(work: string, workId: string, stateRevision?: number): LeaseOutcome {
    const found = this.inspect(work);

    if (found.kind === "unsafe") return { status: "unsafe", detail: found.detail };

    if (found.kind === "corrupt") return { status: "corrupt" };

    if (found.kind === "free") return this.#acquire(work, workId, stateRevision);

    if (this.owns(workId, found.record)) return this.#refresh(work, workId, true, stateRevision);

    return this.#restarted(found.record) ? this.takeover(work, workId) : this.#refusal(found.record, found.expired);
  }

  /**
   * extends a lease this session holds and that has not expired; a lease it does not hold is never taken, however stale
   * @param work absolute work directory
   * @param workId the stream
   * @param stateRevision the state revision the lease records, kept from the file when absent
   * @returns how it ended
   */
  renew(work: string, workId: string, stateRevision?: number): LeaseOutcome {
    return this.#refresh(work, workId, false, stateRevision);
  }

  /**
   * keeps a held lease from lapsing under a run of writes: renews it once its heartbeat has aged {@link HEARTBEAT_SECONDS}, or half of a shorter lifetime, or when it grants another lifetime than this holder's; a fresher one is left as it is
   * @param work absolute work directory
   * @param workId the stream
   * @param record the lease on file, already judged held and unexpired
   * @returns how it ended
   */
  keep(work: string, workId: string, record: LeaseRecord): LeaseOutcome {
    const age = this.#epoch() - record.heartbeat_epoch;
    const fresh = age >= 0 && age < Math.min(HEARTBEAT_SECONDS, this.#ttl / 2) && record.expires_at_epoch === record.heartbeat_epoch + this.#ttl;

    return fresh ? { status: "held", record, acquired: false } : this.renew(work, workId);
  }

  /**
   * replaces a lease another session left: an expired one, an unreadable one older than a lease lifetime, or, for a restarted stream tool, its own session's lease once the server process it recorded is gone and the heartbeat is stale; never a live lease of anyone else, and never a restart reclaim from the command line. The caller journals the returned `previous` or `replaced`.
   * @param work absolute work directory
   * @param workId the stream
   * @returns held with what was replaced, or the refusal a live lease, a recent corrupt file, a lost race, or an unsafe file earns
   */
  takeover(work: string, workId: string): LeaseOutcome {
    const found = this.inspect(work);

    if (found.kind === "unsafe") return { status: "unsafe", detail: found.detail };

    let kind: TakeoverKind;

    if (found.kind === "free" || (found.kind === "present" && this.owns(workId, found.record))) return this.ensure(work, workId);

    if (found.kind === "corrupt") {
      if (this.#corruptAge(work) < this.#ttl) return { status: "corrupt", recent: true };

      kind = "corrupt";
    } else if (this.#restarted(found.record)) {
      kind = "restart";
    } else if (found.expired) {
      kind = "expired";
    } else {
      return this.#refusal(found.record, false);
    }

    const guard = claimGuard(join(work, ".lease.takeover"), this.#wait());

    if (guard === undefined) return { status: "busy" };

    try {
      // a competing takeover or renewal that finished first left a lease that is no longer the one judged
      const again = this.inspect(work);

      if (found.kind === "corrupt") {
        if (again.kind !== "corrupt") return again.kind === "present" ? this.#refusal(again.record, again.expired) : { status: "corrupt" };

        // a live holder still writing the file touched it after the age was judged
        if (this.#corruptAge(work) < this.#ttl) return { status: "corrupt", recent: true };

        const bytes = readFileSync(join(work, "lease.json"));

        return this.#install(work, workId, kind, undefined, { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length });
      }

      if (again.kind !== "present" || again.record.token_sha256 !== found.record.token_sha256 || again.record.heartbeat_epoch !== found.record.heartbeat_epoch) return again.kind === "present" ? this.#refusal(again.record, again.expired) : { status: "corrupt" };

      return this.#install(work, workId, kind, found.record);
    } finally {
      guard.release();
    }
  }

  /**
   * removes a lease this session holds
   * @param work absolute work directory
   * @param workId the stream
   * @returns how it ended; a free lease is released already
   */
  release(work: string, workId: string): LeaseOutcome {
    const found = this.inspect(work);

    if (found.kind === "unsafe") return { status: "unsafe", detail: found.detail };

    if (found.kind === "corrupt") return { status: "corrupt" };

    if (found.kind === "free") {
      this.#tokens.delete(workId);

      return { status: "released", held: false };
    }

    if (!this.owns(workId, found.record)) return this.#refusal(found.record, found.expired);

    const guard = claimGuard(join(work, ".lease.takeover"), this.#wait());

    if (guard === undefined) return { status: "busy" };

    try {
      // a takeover that held the guard first replaced the lease this call judged, and removing it would delete the new holder's
      const again = this.inspect(work);

      if (again.kind === "unsafe") return { status: "unsafe", detail: again.detail };

      if (again.kind === "corrupt") return { status: "corrupt" };

      if (again.kind === "free") {
        this.#tokens.delete(workId);

        return { status: "released", held: false };
      }

      if (!this.owns(workId, again.record)) return this.#refusal(again.record, again.expired);

      rmSync(join(work, "lease.json"), { force: true });
      this.#tokens.delete(workId);

      return { status: "released", held: true };
    } finally {
      guard.release();
    }
  }

  /**
   * hands the token to a writer inside this process; the one place a token leaves the holder, and only toward the lease-verified writer
   * @param workId the stream
   * @param work absolute work directory
   * @returns the token while the file still names this session as holder, else undefined
   */
  tokenFor(workId: string, work: string): string | undefined {
    const found = this.inspect(work);

    if (found.kind !== "present" || found.expired || !this.owns(workId, found.record)) return undefined;

    return this.#tokens.get(workId);
  }

  /**
   * removes every token this session holds from a text, so an error that echoes a command line cannot carry one into a reply
   * @param text the reply
   * @returns the text with each token replaced
   */
  scrub(text: string): string {
    let clean = text;

    for (const token of this.#tokens.values()) clean = clean.split(token).join("[token]");

    return clean;
  }

  /**
   * the lease the write engine asks about
   * @param rootOf maps a Work ID to its absolute work directory
   * @returns the engine's lease access; its renewals are this holder's renewals
   */
  access(rootOf: (workId: string) => string): LeaseAccess {
    const grant = (workId: string, renew: boolean): LeaseGrant => {
      const work = rootOf(workId);
      const outcome = renew ? this.renew(work, workId) : this.#status(work, workId);

      if (outcome.status !== "held") return { status: "lost", detail: describeLoss(workId, outcome) };

      return { status: "held", token: this.#tokens.get(workId) as string, remainingMs: Math.max(0, outcome.record.expires_at_epoch * 1000 - this.#clock().getTime()) };
    };

    return { status: (workId) => grant(workId, false), renew: (workId) => grant(workId, true) };
  }

  /**
   * the lease as the engine's status call reads it, without extending it
   * @param work absolute work directory
   * @param workId the stream
   * @returns held when this session holds an unexpired lease
   */
  #status(work: string, workId: string): LeaseOutcome {
    const found = this.inspect(work);

    if (found.kind === "unsafe") return { status: "unsafe", detail: found.detail };

    if (found.kind !== "present") return found.kind === "free" ? { status: "free" } : { status: "corrupt" };

    if (!this.owns(workId, found.record)) return this.#refusal(found.record, found.expired);

    return found.expired ? { status: "expired", record: found.record } : { status: "held", record: found.record, acquired: false };
  }

  /**
   * words why a lease on file is not this session's to use
   * @param record the lease on file
   * @param expired whether it has lapsed
   * @returns orphaned when the file names this session without its token, else foreign
   */
  #refusal(record: LeaseRecord, expired: boolean): LeaseOutcome {
    return { status: record.owner_session === this.owner ? "orphaned" : "foreign", record, expired };
  }

  /**
   * whether a lease belongs to this session's previous stream tool: only the tool asks, the lease records a server pid, the session and host are the same, that process is gone, and the last heartbeat is older than a guard, so no writer it started can still be in flight. Its token is never on disk, so nothing else proves ownership; the session is the one the tool was started with, never one a caller supplies.
   * @param record the lease on file
   * @returns true when taking it back is safe, expired or not
   */
  #restarted(record: LeaseRecord): boolean {
    return this.#server && record.server_pid !== undefined && record.owner_session === this.owner && record.host === hostname() && pidGone(record.server_pid) && this.#epoch() - record.heartbeat_epoch > GUARD_SECONDS;
  }

  /**
   * how long a mutation waits for a busy guard: the stream tool shares one thread with every other call and fails fast, the command line may wait
   * @returns milliseconds
   */
  #wait(): number {
    return this.#server ? 0 : GUARD_WAIT_MS;
  }

  /**
   * how long the unreadable lease file has stood unchanged
   * @param work absolute work directory
   * @returns seconds since its last change, zero when it cannot be read
   */
  #corruptAge(work: string): number {
    try {
      return Math.max(0, (this.#clock().getTime() - statSync(join(work, "lease.json")).mtimeMs) / 1000);
    } catch {
      return 0;
    }
  }

  /**
   * creates the lease file exclusively and keeps the fresh token
   * @param work absolute work directory
   * @param workId the stream
   * @param stateRevision the state revision to record
   * @returns held, or a refusal when a competing acquire won the race
   */
  #acquire(work: string, workId: string, stateRevision?: number): LeaseOutcome {
    const token = randomBytes(16).toString("hex");
    const now = this.#epoch();
    const record = this.#record(workId, digest(token), now, now, stateRevision);

    try {
      writeFileSync(join(work, "lease.json"), `${JSON.stringify(record)}\n`, { flag: "wx", mode: 0o600 });
    } catch {
      const winner = this.inspect(work);

      return winner.kind === "present" ? this.#refusal(winner.record, winner.expired) : { status: "corrupt" };
    }

    this.#tokens.set(workId, token);

    return { status: "held", record, acquired: true };
  }

  /**
   * writes a fresh lease over the one judged replaceable; the caller holds the guard
   * @param work absolute work directory
   * @param workId the stream
   * @param kind why the takeover is allowed
   * @param previous the lease replaced
   * @param replaced the unreadable file replaced
   * @returns the held lease
   */
  #install(work: string, workId: string, kind: TakeoverKind, previous?: LeaseRecord, replaced?: { readonly sha256: string; readonly size: number }): LeaseOutcome {
    const token = randomBytes(16).toString("hex");
    const now = this.#epoch();
    const record = this.#record(workId, digest(token), now, now);

    writeAtomically(work, record);
    this.#tokens.set(workId, token);

    return { status: "held", record, acquired: true, kind, ...(previous === undefined ? {} : { previous }), ...(replaced === undefined ? {} : { replaced }) };
  }

  /**
   * rewrites a held lease with a fresh heartbeat under the guard, keeping every field it already records, the holder's host, pid, and session included
   * @param work absolute work directory
   * @param workId the stream
   * @param revive whether an expired lease this session holds may be revived
   * @param stateRevision the state revision to record, kept from the file when absent
   * @returns held with the record written, or why not
   */
  #refresh(work: string, workId: string, revive: boolean, stateRevision?: number): LeaseOutcome {
    const found = this.inspect(work);

    if (found.kind === "unsafe") return { status: "unsafe", detail: found.detail };

    if (found.kind === "corrupt") return { status: "corrupt" };

    if (found.kind === "free") return { status: "free" };

    if (!this.owns(workId, found.record)) return this.#refusal(found.record, found.expired);

    if (found.expired && !revive) return { status: "expired", record: found.record };

    const guard = claimGuard(join(work, ".lease.takeover"), this.#wait());

    if (guard === undefined) return { status: "busy" };

    try {
      // a takeover that held the guard first replaced the lease this call judged
      const again = this.inspect(work);

      if (again.kind !== "present" || !this.owns(workId, again.record)) return again.kind === "present" ? this.#refusal(again.record, again.expired) : { status: again.kind === "free" ? "free" : "corrupt" };

      const now = this.#epoch();
      const record: LeaseRecord = {
        ...again.record,
        heartbeat_at: iso(now),
        heartbeat_epoch: now,
        expires_at: iso(now + this.#ttl),
        expires_at_epoch: now + this.#ttl,
        ttl_seconds: this.#ttl,
        ...(stateRevision === undefined ? {} : { state_revision: stateRevision }),
      };

      writeAtomically(work, record);

      return { status: "held", record, acquired: false };
    } finally {
      guard.release();
    }
  }

  /**
   * builds a lease record
   * @param workId the stream
   * @param tokenDigest the SHA-256 of the token
   * @param acquired when the lease was first taken, in epoch seconds
   * @param heartbeat the latest heartbeat, in epoch seconds
   * @param stateRevision the state revision to record
   * @returns the record
   */
  #record(workId: string, tokenDigest: string, acquired: number, heartbeat: number, stateRevision?: number): LeaseRecord {
    return {
      work_id: workId,
      owner_session: this.owner,
      owner_capability: this.capability,
      host: hostname(),
      pid: process.pid,
      ...(this.#server ? { server_pid: process.pid } : {}),
      token_sha256: tokenDigest,
      acquired_at: iso(acquired),
      acquired_epoch: acquired,
      heartbeat_at: iso(heartbeat),
      heartbeat_epoch: heartbeat,
      expires_at: iso(heartbeat + this.#ttl),
      expires_at_epoch: heartbeat + this.#ttl,
      ttl_seconds: this.#ttl,
      ...(stateRevision === undefined ? {} : { state_revision: stateRevision }),
    };
  }

  /**
   * reads the clock
   * @returns whole epoch seconds
   */
  #epoch(): number {
    return Math.floor(this.#clock().getTime() / 1000);
  }
}

/**
 * words a lease the engine could not use, for its `lease_lost` reply
 * @param workId the stream
 * @param outcome why
 * @returns one sentence without the token
 */
export function describeLoss(workId: string, outcome: LeaseOutcome): string {
  switch (outcome.status) {
    case "foreign":
      return `${workId} is held by session ${outcome.record.owner_session} until ${outcome.record.expires_at}${outcome.expired ? " (expired)" : ""}`;
    case "orphaned":
      return `${workId}'s lease names this session as owner but this server no longer holds its token${outcome.expired ? "; it expired" : ""}, until ${outcome.record.expires_at}`;
    case "expired":
      return `${workId}'s lease expired at ${outcome.record.expires_at}`;
    case "free":
      return `${workId} has no lease`;
    case "corrupt":
      return outcome.recent === true ? `${workId}'s lease file is unreadable and changed within the last lease lifetime, so a holder may still be writing it` : `${workId}'s lease file is unreadable`;
    case "unsafe":
      return outcome.detail;
    case "busy":
      return `${workId}'s lease guard is busy with another caller`;
    default:
      return `${workId}'s lease is not held`;
  }
}

/**
 * the SHA-256 of a token, as `lease.json` records it
 * @param token the plaintext token
 * @returns the hex digest
 */
function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * formats epoch seconds
 * @param epoch seconds
 * @returns an ISO-8601 UTC instant without milliseconds
 */
function iso(epoch: number): string {
  return isoSeconds(new Date(epoch * 1000));
}

/**
 * reads a file that may be absent
 * @param path the file
 * @returns its text, or undefined when absent
 */
function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * whether a process is gone
 * @param pid the process id
 * @returns true only when the system says no such process exists; a process another user owns is alive
 */
function pidGone(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return true;

  try {
    process.kill(pid, 0);

    return false;
  } catch (exception) {
    return (exception as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * refuses a work directory or lease file that is a symlink or not a regular file
 * @param work absolute work directory
 * @param path absolute lease file
 * @returns the reason, or undefined when both are plain
 */
function unsafeReason(work: string, path: string): string | undefined {
  try {
    if (lstatSync(work).isSymbolicLink()) return `work directory must not be a symlink: ${work}`;
  } catch {
    return `work directory does not exist: ${work}`;
  }

  try {
    const entry = lstatSync(path);

    if (entry.isSymbolicLink()) return `lease path must not be a symlink: ${path}`;

    if (!entry.isFile()) return `lease path is not a regular file: ${path}`;
  } catch {
    return undefined;
  }

  return undefined;
}

/**
 * parses `lease.json`
 * @param source its text
 * @returns the record, or undefined when it lacks a field the engine reads
 */
function parseRecord(source: string): LeaseRecord | undefined {
  try {
    const value = JSON.parse(source) as Partial<LeaseRecord> | null;

    if (value === null || typeof value !== "object") return undefined;

    const { token_sha256: tokenDigest, expires_at_epoch: expires, owner_session: owner } = value;

    return typeof tokenDigest === "string" && typeof expires === "number" && typeof owner === "string" ? (value as LeaseRecord) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * replaces `lease.json` through `replaceFile`, which never moves the target aside, because a missing `lease.json` reads as a free lease
 * @param work absolute work directory
 * @param record the lease to write
 */
function writeAtomically(work: string, record: LeaseRecord): void {
  replaceFile(join(work, "lease.json"), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

/** a held takeover guard */
export interface Guard {
  /** removes the guard, but only while it is still this holder's */
  release(): void;
}

/**
 * takes the takeover guard exclusively. A guard older than `GUARD_SECONDS` is a crashed takeover's: it is renamed away to a name only this caller knows, so of several callers that see it stale exactly one clears it, and a fresh guard some other caller just created is put back rather than removed.
 * @param guard absolute guard path
 * @param waitMs how long to keep trying while a live holder has it
 * @returns the held guard, or undefined when another caller holds it
 */
export function claimGuard(guard: string, waitMs = 0): Guard | undefined {
  const nonce = randomBytes(8).toString("hex");
  const deadline = Date.now() + waitMs;

  for (;;) {
    try {
      writeFileSync(guard, `${process.pid}:${nonce}\n`, { flag: "wx", mode: 0o600 });

      return {
        release: () => {
          if (readText(guard)?.trim() === `${process.pid}:${nonce}`) rmSync(guard, { force: true });
        },
      };
    } catch {
      if (clearStale(guard)) continue;
    }

    if (Date.now() >= deadline) return undefined;

    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
}

/**
 * clears a stale guard so that only one caller does
 * @param guard absolute guard path
 * @returns true when this caller cleared a stale guard and may claim at once
 */
function clearStale(guard: string): boolean {
  const aside = `${guard}.stale.${randomBytes(6).toString("hex")}`;

  try {
    renameSync(guard, aside);
  } catch {
    return false;
  }

  try {
    if (Date.now() - statSync(aside).mtimeMs >= GUARD_SECONDS * 1000) {
      rmSync(aside, { force: true });

      return true;
    }

    // a live holder's fresh guard was caught by mistake: restore it unless someone has claimed in between
    try {
      renameSync(aside, guard);
    } catch {
      rmSync(aside, { force: true });
    }
  } catch {
    rmSync(aside, { force: true });
  }

  return false;
}

/** the command's usage text */
const USAGE = `usage: state-lease <ensure|acquire|heartbeat|release|status|takeover> --work-dir <dir> [--capability <capability_id>] [--session <id>] [--token <token>] [--state-revision <n>] [--ttl <seconds>]

verbs:
  ensure     idempotent hold: acquire when free, heartbeat when held by --token, revive an expired lease still owned by --token; contended on a live foreign lease, takeover_required on an expired foreign one
  acquire    create the lease when free; refuses live (contended) and expired (takeover_required) leases
  heartbeat  extend an owned lease that has not expired (requires --token)
  release    remove an owned lease (requires --token)
  status     report free|held|expired|foreign|corrupt without mutating anything
  takeover   replace an expired lease, or an unreadable one untouched for a whole lease lifetime; never a live one

session identity: --session overrides; otherwise $CLAUDE_SESSION_ID; otherwise pid-<parent pid>. The token may come from --token or $ESSENTIAL_LEASE_TOKEN. The plaintext token is printed exactly once by acquire/ensure/takeover; lease.json stores only its SHA-256 digest.
`;

/** the exit code and the two streams a command run ends with */
export interface LeaseCliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * runs the `state-lease` command line against the shared implementation
 * @param argv the arguments after the program name
 * @param env the environment, which supplies the session id and a fallback token
 * @param ppid the parent process id, which names a session that gave no id
 * @param clock the time source
 * @returns the exit code and output: one JSON object on stdout, usage on stderr for a misuse
 */
export function runLeaseCli(argv: readonly string[], env: NodeJS.ProcessEnv, ppid: number, clock: () => Date = () => new Date()): LeaseCliResult {
  const invalid = (message: string, usage = false): LeaseCliResult => ({ code: 2, stdout: `${JSON.stringify({ status: "invalid", error: message })}\n`, stderr: usage ? USAGE : "" });
  const [verb, ...rest] = argv;

  if (verb === "-h" || verb === "--help") return { code: 0, stdout: "", stderr: USAGE };

  if (verb === undefined) return invalid("a verb is required", true);

  if (!["ensure", "acquire", "heartbeat", "release", "status", "takeover"].includes(verb)) return invalid(`unknown verb: ${verb}`, true);

  let values: Record<string, string | boolean | undefined>;

  try {
    ({ values } = parseArgs({
      args: [...rest],
      options: { "work-dir": { type: "string" }, capability: { type: "string" }, session: { type: "string" }, token: { type: "string" }, "state-revision": { type: "string" }, ttl: { type: "string" }, help: { type: "boolean", short: "h" } },
      strict: true,
    }));
  } catch (exception) {
    return invalid((exception as Error).message, true);
  }

  if (values.help === true) return { code: 0, stdout: "", stderr: USAGE };

  const workDir = values["work-dir"] as string | undefined;
  const capability = (values.capability as string | undefined) ?? "";
  const token = (values.token as string | undefined) || env.ESSENTIAL_LEASE_TOKEN || "";
  const ttl = (values.ttl as string | undefined) ?? String(TTL_SECONDS);
  const revisionText = values["state-revision"] as string | undefined;

  if (workDir === undefined || workDir === "") return invalid("--work-dir is required");

  const work = resolve(workDir);

  try {
    if (!statSync(work).isDirectory()) return invalid(`work directory does not exist: ${workDir}`);
  } catch {
    return invalid(`work directory does not exist: ${workDir}`);
  }

  if (lstatSync(work).isSymbolicLink()) return invalid(`work directory must not be a symlink: ${workDir}`);

  if (!/^[0-9]+$/.test(ttl) || Number(ttl) <= 0) return invalid("--ttl must be a positive integer");

  if (revisionText !== undefined && !/^[0-9]+$/.test(revisionText)) return invalid("--state-revision must be an integer");

  const stateRevision = revisionText === undefined ? undefined : Number(revisionText);
  const workId = basename(work);
  const leasePath = join(work, "lease.json");
  const leases = new SessionLeases((values.session as string | undefined) || env.CLAUDE_SESSION_ID || `pid-${ppid}`, capability, clock, Number(ttl));

  if (token !== "") leases.adopt(workId, token);

  const reply = (code: number, status: string, extra: Record<string, unknown> = {}): LeaseCliResult => {
    const text = readText(leasePath);
    let lease: unknown = null;

    try {
      lease = text === undefined ? null : JSON.parse(text);
    } catch {
      lease = null;
    }

    return { code, stdout: `${JSON.stringify({ status, lease_path: leasePath, lease, ...extra })}\n`, stderr: "" };
  };
  const failure = (outcome: LeaseOutcome): LeaseCliResult => {
    switch (outcome.status) {
      case "unsafe":
        return invalid(outcome.detail);
      case "busy":
        return reply(3, "contended", { reason: describeLoss(workId, outcome) });
      case "free":
      case "expired":
      case "corrupt":
        return reply(4, outcome.status, { reason: describeLoss(workId, outcome) });
      default:
        return reply(5, "refused", { reason: describeLoss(workId, outcome) });
    }
  };
  const found = leases.inspect(work);

  if (found.kind === "unsafe") return invalid(found.detail);

  const state = found.kind === "present" ? (found.expired ? "expired" : leases.owns(workId, found.record) ? "held" : "foreign") : found.kind;

  if (verb === "status") return reply(0, state);

  if (["ensure", "acquire", "takeover"].includes(verb) && capability === "") return invalid(`${verb} requires --capability`);

  if (["heartbeat", "release"].includes(verb) && token === "") return invalid(`${verb} requires --token`);

  if (verb === "heartbeat") {
    if (state === "free" || state === "expired") return reply(4, state);

    if (state !== "held") return reply(5, "refused");

    const outcome = leases.renew(work, workId, stateRevision);

    return outcome.status === "held" ? reply(0, "renewed") : failure(outcome);
  }

  if (verb === "release") {
    if (state === "free") return reply(0, "free");

    if (state !== "held" && !(state === "expired" && found.kind === "present" && leases.owns(workId, found.record))) return reply(5, "refused");

    const outcome = leases.release(work, workId);

    return outcome.status === "released" ? reply(0, "released") : failure(outcome);
  }

  if (verb === "takeover") {
    if (state === "free") return reply(4, "free");

    const outcome = leases.takeover(work, workId);

    if (outcome.status === "held") return reply(0, "taken_over", { token: leases.reveal(workId), previous_lease: outcome.previous ?? null, ...(outcome.replaced === undefined ? {} : { replaced_file: outcome.replaced }), journal_event: "lease" });

    return outcome.status === "corrupt" ? reply(outcome.recent === true ? 5 : 3, outcome.recent === true ? "refused" : "contended") : failure(outcome);
  }

  // ensure and acquire
  if (state === "corrupt") return reply(4, "corrupt");

  if (verb === "acquire" && state === "expired") return reply(4, "takeover_required");

  if (verb === "acquire" && state !== "free") return reply(3, "contended");

  const outcome = leases.ensure(work, workId, stateRevision);

  if (outcome.status === "held") return outcome.acquired ? reply(0, "acquired", { token: leases.reveal(workId) }) : reply(0, "renewed");

  if (outcome.status === "foreign" || outcome.status === "orphaned") return outcome.expired ? reply(4, "takeover_required") : reply(3, "contended");

  return failure(outcome);
}

if (import.meta.main) {
  const outcome = runLeaseCli(process.argv.slice(2), process.env, process.ppid);

  process.stdout.write(outcome.stdout);
  process.stderr.write(outcome.stderr);
  process.exitCode = outcome.code;
}
