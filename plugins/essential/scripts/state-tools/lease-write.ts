/**
 * the one writer of a state-root file under a work stream's lease. It bounds the target, refuses a typed document the codec refuses, verifies the lease before every write and renews it once its heartbeat has aged, checks that the target still holds the bytes the caller read, and replaces the file. `state-transaction.ts` keeps one writer open for a whole set of documents, `state-write.ts` runs it as a command, and `state-checkpoint.ts` saves its records through it. Marking a checkpoint stays with those callers, because the checkpoint record is itself written here.
 * @module
 */

import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { checkDocument } from "../state-codec.ts";
import { replaceFile } from "./replace-file.ts";
import { SessionLeases, TTL_SECONDS } from "./stream-lease.ts";

import type { CheckVerdict } from "../state-codec.ts";
import type { LeaseRecord } from "./stream-lease.ts";

/** a file under the work directory, or an allowlisted one under the state root */
export interface LeaseTarget {
  readonly scope: "work" | "state";
  /** relative to its scope */
  readonly path: string;
}

/** what a write checks beyond the lease */
export interface LeaseWriteOptions {
  /** source of the root `state.mdcx` a child stream document is checked against, in place of the one on disk */
  readonly registry?: string;
  /** SHA-256 hex of the bytes the caller read from the target, or `none` when it read no file */
  readonly expected?: string;
}

/** why nothing was written */
export type LeaseRefusal =
  | { readonly status: "invalid"; readonly error: string }
  | { readonly status: Exclude<CheckVerdict["status"], "valid">; readonly target: string; readonly issues: CheckVerdict["issues"] }
  | { readonly status: "stale"; readonly target: string; readonly expected: string; readonly actual: string }
  | {
      readonly status: "lease_free" | "lease_corrupt" | "lease_expired" | "lease_not_renewed" | "lease_foreign";
      readonly lease_path: string;
      /** the lease on file, null when it is absent or unreadable */
      readonly lease: LeaseRecord | null;
    };

/** a file written */
export interface WrittenFile {
  readonly status: "written";
  /** absolute path of the file */
  readonly target: string;
  readonly bytes: number;
  readonly lease: LeaseRecord;
  /** the bytes the file held before, undefined when there was none */
  readonly previous: Buffer | undefined;
  /** false when the file already held the content */
  readonly changed: boolean;
}

/** a file removed */
export interface RemovedFile {
  readonly status: "removed";
  /** absolute path of the file */
  readonly target: string;
  readonly lease: LeaseRecord;
}

/** the lease a {@link LeaseWriter} writes under */
export interface LeaseWriterParams {
  /** absolute `<state-root>/works/<work-id>` directory holding the lease */
  readonly workDirectory: string;
  /** plaintext lease token */
  readonly token: string;
  /** the lifetime a renewal grants, in seconds */
  readonly ttl?: number;
}

/** a Work ID, which names the owner of a retrospective */
const WORK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** the state root's own documents any stream may write */
const GLOBAL_DOCUMENTS = new Set(["overview.mdcx", "journals.mdcx", "backlogs.mdcx", "actors.mdcx"]);

/** a backlog item, its number captured */
const BACKLOG = /^backlogs\/backlog-([1-9][0-9]*)-[a-z0-9]+(?:-[a-z0-9]+)*\.mdcx$/;

/** a completed stream's retrospective, its date and Work ID captured */
const RETROSPECTIVE = /^journals\/[a-z0-9]+(?:-[a-z0-9]+)*\/(\d{4}-\d{2}-\d{2})-([a-z0-9-]+)\.mdcx$/;

/** how long an actors write waits between tries for the state root's lock, in milliseconds */
const LOCK_RETRY_MS = 100;

/** tries for the actors lock: one check-and-replace takes well under a second, so 3 s outlasts a writer or two queued ahead, and a lock held longer was left by a killed writer, which the refusal names */
const LOCK_TRIES = 30;

/** a refusal raised inside the writer and returned at its edge */
class Refused extends Error {
  readonly refusal: LeaseRefusal;

  /**
   * carries a refusal
   * @param refusal why nothing was written
   */
  constructor(refusal: LeaseRefusal) {
    super(refusal.status);
    this.refusal = refusal;
  }
}

/** one lease holder's writes to one work stream */
export class LeaseWriter {
  /** the stream's work directory, its links resolved */
  readonly work: string;
  readonly #workId: string;
  readonly #stateRoot: string;
  readonly #leases: SessionLeases;

  /**
   * opens the stream's files for a lease holder; the lease is first judged by the first call
   * @param params the lease and where it is held
   */
  constructor({ workDirectory, token, ttl = TTL_SECONDS }: LeaseWriterParams) {
    this.work = realpathSync(workDirectory);
    this.#workId = basename(this.work);
    this.#stateRoot = dirname(dirname(this.work));
    this.#leases = new SessionLeases("", "", () => new Date(), ttl);
    this.#leases.adopt(this.#workId, token);
  }

  /**
   * writes one file
   * @param target the file
   * @param content its new content
   * @param options the staged root registry and the bytes the target must still hold
   * @returns the receipt, or why nothing was written
   */
  write(target: LeaseTarget, content: string | Uint8Array, options: LeaseWriteOptions = {}): WrittenFile | LeaseRefusal {
    return guarded(() => {
      const { file, held } = this.#locate(target, false);
      const unlock = target.scope === "state" && target.path === "actors.mdcx" ? this.#lockActors() : undefined;

      try {
        const bytes = Buffer.from(content);

        if (this.#documentPath(target).endsWith(".mdcx")) this.#checkDocument(target, bytes.toString("utf8"), options.registry);

        const lease = this.#keep(held);
        const previous = readFile(file);
        const changed = previous === undefined || !previous.equals(bytes);

        checkExpected(target, options.expected, previous);

        if (previous === undefined) mkdirSync(dirname(file), { recursive: true });

        // state stays readable by its owner alone; the last look before the replace keeps the window for another writer short
        if (changed && !replaceFile(file, bytes, { mode: 0o600, unchanged: () => options.expected === undefined || digestOf(readFile(file)) === options.expected }))
          throw new Refused({ status: "stale", target: target.path, expected: options.expected as string, actual: digestOf(readFile(file)) });

        return { status: "written", target: file, bytes: bytes.length, lease, previous, changed };
      } finally {
        unlock?.();
      }
    });
  }

  /**
   * deletes a state document this holder created, as a transaction's rollback does; an absent one is already removed
   * @param target the document
   * @param options the bytes the target must still hold
   * @returns the receipt, or why nothing was removed
   */
  remove(target: LeaseTarget, options: Pick<LeaseWriteOptions, "expected"> = {}): RemovedFile | LeaseRefusal {
    return guarded(() => {
      const { file, held } = this.#locate(target, true);
      const lease = this.#keep(held);

      if (options.expected !== undefined) checkExpected(target, options.expected, readFile(file));

      rmSync(file, { force: true });

      return { status: "removed", target: file, lease };
    });
  }

  /**
   * names a target by its place under the state root, which binds its document kind
   * @param target the file
   * @returns the state-root-relative path
   */
  #documentPath(target: LeaseTarget): string {
    return target.scope === "state" ? target.path : `works/${this.#workId}/${target.path}`;
  }

  /**
   * bounds a target to what its scope may write and to real folders inside it, then checks the lease is this holder's
   * @param target the file
   * @param remove whether the file is to be deleted
   * @returns its absolute path and the lease on file
   * @throws {Refused} when the target is out of bounds or the lease is not held
   */
  #locate(target: LeaseTarget, remove: boolean): { readonly file: string; readonly held: LeaseRecord } {
    const document = this.#documentPath(target);

    // a legacy Markdown state document is never rewritten by the tools; it is handled by hand
    if (document.endsWith(".md")) this.#checkDocument(target, "", undefined, true);

    if (remove && !document.endsWith(".mdcx")) invalid(`only a state document is removed: ${document}`);

    if (target.scope === "state") this.#checkGlobal(target.path, remove);

    const file = resolveInside(target.scope === "state" ? this.#stateRoot : this.work, target.path);
    const found = this.#leases.inspect(this.work);

    if (found.kind === "unsafe") invalid(found.detail);

    if (found.kind !== "present") throw this.#lost(found.kind === "free" ? "lease_free" : "lease_corrupt");

    if (found.expired) throw this.#lost("lease_expired", found.record);

    if (!this.#leases.owns(this.#workId, found.record)) throw this.#lost("lease_foreign", found.record);

    return { file, held: found.record };
  }

  /**
   * refuses a state-root target this stream may not write, and a backlog number another item holds
   * @param path state-root-relative path
   * @param remove whether the file is to be deleted
   * @throws {Refused} when the target is not this stream's to write
   */
  #checkGlobal(path: string, remove: boolean): void {
    if (basename(dirname(this.work)) !== "works") invalid("global writes require <state-root>/works/<work-id>");

    if (!WORK_ID.test(this.#workId)) invalid("global writes require a valid work ID");

    if (GLOBAL_DOCUMENTS.has(path)) {
      // approval nodes in every stream link actors, so actors are added or amended, never removed
      if (remove && path === "actors.mdcx") invalid("actors.mdcx is never removed: approvals link its actors");

      return;
    }

    const number = BACKLOG.exec(path)?.[1];

    if (number !== undefined) {
      // a backlog number names one item; concurrent streams must not reuse it
      const taken = namesIn(join(this.#stateRoot, "backlogs")).find((name) => name.startsWith(`backlog-${number}-`) && name.endsWith(".mdcx") && `backlogs/${name}` !== path);

      if (taken !== undefined) invalid(`backlog number is already held: backlogs/${taken}`);

      return;
    }

    const [, date, owner] = RETROSPECTIVE.exec(path) ?? [];

    if (date === undefined || owner !== this.#workId) invalid(`global target is not allowlisted: ${path}`);

    if (!isCalendarDate(date)) invalid(`global target has an invalid completion date: ${path}`);
  }

  /**
   * refuses content the codec refuses at the target's location
   * @param target the document
   * @param source its content
   * @param registry source of the root `state.mdcx` a child is checked against
   * @param legacyOnly whether only a legacy location refuses, as for a Markdown file that is no state document
   * @throws {Refused} with the verdict, or when the codec cannot give one
   */
  #checkDocument(target: LeaseTarget, source: string, registry?: string, legacyOnly = false): void {
    let verdict: CheckVerdict;

    try {
      verdict = checkDocument(this.#documentPath(target), source, { stateRoot: this.#stateRoot, registry });
    } catch (exception) {
      return invalid(`state codec gave no verdict for ${this.#documentPath(target)}: ${(exception as Error).message}`);
    }

    const { status, issues } = verdict;

    if (status !== "valid" && (status === "legacy_stream" || !legacyOnly)) throw new Refused({ status, target: target.path, issues });
  }

  /**
   * keeps the lease from expiring under a holder that keeps writing
   * @param held the lease just judged
   * @returns the lease on file
   * @throws {Refused} when it needs renewing and cannot be
   */
  #keep(held: LeaseRecord): LeaseRecord {
    const kept = this.#leases.keep(this.work, this.#workId, held);

    if (kept.status === "held") return kept.record;

    throw this.#lost("lease_not_renewed", "record" in kept ? kept.record : undefined);
  }

  /**
   * words a lease this holder cannot write under
   * @param status why
   * @param record the lease on file, if readable
   * @returns the refusal
   */
  #lost(status: Extract<LeaseRefusal, { readonly lease_path: string }>["status"], record?: LeaseRecord): Refused {
    return new Refused({ status, lease_path: join(this.work, "lease.json"), lease: record ?? null });
  }

  /**
   * takes the state root's actors lock. Leases are per stream but `actors.mdcx` is shared, so every stream's check against the actors on disk and its replace run under this one lock, and two streams cannot interleave them and drop each other's actors. A folder is the lock because creating one is atomic where hard links are refused, as on WebDAV.
   * @returns releases the lock
   * @throws {Refused} when it stays held
   */
  #lockActors(): () => void {
    const lock = join(this.#stateRoot, ".actors.mdcx.lock");

    for (let attempt = 1; ; attempt++) {
      try {
        mkdirSync(lock);

        break;
      } catch {
        if (attempt >= LOCK_TRIES) invalid(`actors.mdcx is locked by another stream's write: ${lock}; remove it only when no state write is running`);
      }

      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_MS);
    }

    return () => {
      try {
        rmdirSync(lock);
      } catch {
        // the write it guarded has ended, and a lock left behind names itself in the next writer's refusal
      }
    };
  }
}

/**
 * returns a refusal raised anywhere inside an operation
 * @param operation the write or removal
 * @returns its receipt or its refusal
 */
function guarded<Receipt>(operation: () => Receipt): Receipt | LeaseRefusal {
  try {
    return operation();
  } catch (exception) {
    if (exception instanceof Refused) return exception.refusal;

    throw exception;
  }
}

/**
 * refuses the operation
 * @param error why
 * @throws {Refused} always
 */
function invalid(error: string): never {
  throw new Refused({ status: "invalid", error });
}

/**
 * refuses a target that no longer holds the bytes the caller read
 * @param target the file
 * @param expected the digest of those bytes, `none` for no file, or undefined to skip the check
 * @param current the bytes it holds now
 * @throws {Refused} when they differ
 */
function checkExpected(target: LeaseTarget, expected: string | undefined, current: Buffer | undefined): void {
  const actual = digestOf(current);

  if (expected !== undefined && actual !== expected) throw new Refused({ status: "stale", target: target.path, expected, actual });
}

/**
 * resolves a relative path inside a folder, refusing traversal, symlinks, and anything that is not a regular file in real folders
 * @param root absolute folder
 * @param path the relative path
 * @returns the absolute path
 * @throws {Refused} when the path leaves the folder or passes through something else
 */
function resolveInside(root: string, path: string): string {
  if (path.startsWith("/")) invalid(`target must be relative, not absolute: ${path}`);

  if (path.includes("..")) invalid(`target must not contain traversal: ${path}`);

  if (path === "" || path.endsWith("/")) invalid(`target must name a file: ${path}`);

  const folders = path.split("/").slice(0, -1);
  let folder = root;

  for (const name of folders) {
    folder = join(folder, name);

    const entry = lstatSync(folder, { throwIfNoEntry: false });

    if (entry?.isSymbolicLink()) invalid(`target path component is a symlink: ${folder}`);

    if (entry !== undefined && !entry.isDirectory()) invalid(`target path component is not a directory: ${folder}`);
  }

  const file = join(root, path);
  const entry = lstatSync(file, { throwIfNoEntry: false });

  if (entry?.isSymbolicLink()) invalid(`target must not be a symlink: ${file}`);

  if (entry !== undefined && !entry.isFile()) invalid(`target exists and is not a regular file: ${file}`);

  return file;
}

/**
 * tells whether a day exists
 * @param date `YYYY-MM-DD`
 * @returns false for a day its month does not have, and for year zero
 */
function isCalendarDate(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`);

  return !date.startsWith("0000") && !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

/**
 * lists a folder that may be absent
 * @param folder absolute path
 * @returns its entry names
 */
function namesIn(folder: string): readonly string[] {
  return lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(folder) : [];
}

/**
 * reads a file that may be absent
 * @param file absolute path
 * @returns its bytes, or undefined when there is no such file
 * @throws {Error} when it exists and cannot be read
 */
function readFile(file: string): Buffer | undefined {
  try {
    return readFileSync(file);
  } catch (exception) {
    if ((exception as NodeJS.ErrnoException).code === "ENOENT") return undefined;

    throw exception;
  }
}

/**
 * names bytes as `expected` does
 * @param bytes the bytes, or undefined for no file
 * @returns their SHA-256 hex, or `none`
 */
function digestOf(bytes: Buffer | undefined): string {
  return bytes === undefined ? "none" : createHash("sha256").update(bytes).digest("hex");
}
