#!/usr/bin/env -S bun --install=force
/**
 * records owned material work and its journal/table checkpoint for Stop recovery
 * keeps ownership explicit; reads and failed/no-op actions create no obligation
 * every state document it acknowledges is decoded through the state codec
 */
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import {
  decodeDocument,
  describeIssue,
  entitiesOf,
  isLegacyStatePath,
  kindForPath,
  legacyPredecessor,
  legacyStreamIssue,
  resolveLink,
} from "./state-codec.ts";
import { LeaseWriter } from "./state-tools/lease-write.ts";

import type { DecodedDocument, DecodeResult, StateIssue } from "./state-codec.ts";
import type { DocumentKind } from "./state-model.ts";
import type { LeaseTarget } from "./state-tools/lease-write.ts";
import type { LeaseRecord } from "./state-tools/stream-lease.ts";

/** the checkpoint actions */
export type Action =
  | "track"
  | "dirty"
  | "complete"
  | "turn"
  | "stop";
interface Checkpoint {
  generation: number;
  files?: Record<string, string>;
  overview_row_sha256?: string;
}
interface WorkRecord {
  schema: typeof SCHEMA;
  work_id: string;
  session_id: string;
  owner_session: string;
  lease_token_sha256: string;
  generation: number;
  checkpoint: Checkpoint;
  targets: string[];
  episode?: string;
  reason?: string;
  last_event?: string;
  journal_before?: string;
}
interface Lease {
  ownerSession: string;
  tokenHash: string;
}
/** what an owner action reads: the work directory, the lease token, and the action's own arguments */
export interface CheckpointParams {
  ttlSeconds?: number;
  files: string[];
  prompt: string;
  work?: string;
  token?: string;
  session?: string;
  reason?: string;
  eventId?: string;
  generation?: number;
}

/** a file a write set changes */
export interface WrittenTarget {
  readonly target: LeaseTarget;
  /** the bytes it held before the set, undefined when there was none */
  readonly previous: string | Uint8Array | undefined;
}

/** what a write set did to its stream's checkpoint: `untracked` when no registered session owns the lease, `not_material` when it changed no state */
export type WriteRecord = "pending" | "untracked" | "not_material";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCHEMA = "state-checkpoint/v1";

/** a legacy Markdown state document stands where an acknowledged document belongs; carried to the command line, which prints it as a `legacy_stream` result */
export class LegacyStream extends Error {
  readonly issue: StateIssue;

  /**
   * names the legacy document
   * @param legacy state-root-relative `.md` path
   */
  constructor(legacy: string) {
    const issue = legacyStreamIssue(legacy);

    super(issue.message);
    this.issue = issue;
  }
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    console.error(usage());
    return;
  }
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "work-dir": { type: "string" },
      token: { type: "string" },
      ttl: { type: "string" },
      session: { type: "string" },
      reason: { type: "string" },
      "event-id": { type: "string" },
      generation: { type: "string" },
      file: { type: "string", multiple: true },
      prompt: { type: "string" },
    },
  });
  const action = positionals[0];
  if (positionals.length !== 1 || !isAction(action)) {
    throw new Error(usage());
  }
  if (
    values.generation !== undefined &&
    !/^(0|[1-9][0-9]*)$/.test(values.generation)
  ) {
    throw new Error("generation must be a nonnegative integer");
  }
  if (values.ttl !== undefined && !/^[1-9][0-9]*$/.test(values.ttl)) {
    throw new Error("--ttl must be a positive integer");
  }
  const options: CheckpointParams = {
    work: values["work-dir"],
    token: values.token ?? process.env.ESSENTIAL_LEASE_TOKEN,
    ttlSeconds: values.ttl === undefined ? undefined : Number(values.ttl),
    session: values.session,
    reason: values.reason,
    eventId: values["event-id"],
    generation:
      values.generation === undefined ? undefined : Number(values.generation),
    files: values.file ?? [],
    prompt: values.prompt ?? join(ROOT, "hooks", "STOP.md"),
  };
  if (action === "stop" || action === "turn") runHookAction(action, options);
  else console.log(JSON.stringify(runOwnerAction(action, options)));
}

function usage(): string {
  return `usage: state-checkpoint.ts <action> [options]

owner actions:
  track     --work-dir <path> --token <token> --session <id> [--ttl <seconds>]
  dirty     the arguments of track, and --reason <text> [--event-id <id>]
  complete  the arguments of track, and --generation <number> [--file <path>]...

hook actions, which read the hook's JSON from standard input:
  turn
  stop      [--prompt <path>]

ESSENTIAL_LEASE_TOKEN supplies the token when --token is omitted.`;
}

/**
 * runs one owner action of the checkpoint protocol
 * @param action `track`, `dirty`, or `complete`
 * @param options the work directory, lease token, session, and the action's arguments
 * @returns the record's status and generation
 */
export function runOwnerAction(action: Action, options: CheckpointParams): object {
  const suppliedWork = requireString(options.work, "--work-dir");
  requireRegularFile(join(suppliedWork, "lease.json"));
  const work = realpathSync(suppliedWork);
  const token = requireString(options.token, "--token");
  const lease = readHeldLease(work, token);
  const runtimeSession = requireString(options.session, "--session");
  let record = loadRecord(work, runtimeSession);
  if (action === "track") {
    // reacquisition preserves pending work and monotonically increasing generations.
    record ??= {
      schema: SCHEMA,
      work_id: work.split(sep).at(-1)!,
      session_id: runtimeSession,
      owner_session: lease.ownerSession,
      lease_token_sha256: lease.tokenHash,
      generation: 0,
      checkpoint: { generation: 0 },
      targets: [],
    };
    record.owner_session = lease.ownerSession;
    record.lease_token_sha256 = lease.tokenHash;
  } else if (!record || record.lease_token_sha256 !== lease.tokenHash) {
    throw new Error(
      "register this runtime session with track before recording work",
    );
  } else if (action === "dirty") {
    record = markDirty(work, record, {
      reason: requireString(options.reason, "--reason"),
      eventId: options.eventId,
    });
  } else if (action === "complete") {
    if (record.generation !== options.generation) {
      throw new Error(
        "material work advanced after the requested checkpoint generation",
      );
    }
    if (record.generation === record.checkpoint.generation)
      return { status: "current", generation: record.generation };
    const journal = relative(work, resolveJournalPath(work));
    const targets = [
      ...new Set([
        "state/journal.mdcx",
        journal,
        "state.mdcx",
        // a document a rolled-back write set created is gone, so nothing of it is left to acknowledge
        ...record.targets.filter((target) => existsSync(join(work, target))),
        ...options.files,
      ]),
    ].sort();
    const hashes: Record<string, string> = {};
    for (const target of targets) {
      hashes[target] = hashBytes(readCheckpointFile(work, target));
    }
    if (hashes[journal] === record.journal_before) {
      throw new Error(
        "append the material event to the journal before completing its checkpoint",
      );
    }
    const rows = readOverviewRows(work);
    if (rows.length !== 1)
      throw new Error(
        "refresh the owned stream's unique overview row before completing",
      );
    record.checkpoint = {
      generation: record.generation,
      files: hashes,
      overview_row_sha256: hashBytes(JSON.stringify(rows[0])),
    };
  }
  saveRecord(new LeaseWriter({ workDirectory: work, token, ttl: options.ttlSeconds }), record);
  return {
    status:
      record.generation === record.checkpoint.generation
        ? "current"
        : "pending",
    generation: record.generation,
    work_id: record.work_id,
  };
}

/**
 * marks the checkpoint of the registered session that holds the lease: one generation for the whole set, naming every state document it changes
 * @param writer the lease writer the set goes through
 * @param lease the lease the set is written under
 * @param changes the files the set changes, whether or not each is on disk yet
 * @returns what the set did to the checkpoint
 * @throws {Error} when the record is invalid or cannot be saved, or two sessions claim the lease
 */
export function recordWrites(
  writer: LeaseWriter,
  lease: LeaseRecord,
  changes: readonly WrittenTarget[],
): WriteRecord {
  const { work } = writer;
  const material = changes.filter(
    ({ target: { scope, path } }) =>
      scope === "state" ||
      !(
        path.startsWith("artifacts/") ||
        path.startsWith("state/checkpoints/") ||
        path === "lease.json"
      ),
  );
  if (!material.length) return "not_material";
  const folder = join(work, "state", "checkpoints");
  rejectSymlinks(folder);
  const [owner, ...others] = (existsSync(folder) ? readdirSync(folder) : [])
    .filter((name) => /^[0-9a-f]{64}\.json$/.test(name))
    .map((name) =>
      loadRecord(
        work,
        readStringField(readObject(join(folder, name)), "session_id"),
      ),
    )
    .filter(
      (record): record is WorkRecord =>
        record !== undefined &&
        record.owner_session === lease.owner_session &&
        record.lease_token_sha256 === lease.token_sha256,
    );
  if (!owner) return "untracked";
  if (others.length)
    throw new Error("one runtime session must own this lease's checkpoint");
  // a project-relative path is not a checkpoint file, so a global write only advances the generation
  const targets = material.flatMap(({ target: { scope, path } }) =>
    scope === "work" ? [path] : [],
  );
  for (const target of targets) resolveWorkPath(work, target);
  const record = markDirty(work, owner, {
    reason: `state changed: ${material.map(({ target }) => target.path).join(", ")}`,
    targets,
  });
  const journal = relative(work, resolveJournalPath(work));
  const appended = material.find(
    ({ target }) => target.scope === "work" && target.path === journal,
  );
  // a journal write may itself be the first material action in an idle turn
  if (appended && record.generation === record.checkpoint.generation + 1)
    record.journal_before =
      appended.previous === undefined
        ? undefined
        : hashBytes(Buffer.from(appended.previous));
  saveRecord(writer, record);
  return "pending";
}

function runHookAction(
  action: "stop" | "turn",
  options: CheckpointParams,
): void {
  let event: Record<string, unknown>;
  try {
    event = parseObject(JSON.parse(readFileSync(0, "utf8")));
  } catch {
    return;
  }
  const session = event.session_id ?? event.sessionId;
  if (typeof session !== "string" || !session) return;
  const turnPath = resolveMarkerPath(session, ".turn");
  if (action === "turn") {
    // prompt boundaries are disposable suppression data, never work-state writes.
    requireRegularFile(turnPath);
    const staging = mkdtempSync(
      join(realpathSync(tmpdir()), "essential-state-turn-"),
    );
    try {
      writeFileSync(join(staging, "turn"), randomUUID(), { mode: 0o600 });
      renameSync(join(staging, "turn"), turnPath);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    return;
  }
  if ((event.stop_hook_active ?? event.stopHookActive) === true) return;
  // Grok Build fires Stop again as a headless run exits, when a block can no longer be acted on
  const grok = !process.env.PLUGIN_ROOT && Boolean(process.env.GROK_PLUGIN_ROOT);
  if (grok && event.reason === "shutdown") return;
  const cwd = event.cwd ?? process.cwd();
  if (typeof cwd !== "string") return;
  const result = spawnSync(
    join(ROOT, "scripts", "resolve-state-workspace"),
    ["--path", cwd],
    { encoding: "utf8" },
  );
  let stateRoot: unknown;
  try {
    stateRoot = parseObject(JSON.parse(result.stdout)).state_root;
  } catch {
    return;
  }
  if (typeof stateRoot !== "string" || !stateRoot) return;
  const works = join(stateRoot, "works");
  rejectSymlinks(works);
  const pending: WorkRecord[] = [];
  for (const entry of existsSync(works)
    ? readdirSync(works, { withFileTypes: true })
    : []) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const record = loadRecord(join(works, entry.name), session);
    if (record && record.generation > record.checkpoint.generation)
      pending.push(record);
  }
  if (!pending.length) return;
  let turn = event.turn_id ?? event.turnId;
  if (typeof turn !== "string" || !turn)
    turn = existsSync(turnPath)
      ? readFileSync(requireRegularFile(turnPath), "utf8")
      : "";
  if (!turn) {
    // without a turn signal, repair writes remain in the same pending episode.
    turn = JSON.stringify(
      pending.map((record) => [record.work_id, record.episode]).sort(),
    );
  }
  const flag = resolveMarkerPath(
    session,
    `.reminded-${hashBytes(String(turn))}`,
  );
  if (existsSync(requireRegularFile(flag))) return;
  const prompt = readFileSync(options.prompt, "utf8").replaceAll(
    "{{PLUGIN_DIR}}",
    ROOT,
  );
  const names = pending
    .map((record) => `${record.work_id} (generation ${record.generation})`)
    .join(", ");
  // synchronous output completes before consuming the one repair request.
  writeFileSync(
    1,
    `${JSON.stringify({ decision: "block", reason: `Unfinished owned checkpoint: ${names}. ${prompt}` })}\n`,
  );
  if (!existsSync(flag)) closeSync(openSync(flag, "wx", 0o600));
}

function markDirty(
  work: string,
  record: WorkRecord,
  change: { reason: string; eventId?: string; targets?: readonly string[] },
): WorkRecord {
  if (change.eventId && record.last_event === change.eventId) return record;
  const isCurrent = record.generation === record.checkpoint.generation;
  const targets = isCurrent ? [] : record.targets;
  return {
    ...record,
    generation: record.generation + 1,
    episode: isCurrent ? randomUUID() : record.episode,
    journal_before: isCurrent
      ? readFileHash(resolveJournalPath(work))
      : record.journal_before,
    targets: [...new Set([...targets, ...(change.targets ?? [])])],
    reason: change.reason,
    last_event: change.eventId,
  };
}

function readHeldLease(work: string, token: string): Lease {
  const data = readObject(join(work, "lease.json"));
  if (
    typeof data.expires_at_epoch !== "number" ||
    data.expires_at_epoch <= Date.now() / 1000
  ) {
    throw new Error("checkpoint write requires a live lease");
  }
  if (data.token_sha256 !== hashBytes(token))
    throw new Error("checkpoint write requires the lease token");
  return {
    ownerSession: readStringField(data, "owner_session"),
    tokenHash: readStringField(data, "token_sha256"),
  };
}

function loadRecord(work: string, session: string): WorkRecord | undefined {
  const path = resolveRecordPath(work, session);
  if (!existsSync(requireRegularFile(path))) return undefined;
  const data = readObject(path);
  const checkpoint = parseObject(data.checkpoint);
  const generation = parseGeneration(data.generation);
  const completedGeneration = parseGeneration(checkpoint.generation);
  if (
    data.schema !== SCHEMA ||
    data.session_id !== session ||
    data.work_id !== work.split(sep).at(-1) ||
    completedGeneration > generation ||
    !Array.isArray(data.targets) ||
    !data.targets.every((target) => typeof target === "string")
  ) {
    throw new Error(`invalid checkpoint record: ${path}`);
  }
  const files =
    checkpoint.files === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(parseObject(checkpoint.files)).map(([key, value]) => [
            key,
            requireString(
              typeof value === "string" ? value : undefined,
              `checkpoint hash ${key}`,
            ),
          ]),
        );
  return {
    schema: SCHEMA,
    session_id: session,
    work_id: readStringField(data, "work_id"),
    owner_session: readStringField(data, "owner_session"),
    lease_token_sha256: readStringField(data, "lease_token_sha256"),
    generation,
    checkpoint: {
      generation: completedGeneration,
      files,
      overview_row_sha256: parseOptionalString(checkpoint.overview_row_sha256),
    },
    targets: data.targets,
    episode:
      generation > completedGeneration
        ? readStringField(data, "episode")
        : parseOptionalString(data.episode),
    reason: parseOptionalString(data.reason),
    last_event: parseOptionalString(data.last_event),
    journal_before: parseOptionalString(data.journal_before),
  };
}

function saveRecord(writer: LeaseWriter, record: WorkRecord): void {
  const result = writer.write(
    {
      scope: "work",
      path: relative(
        writer.work,
        resolveRecordPath(writer.work, record.session_id),
      ),
    },
    `${JSON.stringify(record)}\n`,
  );
  if (result.status !== "written")
    throw new Error(`checkpoint write failed: ${JSON.stringify(result)}`);
}

function resolveJournalPath(work: string): string {
  const state = join(work, "state");
  rejectSymlinks(state);
  const segments = (existsSync(state) ? readdirSync(state) : [])
    .filter((name) => /^\d+-journal\.mdcx$/.test(name))
    .sort(
      (left, right) =>
        parseInt(left, 10) - parseInt(right, 10) || left.localeCompare(right),
    );
  return resolveWorkPath(work, `state/${segments.at(-1) ?? "journal.mdcx"}`);
}

/**
 * reads the overview's stream rows whose state link names this work's root
 * @param work absolute work directory under `<state-root>/works/`
 * @returns the owned rows; other entity types never count
 */
function readOverviewRows(work: string): readonly object[] {
  const stateRoot = dirname(dirname(work));
  const root = `works/${work.split(sep).at(-1)}/state.mdcx`;
  const source = readStateBytes(stateRoot, "overview.mdcx").toString("utf8");
  const overview = requireDecoded(
    decodeDocument(source, "overview", "overview.mdcx"),
  );
  return entitiesOf(overview, "stream-row").filter(
    (row) =>
      resolveLink("overview.mdcx", String(row.attributes.state))?.target ===
      root,
  );
}

/**
 * reads one work-relative checkpoint file, decoding it when it is a state document
 * @param work absolute work directory
 * @param target work-relative path
 * @returns the file's bytes
 */
function readCheckpointFile(work: string, target: string): Buffer {
  resolveWorkPath(work, target);
  const stateRoot = dirname(dirname(work));
  const path = relative(stateRoot, join(work, target)).split(sep).join("/");
  const bytes = readStateBytes(stateRoot, path);
  const kind = kindForPath(path);
  if (kind) requireDecoded(decodeDocument(bytes.toString("utf8"), kind, path));
  return bytes;
}

/**
 * reads a required state-root file, refusing a legacy Markdown state document
 * @param stateRoot absolute state root
 * @param path state-root-relative path
 * @returns the file's bytes
 */
function readStateBytes(stateRoot: string, path: string): Buffer {
  const absolute = requireRegularFile(join(stateRoot, path));
  const legacy = isLegacyStatePath(path)
    ? path
    : legacyPredecessor(stateRoot, path);
  if (legacy) throw new LegacyStream(legacy);
  if (!existsSync(absolute)) throw new Error(`missing checkpoint file ${path}`);
  return readFileSync(absolute);
}

/**
 * unwraps a codec verdict, refusing an invalid state document
 * @param result the codec's decode result
 * @returns the decoded document
 */
function requireDecoded<Kind extends DocumentKind>(
  result: DecodeResult<Kind>,
): DecodedDocument<Kind> {
  if (result.status === "invalid")
    throw new Error(
      `invalid state document: ${result.issues.map(describeIssue).join("; ")}`,
    );
  return result.document;
}

function resolveWorkPath(work: string, target: string): string {
  if (
    isAbsolute(target) ||
    target.split(/[\\/]/).some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("checkpoint target must be a work-relative file");
  }
  return requireRegularFile(join(work, target));
}
function resolveRecordPath(work: string, session: string): string {
  return join(work, "state", "checkpoints", `${hashBytes(session)}.json`);
}
function resolveMarkerPath(session: string, suffix: string): string {
  return join(
    realpathSync(tmpdir()),
    `essential-state-stop-${hashBytes(session)}${suffix}`,
  );
}
function hashBytes(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
function readFileHash(path: string): string | undefined {
  return existsSync(requireRegularFile(path))
    ? hashBytes(readFileSync(path))
    : undefined;
}
// ~/.agents and home may be symlinked (dotfile setups), as the resolver allows,
// so the walk stops at the states folder
function rejectSymlinks(path: string): void {
  const states = join(process.env.HOME || homedir(), ".agents", "states");
  let current = resolve(path);
  while (current !== states) {
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error(`symlink in checkpoint path: ${current}`);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}
function requireRegularFile(path: string): string {
  rejectSymlinks(path);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error(`not a regular file: ${path}`);
  return path;
}
function readObject(path: string): Record<string, unknown> {
  return parseObject(
    JSON.parse(readFileSync(requireRegularFile(path), "utf8")),
  );
}
function parseObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected a checkpoint object");
  return value as Record<string, unknown>;
}
function parseGeneration(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("invalid checkpoint generation");
  return value;
}
function parseOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}
function readStringField(value: Record<string, unknown>, key: string): string {
  return requireString(parseOptionalString(value[key]), key);
}
function requireString(value: string | undefined, label: string): string {
  if (!value) throw new Error(`missing ${label}`);
  return value;
}
function isAction(value: string | undefined): value is Action {
  return (
    value === "track" ||
    value === "dirty" ||
    value === "complete" ||
    value === "turn" ||
    value === "stop"
  );
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    if (error instanceof LegacyStream) {
      // a legacy stream is handled by hand, so no checkpoint is recorded for it
      console.log(JSON.stringify({ status: "legacy_stream", issues: [error.issue] }));
      process.exitCode = 6;
    } else {
      // invalid evidence is diagnostic, never an invented owned obligation.
      console.error(`state-checkpoint: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  }
}
