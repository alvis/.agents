/**
 * structural doctor for typed-MDCX work state: loads the whole selected scope
 * through the state codec as one graph, reports every parse, schema, graph,
 * invariant, and migration issue once under its codec code, then applies the
 * lifecycle rules a schema cannot express over the decoded documents. It never
 * edits a file and never judges prose.
 *
 * usage: state-doctor (--work-dir <dir> | --state-dir <state-root>) [--json] [--strict]
 *
 * Findings are always printed first. The exit code is 6 when any
 * `migration_required` finding is present, else 1 under `--strict` when an
 * error-severity finding exists, else 0; a usage or scope error exits 2.
 */

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  checkInvariants,
  describeIssue,
  entitiesOf,
  loadStateGraph,
  resolveLink,
  scopeFiles,
  streamOf,
} from "../../../scripts/state-codec.ts";
import { z } from "zod@4.6.7";
import { GLOBAL_MARKER, LEGACY_FOLDER, MARKER_NAME } from "./migration/contract.ts";

import type {
  DecodedDocument,
  EntityBlock,
  StateGraph,
  StateIssue,
} from "../../../scripts/state-codec.ts";

type Severity = "error" | "warning" | "info";

/** a decoded stream root registry, as opposed to a child mirror */
type RootStream = DecodedDocument<"stream"> & {
  readonly attributes: Extract<
    DecodedDocument<"stream">["attributes"],
    { readonly role: "root" }
  >;
};

/** one diagnosis, keyed by the Repairs table's `check` column */
interface Finding {
  readonly severity: Severity;
  /** Work ID, or {@link STATE_ROOT} for a finding outside every stream */
  readonly work: string;
  readonly check: string;
  readonly message: string;
  readonly fix?: string;
  /** state-root-relative document the finding sits in */
  readonly path?: string;
  /** entity ref inside that document */
  readonly ref?: string;
}

/** what the overview needs from each diagnosed stream */
interface StreamSummary {
  readonly root?: RootStream;
  readonly charter?: DecodedDocument<"charter">;
  /** derived last-progress date and where it came from */
  readonly progress?: { readonly date: string; readonly source: Source };
}

type Source = "journal" | "completion";

/** where a stream lives: live under works/, retired unchanged under archive/ */
type Area = "works" | "archive";

const DAY_MS = 86_400_000;
// A blocker nobody wrote down is honest on the day it is recorded and useless
// a week later: past a full working week nobody but the author can still
// reconstruct the question, so the record has to be repaired while it can be.
const UNKNOWN_BLOCKER_STALE_DAYS = 7;
// A completed stream is archived this long after its landing evidence, so one
// still in works/ past it has an unfinished archival.
const COMPLETED_RETENTION_DAYS = 3;
// A work ID is repeated in every state path, source tree path, and branch.
const WORK_ID_MAX_BYTES = 32;
const WORK_ID_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WORK_ID_DATE_PREFIX = /^(?:\d{8}|\d{4}-\d{2}-\d{2}|\d{6})-/;
const WORK_ID_TYPE_PREFIX =
  /^(?:build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)-/;
const WORK_ID_RANDOM_SUFFIX = /^(?=[a-z0-9]*[a-z]\d)(?=[a-z0-9]*\d[a-z])[a-z0-9]{5,8}$/;
// The schema rejects the bare placeholders; these spell "nobody" in words.
const UNOWNED = new Set(["?", "nobody", "no one", "unassigned", "unowned"]);
const BLOCKED_ON_UNKNOWN = "unknown";
const RETIRED_MOTION = /^(?:running|idle\s+\d+d|waiting\b.*)$/i;
/** the `work` of a finding outside every stream */
const STATE_ROOT = "state-root";
const EXIT_MIGRATION_REQUIRED = 6;

class Report {
  readonly findings: Finding[] = [];

  add(finding: Finding): void {
    this.findings.push(finding);
  }

  /**
   * reports one codec issue under the stream its path belongs to
   * @param issue codec issue
   */
  issue(issue: StateIssue): void {
    const stream = streamOf(issue.path);

    this.add({
      severity: "error",
      work: stream ? basename(stream) : STATE_ROOT,
      check: issue.code,
      message: describeIssue(issue),
      path: issue.path,
      ...(issue.ref ? { ref: issue.ref } : {}),
    });
  }
}

/**
 * whole days from an ISO date or instant to now
 * @param date ISO date or instant
 * @param now current epoch milliseconds
 * @returns elapsed whole days
 */
function daysSince(date: string, now: number): number {
  return Math.floor((now - Date.parse(date.slice(0, 10))) / DAY_MS);
}

/** one scope loaded as a single graph, with every issue it raised */
interface Diagnosis {
  readonly graph: StateGraph;
  /** graph and invariant issues, each reported once */
  readonly issues: readonly StateIssue[];
}

/**
 * loads every state document of the given scopes as one graph, so a document
 * nothing links to is checked and an issue is found once however many scopes
 * reach it; reports the issues and the files no state kind owns
 * @param report findings sink
 * @param stateRoot absolute state root
 * @param scopes `works/<id>`, `archive/<id>`, or `""` for the state-root documents
 * @returns the graph and its issues
 */
function diagnose(
  report: Report,
  stateRoot: string,
  scopes: readonly string[],
): Diagnosis {
  const files = scopes.map((scope) => scopeFiles(stateRoot, scope));
  const graph = loadStateGraph(
    stateRoot,
    files.flatMap(({ entries }) => entries),
  );
  const issues = [...graph.issues, ...checkInvariants(graph)];

  for (const issue of issues) report.issue(issue);
  // the global marker is the migration's own record, checked by checkMigrationMarker
  for (const path of files.flatMap(({ unrecognized }) => unrecognized).filter((path) => path !== GLOBAL_MARKER)) {
    const stream = streamOf(path);

    report.add({
      severity: "info",
      work: stream ? basename(stream) : STATE_ROOT,
      check: "unrecognized",
      message: `${path} is not a state document location; it is preserved, never reinterpreted`,
      path,
    });
  }

  return { graph, issues };
}

/**
 * dates of a journal's status events, in document order
 * @param journal decoded journal
 * @returns `YYYY-MM-DD` of each status event
 */
function statusDates(journal: DecodedDocument<"journal">): string[] {
  return entitiesOf(journal, "event")
    .filter(({ attributes }) => attributes.eventType === "status")
    .map(({ attributes }) => String(attributes.at).slice(0, 10));
}

/**
 * tells a root registry from a child mirror
 * @param stream decoded stream document
 * @returns true for the root registry
 */
function isRoot(stream: DecodedDocument<"stream">): stream is RootStream {
  return stream.attributes.role === "root";
}

/** where one stream sits in a diagnosed graph, shared by its per-step checks */
interface StreamScope {
  readonly graph: StateGraph;
  /** `<area>/<workId>`, state-root relative */
  readonly work: string;
  readonly workId: string;
  readonly workDir: string;
  /** an archived stream no longer holds a lease, moves, or waits to be archived */
  readonly live: boolean;
  /** true when a path's own issue, or its legacy sibling's, is already reported */
  readonly blocked: (path: string) => boolean;
}

/**
 * runs the lifecycle checks on one stream of an already diagnosed graph
 * @param report findings sink
 * @param diagnosis the loaded graph holding the stream, and its issues
 * @param area whether the stream is live or archived
 * @param workId stream identity
 * @param now current epoch milliseconds
 * @returns what the overview checks need from this stream
 */
function checkStream(
  report: Report,
  { graph, issues }: Diagnosis,
  area: Area,
  workId: string,
  now: number,
): StreamSummary {
  const work = `${area}/${workId}`;
  const scope: StreamScope = {
    graph,
    work,
    workId,
    workDir: join(graph.stateRoot, work),
    live: area === "works",
    blocked: (path) =>
      // a legacy sibling is already reported as migration_required
      issues.some((issue) => issue.path === path || issue.path === path.replace(/\.mdcx$/, ".md")),
  };

  checkWorkIdNaming(report, workId);
  checkMigrationMarker(report, workId, graph.stateRoot, `${work}/${LEGACY_FOLDER}/${MARKER_NAME}`);

  const root = rootRegistryOf(report, scope);

  if (!root) return {};

  if (scope.live) checkLease(report, workId, scope.workDir, root);
  if (scope.live) checkSize(report, scope);

  return checkLifecycle(report, scope, root, now);
}

/** the hard size limit of a state-root document, from `references/output-manifest.md` */
export const SIZE_LIMIT = 16_384;

/** headroom below the limit at which a root registry is flagged: one status transition plus one evidence node is about 600 bytes, so 1 KiB is the last write or two */
const ROOT_HEADROOM = 1_024;

/**
 * reports stream documents over the output-manifest size limit, and a root registry too close to it to take another write
 * @param report findings sink
 * @param scope the stream's place in the graph
 */
function checkSize(report: Report, { graph, work, workId }: StreamScope): void {
  for (const path of graph.documents.keys()) {
    if (!path.startsWith(`${work}/`) || path === `${work}/state/working.mdcx`) continue;

    const bytes = lstatSync(join(graph.stateRoot, path)).size;
    const root = path === `${work}/state.mdcx`;

    if (bytes > SIZE_LIMIT)
      report.add({ severity: "error", work: workId, check: "size", message: `${path} is ${bytes} bytes, over the ${SIZE_LIMIT}-byte limit`, path });
    else if (root && bytes > SIZE_LIMIT - ROOT_HEADROOM)
      report.add({ severity: "warning", work: workId, check: "size", message: `${path} is ${bytes} bytes, within ${ROOT_HEADROOM} of the ${SIZE_LIMIT}-byte limit`, path });
  }
}

/**
 * finds the stream's root task registry, reporting a missing one or a child mirror in its place
 * @param report findings sink
 * @param scope the stream's place in the graph
 * @returns the root registry, or undefined when the stream has none
 */
function rootRegistryOf(report: Report, { graph, work, workId, blocked }: StreamScope): RootStream | undefined {
  const rootPath = `${work}/state.mdcx`;
  const decoded = graph.documents.get(rootPath);

  if (decoded?.kind === "stream" && isRoot(decoded)) return decoded;

  if (decoded || !blocked(rootPath))
    report.add({
      severity: "error",
      work: workId,
      check: "graph_violation",
      message: decoded
        ? `${rootPath} is a child mirror, so the stream has no root task registry`
        : `${rootPath} is missing, so the stream has no task registry`,
      path: rootPath,
    });

  return undefined;
}

/**
 * checks the charter, specification, blocker, journals, and completion of a stream with a root registry
 * @param report findings sink
 * @param scope the stream's place in the graph
 * @param root decoded stream root
 * @param now current epoch milliseconds
 * @returns what the overview checks need from this stream
 */
function checkLifecycle(report: Report, scope: StreamScope, root: RootStream, now: number): StreamSummary {
  const { graph, work, workId, workDir, live, blocked } = scope;
  const charterPath = `${work}/goal.mdcx`;
  const charterDocument = graph.documents.get(charterPath);
  const charter =
    charterDocument?.kind === "charter" ? charterDocument : undefined;
  const journals = [...graph.documents.values()].filter(
    (document): document is DecodedDocument<"journal"> =>
      document.kind === "journal" && document.path.startsWith(`${work}/`),
  );
  const completion = recordedCompletion(root);
  const progress = deriveProgress(journals, completion?.completedAt);
  const { phase } = root.attributes;

  if (phase !== "planned" && !charter && !blocked(charterPath))
    report.add({
      severity: "error",
      work: workId,
      check: "charter",
      message: `phase \`${phase}\` without ${charterPath}: the stream has no success criteria`,
      path: charterPath,
    });
  if (charter) checkSpecification(report, workId, workDir, phase, charter);
  checkBlockedOn(report, workId, root, progress, now);
  if (live)
    checkJournals(report, workId, journals, completion?.completedAt);
  if (phase === "completed") {
    checkMergeEvidence(report, workId, root);
    checkCompletion(report, workId, root, live ? progress : undefined, now);
  }

  return { root, ...(charter ? { charter } : {}), ...(progress ? { progress } : {}) };
}

/** the marker `migrate-state` keeps per scope while it migrates it */
const MigrationMarker = z.object({ backupDir: z.string(), planDigest: z.string(), status: z.string() });

/**
 * reports a migration that began on a scope and never sealed it; a marker that does not parse is a migration torn before or while writing it
 * @param report findings sink
 * @param label stream identity, or the state-root label for the global scope
 * @param stateRoot absolute state root
 * @param path state-root-relative marker path
 */
function checkMigrationMarker(report: Report, label: string, stateRoot: string, path: string): void {
  let text: string;

  try {
    text = readFileSync(join(stateRoot, path), "utf8");
  } catch {
    return;
  }

  let marker: z.infer<typeof MigrationMarker> | undefined;

  try {
    marker = MigrationMarker.parse(JSON.parse(text));
  } catch {
    marker = undefined;
  }

  if (marker?.status === "committed") return;

  report.add({
    severity: "error",
    work: label,
    check: "interrupted-migration",
    message: marker
      ? `${path} says \`${marker.status}\`: a state migration stopped part-way through this scope`
      : `${path} does not parse, so its status is unknown: a state migration stopped part-way through this scope`,
    fix: marker
      ? `resume with \`migrate-state apply --backup-dir ${marker.backupDir} --approve ${marker.planDigest}\`, or restore from that backup`
      : "find the run's backup under `~/.agents/backups/states/` and restore from it with `migrate-state restore`",
    path,
  });
}

/**
 * derives last progress from the newest genuine status event, falling back to
 * the completion instant when no journal records one
 * @param journals decoded journals of the stream
 * @param completedAt completion instant, when completed
 * @returns the date and its source, or undefined when nothing dates progress
 */
function deriveProgress(
  journals: readonly DecodedDocument<"journal">[],
  completedAt: string | undefined,
): StreamSummary["progress"] {
  const dates = journals.flatMap(statusDates).sort();
  const latest = dates.at(-1);

  if (latest) return { date: latest, source: "journal" };
  if (completedAt) return { date: completedAt.slice(0, 10), source: "completion" };

  return undefined;
}

/**
 * reports a non-conforming work ID; an ID is an identity and is never renamed
 * @param report findings sink
 * @param workId stream identity
 */
function checkWorkIdNaming(report: Report, workId: string): void {
  const bytes = Buffer.byteLength(workId);
  const tail = workId.split("-").at(-1) ?? "";
  const problems = [
    WORK_ID_SLUG.test(workId) ? "" : "not a plain lowercase-hyphen slug",
    bytes > WORK_ID_MAX_BYTES
      ? `${bytes} bytes, over the ${WORK_ID_MAX_BYTES}-byte bound`
      : "",
    WORK_ID_DATE_PREFIX.test(workId) ? "carries a date prefix" : "",
    WORK_ID_TYPE_PREFIX.test(workId)
      ? "carries a type prefix; the type belongs to the branch"
      : "",
    workId.includes("-") && WORK_ID_RANDOM_SUFFIX.test(tail)
      ? `ends in what reads as a random suffix '${tail}'`
      : "",
  ].filter(Boolean);

  if (problems.length)
    report.add({
      severity: "info",
      work: workId,
      check: "work-id-naming",
      message: `work ID does not conform to naming.md: ${problems.join("; ")}; an existing ID is an identity and is never renamed — the fix is forward-only, on the next stream`,
    });
}

/** the lease fields the doctor reads; state-lease owns the rest of the record */
const LeaseFields = z.looseObject({
  expires_at_epoch: z.number().optional(),
  // earlier leases recorded the revision as a digit string
  state_revision: z
    .union([z.int().nonnegative(), z.string().regex(/^\d+$/u).transform(Number)])
    .optional(),
});

/**
 * checks the lease against the stream revision it guards
 * @param report findings sink
 * @param workId stream identity
 * @param workDir absolute stream directory
 * @param root decoded stream root
 */
function checkLease(
  report: Report,
  workId: string,
  workDir: string,
  root: DecodedDocument<"stream">,
): void {
  const lease = readLease(report, workId, workDir);

  if (!lease) return;

  const expires = lease.expires_at_epoch;

  if (expires !== undefined && Date.now() / 1000 >= expires)
    report.add({
      severity: "warning",
      work: workId,
      check: "lease",
      message: "lease is expired; resume requires an explicit takeover, never reuse",
    });

  const leaseRevision = lease.state_revision;

  if (
    leaseRevision !== undefined &&
    leaseRevision > root.attributes.stateRevision
  )
    report.add({
      severity: "error",
      work: workId,
      check: "lease",
      message: `lease state_revision ${leaseRevision} is ahead of state.mdcx stateRevision ${root.attributes.stateRevision}: a newer write was lost or the root was rewritten by a non-lease holder`,
    });
}

/**
 * reads the stream's lease, reporting one that is not JSON or not a lease record
 * @param report findings sink
 * @param workId stream identity
 * @param workDir absolute stream directory
 * @returns the lease fields, or undefined when there is no readable lease
 */
function readLease(report: Report, workId: string, workDir: string): z.infer<typeof LeaseFields> | undefined {
  let source: string;

  try {
    source = readFileSync(join(workDir, "lease.json"), "utf8");
  } catch {
    return undefined;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(source);
  } catch {
    report.add({
      severity: "error",
      work: workId,
      check: "lease",
      message: "lease.json is not valid JSON",
    });

    return undefined;
  }

  const checked = LeaseFields.safeParse(parsed);

  if (checked.success) return checked.data;

  report.add({
    severity: "error",
    work: workId,
    check: "lease",
    message: "lease.json is not a lease record: expires_at_epoch must be a number and state_revision an integer",
  });

  return undefined;
}

/**
 * checks specification provenance and its materialized copy
 * @param report findings sink
 * @param workId stream identity
 * @param workDir absolute stream directory
 * @param phase stream phase
 * @param charter decoded charter
 */
function checkSpecification(
  report: Report,
  workId: string,
  workDir: string,
  phase: string,
  charter: DecodedDocument<"charter">,
): void {
  const { specification } = charter.attributes;
  const finding = (message: string, fix: string): void =>
    report.add({
      severity: "error",
      work: workId,
      check: "specification-provenance",
      message,
      fix,
      path: charter.path,
    });

  if (specification.sourceKind === "pending" && phase !== "planned")
    finding(
      `phase \`${phase}\` with a pending specification`,
      "Resolve the specification before work starts; never infer anchors from the global overview.",
    );

  if (!("materialization" in specification) || !specification.materialization)
    return;

  const { receipt } = specification.materialization;
  const receiptPath = resolve(workDir, receipt.uri);

  if (!isPlainWithin(workDir, "spec", "directory"))
    finding(
      "the charter records a materialized spec/ copy, but spec/ is not a plain directory in the stream",
      "Re-materialize the specification through its sync capability.",
    );
  // a receipt outside the stream, or reached through a link, is never read or hashed
  if (!isPlainWithin(workDir, receipt.uri, "file")) {
    finding(
      `materialization receipt ${receipt.uri} is not a plain file in the stream`,
      "Re-materialize the specification so its receipt is recorded.",
    );

    return;
  }

  const digest = createHash("sha256").update(readFileSync(receiptPath)).digest("hex");

  if (digest !== receipt.hash)
    finding(
      `materialization receipt ${receipt.uri} hashes to ${digest}, not the recorded ${receipt.hash}`,
      "Re-materialize the specification; never edit the recorded hash to match.",
    );
}

/**
 * tells whether a path is a non-symlink file or directory
 * @param path absolute path
 * @param type expected entry type
 * @returns true when the entry exists with that type and is no symlink
 */
function isPlain(path: string, type: "file" | "directory"): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });

  return type === "file" ? !!stat?.isFile() : !!stat?.isDirectory();
}

/**
 * tells whether a relative path stays inside a directory, crosses no symbolic
 * link on the way, and ends at a plain entry of the expected type
 * @param directory absolute containing directory
 * @param path path relative to it
 * @param type expected entry type
 * @returns true only for a contained, link-free entry of that type
 */
function isPlainWithin(
  directory: string,
  path: string,
  type: "file" | "directory",
): boolean {
  const inside = relative(directory, resolve(directory, path));

  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    return false;

  const segments = inside.split(sep);
  const parents = segments
    .slice(0, -1)
    .map((_, index) => join(directory, ...segments.slice(0, index + 1)));

  return (
    parents.every((parent) => isPlain(parent, "directory")) &&
    isPlain(join(directory, inside), type)
  );
}

/**
 * rejects a `blockedOn` that records no answerable question
 * @param report findings sink
 * @param workId stream identity
 * @param root decoded stream root
 * @param progress derived last progress
 * @param now current epoch milliseconds
 */
function checkBlockedOn(
  report: Report,
  workId: string,
  root: DecodedDocument<"stream">,
  progress: StreamSummary["progress"],
  now: number,
): void {
  const blocker =
    "blockedOn" in root.attributes ? root.attributes.blockedOn : undefined;

  if (blocker === undefined) return;

  const folded = String(blocker).toLowerCase();
  const warn = (message: string, fix: string): void =>
    report.add({
      severity: "warning",
      work: workId,
      check: "blocked-on",
      message,
      fix,
      path: root.path,
    });

  if (UNOWNED.has(folded))
    warn(
      `\`blockedOn: ${blocker}\` names no blocker; absence records that nothing blocks the stream and \`unknown\` records that the reason was never written down`,
      "Drop the field if the stream is not blocked; record `unknown` if it is and nobody knows why.",
    );
  else if (RETIRED_MOTION.test(String(blocker)))
    warn(
      `\`blockedOn: ${blocker}\` carries retired motion vocabulary; the field holds the blocker itself`,
      "`running` → drop the field; `idle <N>d` or a bare `waiting` → `unknown`; `waiting: X` → `X`.",
    );
  else if (folded === BLOCKED_ON_UNKNOWN && !progress)
    warn(
      "`blockedOn: unknown` on a stream with no derivable last progress: neither why nor when it stopped was recorded",
      "Record the status event in the journal, then name the blocker or unblock the stream.",
    );
  else if (
    folded === BLOCKED_ON_UNKNOWN &&
    progress &&
    daysSince(progress.date, now) > UNKNOWN_BLOCKER_STALE_DAYS
  )
    warn(
      `\`blockedOn: unknown\` with no progress since ${progress.date} (${daysSince(progress.date, now)}d ago), past the ${UNKNOWN_BLOCKER_STALE_DAYS}-day window`,
      "Name what the stream is waiting on, or unblock it and drop the field.",
    );
}

/**
 * compares the journal index, its segments, and the completion instant
 * @param report findings sink
 * @param workId stream identity
 * @param journals decoded journals of the stream
 * @param completedAt completion instant, when completed
 */
function checkJournals(
  report: Report,
  workId: string,
  journals: readonly DecodedDocument<"journal">[],
  completedAt: string | undefined,
): void {
  const index = journals.find(({ path }) => path.endsWith("/state/journal.mdcx"));
  const segmentLinks = index?.attributes.segments ?? [];
  const newestLink = segmentLinks.at(-1);
  const newest = newestLink
    ? journals.find(
        ({ path }) => path === resolveLink(index!.path, String(newestLink))?.target,
      )
    : undefined;
  const indexTail = index ? statusDates(index).at(-1) : undefined;
  const newestTail = newest ? statusDates(newest).at(-1) : undefined;

  if (indexTail && newestTail && indexTail !== newestTail)
    report.add({
      severity: "warning",
      work: workId,
      check: "journal-segments",
      message: `the journal index's last status event is ${indexTail} but the newest segment ${newest!.path} ends at ${newestTail}: reading the index alone reports false freshness`,
      fix: "Keep the index a pointer to its segments; derive progress from the newest segment.",
      ...(index ? { path: index.path } : {}),
    });

  const latest = journals.flatMap(statusDates).sort().at(-1);
  const completedOn = completedAt?.slice(0, 10);

  if (completedOn && (!latest || completedOn > latest))
    report.add({
      severity: "warning",
      work: workId,
      check: "journal-freshness",
      message: latest
        ? `the newest journal status event is ${latest} but the stream completed on ${completedOn}: the journal understates the stream's progress`
        : `the stream completed on ${completedOn} but no journal status event backs it`,
      fix: "Record the missing transition; never write a status event to make a stale stream look fresh.",
    });
}

/**
 * requires landing evidence for a completed coding stream
 * @param report findings sink
 * @param workId stream identity
 * @param root decoded stream root
 */
function checkMergeEvidence(
  report: Report,
  workId: string,
  root: DecodedDocument<"stream">,
): void {
  const submission = entitiesOf(root, "submission")[0];
  const unmerged =
    submission?.attributes.delivery === "coding" &&
    !submission.attributes.pullRequests.some(({ status }) => status === "merged");

  if (!submission || unmerged)
    report.add({
      severity: "error",
      work: workId,
      check: "merge-evidence",
      message: submission
        ? "phase `completed` but no submitted pull request is merged"
        : "phase `completed` records no submission, so nothing shows the work landed",
      fix: "Record the merged pull request(s) or explicit acceptance; otherwise return the stream to `reviewing`.",
      path: root.path,
    });
}

/**
 * checks what outlives a completed stream and how long it has stayed in works/
 * @param report findings sink
 * @param workId stream identity
 * @param root decoded stream root
 * @param progress derived last progress
 * @param now current epoch milliseconds
 */
function checkCompletion(
  report: Report,
  workId: string,
  root: DecodedDocument<"stream">,
  progress: StreamSummary["progress"],
  now: number,
): void {
  const completion = recordedCompletion(root);

  for (const item of completion?.outlives ?? [])
    if (UNOWNED.has(String(item.owner).toLowerCase()))
      report.add({
        severity: "warning",
        work: workId,
        check: "outlives",
        message: `outliving item "${item.summary}" names no owner (\`${item.owner}\`)`,
        fix: "Name who carries the item past the stream before it archives.",
        path: root.path,
      });

  // an archived stream has already left works/, so retention has nothing to ask
  if (!progress) return;

  const landed = completion?.completedAt.slice(0, 10) ?? progress.date;

  const age = daysSince(landed, now);

  if (age <= COMPLETED_RETENTION_DAYS) return;

  const blocker =
    "blockedOn" in root.attributes ? String(root.attributes.blockedOn ?? "") : "";

  if (blocker && blocker.toLowerCase() !== BLOCKED_ON_UNKNOWN)
    report.add({
      severity: "info",
      work: workId,
      check: "retention",
      message: `completed on ${landed} (${age}d ago) and held in works/ at \`blockedOn: ${blocker}\`: archiving would drop the open question out of the overview`,
      fix: `Answer ${blocker}, or give its answer a carrier that outlives the stream; only then does the stream archive.`,
    });
  else
    report.add({
      severity: "warning",
      work: workId,
      check: "retention",
      message: `completed on ${landed} (${age}d ago) but still in works/, past the ${COMPLETED_RETENTION_DAYS}-day window`,
      fix: "Move works/<work-id>/ to <state-root>/archive/<work-id>/ first, then drop the overview row.",
    });
}

/** the overview's state-root-relative path */
const OVERVIEW_PATH = "overview.mdcx";

/** an overview row's attributes */
type RowAttributes = EntityBlock<"overview", "stream-row">["attributes"];

/** reports one finding on the overview row being checked */
type RowFinding = (severity: Severity, check: string, message: string, fix: string) => void;

/**
 * checks that each overview row derives from its stream; the overview's own
 * codec issues were reported with the rest of the state root's
 * @param report findings sink
 * @param graph the diagnosed state-root graph
 * @param streams summaries of every diagnosed stream by Work ID
 */
function checkOverview(
  report: Report,
  graph: StateGraph,
  streams: ReadonlyMap<string, StreamSummary>,
): void {
  const decoded = graph.documents.get(OVERVIEW_PATH);
  const overview = decoded?.kind === "overview" ? decoded : undefined;

  if (!overview) return;

  const rowed = new Set(
    entitiesOf(overview, "stream-row").flatMap((row) => checkOverviewRow(report, row, streams) ?? []),
  );

  checkUnrowedStreams(report, streams, rowed);
}

/**
 * checks one overview row against the stream it links
 * @param report findings sink
 * @param row the overview row
 * @param streams summaries of every diagnosed stream by Work ID
 * @returns the Work ID the row links, or undefined when it links no stream root
 */
function checkOverviewRow(
  report: Report,
  row: EntityBlock<"overview", "stream-row">,
  streams: ReadonlyMap<string, StreamSummary>,
): string | undefined {
  const { attributes } = row;
  const target = resolveLink(OVERVIEW_PATH, String(attributes.state))?.target ?? "";
  const workId = /^works\/([^/]+)\/state\.mdcx$/.exec(target)?.[1];
  const finding: RowFinding = (severity, check, message, fix) =>
    report.add({ severity, work: workId ?? STATE_ROOT, check, message, fix, path: OVERVIEW_PATH, ref: row.ref });
  const summary = workId ? streams.get(workId) : undefined;

  checkRowLocation(finding, attributes);
  checkRowDocumentations(finding, attributes, summary);

  if (summary?.root) {
    checkRowDrift(finding, attributes, target, summary.root);
    checkRowProgress(finding, attributes, summary.progress);
  }

  return workId;
}

/**
 * flags a row location that was inferred rather than recorded
 * @param finding reports on the row
 * @param attributes the row's attributes
 */
function checkRowLocation(finding: RowFinding, attributes: RowAttributes): void {
  const location = attributes.location?.path;

  if (location && /inferred|⚠/i.test(location))
    finding(
      "error",
      "overview-row",
      `location ${location} is inferred, not recorded`,
      "Record the anchor the stream is actually worked in, or remove the location.",
    );
}

/**
 * flags documentation entries that are really the stream's specification
 * @param finding reports on the row
 * @param attributes the row's attributes
 * @param summary the linked stream's summary, when it was diagnosed
 */
function checkRowDocumentations(
  finding: RowFinding,
  attributes: RowAttributes,
  summary: StreamSummary | undefined,
): void {
  for (const entry of attributes.documentations ?? []) {
    const path = "path" in entry ? String(entry.path) : "";
    const canonical =
      summary?.charter && "canonical" in summary.charter.attributes.specification
        ? String(summary.charter.attributes.specification.canonical)
        : undefined;

    if (path && (path === canonical || /(?:^|\/)works\/[^/]+\/spec(?:\/|$)/.test(path)))
      finding(
        "error",
        "overview-documentations",
        `documentation entry ${path} is a stream specification link`,
        "Keep the specification in the stream's charter provenance; list only durable documentation.",
      );
  }
}

/**
 * flags row attributes that disagree with the stream root they derive from
 * @param finding reports on the row
 * @param attributes the row's attributes
 * @param target the state-root-relative stream root the row links
 * @param root the decoded stream root
 */
function checkRowDrift(
  finding: RowFinding,
  attributes: RowAttributes,
  target: string,
  root: RootStream,
): void {
  const stream = root.attributes;
  const derived = {
    phase: stream.phase,
    blockedOn: stream.blockedOn,
    nextAction: stream.nextAction,
  };
  // a row may omit what the stream omits, except that a row may never invent a blocker
  const drift = (["phase", "blockedOn", "nextAction"] as const).filter((key) =>
    derived[key] === undefined
      ? key === "blockedOn" && attributes.blockedOn !== undefined
      : String(derived[key]) !== String(attributes[key] ?? ""),
  );

  if (drift.length)
    finding(
      "warning",
      "overview-row",
      `the row disagrees with ${target} on ${drift.join(", ")}`,
      "Rebuild the row from the decoded stream root; every row attribute derives from the stream.",
    );
}

/**
 * flags a row lastProgress that the stream's evidence does not back
 * @param finding reports on the row
 * @param attributes the row's attributes
 * @param expected the stream's derived last progress, when it has any
 */
function checkRowProgress(
  finding: RowFinding,
  attributes: RowAttributes,
  expected: StreamSummary["progress"],
): void {
  const recorded = attributes.lastProgress ? String(attributes.lastProgress) : undefined;

  if (expected && recorded !== expected.date)
    finding(
      "warning",
      "last-progress",
      `lastProgress ${recorded ?? "is absent"}, but the stream's ${expected.source} evidence is dated ${expected.date}`,
      `Set lastProgress to ${expected.date}.`,
    );
  else if (!expected && recorded)
    finding(
      "warning",
      "last-progress",
      `lastProgress ${recorded} is backed by no journal status event and no completion`,
      "Record the status event in the journal, or drop the value.",
    );
}

/**
 * flags live streams that have no overview row
 * @param report findings sink
 * @param streams summaries of every diagnosed stream by Work ID
 * @param rowed Work IDs some overview row links
 */
function checkUnrowedStreams(
  report: Report,
  streams: ReadonlyMap<string, StreamSummary>,
  rowed: ReadonlySet<string>,
): void {
  for (const [workId, summary] of streams)
    if (summary.root && !rowed.has(workId))
      report.add({
        severity: "warning",
        work: workId,
        check: "overview-row",
        message: `works/${workId} has no overview row, so the live stream is unindexed`,
        fix: "Add the row derived from the stream root.",
        path: OVERVIEW_PATH,
      });
}

/**
 * lists Work IDs under one stream area
 * @param stateRoot absolute state root
 * @param area live or archived streams
 * @returns directory names in sorted order
 */
function workIds(stateRoot: string, area: Area): string[] {
  try {
    return readdirSync(join(stateRoot, area), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * parses the command line
 * @param argv arguments after the script
 * @returns the scope and output switches, or a usage error
 */
function parseArguments(argv: readonly string[]):
  | {
      readonly scope: "work" | "state";
      readonly directory: string;
      readonly json: boolean;
      readonly strict: boolean;
    }
  | { readonly error: string } {
  let scope: "work" | "state" | undefined;
  let directory = "";
  let json = false;
  let strict = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    const [flag, inline] = argument.split(/=(.*)/s, 2) as [string, string?];

    if (flag === "--work-dir" || flag === "--state-dir") {
      if (scope) return { error: "--work-dir and --state-dir are exclusive" };
      scope = flag === "--work-dir" ? "work" : "state";
      directory = inline ?? argv[(index += 1)] ?? "";
      if (!directory) return { error: `${flag} requires a directory` };
    } else if (argument === "--json") json = true;
    else if (argument === "--strict") strict = true;
    else return { error: `unknown argument: ${argument}` };
  }

  return scope
    ? { scope, directory, json, strict }
    : { error: "one of --work-dir or --state-dir is required" };
}

/**
 * diagnoses one stream, or the whole state root as one graph
 * @param report findings sink
 * @param scope `work` for one stream directory, `state` for a state root
 * @param directory absolute stream directory or state root
 * @param now current epoch milliseconds
 * @returns an error message when the directory is not a stream directory
 */
function run(
  report: Report,
  scope: "work" | "state",
  directory: string,
  now: number,
): string | undefined {
  if (scope === "work") {
    const area = basename(dirname(directory));

    if (area !== "works" && area !== "archive")
      return `${directory} is not a works/<work-id> or archive/<work-id> stream directory`;

    const stateRoot = dirname(dirname(directory));
    const workId = basename(directory);

    checkMigrationMarker(report, STATE_ROOT, stateRoot, GLOBAL_MARKER);
    checkStream(report, diagnose(report, stateRoot, [`${area}/${workId}`]), area, workId, now);

    return undefined;
  }

  checkMigrationMarker(report, STATE_ROOT, directory, GLOBAL_MARKER);

  const live = workIds(directory, "works");
  const archived = workIds(directory, "archive");
  const diagnosis = diagnose(report, directory, [
    "",
    ...live.map((workId) => `works/${workId}`),
    ...archived.map((workId) => `archive/${workId}`),
  ]);
  const streams = new Map(
    live.map((workId) => [workId, checkStream(report, diagnosis, "works", workId, now)]),
  );

  for (const workId of archived) checkStream(report, diagnosis, "archive", workId, now);
  checkOverview(report, diagnosis.graph, streams);

  return undefined;
}

/**
 * runs the doctor command line
 * @param argv arguments after the script
 * @returns the exit code: 6 on migration_required, 1 under --strict with errors, 2 on usage, else 0
 */
export function main(argv: readonly string[]): number {
  const parsed = parseArguments(argv);

  if ("error" in parsed) {
    process.stderr.write(
      `error: ${parsed.error}\nusage: state-doctor (--work-dir <dir> | --state-dir <state-root>) [--json] [--strict]\n`,
    );

    return 2;
  }

  const directory = resolve(parsed.directory);

  if (!isPlain(directory, "directory")) {
    process.stderr.write(`error: not a directory: ${directory}\n`);

    return 2;
  }

  const report = new Report();
  const refused = run(report, parsed.scope, directory, Date.now());

  if (refused) {
    process.stderr.write(`error: ${refused}\n`);

    return 2;
  }

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify({ findings: report.findings }, null, 2)}\n`);
  } else {
    if (!report.findings.length) process.stdout.write("ok: no findings\n");
    for (const finding of report.findings) {
      process.stdout.write(
        `${finding.severity}: [${finding.work}] ${finding.check}: ${finding.message}\n`,
      );
      if (finding.fix) process.stdout.write(`  fix offered: ${finding.fix}\n`);
    }
  }

  if (report.findings.some(({ check }) => check === "migration_required"))
    return EXIT_MIGRATION_REQUIRED;

  return parsed.strict && report.findings.some(({ severity }) => severity === "error")
    ? 1
    : 0;
}

/**
 * reads the completion a stream recorded itself; a migrated completion that only quotes its legacy file records no date or outliving items
 * @param root decoded stream root
 * @returns the recorded completion's attributes, or undefined where there is none or it is a legacy quote
 */
function recordedCompletion(
  root: DecodedDocument<"stream">,
): Exclude<EntityBlock<"stream", "completion">["attributes"], { state: "legacy" }> | undefined {
  const attributes = entitiesOf(root, "completion")[0]?.attributes;

  return attributes && !("state" in attributes) ? attributes : undefined;
}
