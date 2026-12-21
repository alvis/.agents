/**
 * publishes a completed stream's retrospective and refreshes its derived history
 * views — the `journals.mdcx` index and the overview's recently-landed entries —
 * all read and written through the state codec, as one state transaction that
 * the caller's lease authorizes
 * @module
 */

import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import {
  decodeDocument,
  describeIssue,
  encodeDocument,
  entitiesOf,
  isFilesystemMetadata,
  isLegacyStatePath,
  legacyPredecessor,
  legacyStreamIssue,
} from "./state-codec.ts";
import { commitStateTransaction } from "./state-transaction.ts";

import type { DecodedDocument, StateIssue } from "./state-codec.ts";
import type { DocumentKind } from "./state-model.ts";
import type { StateTransaction, StateWriter } from "./state-transaction.ts";

/** why a publication stopped; each code is stable for a caller to map */
export type PublicationRefusalCode =
  | "unsafe_path"
  | "missing_path"
  | "invalid_work_id"
  | "invalid_summary"
  | "invalid_state"
  | "incomplete_work"
  | "invalid_overview"
  | "invalid_history"
  | "identity_conflict"
  | "invalid_lease"
  | "write_failed";

/** what a publication takes: the stream, its retrospective, and the lease it writes under */
export interface PublishRetrospectiveParams {
  /** normalized absolute state root */
  readonly stateRoot: string;
  /** identity of the completed stream, whose directory sits at `works/<workId>` */
  readonly workId: string;
  /** the retrospective, filed verbatim; it must be well-formed UTF-8 */
  readonly retrospective: string | Uint8Array;
  /** plaintext token of the lease the caller holds on the stream, which the writer verifies on every write */
  readonly token: string;
  /** applies each write; defaults to the lease-verified `state-write` that every state write uses */
  readonly writer?: StateWriter;
}

/** a retrospective filed, with the index and the overview refreshed */
export interface PublishedRetrospective {
  readonly status: "published";
  readonly workId: string;
  /** state-root-relative path of the filed retrospective */
  readonly target: string;
  /** retrospectives the refreshed index holds */
  readonly entries: number;
  /** state-root-relative paths written, in write order, of the retrospective, `journals.mdcx`, and `overview.mdcx`; one already holding its publication is left out, so a resend lists none */
  readonly generatedFiles: readonly string[];
}

/** a publication that stopped before writing anything */
export interface PublicationRefusal {
  readonly status: "refused";
  readonly code: Exclude<PublicationRefusalCode, "invalid_lease" | "write_failed">;
  readonly message: string;
}

/** a publication that lost its lease, which leaves earlier writes in place because no write is authorized */
export interface LeaseLostRefusal {
  readonly status: "refused";
  readonly code: "invalid_lease";
  readonly message: string;
  /** state-root-relative paths written before the lease was lost, none when it was already gone */
  readonly written: readonly string[];
}

/** a publication whose write failed, which rolled earlier writes back where it could */
export interface WriteFailedRefusal {
  readonly status: "refused";
  readonly code: "write_failed";
  readonly message: string;
  /** state-root-relative paths whose prior bytes or absence could not be restored */
  readonly unrestored: readonly string[];
}

/** a publication that met a legacy Markdown state document, which the tools leave to hand editing */
export interface LegacyStreamRefusal {
  readonly status: "legacy_stream";
  /** the `legacy_stream` issues, as every MDCX-only command reports them */
  readonly issues: readonly StateIssue[];
}

/** how a publication ended */
export type PublicationOutcome =
  | PublishedRetrospective
  | PublicationRefusal
  | LeaseLostRefusal
  | WriteFailedRefusal
  | LegacyStreamRefusal;

/** one retrospective and where it is filed */
interface Summary {
  readonly workId: string;
  readonly domain: string;
  readonly started: string;
  readonly completed: string;
  /** how the stream left live work; a retrospective that names none landed */
  readonly outcome: "completed" | "parked";
  readonly summary: string;
  /** the retrospective's bytes, published verbatim */
  readonly file: Buffer;
  /** state-root-relative path */
  readonly target: string;
}

const HEADER = { schema: "essential.state/v1" } as const;
// the overview shows only the most recent landings; journals.mdcx keeps all
const RECENT_LIMIT = 5;
/** a work ID or journal domain */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** what a {@link PublicationError} carries beyond its message */
interface PublicationEvidence {
  /** the codec issues behind a `legacy_stream` refusal */
  readonly issues?: readonly StateIssue[];
  /** state-root-relative paths a lease loss left written or a failed write left unrestored */
  readonly paths?: readonly string[];
}

/** the refusal that unwinds a publication to {@link publishRetrospective} */
class PublicationError extends Error {
  readonly issues: readonly StateIssue[];
  readonly paths: readonly string[];

  constructor(
    readonly code: PublicationRefusalCode | "legacy_stream",
    message: string,
    { issues = [], paths = [] }: PublicationEvidence = {},
  ) {
    super(message);
    this.issues = issues;
    this.paths = paths;
  }
}

/**
 * publishes a completed stream's retrospective, rebuilds the journals index, and
 * refreshes the overview's landed entries as one state transaction; the lease is
 * verified by the writer on every write, as for every other state write
 * @param params the stream, its retrospective, and the held lease token
 * @returns the files written, or why nothing was published; a file system failure outside those refusals throws
 */
export function publishRetrospective(
  params: PublishRetrospectiveParams,
): PublicationOutcome {
  try {
    return publish(params);
  } catch (error) {
    if (!(error instanceof PublicationError)) throw error;
    const { code, message, issues, paths } = error;
    switch (code) {
      case "legacy_stream":
        return { status: "legacy_stream", issues };
      case "invalid_lease":
        return { status: "refused", code, message, written: paths };
      case "write_failed":
        return { status: "refused", code, message, unrestored: paths };
      default:
        return { status: "refused", code, message };
    }
  }
}

/**
 * runs one publication, unwinding with a {@link PublicationError} on a refusal
 * @param params the stream, its retrospective, and the held lease token
 * @returns the files written
 */
function publish({
  stateRoot,
  workId,
  retrospective,
  token,
  writer,
}: PublishRetrospectiveParams): PublishedRetrospective {
  if (!isAbsolute(stateRoot) || stateRoot !== resolve(stateRoot))
    fail("unsafe_path", "state root must be a normalized absolute path");
  if (!SLUG.test(workId)) fail("invalid_work_id", "work ID must be a safe slug");
  const workDirectory = join(stateRoot, "works", workId);
  inspectPath(workDirectory, "directory", true);
  const summary = parseSummary(bytesOf(retrospective));
  if (summary.workId !== workId)
    fail("invalid_summary", "summary work-id differs from selected workstream");
  readCompletion(stateRoot, workId);
  const publication = preparePublication(stateRoot, workId, summary);
  // a resend of what is already in place writes nothing, and a partial earlier publication writes only what it left out
  const staged: ReadonlyMap<string, string> = new Map([
    [summary.target, summary.file.toString("utf8")],
    ["journals.mdcx", publication.index],
    ["overview.mdcx", publication.overview],
  ]);
  const documents = new Map(
    [...staged].filter(([path, content]) => currentContent(stateRoot, path) !== content),
  );
  if (documents.size > 0)
    commitPublication({
      workDirectory,
      token,
      documents,
      // exactOptionalPropertyTypes rejects `writer: undefined`
      ...(writer === undefined ? {} : { writer }),
    });
  return {
    status: "published",
    workId,
    target: summary.target,
    entries: publication.entries,
    generatedFiles: [...documents.keys()],
  };
}

/**
 * reads the document a publication would replace
 * @param stateRoot absolute state root
 * @param path state-root-relative path
 * @returns its text, or undefined when none exists
 */
function currentContent(stateRoot: string, path: string): string | undefined {
  const absolute = join(stateRoot, path);

  return existsSync(absolute) ? readFileSync(absolute, "utf8") : undefined;
}

function fail(
  code: PublicationRefusalCode,
  message: string,
  evidence?: PublicationEvidence,
): never {
  throw new PublicationError(code, message, evidence);
}

/**
 * refuses the operation because it meets a legacy stream
 * @param issues the `legacy_stream` issues, as every MDCX-only command reports them
 */
function refuseLegacyStream(issues: readonly StateIssue[]): never {
  throw new PublicationError(
    "legacy_stream",
    issues.map(describeIssue).join("; "),
    { issues },
  );
}

/**
 * takes a retrospective's bytes, refusing text that UTF-8 cannot carry unchanged
 * @param retrospective retrospective as text or bytes
 * @returns the bytes to publish verbatim
 */
function bytesOf(retrospective: string | Uint8Array): Buffer {
  if (typeof retrospective !== "string") return Buffer.from(retrospective);
  const bytes = Buffer.from(retrospective, "utf8");
  // a lone surrogate encodes as U+FFFD, which would publish other text than was given
  if (bytes.toString("utf8") !== retrospective)
    fail("invalid_summary", "retrospective must be well-formed UTF-8");
  return bytes;
}

/**
 * decodes one document or fails with the given code
 * @param source document bytes
 * @param kind kind its location binds
 * @param path state-root-relative path, for messages
 * @param code failure code on refusal
 * @returns the decoded document
 */
function decode<Kind extends DocumentKind>(
  source: Buffer | string,
  kind: Kind,
  path: string,
  code: PublicationRefusalCode,
): DecodedDocument<Kind> {
  const text = source.toString();
  if (typeof source !== "string" && !Buffer.from(text, "utf8").equals(source))
    fail(code, `${path} must be UTF-8`);
  const result = decodeDocument(text, kind, path);
  if (result.status === "invalid")
    fail(code, result.issues.map(describeIssue).join("; "));
  return result.document;
}

/**
 * reads a retrospective and checks its own consistency
 * @param file retrospective bytes
 * @param target where it is or will be filed, when known
 * @returns the summary
 */
function parseSummary(file: Buffer, target = ""): Summary {
  const { attributes } = decode(file, "retrospective", target, "invalid_summary");
  const completed = String(attributes.completed);
  const summary = {
    workId: String(attributes.workId),
    domain: String(attributes.domain),
    started: String(attributes.started),
    completed,
    outcome: attributes.outcome === "parked" ? ("parked" as const) : ("completed" as const),
    summary: String(attributes.summary),
    file,
    target: `journals/${attributes.domain}/${completed.slice(0, 10)}-${attributes.workId}.mdcx`,
  };
  if (summary.started > completed.slice(0, 10))
    fail("invalid_summary", "started must not follow completed");
  return summary;
}

function inspectPath(
  path: string,
  kind: "file" | "directory",
  required: boolean,
): boolean {
  if (path !== resolve(path)) fail("unsafe_path", "path must be normalized");
  let current = resolve(path);
  while (true) {
    const metadata = lstatSync(current, { throwIfNoEntry: false });
    if (metadata?.isSymbolicLink())
      fail("unsafe_path", `symlink path: ${current}`);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (!metadata) {
    if (required) fail("missing_path", `missing ${kind}: ${path}`);
    return false;
  }
  if (kind === "file" ? !metadata.isFile() : !metadata.isDirectory())
    fail("unsafe_path", `expected ${kind}: ${path}`);
  return true;
}

/**
 * fails when a legacy Markdown sibling stands where a state document belongs
 * @param stateRoot absolute state root
 * @param path state-root-relative `.mdcx` path
 */
function refuseLegacy(stateRoot: string, path: string): void {
  const legacy = legacyPredecessor(stateRoot, path);
  if (legacy)
    refuseLegacyStream([legacyStreamIssue(legacy)]);
}

/**
 * requires a completed stream root that records its completion
 * @param stateRoot absolute state root
 * @param workId stream identity
 */
function readCompletion(stateRoot: string, workId: string): void {
  const path = `works/${workId}/state.mdcx`;
  refuseLegacy(stateRoot, path);
  inspectPath(join(stateRoot, path), "file", true);
  const root = decode(
    readFileSync(join(stateRoot, path)),
    "stream",
    path,
    "invalid_state",
  );
  if (root.attributes.role !== "root" || root.attributes.phase !== "completed")
    fail("incomplete_work", "workstream phase must be completed");
  if (!entitiesOf(root, "completion").length)
    fail("incomplete_work", "workstream needs a completion entity");
}

function readExistingSummaries(stateRoot: string): Summary[] {
  const journalRoot = join(stateRoot, "journals");
  if (!inspectPath(journalRoot, "directory", false)) return [];
  const summaries: Summary[] = [];
  const ids = new Set<string>();
  const listing = (folder: string): string[] =>
    readdirSync(folder)
      .filter((name) => !isFilesystemMetadata(name))
      .sort();
  for (const domain of listing(journalRoot)) {
    if (!SLUG.test(domain))
      fail("invalid_history", `unexpected journal domain: ${domain}`);
    const folder = join(journalRoot, domain);
    inspectPath(folder, "directory", true);
    for (const name of listing(folder)) {
      const target = `journals/${domain}/${name}`;
      // a legacy retrospective stays as written and is never a publication target
      if (isLegacyStatePath(target)) continue;
      if (!name.endsWith(".mdcx"))
        fail("invalid_history", `unexpected journal entry: ${name}`);
      const path = join(stateRoot, target);
      inspectPath(path, "file", true);
      let summary: Summary;
      try {
        summary = parseSummary(readFileSync(path), target);
      } catch (error) {
        if (error instanceof PublicationError)
          fail("invalid_history", error.message);
        throw error;
      }
      if (summary.target !== target)
        fail(
          "invalid_history",
          `summary path differs from its attributes: ${target}`,
        );
      if (ids.has(summary.workId))
        fail("invalid_history", `duplicate work-id: ${summary.workId}`);
      ids.add(summary.workId);
      summaries.push(summary);
    }
  }
  return summaries;
}

function compareRecent(left: Summary, right: Summary): number {
  return (
    Date.parse(right.completed) - Date.parse(left.completed) ||
    left.workId.localeCompare(right.workId, "en")
  );
}

/**
 * the stable ref of a retrospective's index entry
 * @param summary retrospective
 * @returns `journal-<date>-<work-id>`
 */
function entryRef(summary: Summary): string {
  return `journal-${summary.completed.slice(0, 10)}-${summary.workId}`;
}

/**
 * encodes the complete domain-grouped index
 * @param summaries every retrospective
 * @returns journals.mdcx source
 */
function renderIndex(summaries: readonly Summary[]): string {
  const domains = [...new Set(summaries.map(({ domain }) => domain))].sort();
  return encodeDocument("journals", {
    attributes: HEADER,
    blocks: [
      { prose: "# Journals" },
      ...domains.flatMap((domain) => [
        { prose: `## ${domain}` },
        ...summaries
          .filter((summary) => summary.domain === domain)
          .sort(compareRecent)
          .map((summary) => ({
            type: "journal-entry" as const,
            ref: entryRef(summary),
            attributes: {
              domain,
              completed: summary.completed,
              ...(summary.outcome === "parked" ? { outcome: "parked" as const } : {}),
              path: summary.target,
              summary: summary.summary,
            },
          })),
      ]),
    ],
  });
}

/**
 * replaces the overview's landed entries with the most recent retrospectives,
 * keeping every other block, and the landed section's position, as decoded
 * @param overview decoded overview
 * @param recent most recent retrospectives, newest first
 * @returns overview.mdcx source
 */
function updateOverview(
  overview: DecodedDocument<"overview">,
  recent: readonly Summary[],
): string {
  const landed = recent.map((summary) => ({
    type: "landed" as const,
    ref: `landed-${summary.workId}`,
    attributes: { entry: `journals.mdcx#${entryRef(summary)}` },
    body: summary.summary,
  }));
  const blocks = overview.blocks;
  const first = blocks.findIndex(
    (block) => "type" in block && block.type === "landed",
  );
  const kept = blocks.filter(
    (block) => !("type" in block && block.type === "landed"),
  );
  const position =
    first < 0
      ? kept.length
      : blocks.slice(0, first).filter(
          (block) => !("type" in block && block.type === "landed"),
        ).length;
  const section = first < 0 ? [{ prose: "## Recently landed" }] : [];

  return encodeDocument("overview", {
    attributes: overview.attributes,
    blocks: [
      ...kept.slice(0, position),
      ...section,
      ...landed,
      ...kept.slice(position),
    ],
  });
}

/**
 * publishes the retrospective and both indexes as one state transaction, so a
 * failed write rolls the others back and the stream's graph is checked first;
 * the transaction's writer verifies the lease
 * @param transaction work directory, lease token, staged documents, and optional writer
 */
function commitPublication(transaction: StateTransaction): void {
  const outcome = commitStateTransaction(transaction);
  switch (outcome.status) {
    case "committed":
      return;
    case "legacy_stream":
      refuseLegacyStream(outcome.issues);
    case "invalid":
      fail("invalid_state", outcome.issues.map(describeIssue).join("; "));
    case "lease_lost":
      fail(
        "invalid_lease",
        `lease lost writing ${outcome.failed}${
          outcome.written.length ? `; written: ${outcome.written.join(", ")}` : ""
        }`,
        { paths: outcome.written },
      );
    case "rolled_back":
      fail(
        "write_failed",
        `state-write failed for ${outcome.failed}; ${
          outcome.unrestored.length
            ? `unrestored: ${outcome.unrestored.join(", ")}`
            : "earlier writes were rolled back"
        }`,
        { paths: outcome.unrestored },
      );
  }
}

function preparePublication(
  stateRoot: string,
  workId: string,
  summary: Summary,
): { index: string; overview: string; entries: number } {
  refuseLegacy(stateRoot, "overview.mdcx");
  refuseLegacy(stateRoot, "journals.mdcx");
  const overviewPath = join(stateRoot, "overview.mdcx");
  inspectPath(overviewPath, "file", true);
  inspectPath(join(stateRoot, "journals.mdcx"), "file", false);
  inspectPath(join(stateRoot, "journals"), "directory", false);
  inspectPath(join(stateRoot, "journals", summary.domain), "directory", false);
  inspectPath(join(stateRoot, summary.target), "file", false);
  const overview = decode(
    readFileSync(overviewPath),
    "overview",
    "overview.mdcx",
    "invalid_overview",
  );
  const existing = readExistingSummaries(stateRoot);
  const prior = existing.find((item) => item.workId === workId);
  if (
    prior &&
    (prior.domain !== summary.domain || prior.target !== summary.target)
  )
    fail(
      "identity_conflict",
      "existing summary domain or completion date differs",
    );
  const summaries = [
    ...existing.filter((item) => item.workId !== workId),
    summary,
  ];
  return {
    index: renderIndex(summaries),
    overview: updateOverview(
      overview,
      // a parked stream left unfinished, so it is history but never a landing
      summaries.filter(({ outcome }) => outcome === "completed").sort(compareRecent).slice(0, RECENT_LIMIT),
    ),
    entries: summaries.length,
  };
}
