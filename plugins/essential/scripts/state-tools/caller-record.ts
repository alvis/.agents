/**
 * hands the state server the identity of a tool call. The server process never learns who calls it, so the state guard, a PreToolUse hook that does, writes a record keyed by the call's tool and arguments just before the call, and the server takes it when the call arrives.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** who sends a call, as the guard learned it from the harness */
export type CallerIdentity = (
  | { readonly role: "main"; readonly session: string }
  /** `agent` is the slug of the subagent's installed agent definition; a subagent whose type has none carries no slug and owns no memory */
  | { readonly role: "subagent"; readonly agent?: string; readonly session: string }
) & {
  /** the harness's id of the tool call, which the server matches against the id the call arrives with */
  readonly toolUseId?: string;
  /** the absolute directory the harness ran the call from, which locates the state root when the server's own directory does not (Codex starts it in the plugin folder) */
  readonly cwd?: string;
};

/** a record as stored, stamped with when the guard wrote it */
export type CallerRecord = CallerIdentity & {
  /** ISO-8601 instant of the write */
  readonly at: string;
};

/** where the records live, whose they are, and what time it is; a test seam */
export interface CallerRecordOptions {
  /** the base the per-user directory goes under; default {@link CALLER_BASE} */
  readonly base?: string;
  /** the OS user that must own the directory; default the process's */
  readonly uid?: number;
  readonly now?: () => Date;
}

/**
 * the base both sides use: the guard runs in the harness's environment and the server in the MCP child's, whose `TMPDIR` can differ (macOS gives each launch context its own `/var/folders/...`), so a fixed path both see identically replaces `os.tmpdir()`. The per-user directory under it is checked for owner and mode, so a planted directory only refuses records; it never redirects them.
 */
export const CALLER_BASE = "/tmp";

/** milliseconds a record stays valid: the hook runs immediately before the call, so an older record belongs to a call that never arrived. The guard answers a recorded call with the harness's allow decision where the harness takes one (Claude Code), so no permission prompt waits between the record and the call; under Codex, which refuses a bare allow, the server's tool approval mode removes the prompt; a call that still arrives after this TTL is unidentified and a write is refused, never misattributed */
export const RECORD_TTL_MS = 60_000;

/** milliseconds a record may be dated ahead of the reader's clock: the guard and the server share one host clock, so more than this is a forged or corrupt record, which would otherwise never expire */
export const RECORD_SKEW_MS = 5_000;

/** the refusal every write tool gives a call the guard did not record, where the guard is enforced */
export const UNIDENTIFIED = "this call came without the state guard's caller record; writes are refused";

/** the shape of an agent slug */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * the per-user record directory
 * @param base the parent directory
 * @param uid the OS user
 * @returns `<base>/essential-state-callers-<uid>`
 */
export function callerDirectory(base: string = CALLER_BASE, uid: number | undefined = process.getuid?.()): string {
  return join(base, `essential-state-callers-${uid ?? 0}`);
}

/**
 * the key of one call: what the guard and the server both see of it
 * @param toolName the tool's name, full (`mcp__plugin_essential_state__state_update`) or short (`state_update`)
 * @param args the call's arguments
 * @returns the SHA-256, as hex, of the short name and the arguments' canonical JSON
 */
export function callerKey(toolName: string, args: unknown): string {
  return createHash("sha256").update(`${shortName(toolName)}\n${canonicalJson(args)}`).digest("hex");
}

/**
 * records who sends a call, for the server to take
 * @param toolName the tool's name, as the hook sees it
 * @param toolInput the call's arguments
 * @param caller who sends it
 * @param options the base directory, the owner, and the clock
 * @returns the record's path
 */
export function writeCallerRecord(toolName: string, toolInput: unknown, caller: CallerIdentity, options: CallerRecordOptions = {}): string {
  const record = validIdentity(caller);

  if (typeof record === "string") throw new Error(record);

  const directory = privateDirectory(options, true);
  const at = (options.now ?? (() => new Date()))();
  // the name sorts by write time, so the oldest pending record of a key comes first
  const name = `${callerKey(toolName, toolInput)}.${String(at.getTime()).padStart(15, "0")}.${randomBytes(4).toString("hex")}`;
  const staged = join(directory, `.${name}.tmp`);
  const path = join(directory, `${name}.json`);

  // `wx` refuses an existing entry, a planted symbolic link included
  writeFileSync(staged, `${JSON.stringify({ ...record, at: at.toISOString() })}\n`, { mode: 0o600, flag: "wx" });
  renameSync(staged, path);

  return path;
}

/**
 * takes, and so consumes, one record of a call. When the call arrives with the harness's tool-use id, only the record carrying that id is taken. Without an id, calls pending in different directories cannot be attributed. In one directory, while any pending record of the key is a subagent's, every take returns a subagent identity, consuming the main agent's records first, until the key's queue is empty; otherwise the oldest record. Every expired record and abandoned staging file in the directory is removed on the way
 * @param toolName the tool's name
 * @param args the call's arguments, exactly as received
 * @param options the base directory, the owner, the clock, and the call's tool-use id when the harness sent one
 * @returns the identity, or undefined when none is pending or the directory is unsafe
 */
export function takeCallerRecord(toolName: string, args: unknown, options: CallerRecordOptions & { readonly toolUseId?: string } = {}): CallerRecord | undefined {
  let directory: string;

  try {
    directory = privateDirectory(options, false);
  } catch {
    return undefined;
  }

  const key = callerKey(toolName, args);
  const now = (options.now ?? (() => new Date()))().getTime();
  const pending = sweep(directory, now).filter(({ name }) => name.startsWith(`${key}.`));

  // the call names its tool use: only the record the guard wrote for that very call identifies it
  if (options.toolUseId !== undefined) {
    const own = pending.find(({ record }) => record.toolUseId === options.toolUseId);

    return own !== undefined && remove(join(directory, own.name)) ? own.record : undefined;
  }

  // discard the whole conflict so a later take or expiry cannot leave another project's record looking unambiguous
  if (pending.some(({ record }) => record.cwd !== pending[0]?.record.cwd)) {
    for (const { name } of pending) remove(join(directory, name));

    return undefined;
  }

  const restricted = pending.find(({ record }) => record.role === "subagent")?.record;
  const queue = [...pending.filter(({ record }) => record.role === "main"), ...pending.filter(({ record }) => record.role === "subagent")];
  // a concurrent taker may consume a record first; only the one whose unlink succeeds owns it
  const taken = queue.find(({ name }) => remove(join(directory, name)));

  return taken === undefined ? undefined : (restricted ?? taken.record);
}

/**
 * removes every expired, future-dated, or invalid record and every staging file older than a record may live or dated ahead of the clock
 * @param directory the record directory
 * @param now the reader's clock, in milliseconds
 * @returns the live records, oldest first
 */
function sweep(directory: string, now: number): readonly { readonly name: string; readonly record: CallerRecord }[] {
  return readdirSync(directory)
    .sort()
    .flatMap((name) => {
      const path = join(directory, name);

      if (name.startsWith(".") && name.endsWith(".tmp")) {
        const age = now - stampOf(name.slice(1));

        // a staging file dated ahead of the clock by more than the skew is forged or corrupt and would otherwise never age out
        if (age > RECORD_TTL_MS || age < -RECORD_SKEW_MS) remove(path);

        return [];
      }

      if (!name.endsWith(".json")) return [];

      const record = readRecord(path);

      // a record this process cannot open or read may still be live for another, so only a provably invalid one is deleted
      if (record === "unreadable") return [];

      const age = record === "invalid" ? Number.NaN : now - Date.parse(record.at);

      if (record === "invalid" || !(age <= RECORD_TTL_MS && age >= -RECORD_SKEW_MS)) {
        remove(path);

        return [];
      }

      return [{ name, record }];
    });
}

/**
 * the write time a record's name carries
 * @param name `<key>.<ms>.<nonce>...`
 * @returns the milliseconds, or 0 when the name carries none, so the entry counts as expired
 */
function stampOf(name: string): number {
  return Number(name.split(".")[1]) || 0;
}

/**
 * checks an identity a record may carry
 * @param caller the identity
 * @returns the identity as stored, or why it is invalid
 */
function validIdentity(caller: Partial<CallerRecord>): CallerIdentity | string {
  if (typeof caller.session !== "string" || caller.session === "") return "caller session is empty";

  if (caller.toolUseId !== undefined && (typeof caller.toolUseId !== "string" || caller.toolUseId === "")) return "caller tool use id is empty";

  if (caller.cwd !== undefined && (typeof caller.cwd !== "string" || !isAbsolute(caller.cwd))) return "caller cwd is not an absolute path";

  const id = { ...(caller.toolUseId === undefined ? {} : { toolUseId: caller.toolUseId }), ...(caller.cwd === undefined ? {} : { cwd: caller.cwd }) };

  if (caller.role === "main") return { role: "main", session: caller.session, ...id };

  if (caller.role !== "subagent") return `caller role must be main or subagent, not ${String(caller.role)}`;

  if (caller.agent === undefined) return { role: "subagent", session: caller.session, ...id };

  if (typeof caller.agent !== "string" || !SLUG.test(caller.agent)) return `subagent caller agent '${String(caller.agent)}' is not a slug`;

  return { role: "subagent", agent: caller.agent, session: caller.session, ...id };
}

/**
 * the short name of a tool: the part after an MCP prefix's last `__`
 * @param toolName the full or short name
 * @returns the short name
 */
function shortName(toolName: string): string {
  const cut = toolName.lastIndexOf("__");

  return cut === -1 ? toolName : toolName.slice(cut + 2);
}

/**
 * JSON with every object's keys sorted, so the guard and the server agree however each orders them
 * @param value the value
 * @returns its canonical JSON
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;

  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    return `{${entries.map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`).join(",")}}`;
  }

  return JSON.stringify(value) ?? "null";
}

/**
 * the record directory, checked: a real directory the owner owns that no one else can enter
 * @param options the base directory and the owner
 * @param create whether to create it when absent
 * @returns its path
 */
function privateDirectory(options: CallerRecordOptions, create: boolean): string {
  const uid = options.uid ?? process.getuid?.();
  const directory = callerDirectory(options.base, uid);

  if (create) {
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (exception) {
      if ((exception as NodeJS.ErrnoException).code !== "EEXIST") throw exception;
    }
  }

  const entry = lstatSync(directory);

  if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error(`${directory} is not a directory; caller records refuse it`);

  if (uid !== undefined && entry.uid !== uid) throw new Error(`${directory} belongs to another user; caller records refuse it`);

  if ((entry.mode & 0o077) !== 0) throw new Error(`${directory} is open to other users; caller records refuse it`);

  return directory;
}

/**
 * reads one record without following a symbolic link
 * @param path the record's path
 * @returns the record; `invalid` for a symbolic link, a non-file, malformed JSON, or a record that fails validation; `unreadable` when it cannot be opened or read for any other reason
 */
function readRecord(path: string): CallerRecord | "invalid" | "unreadable" {
  let fd: number | undefined;

  try {
    // O_NONBLOCK keeps a planted FIFO from hanging the open; fstat then rejects it
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

    if (!fstatSync(fd).isFile()) return "invalid";

    const parsed = JSON.parse(readFileSync(fd, "utf8")) as unknown;

    // JSON null, an array, or a scalar is a provably invalid record, so the sweep deletes it
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "invalid";

    const record = parsed as Partial<CallerRecord>;
    const identity = validIdentity(record);

    if (typeof identity === "string" || typeof record.at !== "string" || Number.isNaN(Date.parse(record.at))) return "invalid";

    return { ...identity, at: record.at };
  } catch (exception) {
    // O_NOFOLLOW fails a symbolic link with ELOOP
    return exception instanceof SyntaxError || (exception as NodeJS.ErrnoException).code === "ELOOP" ? "invalid" : "unreadable";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * removes one entry
 * @param path its path
 * @returns whether this call removed it
 */
function remove(path: string): boolean {
  try {
    unlinkSync(path);

    return true;
  } catch {
    return false;
  }
}
