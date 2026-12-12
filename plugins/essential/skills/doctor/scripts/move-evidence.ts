/**
 * moves evidence nodes out of a stream's root `state.mdcx` into a child stream
 * document when the root nears its size limit, without rewriting history: one
 * `sweep` journal event records each move, and the codec resolves every older
 * link to `state.mdcx#<ref>` through that record. Every verb prints one JSON
 * object on stdout.
 *
 * usage:
 *   move-evidence plan --work-dir <dir> --to state/<name>.mdcx (--ref <ev-…>... | --settled)
 *       [--parent-task task-ABC] [--at <instant>]
 *   move-evidence apply <the plan's options> --approve <plan digest> --token <token> --backup-dir <dir>
 *       [--states-parent <dir>]
 *
 * `plan` writes nothing and prints the digest the user approves, the bytes
 * before and after, and the apply command. `apply` re-plans from the files on
 * disk, refuses any other digest, backs up every file it changes, and commits
 * the root, the child, the journal, and any other child that linked a moved
 * node in one lease-verified transaction, the root last.
 *
 * Exit codes: 0 planned, applied, or nothing to move; 1 refused (a document
 * over the size limit, an invalid overlay, or a rolled-back write); 2 invalid
 * usage or input; 3 approval mismatch; 4 owning lease lost.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { parseArgs } from "node:util";

import {
  decodeDocument,
  encodeDocument,
  entitiesOf,
  kindForPath,
} from "../../../scripts/state-codec.ts";
import { commitStateTransaction } from "../../../scripts/state-transaction.ts";
import { assertBackupLocation, BackupRefused, defaultStatesParent } from "./migration/backup.ts";
import { appendSweepEvent, sweepEvidence, sweepEvidenceRef } from "./migration/kinds/journal.ts";
import { SIZE_LIMIT } from "./state-doctor.ts";

import type {
  DecodedDocument,
  DocumentInput,
  EntityBlockInput,
  ProseBlock,
} from "../../../scripts/state-codec.ts";
import type { TransactionOutcome } from "../../../scripts/state-transaction.ts";

/** task statuses whose evidence no further transition reads, so it may leave the root */
const SETTLED = new Set(["done", "superseded", "cancelled"]);

/** child documents the state model binds to another kind or reserves */
const CHILD = /^state\/(?!journal\.mdcx$|working\.mdcx$|plan\.mdcx$|discovery\.mdcx$|revisions\.mdcx$|unresolved\.mdcx$)[a-z0-9][a-z0-9-]*\.mdcx$/;

/** the digest a plan's staged documents cite before the plan is approved: as long as a real one, so only the backup path's length differs once bound */
const PENDING_DIGEST = "0".repeat(64);

/** the sweep evidence ref a plan's staged documents carry before the digest names it, as long as the real one */
const PENDING_REF = sweepEvidenceRef(PENDING_DIGEST, "move");

/** the backup directory a plan's staged documents name before apply chooses one */
const PENDING_BACKUP = "<backup-dir>";

/** what the user asks to move */
export interface MoveRequest {
  /** absolute `<state-root>/works/<id>` directory */
  readonly workDirectory: string;
  /** stream-relative child path, `state/<name>.mdcx` */
  readonly to: string;
  /** refs to move; empty with `settled` set */
  readonly refs: readonly string[];
  /** move every evidence node only settled tasks link */
  readonly settled: boolean;
  /** parent task of a child the move creates */
  readonly parentTask?: string;
  /** instant the move is booked at, so a later apply reproduces the plan */
  readonly at: string;
}

/** the reviewable plan; its canonical JSON's sha256 is the digest the user approves */
export interface MovePlan {
  readonly schema: "essential.state-evidence-move/v1";
  readonly workId: string;
  readonly at: string;
  readonly to: string;
  readonly parentTask: string;
  readonly refs: readonly string[];
  /** sha256 of each document the move reads, so a changed stream invalidates the approval */
  readonly sources: Readonly<Record<string, string>>;
  /** byte size of each staged document before (0 when new) and after; the child's `after` counts the placeholder `<backup-dir>` where apply writes the backup path twice, so apply checks the limit again once bound */
  readonly sizes: Readonly<Record<string, { readonly before: number; readonly after: number }>>;
}

/** a computed move: its plan and the documents it stages */
export interface ComputedMove {
  readonly plan: MovePlan;
  readonly digest: string;
  /** canonical JSON of the plan, which `<backup>/plan.json` holds */
  readonly planJson: string;
  /** state-root-relative path → new source, before the sweep evidence is bound to a backup and the digest */
  readonly documents: ReadonlyMap<string, string>;
}

/** a refusal the plan reports instead of a move */
export class MoveRefused extends Error {
  constructor(
    message: string,
    readonly status: "invalid" | "too_large" | "nothing_to_move",
  ) {
    super(message);
    this.name = "MoveRefused";
  }
}

type StreamBlock = ProseBlock | EntityBlockInput<"stream">;

/**
 * computes the move from the files on disk
 * @param request what to move and where
 * @param backupDir backup directory the sweep's evidence names; the placeholder stands in until apply chooses one, and the sizes count it
 * @returns the plan, its digest, and the staged documents
 * @throws {MoveRefused} when the request names nothing movable, a parent task the root lacks, or a document that would exceed the limit
 */
export function computeMove(request: MoveRequest, backupDir = PENDING_BACKUP): ComputedMove {
  const workDirectory = realpathSync(request.workDirectory);
  const workId = basename(workDirectory);
  const stream = `works/${workId}`;
  const stateRoot = dirname(dirname(workDirectory));

  if (!CHILD.test(request.to)) throw new MoveRefused(`--to ${request.to} is not a child stream document path state/<name>.mdcx`, "invalid");

  const read = (relative: string): string | undefined => {
    const path = join(workDirectory, relative);

    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  };
  const rootSource = read("state.mdcx");
  const journalSource = read("state/journal.mdcx");

  if (rootSource === undefined || journalSource === undefined) throw new MoveRefused(`${stream} has no state.mdcx or state/journal.mdcx`, "invalid");

  const root = decoded("stream", rootSource, `${stream}/state.mdcx`);
  const journal = decoded("journal", journalSource, `${stream}/state/journal.mdcx`);

  if (root.attributes.role !== "root") throw new MoveRefused("state.mdcx is not a root stream document", "invalid");

  const childSource = read(request.to);
  const child = childSource === undefined ? undefined : decoded("stream", childSource, `${stream}/${request.to}`);

  if (child && child.attributes.role !== "child") throw new MoveRefused(`${request.to} is not a child stream document`, "invalid");

  const parentTask = child?.attributes.role === "child" ? child.attributes.parentTask : request.parentTask;

  if (!parentTask) throw new MoveRefused(`${request.to} does not exist yet; name its --parent-task`, "invalid");
  if (!child && !entitiesOf(root, "task").some((task) => task.ref === parentTask))
    throw new MoveRefused(`--parent-task ${parentTask} is not a task in state.mdcx`, "invalid");

  const refs = selectRefs(root, request);

  if (!refs.length) throw new MoveRefused("no evidence node matches the request", "nothing_to_move");

  const revision = root.attributes.stateRevision + 1;
  const moved = new Set(refs);
  const evidence = entitiesOf(root, "evidence").filter((node) => moved.has(node.ref));
  const toDir = posix.dirname(request.to);
  const linkTo = (from: string, ref: string): string => (from === request.to ? `#${ref}` : `${posix.relative(posix.dirname(from), request.to)}#${ref}`);

  const rootInput: DocumentInput<"stream"> = {
    attributes: { ...root.attributes, stateRevision: revision, updated: request.at },
    blocks: root.blocks
      .filter((block) => !("type" in block && block.type === "evidence" && moved.has(block.ref)))
      .map((block) => relink(block, "state.mdcx", moved, linkTo)) as StreamBlock[],
  };
  const movedBlocks: StreamBlock[] = evidence.map((node) => ({
    ...node,
    attributes: rebase(node.attributes, toDir),
  })) as StreamBlock[];
  const childInput: DocumentInput<"stream"> = {
    attributes: child
      ? { ...child.attributes, stateRevision: revision, updated: request.at }
      : { schema: root.attributes.schema, workId: root.attributes.workId, role: "child", parentTask, stateRevision: revision, updated: request.at },
    blocks: [
      ...((child?.blocks ?? []).map((block) => relink(block, request.to, moved, linkTo)) as StreamBlock[]),
      ...movedBlocks,
    ],
  } as DocumentInput<"stream">;
  // the event is booked at the new root revision, because a journal ref is `event-<stateRevision>-<sequence>`
  const journalInput = appendSweepEvent(
    { attributes: journal.attributes, blocks: journal.blocks } as DocumentInput<"journal">,
    {
      at: request.at,
      summary: `Moved ${refs.length} evidence node${refs.length === 1 ? "" : "s"} from state.mdcx to ${request.to} to keep the root under its size limit`,
      backupDir,
      planDigest: PENDING_DIGEST,
    },
    {
      revision,
      evidence: linkTo("state/journal.mdcx", PENDING_REF),
      moves: [{ from: "../state.mdcx", to: posix.relative("state", request.to), refs }],
    },
  );

  const documents = new Map<string, string>([
    [`${stream}/${request.to}`, encodeDocument("stream", withMoveEvidence(childInput, PENDING_REF, backupDir, PENDING_DIGEST))],
    [`${stream}/state/journal.mdcx`, encodeDocument("journal", journalInput)],
  ]);

  for (const other of siblingChildren(workDirectory, request.to)) {
    const source = read(other);

    if (source === undefined) continue;

    const document = decodeDocument(source, "stream", `${stream}/${other}`);

    if (document.status !== "decoded") continue;

    const blocks = document.document.blocks.map((block) => relink(block, other, moved, linkTo)) as StreamBlock[];
    const encoded = encodeDocument("stream", { attributes: document.document.attributes, blocks } as DocumentInput<"stream">);

    if (JSON.stringify(blocks) !== JSON.stringify(document.document.blocks)) documents.set(`${stream}/${other}`, encoded);
  }

  documents.set(`${stream}/state.mdcx`, encodeDocument("stream", rootInput));

  const sources = Object.fromEntries(
    [...documents.keys()].sort().flatMap((path) => {
      const source = readIfPresent(join(stateRoot, path));

      return source === undefined ? [] : [[path, sha256(source)]];
    }),
  );
  const sizes = Object.fromEntries(
    [...documents].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, source]) => [
      path,
      { before: Buffer.byteLength(readIfPresent(join(stateRoot, path)) ?? ""), after: Buffer.byteLength(source) },
    ]),
  );
  assertWithinLimit(documents);

  const plan: MovePlan = {
    schema: "essential.state-evidence-move/v1",
    workId,
    at: request.at,
    to: request.to,
    parentTask,
    refs,
    sources,
    sizes,
  };
  const planJson = `${JSON.stringify(plan, null, 2)}\n`;

  return { plan, digest: sha256(planJson), planJson, documents };
}

/**
 * binds the staged child's sweep evidence to the backup and the approved digest, and renames its ref after the digest
 * @param move the computed move
 * @param backupDir absolute backup directory holding `plan.json`
 * @returns the documents to commit
 */
export function bindBackup(move: ComputedMove, backupDir: string): ReadonlyMap<string, string> {
  const ref = sweepEvidenceRef(move.digest, "move");
  const stream = `works/${move.plan.workId}`;
  const documents = new Map(move.documents);
  const childPath = `${stream}/${move.plan.to}`;
  const child = decoded("stream", documents.get(childPath)!, childPath);
  const blocks = child.blocks.filter((block) => !("ref" in block && block.ref === PENDING_REF));

  documents.set(childPath, encodeDocument("stream", withMoveEvidence({ attributes: child.attributes, blocks } as DocumentInput<"stream">, ref, backupDir, move.digest)));

  const journalPath = `${stream}/state/journal.mdcx`;

  documents.set(journalPath, documents.get(journalPath)!.replaceAll(`#${PENDING_REF}`, `#${ref}`));

  return documents;
}

/**
 * refuses documents any of which is over the size limit
 * @param documents state-root-relative path → source
 * @throws {MoveRefused} naming each document over the limit and its size
 */
function assertWithinLimit(documents: ReadonlyMap<string, string>): void {
  const over = [...documents].flatMap(([path, source]) => {
    const bytes = Buffer.byteLength(source);

    return bytes > SIZE_LIMIT ? [`${path} would be ${bytes} bytes`] : [];
  });

  if (over.length)
    throw new MoveRefused(`${over.sort().join("; ")}, over the ${SIZE_LIMIT}-byte limit; move fewer nodes, into another child, or name a shorter --backup-dir`, "too_large");
}

/**
 * picks the refs to move: the named ones, or every evidence node no unsettled task, submission, or completion links
 * @param root decoded root
 * @param request selection
 * @returns refs in document order
 * @throws {MoveRefused} when a named ref is not an evidence node of the root
 */
function selectRefs(root: DecodedDocument<"stream">, request: MoveRequest): string[] {
  const evidence = entitiesOf(root, "evidence").map((node) => node.ref);

  if (!request.settled) {
    const unknown = request.refs.filter((ref) => !evidence.includes(ref));

    if (unknown.length) throw new MoveRefused(`${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not evidence in state.mdcx`, "invalid");

    return evidence.filter((ref) => request.refs.includes(ref));
  }

  const pinned = new Set(
    root.blocks.flatMap((block) => {
      if (!("type" in block) || block.type === "evidence") return [];
      if (block.type === "task" && SETTLED.has(block.attributes.status)) return [];

      return linkedRefs(block.attributes);
    }),
  );

  return evidence.filter((ref) => !pinned.has(ref) && !ref.startsWith("ev-move-") && !ref.startsWith("ev-sweep-"));
}

/**
 * collects the refs every same-document link string inside a value names
 * @param value attribute value
 * @returns refs named by `#ref` or `state.mdcx#ref` strings
 */
function linkedRefs(value: unknown): string[] {
  if (typeof value === "string") {
    const match = /^(?:state\.mdcx)?#(ev-[A-Za-z0-9_-]+)$/.exec(value);

    return match ? [match[1]!] : [];
  }

  if (Array.isArray(value)) return value.flatMap(linkedRefs);

  return value && typeof value === "object" ? Object.values(value).flatMap(linkedRefs) : [];
}

/**
 * rewrites every link string in a block that names a moved ref in the root, relative to the document holding it
 * @param block stream block
 * @param holder stream-relative path of the document holding the block
 * @param moved refs being moved
 * @param linkTo builds the new link from a holder and ref
 * @returns the block with its links rewritten
 */
function relink<Block extends object>(
  block: Block,
  holder: string,
  moved: ReadonlySet<string>,
  linkTo: (from: string, ref: string) => string,
): Block {
  if (!("attributes" in block)) return block;

  const rewrite = (value: unknown): unknown => {
    if (typeof value === "string") {
      const [file = "", ref] = value.split("#", 2);
      const target = file ? posix.normalize(posix.join(posix.dirname(holder), file)) : holder;

      return ref && moved.has(ref) && target === "state.mdcx" ? linkTo(holder, ref) : value;
    }

    if (Array.isArray(value)) return value.map(rewrite);

    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item)])) : value;
  };

  return { ...block, attributes: rewrite(block.attributes) };
}

/**
 * rebases every relative locator `uri` from the stream directory onto the child's directory
 * @param attributes evidence attributes
 * @param toDir stream-relative directory of the child
 * @returns the attributes with relative uris rebased
 */
function rebase<Value>(attributes: Value, toDir: string): Value {
  const visit = (value: unknown, key?: string): unknown => {
    if (key === "uri" && typeof value === "string" && isRelative(value)) return posix.relative(toDir, posix.normalize(value));
    if (Array.isArray(value)) return value.map((item) => visit(item));

    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, visit(item, name)])) : value;
  };

  return visit(attributes) as Value;
}

/**
 * tells whether a locator uri is a path relative to its holding document
 * @param uri locator uri
 * @returns false for a URL, an absolute path, or a home path
 */
function isRelative(uri: string): boolean {
  return !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(uri) && !uri.startsWith("/") && !uri.startsWith("~");
}

/**
 * appends the sweep evidence node naming the run's plan in the backup
 * @param input child document
 * @param ref evidence ref
 * @param backupDir backup directory
 * @param digest plan digest, the hash of `plan.json`
 * @returns the child with the node appended
 */
function withMoveEvidence(input: DocumentInput<"stream">, ref: string, backupDir: string, digest: string): DocumentInput<"stream"> {
  const node = sweepEvidence({ backupDir, planDigest: digest }, { ref, summary: "evidence move plan and backup" });

  return { attributes: input.attributes, blocks: [...input.blocks, node as EntityBlockInput<"stream">] };
}

/**
 * lists the stream's other child stream documents, which may link a moved node
 * @param workDirectory absolute stream directory
 * @param to the target child
 * @returns stream-relative paths
 */
function siblingChildren(workDirectory: string, to: string): string[] {
  const directory = join(workDirectory, "state");

  return existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => !name.startsWith("._") && CHILD.test(`state/${name}`) && `state/${name}` !== to)
        .map((name) => `state/${name}`)
        .filter((path) => kindForPath(`works/x/${path}`) === "stream")
        .sort()
    : [];
}

/**
 * decodes a document or refuses the move
 * @param kind document kind
 * @param source document source
 * @param path state-root-relative path
 * @returns the decoded document
 * @throws {MoveRefused} when it does not decode
 */
function decoded<Kind extends "stream" | "journal">(kind: Kind, source: string, path: string): DecodedDocument<Kind> {
  const result = decodeDocument(source, kind, path);

  if (result.status !== "decoded") throw new MoveRefused(`${path} does not decode; repair it first`, "invalid");

  return result.document;
}

/**
 * reads a file when it exists
 * @param path absolute path
 * @returns its text, or undefined
 */
function readIfPresent(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/**
 * hashes text as UTF-8
 * @param text content
 * @returns lowercase sha256 hex
 */
function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * copies each staged path's prior bytes and the plan into the backup, verifying every copy
 * @param stateRoot absolute state root
 * @param backupDir absolute backup directory
 * @param move the computed move
 */
function backUp(stateRoot: string, backupDir: string, move: ComputedMove): void {
  mkdirSync(backupDir, { recursive: true });
  writeFileSync(join(backupDir, "plan.json"), move.planJson);

  for (const path of move.documents.keys()) {
    const source = readIfPresent(join(stateRoot, path));

    if (source === undefined) continue;

    const copy = join(backupDir, "files", path);

    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, source);

    if (sha256(readFileSync(copy, "utf8")) !== sha256(source)) throw new BackupRefused(`backup copy of ${path} does not match`);
  }

  if (sha256(readFileSync(join(backupDir, "plan.json"), "utf8")) !== move.digest) throw new BackupRefused("backup plan.json does not match the digest");
}

/** the exit code of each outcome status */
const EXIT: Readonly<Record<string, number>> = {
  planned: 0,
  applied: 0,
  nothing_to_move: 0,
  too_large: 1,
  invalid: 1,
  migration_required: 1,
  rolled_back: 1,
  usage: 2,
  approval_mismatch: 3,
  lease_lost: 4,
};

const USAGE = `usage:
  move-evidence plan --work-dir <dir> --to state/<name>.mdcx (--ref <ev-…>... | --settled) [--parent-task task-ABC] [--at <instant>]
  move-evidence apply <the plan's options> --approve <plan digest> --token <token> --backup-dir <dir> [--states-parent <dir>]
`;

/**
 * runs one verb and prints its JSON outcome
 * @param argv arguments after the script
 * @param print stdout sink
 * @returns the exit code
 */
export function main(argv: readonly string[], print: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): number {
  const emit = (outcome: Record<string, unknown> & { readonly status: string }): number => {
    print(JSON.stringify(outcome));

    return EXIT[outcome.status] ?? 1;
  };
  let parsed;

  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        "work-dir": { type: "string" },
        to: { type: "string" },
        ref: { type: "string", multiple: true },
        settled: { type: "boolean" },
        "parent-task": { type: "string" },
        at: { type: "string" },
        approve: { type: "string" },
        token: { type: "string" },
        "backup-dir": { type: "string" },
        "states-parent": { type: "string" },
      },
    });
  } catch (error) {
    return emit({ status: "usage", message: `${(error as Error).message}\n${USAGE}` });
  }

  const { positionals, values } = parsed;
  const verb = positionals[0];
  const refs = values.ref ?? [];

  if ((verb !== "plan" && verb !== "apply") || positionals.length !== 1 || !values["work-dir"] || !values.to || refs.length > 0 === Boolean(values.settled))
    return emit({ status: "usage", message: USAGE });

  if (verb === "apply" && (!values.approve || !values.token || !values["backup-dir"] || !values.at))
    return emit({ status: "usage", message: `apply needs --approve, --token, --backup-dir, and the plan's --at\n${USAGE}` });

  const request: MoveRequest = {
    workDirectory: values["work-dir"],
    to: values.to,
    refs,
    settled: Boolean(values.settled),
    ...(values["parent-task"] && { parentTask: values["parent-task"] }),
    at: values.at ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  let move: ComputedMove;

  try {
    move = computeMove(request);
  } catch (error) {
    if (error instanceof MoveRefused) return emit({ status: error.status, message: error.message });

    return emit({ status: "invalid", message: (error as Error).message });
  }

  if (verb === "plan")
    return emit({
      status: "planned",
      digest: move.digest,
      plan: move.plan,
      apply: [
        "move-evidence apply",
        `--work-dir ${values["work-dir"]}`,
        `--to ${request.to}`,
        ...(request.settled ? ["--settled"] : refs.map((ref) => `--ref ${ref}`)),
        ...(request.parentTask ? [`--parent-task ${request.parentTask}`] : []),
        `--at ${request.at}`,
        `--approve ${move.digest}`,
        "--token <token> --backup-dir <dir>",
      ].join(" "),
    });

  if (values.approve !== move.digest)
    return emit({ status: "approval_mismatch", message: "the stream or the request changed since the plan; plan again and re-approve", digest: move.digest });

  const workDirectory = realpathSync(values["work-dir"]);
  const stateRoot = dirname(dirname(workDirectory));
  const backupDir = values["backup-dir"];
  let documents: ReadonlyMap<string, string>;

  // the plan sized the placeholder backup path; the bound documents carry the real one, so the limit is checked again before any write
  try {
    documents = bindBackup(move, backupDir);
    assertWithinLimit(documents);
  } catch (error) {
    return emit({ status: error instanceof MoveRefused ? error.status : "invalid", message: (error as Error).message, digest: move.digest });
  }

  try {
    assertBackupLocation(backupDir, stateRoot, values["states-parent"] ?? defaultStatesParent());
    backUp(stateRoot, backupDir, move);
  } catch (error) {
    return emit({ status: "invalid", message: (error as Error).message });
  }

  const outcome: TransactionOutcome = commitStateTransaction({ workDirectory, token: values.token, documents });

  if (outcome.status === "committed") return emit({ status: "applied", digest: move.digest, written: outcome.written, backupDir });

  return emit({ ...outcome, digest: move.digest, backupDir });
}
