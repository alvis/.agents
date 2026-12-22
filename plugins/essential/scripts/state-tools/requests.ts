/** Caller keys survive restart. Server-issued retries without a caller key are process-local. */
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { callerKey } from "./caller-record.ts";
import { openSession } from "./documents.ts";

import type { Reply } from "./status-line.ts";
import type { StateUpdateInput } from "./update.ts";

interface Request {
  readonly owner: string;
  readonly input: StateUpdateInput;
  readonly before: Map<string, string>;
  readonly after: Map<string, string>;
  retried: boolean;
  pending: boolean;
}

const digest = (value: string | undefined) => (value === undefined ? "missing" : createHash("sha256").update(value).digest("hex"));

// Keep one window of transactions and one of evicted IDs to bound process-local replay memory.
const replayWindow = 32;

/** Keep a bounded window of recent calls. Eviction always fails closed. */
export class Requests {
  readonly #entries = new Map<string, Request>();
  readonly #evicted = new Set<string>();

  /**
   * runs a state update once per request, replaying a verified outcome instead of writing again
   * @param root the state root
   * @param owner the caller's workspace and session
   * @param input the update
   * @param replay the request ID to replay, if any
   * @param execute runs the update, staging the documents it will write
   * @param key the durable receipt directory, caller key and arguments, for keyed calls
   * @returns the reply
   */
  run(
    root: string,
    owner: string,
    input: StateUpdateInput,
    replay: string | undefined,
    execute: (input: StateUpdateInput, stage: (documents: ReadonlyMap<string, string>) => void) => Reply,
    key?: { directory: string; id?: string; args: unknown },
  ): Reply {
    if (replay && this.#evicted.has(replay))
      return receipt("reconcile", "unknown", "Request evicted. Reconcile the original intent against state and journal before writing again");
    if (key && (key.id || (replay && !this.#entries.has(replay)))) {
      const scope = callerKey("state_update", [root, owner, input.stream]);
      return keyed(root, input.stream!, key.directory, key.id ?? replay!, scope, replay ? undefined : callerKey("state_update", key.args), (stage) => execute(input, stage));
    }
    const id = replay ?? randomUUID();
    const request: Request | undefined = replay
      ? this.#entries.get(id)
      : {
          owner,
          input,
          before: new Map(),
          after: new Map(),
          retried: false,
          pending: false,
        };
    if (!request || request.owner !== owner || request.input.stream !== input.stream)
      return receipt("invalid_replay", "unchanged", "Unknown request for this caller and stream");
    const disk = openSession(root);
    const matches = (files: Map<string, string>) =>
      files.size > 0 && [...files].every(([path, hash]) => digest(disk.content(path)) === hash);
    try {
      if (replay) {
        if (matches(request.after))
          return receipt("already_committed", "committed", "Transaction bytes verified. Do not repeat the write");
        if (!request.pending || request.retried || !matches(request.before))
          return receipt("reconcile", "unknown", "Read current state and journal before taking further action");
        request.retried = true;
      }
      request.pending = false;
      const result = execute(request.input, (documents) => {
        request.before.clear();
        request.after.clear();
        const state = "works/" + input.stream + "/state.mdcx";
        request.before.set(state, digest(disk.content(state)));
        for (const [path, content] of documents) {
          request.before.set(path, digest(disk.content(path)));
          request.after.set(path, digest(content));
        }
        if (!request.after.has(state)) request.after.set(state, request.before.get(state)!);
        this.#entries.set(id, request);
        if (this.#entries.size > replayWindow) {
          const oldest = this.#entries.keys().next().value!;
          this.#entries.delete(oldest);
          this.#evicted.add(oldest);
          if (this.#evicted.size > replayWindow) this.#evicted.delete(this.#evicted.values().next().value!);
        }
      });
      if (!request.after.size) return result;
      request.pending = result.status.code === "lease_lost" && matches(request.before);
      return { ...result, status: { ...result.status, requestId: id } };
    } catch {
      return receipt(
        "reconcile",
        "unknown",
        "Inspect the stream and journal. No automatic retry",
        request.after.size ? id : undefined,
      );
    }
  }
}

/**
 * a request outcome with no engine result
 * @param code the outcome code
 * @param effect whether the state changed
 * @param text the recovery step
 * @param requestId the request to replay later, if any
 * @returns the reply
 */
function receipt(code: string, effect: string, text: string, requestId?: string): Reply {
  return {
    text,
    status: { code, effect, ...(requestId && { requestId }) },
    ...(effect === "committed" || code === "ok" || code === "read_failed" ? {} : { isError: true as const }),
  };
}

const leaseRecovery = "Wait until the lease is released or this session's again, then resend identical arguments with the same key. Never take over another session's lease automatically";
const refusalRecovery = "Read current state and journal, then use a fresh key for a corrected or reconsidered write";

/**
 * claims a key exclusively before any lease or state write. An incomplete receipt, an empty one
 * included, is a permanent stop, including when the writer dies between the transaction and fsync.
 * Only hashes, state-relative transaction paths and the outcome code are stored
 * @param root the state root
 * @param stream the work stream
 * @param directory where receipts live
 * @param id the caller key or replayed request ID
 * @param scope the caller, workspace and stream the key belongs to
 * @param binding the digest of the original arguments, or undefined for a lookup by ID
 * @param execute runs the update, staging the documents it will write
 * @returns the reply
 */
function keyed(
  root: string,
  stream: string,
  directory: string,
  id: string,
  scope: string,
  binding: string | undefined,
  execute: (stage: (documents: ReadonlyMap<string, string>) => void) => Reply,
): Reply {
  const uncertain = () => receipt("reconcile", "unknown", "Inspect state and journal before issuing another key", id);
  const path = join(directory, digest(id));
  const lock = path + ".lock";
  const state = "works/" + stream + "/state.mdcx";
  let guard: number | undefined;
  let previous: Map<string, string> | undefined;
  let fd: number | undefined;
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077)) return uncertain();
    // creating the receipt claims a fresh key by itself: until its verdict is written, every other caller finds it incomplete and stops
    try {
      if (binding) fd = openSync(path, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (fd === undefined) {
      // serialize inspection and replacement of an existing receipt; a stranded lock never authorizes a retry
      guard = openSync(lock, "wx", 0o600);
      try {
        fd = openSync(path, constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (error) {
        if (!binding && (error as NodeJS.ErrnoException).code === "ENOENT")
          return receipt("invalid_replay", "unchanged", "No receipt. Only this replay was unchanged. Reconcile the original intent against state and journal before writing again");
        throw error;
      }
      const file = fstatSync(fd);
      if (!file.isFile() || file.nlink !== 1 || file.uid !== info.uid || (file.mode & 0o077)) return uncertain();
      const lines = readFileSync(fd, "utf8").split("\n");
      const [caller, signature, proof, verdict, checksum] = lines;
      if (lines.length !== 6 || lines[5] !== "" || checksum !== digest([id, caller, signature, proof, verdict].join("\n"))) return uncertain();
      if (caller !== scope || (binding && signature !== binding)) return receipt("invalid_replay", "unchanged", "Key belongs to a different request or caller");
      const files: [string, string, string][] = JSON.parse(proof);
      if (!Array.isArray(files) || !files.every(row => Array.isArray(row) && row.length === 3 &&
        typeof row[0] === "string" && row[0].startsWith("works/" + stream + "/") && !row[0].split("/").includes("..") &&
        (row[1] === "missing" || /^[a-f0-9]{64}$/.test(row[1])) && /^[a-f0-9]{64}$/.test(row[2]))) return uncertain();
      previous = new Map(files.map(([file, before]) => [file, before]));
      if (previous.size !== files.length || (files.length && !previous.has(state))) return uncertain();
      if (verdict === "ok" || verdict === "read_failed") {
        if (!files.length) return uncertain();
        const result = receipt("already_committed", "committed", "Original transaction committed. Read current state separately", id);
        return { ...result, status: { ...result.status, replayed: true, historical: true, originalCode: verdict } };
      }
      if (!verdict.startsWith("unchanged:")) return uncertain();
      const code = verdict.slice("unchanged:".length);
      const disk = openSession(root);
      const retry = code === "lease_lost" && files.length > 0 && files.every(([file, before]) => digest(disk.content(file)) === before);
      if (!binding || !retry) {
        const recovery = retry ? leaseRecovery : refusalRecovery;
        const result = receipt(code, "unchanged", recovery, id);
        return { ...result, status: { ...result.status, replayed: true, recovery } };
      }
      ftruncateSync(fd, 0);
    }
    const claim = fd;
    let head = scope + "\n" + binding + "\n";
    const persist = (text: string): void => {
      writeFileSync(claim, head + text);
      fsyncSync(claim);
      if (!head) return;
      head = "";
      const parent = openSync(directory, "r");
      try { fsyncSync(parent); } finally { closeSync(parent); }
    };
    let staged: string | undefined;
    const result = execute((documents) => {
      const disk = openSession(root);
      const proof = [...documents].map(([file, content]) => [file, digest(disk.content(file)), digest(content)]);
      if (!documents.has(state)) {
        const revision = digest(disk.content(state));
        proof.push([state, revision, revision]);
      }
      if (previous && (previous.size !== proof.length || proof.some(([path, before]) => previous!.get(path) !== before)))
        throw new Error("Transaction inputs changed during lease retry");
      staged = JSON.stringify(proof);
      // durable before the transaction's first write, so a crash from here on leaves an incomplete receipt
      persist(staged + "\n");
    });
    const { code, effect } = result.status;
    const unchanged = effect === "unchanged";
    if (unchanged || (effect === "committed" && staged)) {
      const verdict = unchanged ? "unchanged:" + code : code;
      const checksum = digest([id, scope, binding, staged ?? "[]", verdict].join("\n"));
      persist((staged ? "" : "[]\n") + verdict + "\n" + checksum + "\n");
    }
    const recovery = unchanged ? (code === "lease_lost" && staged ? leaseRecovery : refusalRecovery) : undefined;
    return { ...result, status: { ...result.status, requestId: id, ...(recovery && { recovery }) } };
  } catch {
    return uncertain();
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (guard !== undefined) {
      closeSync(guard);
      unlinkSync(lock);
    }
  }
}
