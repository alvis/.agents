#!/usr/bin/env -S bun --install=force
/**
 * commits a staged set of typed state documents for one work stream: every
 * document is decoded and the whole stream, overlaid with the staged set, is
 * checked before any write, then each file goes through one lease-verified
 * writer in this process with the work root last
 * @module
 */

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import { parseArgs } from "node:util";

import { recordWrites } from "./state-checkpoint.ts";
import {
  checkInvariants,
  isFilesystemMetadata,
  isLegacyStatePath,
  legacyPredecessor,
  loadStateGraph,
  scopeFiles,
  streamOf,
} from "./state-codec.ts";
import { LeaseWriter } from "./state-tools/lease-write.ts";

import type { WrittenTarget } from "./state-checkpoint.ts";
import type { StateIssue } from "./state-codec.ts";
import type { LeaseTarget } from "./state-tools/lease-write.ts";

/** the state root's actors, which every stream's approvals link */
export const ACTORS = "actors.mdcx";

/** one staged write of a state-root-relative document */
export interface StagedWrite {
  /** state-root-relative path */
  readonly path: string;
  /** full document source */
  readonly content: string;
  /**
   * a rollback putting back prior bytes, which were valid against the work root
   * still on disk, so they are never checked against the staged root
   */
  readonly restore?: true;
  /**
   * SHA-256 hex of the bytes the caller read from the target, or `none` when it
   * read no file; the writer refuses a target that holds anything else
   */
  readonly expected?: string;
}

/** a rollback's removal of a document the transaction created */
export interface StagedRemoval {
  /** state-root-relative path */
  readonly path: string;
  readonly remove: true;
}

/** what one lease-verified write or removal did */
export type WriteResult =
  /** `marked` when the owning session's checkpoint is pending for it */
  | { readonly status: "written"; readonly marked?: boolean }
  /** the target no longer held the expected bytes, so nothing was written to it */
  | { readonly status: "stale"; readonly detail: string }
  | { readonly status: "lease_lost"; readonly detail: string }
  | { readonly status: "failed"; readonly detail: string };

/** applies one staged write or removal under the stream's lease */
export type StateWriter = (operation: StagedWrite | StagedRemoval) => WriteResult;

/** one transaction over a work stream's state */
export interface StateTransaction {
  /** absolute `<state-root>/works/<work-id>` directory holding the lease */
  readonly workDirectory: string;
  /** plaintext lease token */
  readonly token: string;
  /** state-root-relative path → new document source */
  readonly documents: ReadonlyMap<string, string>;
  /** applies each write; defaults to {@link stateWriter} */
  readonly writer?: StateWriter;
  /** state-root-relative path → the {@link StagedWrite.expected} digest its write verifies */
  readonly expected?: ReadonlyMap<string, string>;
  /**
   * the stream's documents as {@link scopeFiles} lists them, from a caller that already listed them and knows no other
   * session wrote since; the check lists the folders itself without it, one request per folder on a network volume
   */
  readonly listed?: readonly string[];
}

/** how a transaction ended */
export type TransactionOutcome =
  /** every staged document was written, the work root last; `marked` when any write marked the owner's checkpoint pending */
  | { readonly status: "committed"; readonly written: readonly string[]; readonly marked: boolean }
  /** a staged document or the overlaid stream was refused; nothing was written */
  | {
      /** `legacy_stream` when any issue names a legacy Markdown state document */
      readonly status: "invalid" | "legacy_stream";
      readonly issues: readonly StateIssue[];
    }
  /** the lease was lost mid-way; earlier writes stay because no write is authorized */
  | {
      readonly status: "lease_lost";
      readonly written: readonly string[];
      readonly failed: string;
      readonly detail: string;
    }
  /** a write failed; every earlier write was rolled back to its prior bytes or absence */
  | {
      readonly status: "rolled_back";
      readonly failed: string;
      /** why the write failed, then why each path it could not restore stayed as it is */
      readonly detail: string;
      /** paths whose prior bytes or absence could not be restored */
      readonly unrestored: readonly string[];
      /** the failed write was refused because another writer changed its target, whose bytes stay */
      readonly stale?: true;
    };

/** a refusal before any write: a staged document or the overlaid stream failed */
export type TransactionRefusal = Extract<
  TransactionOutcome,
  { readonly status: "invalid" | "legacy_stream" }
>;

/**
 * reports a staged path that is not normalized or lies outside the transaction's stream
 * @param path staged state-root-relative path
 * @param workId the transaction's stream identity
 * @returns the path's placement issue, or none
 */
function placementIssues(path: string, workId: string): StateIssue[] {
  const stream = `works/${workId}`;

  if (!isNormalized(path))
    return [
      {
        code: "graph_violation",
        path,
        message: "is not a normalized state-root-relative path",
      },
    ];

  return (streamOf(path) ?? stream) === stream
    ? []
    : [
        {
          code: "graph_violation",
          path,
          message: `is outside work ${workId}`,
        },
      ];
}

/**
 * validates a staged set against the whole stream it overlays, without writing anything
 * @param transaction work directory, staged documents, and the stream's listing when the caller holds one
 * @returns the refusal, or undefined when the set may be committed
 */
export function checkStateTransaction(
  transaction: Pick<StateTransaction, "workDirectory" | "documents" | "listed">,
): TransactionRefusal | undefined {
  const workDirectory = realpathSync(transaction.workDirectory);
  const stateRoot = dirname(dirname(workDirectory));
  const workId = basename(workDirectory);
  const stream = `works/${workId}`;
  const paths = [...transaction.documents.keys()];
  const misplaced = paths.flatMap((path) => placementIssues(path, workId));

  if (misplaced.length) return { status: "invalid", issues: misplaced };

  // actors.mdcx outlives every stream: bootstrap creates it, so a stream only amends one already there, and a rollback restores its bytes rather than removing it
  const actors = paths.filter(
    (path) =>
      path === ACTORS &&
      !lstatSync(join(stateRoot, path), { throwIfNoEntry: false })?.isFile(),
  );

  if (actors.length)
    return {
      status: "invalid",
      issues: actors.map((path) => ({
        code: "graph_violation" as const,
        path,
        message: "is created only by bootstrap; a stream's transaction amends an existing one",
      })),
    };

  // a legacy `.md` document beside an MDCX stream stays as written and is not part of its graph
  const legacyStream = legacyPredecessor(stateRoot, `${stream}/state.mdcx`) !== undefined;
  // the stream's unstaged documents link into the staged ones, so the check loads them all
  const entries = [
    ...new Set([
      ...(transaction.listed ?? scopeFiles(stateRoot, stream).entries).filter(
        (path) => legacyStream || !isLegacyStatePath(path),
      ),
      ...paths,
      `${stream}/state.mdcx`,
    ]),
  ];
  const graph = loadStateGraph(stateRoot, entries, {
    staged: transaction.documents,
  });
  const refused = graph.issues.length ? graph.issues : checkInvariants(graph);

  return refused.length
    ? {
        status: refused.some((issue) => issue.code === "legacy_stream")
          ? "legacy_stream"
          : "invalid",
        issues: refused,
      }
    : undefined;
}

/**
 * validates a staged set against the overlaid stream and writes it root-last
 * @param transaction work directory, lease token, staged documents, and writer
 * @returns the outcome; nothing is written unless every check passes
 */
export function commitStateTransaction(
  transaction: StateTransaction,
): TransactionOutcome {
  const refusal = checkStateTransaction(transaction);

  if (refusal) return refusal;

  const { documents, token } = transaction;
  const workDirectory = realpathSync(transaction.workDirectory);
  const workId = basename(workDirectory);
  const stateRoot = dirname(dirname(workDirectory));
  const rootPath = `works/${workId}/state.mdcx`;
  const registry = documents.get(rootPath);
  const order = writeOrder([...documents.keys()], rootPath);
  const prior = new Map(
    order.map((path) => [path, priorBytes(stateRoot, path)]),
  );

  return applyWrites(
    stateRoot,
    order,
    prior,
    documents,
    transaction.expected ?? new Map(),
    transaction.writer ??
      stateWriter(workDirectory, token, {
        // a child written before the root is checked against the staged root, not the one it replaces
        registry,
        changes: order
          .filter((path) => prior.get(path) !== documents.get(path))
          .map((path) => ({
            target: targetOf(path, workId),
            previous: prior.get(path),
          })),
      }),
  );
}

/**
 * orders a set so every linked document precedes the index linking it: deeper
 * paths first (`changes/<slug>.mdcx` before `changes.mdcx`, `journals/<domain>/…`
 * before `journals.mdcx`), code-unit order within one depth, and the work root last; the state root's actors come
 * first of all, since approval nodes at any depth link them
 * @param paths staged paths
 * @param rootPath state-root-relative work root
 * @returns the write order
 */
function writeOrder(paths: readonly string[], rootPath: string): string[] {
  const depth = (path: string): number => path.split("/").length;
  const leaves = paths
    .filter((path) => path !== rootPath && path !== ACTORS)
    .sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : a > b ? 1 : 0));

  return [...paths.filter((path) => path === ACTORS), ...leaves, ...paths.filter((path) => path === rootPath)];
}

/**
 * writes a checked set in order, rolling back on a failed write
 * @param stateRoot absolute state root
 * @param order staged paths in {@link writeOrder}
 * @param prior the bytes each target held before the set; undefined where the file did not exist
 * @param documents staged documents
 * @param expected path → digest of the bytes each target must still hold
 * @param writer lease-verified writer
 * @returns the outcome
 */
function applyWrites(
  stateRoot: string,
  order: readonly string[],
  prior: ReadonlyMap<string, string | undefined>,
  documents: ReadonlyMap<string, string>,
  expected: ReadonlyMap<string, string>,
  writer: StateWriter,
): TransactionOutcome {
  const written: string[] = [];
  let marked = false;
  // a writer can fail after replacing its target (it marks the checkpoint after
  // the replace) or midway through it (a write in place), so a changed failed
  // path counts as written
  const touched = (path: string): string[] =>
    holds(stateRoot, path, prior.get(path)) ? written : [...written, path];

  for (const path of order) {
    const digest = expected.get(path);
    const result = attempt(writer, {
      path,
      content: documents.get(path) ?? "",
      ...(digest === undefined ? {} : { expected: digest }),
    });

    if (result.status === "lease_lost")
      return {
        status: "lease_lost",
        written: touched(path),
        failed: path,
        detail: result.detail,
      };

    // a stale target holds another writer's bytes, which the rollback leaves in place
    if (result.status === "stale") {
      return {
        status: "rolled_back",
        failed: path,
        ...rollBack(stateRoot, written, prior, documents, writer, result.detail),
        stale: true,
      };
    }

    if (result.status === "failed") {
      return {
        status: "rolled_back",
        failed: path,
        ...rollBack(stateRoot, touched(path), prior, documents, writer, result.detail, path),
      };
    }

    written.push(path);
    marked ||= result.marked === true;
  }

  return { status: "committed", written, marked };
}

/**
 * restores each written path to its prior bytes, or removes it when it did not exist,
 * through the same lease-verified writer
 * @param stateRoot absolute state root
 * @param written paths written so far, in write order
 * @param prior prior bytes by path; undefined where the file did not exist
 * @param documents the bytes this transaction wrote by path
 * @param writer lease-verified writer
 * @param reason why the set is rolled back
 * @param failed the path whose write failed midway, which holds neither its prior nor its staged bytes
 * @returns the paths whose bytes on disk still differ from their prior bytes, and the reason followed by what stopped each of them, which may name where a backup is kept
 */
function rollBack(
  stateRoot: string,
  written: readonly string[],
  prior: ReadonlyMap<string, string | undefined>,
  documents: ReadonlyMap<string, string>,
  writer: StateWriter,
  reason: string,
  failed?: string,
): { readonly detail: string; readonly unrestored: readonly string[] } {
  const details = [reason];
  const unrestored = [...written].reverse().filter((path) => {
    const content = prior.get(path);

    if (holds(stateRoot, path, content)) return false;

    const written = documents.get(path);

    // another writer changed the file after this one, as a stream amending the shared actors does, so its bytes stay
    if (path !== failed && !holds(stateRoot, path, written)) return true;

    // the writer checks the bytes again itself, so a change landing after this read still keeps them;
    // the half-written failed file has no bytes to expect
    const expected =
      path === failed || written === undefined
        ? {}
        : { expected: createHash("sha256").update(written).digest("hex") };
    const operation =
      content === undefined
        ? { path, remove: true as const }
        : { path, content, restore: true as const, ...expected };

    const result = attempt(writer, operation);

    // the disk decides, not the status: a write in place can fail after the
    // prior bytes are back
    if (result.status !== "stale" && holds(stateRoot, path, content)) return false;

    if (result.status !== "written") details.push(`restoring ${path}: ${result.detail}`);

    return true;
  });

  return { detail: details.join("; "), unrestored };
}

/**
 * tells whether a file is known to hold given bytes once a write has failed; a disk that then refuses the read as well knows nothing, and its error must not replace the failure that names where the old bytes are kept
 * @param stateRoot absolute state root
 * @param path state-root-relative path
 * @param content the bytes, undefined for no file
 * @returns true when it holds them
 */
function holds(
  stateRoot: string,
  path: string,
  content: string | undefined,
): boolean {
  try {
    return priorBytes(stateRoot, path) === content;
  } catch {
    return false;
  }
}

/**
 * applies one operation, treating a thrown error as a failed write
 * @param writer lease-verified writer
 * @param operation write or removal
 * @returns the writer's result
 */
export function attempt(
  writer: StateWriter,
  operation: StagedWrite | StagedRemoval,
): WriteResult {
  try {
    return writer(operation);
  } catch (error) {
    return { status: "failed", detail: String(error) };
  }
}

/**
 * tells whether a staged key is already the normalized relative path it names
 * @param path staged key
 * @returns true when normalizing would not change it and it stays under the state root
 */
function isNormalized(path: string): boolean {
  return (
    path === posix.normalize(path) &&
    !posix.isAbsolute(path) &&
    path !== ".." &&
    !path.startsWith("../")
  );
}

/**
 * reads a regular file's current bytes
 * @param stateRoot absolute state root
 * @param path state-root-relative path
 * @returns its content, or undefined when no regular file exists there
 */
function priorBytes(stateRoot: string, path: string): string | undefined {
  const absolute = join(stateRoot, path);
  const stat = lstatSync(absolute, { throwIfNoEntry: false });

  return stat?.isFile() ? readFileSync(absolute, "utf8") : undefined;
}

/**
 * names a document as the lease writer addresses it
 * @param path state-root-relative path
 * @param workId the transaction's stream identity
 * @returns the target
 */
function targetOf(path: string, workId: string): LeaseTarget {
  const stream = `works/${workId}/`;

  return path.startsWith(stream)
    ? { scope: "work", path: path.slice(stream.length) }
    : { scope: "state", path };
}

/**
 * builds the writer that applies each operation under the stream's lease and marks the owning session's checkpoint once, at the first write that changes a file, so a set cut short still leaves its obligation
 * @param workDirectory absolute work directory holding the lease
 * @param token plaintext lease token
 * @param options what the set stages
 * @param options.registry source of the staged work root, when the set holds one
 * @param options.changes every file the set changes, which the mark names; defaults to the file that write changed
 * @returns a writer mapping a lease it cannot write under to lease loss, a target holding other bytes to stale, and any other refusal to failed
 */
export function stateWriter(
  workDirectory: string,
  token: string,
  options: {
    readonly registry?: string;
    readonly changes?: readonly WrittenTarget[];
  } = {},
): StateWriter {
  const writer = new LeaseWriter({ workDirectory, token });
  const workId = basename(writer.work);
  let marked = false;

  return (operation) => {
    const target = targetOf(operation.path, workId);
    const expected = "expected" in operation ? operation.expected : undefined;
    const result =
      "remove" in operation
        ? writer.remove(target, { expected })
        : writer.write(target, operation.content, {
            registry: operation.restore ? undefined : options.registry,
            expected,
          });

    if (result.status === "removed") return { status: "written" };

    if (result.status === "written") {
      // a rollback undoes a write whose mark stands, and one mark covers the set
      if (result.changed && !("restore" in operation) && !marked)
        marked =
          recordWrites(
            writer,
            result.lease,
            options.changes ?? [{ target, previous: result.previous }],
          ) === "pending";

      return { status: "written", marked };
    }

    const detail = JSON.stringify(result);

    if (result.status === "stale") return { status: "stale", detail };

    return "lease_path" in result
      ? { status: "lease_lost", detail }
      : { status: "failed", detail };
  };
}

/**
 * reads every regular file under a staging directory as state-root-relative documents, skipping filesystem metadata
 * @param directory staging directory mirroring the state root
 * @returns path → content, in code-unit order of the path
 */
export function readStagedDirectory(
  directory: string,
): ReadonlyMap<string, string> {
  const entries = readdirSync(directory, {
    recursive: true,
    withFileTypes: true,
  });

  return new Map(
    entries
      .filter((entry) => entry.isFile())
      .flatMap((entry) => {
        const absolute = join(entry.parentPath, entry.name);
        const path = relative(directory, absolute).split("\\").join("/");

        return isFilesystemMetadata(path)
          ? []
          : [[path, readFileSync(absolute, "utf8")] as const];
      })
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}

/** exit code of each outcome, matching state-write where they overlap */
const EXIT_CODES = {
  committed: 0,
  rolled_back: 1,
  invalid: 2,
  lease_lost: 4,
  legacy_stream: 6,
} as const satisfies Record<TransactionOutcome["status"], number>;

const USAGE =
  'usage: state-transaction.ts --work-dir <state-root>/works/<id> (--token <token> | --check) --staged <dir mirroring the state root>\n--check validates without writing and prints {"status":"valid"} on success\nexit 0 committed or valid, 1 rolled back, 2 invalid or unusable input (nothing written), 4 lease lost, 6 legacy_stream';

/**
 * runs the command line
 * @returns the exit code
 */
function main(): number {
  const { values } = parseArgs({
    options: {
      "work-dir": { type: "string" },
      token: { type: "string" },
      staged: { type: "string" },
      check: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.error(USAGE);

    return 0;
  }

  const workDirectory = values["work-dir"];
  const token = values.token ?? process.env.ESSENTIAL_LEASE_TOKEN;
  const staged = values.staged;

  if (!workDirectory || !staged || !(token || values.check)) {
    console.error(USAGE);

    return 2;
  }

  const documents = readStagedDirectory(staged);

  if (values.check) {
    const refusal = checkStateTransaction({ workDirectory, documents });

    console.log(JSON.stringify(refusal ?? { status: "valid" }, null, 2));

    return refusal ? EXIT_CODES[refusal.status] : 0;
  }

  const outcome = commitStateTransaction({
    workDirectory,
    token: token ?? "",
    documents,
  });

  console.log(JSON.stringify(outcome, null, 2));

  return EXIT_CODES[outcome.status];
}

if (import.meta.main) {
  try {
    process.exitCode = main();
  } catch (error) {
    // every throw precedes the first write, so nothing was written and 1 (rolled back) would mislead
    console.log(JSON.stringify({ status: "error", error: String(error) }));
    console.error(USAGE);
    process.exitCode = 2;
  }
}
