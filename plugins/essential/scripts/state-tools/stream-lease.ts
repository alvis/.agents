import { createHash, randomBytes } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import type { LeaseAccess, LeaseGrant } from "./update.ts";

/** seconds after which a takeover guard is a crashed takeover's and may be cleared, as `state-lease` has it */
const GUARD_SECONDS = 60;

/** the lifetime of a lease in seconds, as `state-lease` defaults it: long enough to span a working turn, short enough that a crashed session frees the stream */
const TTL_SECONDS = 1800;

/** what `lease.json` records of a lease; the file keeps only the token's digest, so possessing the file never confers the lease */
export interface LeaseRecord {
  readonly work_id: string;
  readonly owner_session: string;
  readonly owner_capability: string;
  readonly host: string;
  readonly pid: number;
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

/** how an ensure, renew, or release ended; a refusal names the holder so the reply can say what to do next */
export type LeaseOutcome =
  | { readonly status: "held"; readonly record: LeaseRecord; readonly acquired: boolean; /** the expired lease a takeover replaced */ readonly previous?: LeaseRecord }
  | { readonly status: "released"; readonly held: boolean }
  | { readonly status: "foreign"; readonly record: LeaseRecord; readonly expired: boolean }
  | { readonly status: "orphaned"; readonly record: LeaseRecord; readonly expired: boolean }
  | { readonly status: "expired"; readonly record: LeaseRecord }
  | { readonly status: "free" }
  | { readonly status: "corrupt" }
  | { readonly status: "unsafe"; readonly detail: string };

/**
 * the leases one session holds: the plaintext tokens live here and nowhere else, so no reply, log, or file the tool writes can carry one
 */
export class SessionLeases {
  readonly #tokens = new Map<string, string>();
  readonly #clock: () => Date;

  /**
   * starts an empty holder
   * @param owner the runtime session id the lease file names as its owner
   * @param capability the capability the lease file names
   * @param clock the time source
   */
  constructor(
    readonly owner: string,
    readonly capability: string,
    clock: () => Date = () => new Date(),
  ) {
    this.#clock = clock;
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
   * acquires a free lease, or renews one this session holds; never replaces another session's
   * @param work absolute work directory
   * @param workId the stream
   * @returns how it ended
   */
  ensure(work: string, workId: string): LeaseOutcome {
    const found = this.inspect(work);

    if (found.kind === "unsafe") return { status: "unsafe", detail: found.detail };

    if (found.kind === "corrupt") return { status: "corrupt" };

    if (found.kind === "free") return this.#acquire(work, workId);

    if (this.owns(workId, found.record)) return { status: "held", record: this.#write(work, found.record, this.#epoch()), acquired: false };

    return this.#refusal(workId, found.record, found.expired);
  }

  /**
   * replaces an expired lease another session left, which is the only lease it ever replaces; the caller journals the returned `previous`
   * @param work absolute work directory
   * @param workId the stream
   * @returns held with the lease replaced, or the refusal an unexpired lease, a lost race, or an unsafe file earns
   */
  takeover(work: string, workId: string): LeaseOutcome {
    const found = this.inspect(work);

    if (found.kind === "unsafe") return { status: "unsafe", detail: found.detail };

    if (found.kind === "corrupt") return { status: "corrupt" };

    if (found.kind === "free" || this.owns(workId, found.record)) return this.ensure(work, workId);

    if (!found.expired) return this.#refusal(workId, found.record, false);

    const guard = join(work, ".lease.takeover");

    if (!claim(guard)) return this.#refusal(workId, found.record, true);

    try {
      // a competing takeover that finished first left a lease that is no longer the expired one
      const again = this.inspect(work);

      if (again.kind !== "present" || again.record.token_sha256 !== found.record.token_sha256) return again.kind === "present" ? this.#refusal(workId, again.record, again.expired) : { status: "corrupt" };

      const token = randomBytes(16).toString("hex");
      const now = this.#epoch();
      const record = this.#record(workId, digest(token), now, now);
      const temp = join(work, `.lease.json.${randomBytes(6).toString("hex")}`);

      writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      renameSync(temp, join(work, "lease.json"));
      this.#tokens.set(workId, token);

      return { status: "held", record, acquired: true, previous: found.record };
    } finally {
      rmSync(guard, { force: true });
    }
  }

  /**
   * extends a lease this session holds; a lease it does not hold is never taken, however stale
   * @param work absolute work directory
   * @param workId the stream
   * @returns how it ended
   */
  renew(work: string, workId: string): LeaseOutcome {
    const found = this.inspect(work);

    if (found.kind === "unsafe") return { status: "unsafe", detail: found.detail };

    if (found.kind === "corrupt") return { status: "corrupt" };

    if (found.kind === "free") return { status: "free" };

    if (!this.owns(workId, found.record)) return this.#refusal(workId, found.record, found.expired);

    return { status: "held", record: this.#write(work, found.record, this.#epoch()), acquired: false };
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

    if (!this.owns(workId, found.record)) return this.#refusal(workId, found.record, found.expired);

    rmSync(join(work, "lease.json"), { force: true });
    this.#tokens.delete(workId);

    return { status: "released", held: true };
  }

  /**
   * hands the token to a writer inside this process; the one place a token leaves the holder, and only toward `state-write`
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

    if (!this.owns(workId, found.record)) return this.#refusal(workId, found.record, found.expired);

    return found.expired ? { status: "expired", record: found.record } : { status: "held", record: found.record, acquired: false };
  }

  /**
   * words why a lease on file is not this session's to use
   * @param workId the stream
   * @param record the lease on file
   * @param expired whether it has lapsed
   * @returns an expired lease this session holds the token of is revived by ensure, so only the rest are refusals
   */
  #refusal(workId: string, record: LeaseRecord, expired: boolean): LeaseOutcome {
    return { status: record.owner_session === this.owner ? "orphaned" : "foreign", record, expired };
  }

  /**
   * creates the lease file exclusively and keeps the fresh token
   * @param work absolute work directory
   * @param workId the stream
   * @returns held, or a refusal when a competing acquire won the race
   */
  #acquire(work: string, workId: string): LeaseOutcome {
    const token = randomBytes(16).toString("hex");
    const now = this.#epoch();
    const record = this.#record(workId, digest(token), now, now);

    try {
      writeFileSync(join(work, "lease.json"), `${JSON.stringify(record)}\n`, { flag: "wx", mode: 0o600 });
    } catch {
      const winner = this.inspect(work);

      return winner.kind === "present" ? this.#refusal(workId, winner.record, winner.expired) : { status: "corrupt" };
    }

    this.#tokens.set(workId, token);

    return { status: "held", record, acquired: true };
  }

  /**
   * rewrites a held lease with a fresh heartbeat, keeping who acquired it and when
   * @param work absolute work directory
   * @param previous the lease on file
   * @param now the instant, in epoch seconds
   * @returns the record written
   */
  #write(work: string, previous: LeaseRecord, now: number): LeaseRecord {
    const record = { ...this.#record(previous.work_id, previous.token_sha256, previous.acquired_epoch, now), owner_session: previous.owner_session, owner_capability: previous.owner_capability };
    const temp = join(work, `.lease.json.${randomBytes(6).toString("hex")}`);

    writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    renameSync(temp, join(work, "lease.json"));

    return record;
  }

  /**
   * builds a lease record
   * @param workId the stream
   * @param tokenDigest the SHA-256 of the token
   * @param acquired when the lease was first taken, in epoch seconds
   * @param heartbeat the latest heartbeat, in epoch seconds
   * @returns the record
   */
  #record(workId: string, tokenDigest: string, acquired: number, heartbeat: number): LeaseRecord {
    return {
      work_id: workId,
      owner_session: this.owner,
      owner_capability: this.capability,
      host: hostname(),
      pid: process.pid,
      token_sha256: tokenDigest,
      acquired_at: iso(acquired),
      acquired_epoch: acquired,
      heartbeat_at: iso(heartbeat),
      heartbeat_epoch: heartbeat,
      expires_at: iso(heartbeat + TTL_SECONDS),
      expires_at_epoch: heartbeat + TTL_SECONDS,
      ttl_seconds: TTL_SECONDS,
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
      return `${workId}'s lease file is unreadable`;
    case "unsafe":
      return outcome.detail;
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
  return new Date(epoch * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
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
 * refuses a work directory or lease file that is a symlink or not a regular file, as `state-lease` does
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

    if (entry.isSymbolicLink()) return "lease path must not be a symlink";

    if (!entry.isFile()) return "lease path is not a regular file";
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
 * takes the takeover guard exclusively, clearing one a crashed takeover left
 * @param guard absolute guard path
 * @returns true when this caller holds the guard
 */
function claim(guard: string): boolean {
  for (const attempt of [0, 1]) {
    try {
      writeFileSync(guard, `${process.pid}\n`, { flag: "wx", mode: 0o600 });

      return true;
    } catch {
      if (attempt === 1) return false;

      try {
        if (Date.now() - statSync(guard).mtimeMs < GUARD_SECONDS * 1000) return false;

        rmSync(guard, { force: true });
      } catch {
        return false;
      }
    }
  }

  return false;
}
