#!/usr/bin/env -S bun --install=force
/**
 * publishes a completed stream's retrospective and refreshes its derived history
 * views — the `journals.mdcx` index and the overview's recently-landed entries —
 * all read and written through the state codec
 */

import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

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

class PublicationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** the codec issues behind a `legacy_stream` refusal */
    readonly issues: readonly StateIssue[] = [],
  ) {
    super(message);
  }
}

const USAGE =
  "usage: bun --install=force state-journals.ts publish --work-dir ABS --token TOKEN --summary-file ABS\n";
const HEADER = { schema: "essential.state/v1" } as const;
// the overview shows only the most recent landings; journals.mdcx keeps all
const RECENT_LIMIT = 5;
/** failure codes with their own exit code; every other failure exits 1 */
const EXIT_CODES: Readonly<Record<string, number>> = {
  usage: 2,
  legacy_stream: 6,
};

function main(): void {
  try {
    const command = parseCommand();
    if (command) {
      const result = publish(
        command.workDir,
        command.token,
        command.summaryFile,
      );
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } catch (error) {
    const failure = error as Error;
    const code =
      failure instanceof PublicationError ? failure.code : "internal_error";
    const message =
      failure instanceof PublicationError
        ? failure.message
        : "journal publication failed";
    process.stdout.write(
      `${JSON.stringify(
        failure instanceof PublicationError && code === "legacy_stream"
          ? { status: "legacy_stream", issues: failure.issues }
          : { status: "error", code, error: message },
      )}\n`,
    );
    process.exitCode = EXIT_CODES[code] ?? 1;
  }
}

function fail(code: string, message: string): never {
  throw new PublicationError(code, message);
}

/**
 * refuses the operation because it meets a legacy stream
 * @param issues the `legacy_stream` issues, as every MDCX-only command reports them
 */
function refuseLegacyStream(issues: readonly StateIssue[]): never {
  throw new PublicationError(
    "legacy_stream",
    issues.map(describeIssue).join("; "),
    issues,
  );
}

function parseCommand():
  | { workDir: string; token: string; summaryFile: string }
  | undefined {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stderr.write(USAGE);
    return undefined;
  }
  if (args.shift() !== "publish") fail("usage", USAGE.trim());
  const options = new Map<string, string>();
  while (args.length) {
    const argument = args.shift()!;
    const equals = argument.indexOf("=");
    const name = equals < 0 ? argument : argument.slice(0, equals);
    const value = equals < 0 ? args.shift() : argument.slice(equals + 1);
    if (!["--work-dir", "--token", "--summary-file"].includes(name))
      fail("usage", "unknown argument");
    if (!value || options.has(name)) fail("usage", `invalid ${name}`);
    options.set(name, value);
  }
  for (const name of ["--work-dir", "--token", "--summary-file"])
    if (!options.has(name)) fail("usage", `${name} is required`);
  return {
    workDir: options.get("--work-dir")!,
    token: options.get("--token")!,
    summaryFile: options.get("--summary-file")!,
  };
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
  code: string,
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
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(domain))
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

function checkLease(workDir: string, token: string): void {
  const leasePath = join(workDir, "lease.json");
  inspectPath(leasePath, "file", true);
  let lease: { token_sha256?: unknown; expires_at_epoch?: unknown };
  try {
    lease = JSON.parse(readFileSync(leasePath, "utf8"));
  } catch {
    fail("invalid_lease", "lease is malformed");
  }
  if (
    lease.token_sha256 !== createHash("sha256").update(token).digest("hex") ||
    typeof lease.expires_at_epoch !== "number" ||
    lease.expires_at_epoch <= Date.now() / 1000
  )
    fail("invalid_lease", "a live matching lease is required");
}

/**
 * publishes the retrospective and both indexes as one state transaction, so a
 * failed write rolls the others back and the stream's graph is checked first
 * @param workDir absolute work directory holding the lease
 * @param token plaintext lease token
 * @param documents state-root-relative path → content
 */
function commitPublication(
  workDir: string,
  token: string,
  documents: ReadonlyMap<string, string>,
): void {
  const outcome = commitStateTransaction({
    workDirectory: workDir,
    token,
    documents,
  });
  switch (outcome.status) {
    case "committed":
      return;
    case "legacy_stream":
      refuseLegacyStream(outcome.issues);
    case "invalid":
      fail("invalid_state", outcome.issues.map(describeIssue).join("; "));
    case "lease_lost":
      fail("invalid_lease", `lease lost writing ${outcome.failed}`);
    case "rolled_back":
      fail(
        "write_failed",
        `state-write failed for ${outcome.failed}; ${
          outcome.unrestored.length
            ? `unrestored: ${outcome.unrestored.join(", ")}`
            : "earlier writes were rolled back"
        }`,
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

function publish(
  workDirInput: string,
  token: string,
  summaryFile: string,
): object {
  if (!isAbsolute(workDirInput) || !isAbsolute(summaryFile))
    fail("usage", "work-dir and summary-file must be absolute paths");
  inspectPath(workDirInput, "directory", true);
  inspectPath(summaryFile, "file", true);
  const workDir = realpathSync(workDirInput);
  const workId = basename(workDir);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(workId))
    fail("invalid_summary", "work directory ID must be a safe slug");
  const worksRoot = dirname(workDir);
  if (basename(worksRoot) !== "works")
    fail("unsafe_path", "work-dir must be <state-root>/works/<work-id>");
  const stateRoot = dirname(worksRoot);
  const summary = parseSummary(readFileSync(summaryFile));
  if (summary.workId !== workId)
    fail("invalid_summary", "summary work-id differs from selected workstream");
  readCompletion(stateRoot, workId);
  checkLease(workDir, token);
  const publication = preparePublication(stateRoot, workId, summary);
  commitPublication(
    workDir,
    token,
    new Map([
      [summary.target, summary.file.toString("utf8")],
      ["journals.mdcx", publication.index],
      ["overview.mdcx", publication.overview],
    ]),
  );
  return {
    status: "published",
    work_id: workId,
    target: summary.target,
    entries: publication.entries,
    generated_files: [summary.target, "journals.mdcx", "overview.mdcx"].map(
      (target) => join(stateRoot, target),
    ),
  };
}

main();
