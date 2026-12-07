import { lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";

import {
  checkInvariants,
  describeIssue,
  legacyStatePaths,
  loadStateGraph,
  scopeFiles,
} from "../../../../../scripts/state-codec.ts";
import { streamFrom } from "./model.ts";

import type { StateIssue } from "../../../../../scripts/state-codec.ts";
import type { Stream } from "./model.ts";

/** how long after finishing a stream stays on the board, in days. */
export const GRACE_DAYS = 3;

/** one stream the board remarks on, and what it says. */
export interface Remark {
  /** the directory it was found in */
  id: string;
  /** the sentence the board prints for it */
  reason: string;
}

/** one stream the board deliberately does not show, why, and the codec issues behind it. */
export interface Excluded extends Remark {
  /** the issues the codec refused its graph with, empty where it decoded but is set aside */
  issues: readonly StateIssue[];
}

/** who holds one live stream's main-agent lease, and until when. */
export interface Lease {
  /** the stream the lease is on */
  stream: string;
  /** the session that holds it */
  session: string;
  /** when it lapses, in seconds since the epoch */
  expiresAtSeconds: number;
}

/** everything one state root had to say. */
export interface Tree {
  /** the project the tree was read from, named after its directory */
  project: string;
  /** the streams the board draws */
  streams: Stream[];
  /** the ones it read and set aside, each with its reason */
  excluded: Excluded[];
  /** the drawn streams whose record still carries codec issues, each with them */
  flagged: Excluded[];
  /** legacy Markdown state at the state root, outside every stream */
  legacy: StateIssue[];
  /** the leases held on the streams it draws */
  leases: Lease[];
  /** the lease files it found and could not read, each with its reason */
  leaseProblems: Remark[];
}

/**
 * reads every live workstream out of a state root.
 *
 * only `works/` is ever enumerated. Archived streams are excluded by their
 * location and nothing else — there is no name to match, no flag to read and
 * no rule that could be written wrongly, because the code never looks in the
 * directory they are in. Each stream is read through the state codec as a
 * whole — every state document in its directory, linked or not — and its
 * cross-document invariants are checked. A stream whose root `state.mdcx`
 * decodes is drawn, with every remaining issue of its record flagged beside
 * it; one whose root does not decode — a legacy `state.md` that needs
 * migration, a symbolic link, a schema violation — is set aside with every
 * issue the codec gave, so one broken stream never hides the others. A stream
 * is dropped for one other reason: it says it is `completed` and has not been
 * touched for three days. Legacy Markdown state at the state root is reported
 * too, though the board draws none of it.
 * @param stateDir the state root, which holds `works/` directly
 * @param now when the board is being built, which the grace window is measured
 *   against
 * @returns the streams to draw and the ones set aside
 */
export async function readTree(stateDir: string, now: Date): Promise<Tree> {
  const stateRoot = resolve(stateDir);
  const works = join(stateRoot, "works");
  const entries = await readdir(works, { withFileTypes: true }).catch(() => {
    throw new Error(
      `no workstreams to read: ${works} is not a directory, so this is not a state tree`,
    );
  });

  const streams: Stream[] = [];
  const excluded: Excluded[] = [];
  const flagged: Excluded[] = [];
  const leases: Lease[] = [];
  const leaseProblems: Remark[] = [];
  // sorted, because a board built twice from one tree must be the same board,
  // and readdir order is the filesystem's business rather than a promise
  const found = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const entry of found) {
    const read = readStream(stateRoot, entry);
    if (!("stream" in read)) {
      excluded.push(read);
      continue;
    }
    if (read.stream.phase === "completed" && !withinGrace(read.stream, now)) {
      excluded.push({
        id: entry,
        reason: `completed and last updated ${read.stream.updated}, past the ${GRACE_DAYS}-day window`,
        // set aside for its age, not its record; legacy state still has to reach the exit code
        issues: read.issues.filter(({ code }) => code === "migration_required"),
      });
      continue;
    }
    streams.push(read.stream);
    if (read.issues.length)
      flagged.push({ id: entry, reason: describe(read.issues), issues: read.issues });
    const lease = await readLease(join(works, entry, "lease.json"), entry);
    if (typeof lease === "string") leaseProblems.push({ id: entry, reason: lease });
    else if (lease) leases.push(lease);
  }

  return {
    project: projectOf(stateDir),
    streams,
    excluded,
    flagged,
    legacy: legacyStatePaths(stateRoot, "").map((path) => ({
      code: "migration_required",
      path,
      message: `${path} is a legacy Markdown state document; migrate it to ${path}cx`,
    })),
    leases,
    leaseProblems,
  };
}

/**
 * reads one whole stream through the state codec: every state document in its
 * directory, whatever links to it, and the invariants across them
 * @param stateRoot the absolute state root
 * @param id the stream's directory under `works/`
 * @returns the stream with its record's remaining issues, or the exclusion saying why its root did not decode
 */
function readStream(
  stateRoot: string,
  id: string,
): { stream: Stream; issues: StateIssue[] } | Excluded {
  const directory = `works/${id}`;
  const path = `${directory}/state.mdcx`;
  const { entries } = scopeFiles(stateRoot, directory);
  // the root is always an entry, so a directory without one says so
  const rooted = entries.includes(path) || entries.includes(`${directory}/state.md`);
  const graph = loadStateGraph(stateRoot, rooted ? entries : [...entries, path]);
  const issues = [...graph.issues, ...checkInvariants(graph)];
  const document = graph.documents.get(path);
  const stream = document?.kind === "stream" ? streamFrom(id, document) : undefined;
  if (stream) return { stream, issues };
  if (document)
    return { id, reason: `${path} is a child mirror rather than a root registry`, issues };

  return { id, reason: describe(issues), issues };
}

/**
 * says what is wrong with a stream's record in one sentence
 * @param issues the codec's issues
 * @returns the issues, led by the need to migrate where legacy state remains
 */
function describe(issues: readonly StateIssue[]): string {
  const described = issues.map(describeIssue).join("; ");

  return issues.some(({ code }) => code === "migration_required")
    ? `needs migration to MDCX before it can be read: ${described}`
    : described;
}

/**
 * names the project a tree was read from.
 *
 * a state root sits at `~/.agents/states/<host>/<path>`, so its path below
 * that folder is the repository's key and names the project: `github.com/a/b`
 * and `gitlab.com/a/b` stay apart. A tree outside that layout is named by its
 * own folder. The name is folded to a slug because it becomes both a board id
 * and the storage key beneath it, and a key is not the place for a space or a
 * leading dot.
 * @param stateDir the state root the tree was read from
 * @returns the project's name as a slug, empty where it has no directory
 */
function projectOf(stateDir: string): string {
  const dir = resolve(stateDir);
  const key = relative(join(process.env.HOME || homedir(), ".agents", "states"), dir);
  const named =
    key !== "" && !key.startsWith("..") ? key : (dir.split("/").at(-1) ?? "");

  return named
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

/**
 * whether a finished stream is recent enough to still be worth drawing
 * @param stream the stream
 * @param now when the board is being built
 * @returns true where it should stay on the board
 */
function withinGrace(stream: Stream, now: Date): boolean {
  // the codec admits only a UTC ISO-8601 instant, so this parse is never host-local
  return now.getTime() - Date.parse(stream.updated) <= GRACE_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * reads who holds one stream's lease.
 *
 * a lease is JSON written by the lease script rather than a state document, so
 * it is read here rather than through the codec. Only the holder and the
 * expiry are taken; the token digest beside them is never read, because
 * nothing here has any use for it. A link is refused for the same reason the
 * codec refuses a linked `state.mdcx`: it can point anywhere, and a lease
 * borrowed from another stream would put this session inside the wrong one.
 * @param file the lease file
 * @param stream the stream it sits in
 * @returns the lease; a sentence saying why it could not be read; or nothing
 *   where the stream holds no lease
 */
async function readLease(
  file: string,
  stream: string,
): Promise<Lease | string | undefined> {
  const stats = await lstat(file).catch(() => undefined);
  if (!stats) return undefined;
  if (!stats.isFile())
    return "holds a lease.json that is a link rather than a file, so whoever it names is not taken to hold this stream";
  const recorded = await readFile(file, "utf8")
    .then((text): unknown => JSON.parse(text))
    .catch(() => undefined);
  const session = field(recorded, "owner_session");
  const expires = field(recorded, "expires_at_epoch");
  if (typeof session !== "string" || !session || typeof expires !== "number" || !Number.isFinite(expires))
    return "holds a lease.json that does not record a holder and an expiry, so nobody is taken to hold this stream";

  return { stream, session, expiresAtSeconds: expires };
}

/**
 * reads one field of a parsed JSON value without trusting its shape
 * @param value whatever the file parsed to
 * @param key the field wanted
 * @returns the field's value, or undefined where the value is not an object
 */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}
