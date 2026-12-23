/**
 * the write engine behind `state_update`: a list of node-addressed ops applied
 * atomically through contextual-markdown's `patch` and `state-transaction.ts`,
 * with stale guards, a dry run, derived-document rebuilds, the size limits, and
 * the nodes citing what changed. ADR-4 owns the tool; this module owns what a
 * write does and replies.
 */

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, posix, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { ParseError, parse, PatchError, patch, select } from "contextual-markdown@1.1.0";

import { decodeAnyDocument, encodeDocument, kindForPath, legacyStreamIssue, StateValidationFailure } from "../state-codec/document.ts";
import { locatorTarget, resolveLink } from "../state-codec/links.ts";
import { receiptHasher } from "../state-codec/receipt.ts";
import { legacyPredecessor } from "../state-codec/scope.ts";
import { STATE_DOCUMENTS } from "../state-model.ts";
import { checkStateTransaction, commitStateTransaction } from "../state-transaction.ts";
import { isStale } from "./ages.ts";
import { chooseDocument, describeParseFailure, isParseFailure, openSession, overlaySession, resolveScope, slugOf } from "./documents.ts";
import { isIntent, nextOps, outlook, planIntent, rebased } from "./intents.ts";
import { bodyOf, isEntity } from "./prose.ts";
import { isTypo, readBatch } from "./read.ts";
import { subagentWriteRefusal } from "./caller-rules.ts";
import { replaceFile } from "./replace-file.ts";

import type { Mdcx, NodeMatch, NodeShape, ParsedNamespace, PatchEdit } from "contextual-markdown@1.1.0";

import type { StateIssue } from "../state-codec/document.ts";
import type { ReceiptHashResult } from "../state-codec/receipt.ts";
import type { DocumentKind } from "../state-model.ts";
import type { StateWriter, TransactionOutcome } from "../state-transaction.ts";
import type { StateSession } from "./documents.ts";
import type { IntentOp, IntentState } from "./intents.ts";
import type { NodeView } from "./prose.ts";
import type { ReadItem, StateReadOptions } from "./read.ts";

/** a JSON value an op writes */
export type StateValue =
  | string
  | number
  | boolean
  | null
  | readonly StateValue[]
  | { readonly [key: string]: StateValue };

/** a node an op inserts */
export interface NodeInput {
  /** node type, with or without the `state:` prefix */
  readonly type: string;
  /** the new node's ref */
  readonly ref: string;
  /** its attributes; a locator is a uri alone, the tools fill in any hash; a relative uri resolves against the document the op names, and the tools rebase it onto any other document they place the node in */
  readonly attrs?: Readonly<Record<string, StateValue>>;
  /** its prose; blank lines separate paragraphs */
  readonly body?: string;
}

/** the document an op edits, when not the call's own */
interface OpTarget {
  /** a document kind or path, as `state_read` takes it */
  readonly doc?: string;
  /** picks one file of a kind that has several */
  readonly slug?: string;
}

/** one op of a `state_update` call */
export type UpdateOp =
  | IntentOp
  | (OpTarget &
  (
    | {
        /** `<ref>.<attribute>`, or `@<attribute>` for front matter */
        readonly set: string;
        readonly to: StateValue;
        /** the value the agent read; a mismatch refuses the call as stale */
        readonly expect?: StateValue;
      }
    | {
        /** `<ref>` or `<ref>.body` */
        readonly replace: string;
        /** text that must occur exactly once in the node */
        readonly old: string;
        readonly new: string;
      }
    | { readonly insert: NodeInput; readonly before?: string; readonly after?: string }
    | {
        readonly append: NodeInput;
        /** heading whose section the node ends; default the end of the document */
        readonly section?: string;
      }
    | { readonly remove: string }
    | {
        /** a kind that has many files, such as `decision`, whose new file the op's `slug` names; or a kind that has one, such as `discovery`, whose file is absent */
        readonly create: string;
        /** its front matter; the tools write `kind`, `type` and `schema` */
        readonly attrs: Readonly<Record<string, StateValue>>;
        /** Markdown under the front matter, such as the title heading */
        readonly body?: string;
        /** state nodes after the body */
        readonly nodes?: readonly NodeInput[];
      }
  ));

export type { EvidenceInput, IntentOp } from "./intents.ts";

/** the `state_update` input */
export interface StateUpdateInput {
  /** Work ID of the stream whose lease the write holds */
  readonly stream?: string;
  /** the document every op edits unless it names its own; default `stream` */
  readonly doc?: string;
  /** picks one file of a kind that has several */
  readonly slug?: string;
  /** the agent whose `memory` to edit; without `stream`, the call writes that memory alone and takes no lease */
  readonly agent?: string;
  /** validate and describe; write nothing */
  readonly dryRun?: boolean;
  /** applied in order, all or none */
  readonly ops: readonly UpdateOp[];
  /** reads run after the ops, defaulting to the call's stream: they see the written state, the preview under a dry run, and the unchanged state when the write did not land */
  readonly read?: readonly ReadItem[];
}

/** a node that changed or went: its document and ref */
export interface CitedNode {
  /** state-root-relative document path */
  readonly path: string;
  readonly ref: string;
}

/** a node that cites a traced node, directly or through other citing nodes; ENG03's `backlinks.ts` shape */
export interface CitingNode {
  /** state-root-relative path of the document holding the citing node */
  readonly path: string;
  /** ref of the citing node, or of the nearest node above it that has one; absent for prose under a heading */
  readonly ref?: string;
  /** node type of the citing node, or of the prose block that holds the citation when no node above has a ref */
  readonly type?: string;
  /** heading the citation sits under, named only when no node has a ref */
  readonly section?: string;
  /** the ref it reaches: a traced node at depth 1, a citing node of the previous hop beyond */
  readonly cites: string;
  /** hops from the traced node; 1 is a direct citation */
  readonly depth: number;
  /** where a holder without a ref sits: its path from the document root */
  readonly at?: readonly (string | number)[];
  /** names the holder across documents: `<path>#<ref>`, or `<path>@<node path>` for prose */
  readonly key: string;
}

/** what a trace found, and what it could not read */
export interface Citations {
  /** the citing nodes in discovery order */
  readonly nodes: readonly CitingNode[];
  /** state-root-relative paths of documents that write a traced ref but do not parse, so their citations are unknown */
  readonly unreadable: readonly string[];
}

/** the back-link trace `state_find` owns, with its `citingNodes` signature */
export type CitingTrace = (session: StateSession, refs: readonly CitedNode[], depth: number) => Citations;

/** whether the session still holds the stream's lease, and for how long */
export type LeaseGrant =
  /** `isTaken` when this call took the lease, so another session may have written the stream since the call read it */
  | { readonly status: "held"; readonly token: string; readonly remainingMs: number; readonly isTaken?: true }
  | { readonly status: "lost"; readonly detail: string };

/** the stream tool's lease, which the engine asks about and renews but never owns */
export interface LeaseAccess {
  /** the lease as it stands */
  readonly status: (workId: string) => LeaseGrant;
  /** heartbeats the lease, extending it */
  readonly renew: (workId: string) => LeaseGrant;
}

/** who sends a write, as the server learns it from the harness */
/** a subagent without `agent` runs a type with no installed agent definition, so it owns no memory */
export type Caller = { readonly role: "main" } | { readonly role: "subagent"; readonly agent?: string };

/** what the write engine is handed rather than owning */
export interface UpdateDeps {
  /** Observe transaction inputs before lease acquisition for in-process replay reconciliation. */
  readonly staged?: (documents: ReadonlyMap<string, string>) => void;
  /** who sends the call; without one the engine writes nothing */
  readonly caller: Caller;
  /** the session's lease on a stream; the stream tool owns it */
  readonly lease: LeaseAccess;
  /** the back-link trace */
  readonly citing: CitingTrace;
  /** a test seam replacing the lease-verified writer; the server never passes it, so every write checks the lease */
  readonly writer?: (workDirectory: string, token: string) => StateWriter;
  /** the clock derived timestamps read */
  readonly now?: () => Date;
  /** collaborators a search item among the reads needs, as `state_find` takes them */
  readonly read?: StateReadOptions;
  /** set only by `state_stream` approve-plan, whose journal event records the approval it saved; the server never passes it, so no generic write carries an approval summary */
  readonly approval?: true;
  /** set only by `state_stream` submit, complete, and reopen, which check a phase move's gates before they write it; the server never passes it, so no generic write moves a lifecycle key (SEC-7) */
  readonly lifecycle?: true;
}

/** how a write ended */
export type StateUpdateStatus =
  | "ok"
  | "dry_run"
  | "stale"
  | "refused"
  | "not_found"
  | "parse_error"
  | "legacy_stream"
  | "lease_lost"
  | "write_failed"
  // the files landed, but what is on disk now is not what the call wrote
  | "unverified";

/** what a write returns: prose for the agent, and the outcome in machine form */
export interface StateUpdateResult {
  readonly unchanged?: boolean;
  readonly partial?: boolean;
  readonly readStatuses?: readonly string[];
  /** work IDs whose overview row the write leaves with no progress for longer than `STALE_DAYS` */
  readonly stale?: readonly string[];
  /** a condition the write passed but should not stay in, such as an overview over its soft limit */
  readonly warning?: string;
  readonly status: StateUpdateStatus;
  readonly text: string;
}

/** the largest state document in bytes, per `essential:references/output-manifest.md` */
export const DOCUMENT_LIMIT = Number(readFileSync(join(import.meta.dirname, "../document-limit.json"), "utf8"));

/** the global overview, one row per stream in `works/` */
const OVERVIEW = "overview.mdcx";

/** what shrinks an overview over its limit, per `essential:directions/stale-streams.md`; the overview never splits into child documents */
const OVERVIEW_ADVICE = "check stale streams for forgotten updates, such as merged pull requests, so they complete and archive; archive completed streams; park abandoned streams with state_stream park";

/** what shrinks a document over its limit, by kind, as `essential:references/output-manifest.md` tabulates; a size never refuses a write, it only warns with this advice */
const SIZE_ADVICE: Readonly<Partial<Record<DocumentKind, string>>> = {
  overview: OVERVIEW_ADVICE,
  // a call of only new events that would overflow a journal rolls them into a fresh segment together, so only one call's own events overflow one
  journal: "send fewer events per call",
  // evidence rolls per node, so only one node larger than the limit by itself leaves a segment past it
  "evidence-log": "shorten the evidence or move its detail to an artifact it cites",
  "review-area": "close or condense fixed and skipped findings, or split the area",
  discovery: "condense resolved rows into one summary row pointing at the saved brief",
  memory: "archive stale claims or move detail to topics/",
};

/** what keeps a journal under its limit when the call did not roll it, because it also edited earlier events */
const UNROLLED_JOURNAL_ADVICE = "send new events in a call of their own, which rolls them into a segment";

/** what keeps a journal past its limit from growing when the call only edited its events, which never roll */
const EDITED_JOURNAL_ADVICE = "shorten what the call writes to its events";

/** what shrinks a document of a kind `SIZE_ADVICE` does not name */
const CHILD_ADVICE = "move content to a child document under state/";

/** the most ops one call carries: a real handover writes a few dozen, so a hundred never binds a legitimate call */
export const OP_LIMIT = 100;

/** the most bytes of ops one call carries: the largest real stream's whole `state.mdcx` is ~73 KB, so a legitimate call never nears it */
const INPUT_LIMIT = 262_144;

/** the lease time a commit needs: each of its writes renews a lease whose heartbeat has aged, so a minute only has to cover one write stalled on a slow network volume */
const LEASE_MARGIN_MS = 60_000;

/** the most lines an agent memory keeps, per `essential:templates/memory.md`; past it a write warns */
const MEMORY_LINE_LIMIT = 150;

/** links the citing trace follows: a reply names what a change touches directly; `state_find` traces further on request */
const CITING_DEPTH = 1;

/** citers a reply names one per line: past three, one counted line keeps a widely cited node from flooding the reply */
const CITER_LINES = 3;

/** what next runnable shows of a task the change line already names: where it works and what it must meet, which that line never states */
const NAMED_TASK_FIELDS: readonly string[] = ["targets", "acceptance"];

/** what next runnable shows of any other task */
const TASK_FIELDS: readonly string[] = ["status", "summary", "acceptance", "targets", "owner"];

/** keys a node input carries beside its attributes; an attribute of the same name would collide with the node's own */
const NODE_KEYS: ReadonlySet<string> = new Set(["kind", "type", "ref", "form"]);

/** kinds this tool never writes, with the route that owns them */
const REFUSED_KINDS: Readonly<Partial<Record<DocumentKind, string>>> = {
  plan: "plan changes only through essential:plan and state_stream approve-plan",
  charter: "charter changes only through essential:plan and state_stream approve-plan",
  history: "history is read-only",
};

/** kinds whose nodes are a record that only grows: per `essential:references/approvals.md` a newer node supersedes an older one and none is edited, and approval nodes link actors */
const LEDGER_KINDS: ReadonlySet<DocumentKind> = new Set(["approvals", "actors"]);

/** kinds whose approval only `state_stream approve-plan` records, since nothing checks an appended node for the user's receipt */
const ROUTED_SUBJECTS: ReadonlySet<DocumentKind> = new Set(["plan", "charter"]);

/** a stream's lifecycle, as a front-matter key or a node type, which no generic op writes (SEC-7); `essential:references/state-tools.md` names the routes that move it */
const LIFECYCLE_KEYS: ReadonlySet<string> = new Set(["phase", "completion", "submission", "parking"]);

/** the summary approve-plan journals, `Approved plan <sha256> (approval <marker>)`, which marks an approval as journaled */
const APPROVAL_SUMMARY = /^Approved plan [0-9a-f]{64} \(/;

/** characters that render as nothing, so a summary carrying them reads as the approval form */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

/** front-matter keys only the tools write: identity, and what the engine derives */
const ENGINE_KEYS: ReadonlySet<string> = new Set([
  "workId",
  "kind",
  "type",
  "schema",
  "stateRevision",
  "planRevision",
  "updated",
  "writtenUnder",
  "segments",
  "agent",
]);

/** the derived counts of one review area summary */
const COUNTS = ["open", "fixed", "acknowledged", "deferred", "skipped", "closed", "outstanding"] as const;

/** kinds with many files that an op still never creates, with the reason */
const CAUSAL_KEYS: ReadonlySet<string> = new Set(["affects", "invalidates", "preserves", "supersedes"]);

const UNCREATED_KINDS: Readonly<Partial<Record<DocumentKind, string>>> = {
  journal: "journal segments are opened by the tools when a journal fills",
  "evidence-log": "evidence segments and their index are opened by the tools when evidence is recorded",
  decision: "decisions are written by decide, which records their event and runs the sweep an acceptance calls for; use {decide: <slug>, headline, decision, rationale, provenance}",
};

/** one segment of a new file's slug: lowercase words joined by hyphens, so a slug never climbs out of its folder */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** a document kind kept as an index in `state/` and numbered segments beside it that roll at the size limit */
interface Family {
  readonly kind: "journal" | "evidence-log";
  /** the index's file name, which is also what segment names end with */
  readonly name: "journal" | "evidence";
  /** the heading a new segment opens with */
  readonly title: string;
}

/** the journal, whose new events roll into a segment once a call fills the current file */
const JOURNAL: Family = { kind: "journal", name: "journal", title: "# Journal" };

/** new evidence, kept out of the task registry per `essential:references/state-format.md` */
const EVIDENCE: Family = { kind: "evidence-log", name: "evidence", title: "# Evidence" };

/** the bytes a receipt hash the tools fill in adds to one locator: `, hash: mdcx-c1:sha256:` and 64 hex digits, with room for quoting */
const HASH_BYTES = 96;

/** a URI with a scheme, which is never fetched or hashed */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

const NOTHING_WRITTEN = "nothing written";

/** a document staged by the call */
interface Draft {
  readonly path: string;
  readonly kind: DocumentKind;
  /** bytes on disk before the call */
  readonly original: string;
  /** digest of the bytes the call read, undefined when the file was absent */
  readonly read: string | undefined;
  /** bytes after the ops so far */
  source: string;
  /** the parse of `source` a patch last returned, so the next step need not parse again */
  parsed?: { readonly source: string; readonly document: Mdcx<ParsedNamespace> };
  /** for a document a create op made: its bytes as created, which later ops build on */
  readonly created?: string;
}

/** what one op did, for the reply and the citing trace */
interface Applied {
  /** the position of the op of the call, 0-based */
  readonly index: number;
  /** the op that landed: the call's own, or one an intent stands for */
  readonly op: UpdateOp;
  readonly path: string;
  /** the ref it touched, when it addressed a node */
  readonly ref?: string;
  /** what it did, in words */
  readonly change: string;
  /** whether existing content changed or went, so its citers matter */
  readonly cites: boolean;
  /** whether it added a node */
  readonly added: boolean;
}

/** a reply that ends the call */
class Halt extends Error {
  constructor(public readonly result: StateUpdateResult) {
    super(result.text);
  }
}

/** the call's working set */
interface Call {
  readonly session: StateSession;
  readonly scope: string;
  readonly drafts: Map<string, Draft>;
  readonly applied: Applied[];
  /** derived rebuilds, in words */
  readonly derived: string[];
  /** attributes whose locators get their receipt hashes once every op has run */
  readonly fills: Fill[];
  /** `<path>#<ref>` of a node a journal roll moved → the segment it went to */
  readonly moved: Map<string, string>;
  /** a rolled journal → the segment its new events went to */
  readonly rolledInto: Map<string, string>;
  /** reply lines about what the call left out, such as a hash it would not compute */
  readonly notes: string[];
  /** conditions the write passed but should not stay in, which the status line carries */
  readonly warnings: string[];
  /** work IDs of the overview rows the write leaves stale, which the status line carries */
  stale: readonly string[];
  /** files a failed commit left written */
  readonly landed: string[];
  /** positions of ops whose new evidence the tools sent to a segment instead of the document the op names */
  readonly rerouted: Set<number>;
  /** position of an intent op → its label, which names an event it appended when the reply collapses what the event changed */
  readonly intents: Map<number, string>;
  readonly now: Date;
  /** the agent whose memory a lease-free call writes; undefined for a call under a stream's lease */
  readonly memory?: string;
  /** whether approve-plan sends the call, so its journal event may carry the approval summary */
  readonly approval: boolean;
  /** whether a `state_stream` phase move sends the call, so its ops may write the lifecycle keys */
  readonly lifecycle: boolean;
  /** the `<ref>.unblock` attributes the call's own ops set, which a status op leaves to them */
  readonly unblocks: ReadonlySet<string>;
}

/** attributes an op wrote whose locators need receipt hashes */
interface Fill {
  readonly path: string;
  /** the node, undefined for front matter */
  readonly ref?: string;
  readonly keys: readonly string[];
}

/**
 * applies a list of ops to state, all or none
 * @param root absolute state root
 * @param input the stream, document, ops, and whether to only preview
 * @param deps the lease, the citing trace, the writer, and the clock
 * @returns the reply and how the write ended
 */
export function stateUpdate(root: string, input: StateUpdateInput, deps: UpdateDeps): StateUpdateResult {
  const { result, call } = write(root, input, deps);
  // a verified or previewed write is read through its drafts, which are what disk holds or would hold; anything else reads disk
  const drafted = call !== undefined && (result.status === "ok" || result.status === "dry_run");
  const next = drafted && input.ops.some((op) => "finish" in op) ? guarded("next runnable", () => nextAfter(call, input, deps)) : undefined;
  const sections = next === undefined ? [] : [next];

  const readStatuses: string[] = [];
  if (input.read !== undefined && input.read.length > 0) {
    const session = drafted ? overlaySession(call.session, call.drafts) : openSession(root);

    sections.push(guarded("read", () => reads(session, input, suffixOf(result.status, call), deps, readStatuses)) as string);
  }

  return { ...result, ...(sections.length ? { text: [result.text, ...sections].join("\n") } : {}),
    ...(readStatuses.length ? { readStatuses } : {}),
    ...(call?.landed.length && result.status !== "ok" && result.status !== "unverified" ? { partial: true } : {}) };
}

/** a write staged but not committed, for a caller that commits it beside documents of its own in one transaction */
export interface StagedUpdate {
  readonly status: "staged";
  /** state-root-relative path → new source of each document the ops change */
  readonly documents: ReadonlyMap<string, string>;
  /** state-root-relative path → SHA-256 hex of the bytes the ops read, or `none`, which the transaction's writes verify */
  readonly expected: ReadonlyMap<string, string>;
  /** work IDs whose overview row the staged overview write leaves stale */
  readonly stale?: readonly string[];
  /** what the staged write should not stay in, such as an overview over its soft limit */
  readonly warning?: string;
}

/**
 * applies a list of ops as {@link stateUpdate} would and returns what it would write, writing nothing
 * @param root absolute state root
 * @param input the stream, document, and ops
 * @param deps the lease, the citing trace, the caller, and the clock
 * @returns the staged documents, or the reply of a call the engine refused
 */
export function stageUpdate(root: string, input: Omit<StateUpdateInput, "dryRun" | "read">, deps: UpdateDeps): StagedUpdate | StateUpdateResult {
  const { result, call } = write(root, { ...input, dryRun: true }, deps);

  if (result.status !== "dry_run" || call === undefined) return result;

  return {
    status: "staged",
    documents: stagedOf(call),
    expected: new Map(changedDrafts(call).map((draft) => [draft.path, draft.read ?? "none"])),
    ...(result.stale === undefined ? {} : { stale: result.stale }),
    ...(result.warning === undefined ? {} : { warning: result.warning }),
  };
}

/**
 * words which state the reads of a call saw
 * @param status how the write ended
 * @param call the working set, when the call opened one
 * @returns the suffix their headers carry
 */
function suffixOf(status: StateUpdateStatus, call: Call | undefined): string {
  if (status === "dry_run") return " (dry run)";

  if (status === "ok") return "";

  if (status === "unverified") return " (on disk, unverified)";

  return call !== undefined && call.landed.length > 0 ? " (partly written state)" : " (unwritten state)";
}

/**
 * renders a section of a reply whose outcome is already settled, so a failing render never loses that outcome
 * @param label what the section shows
 * @param render renders it
 * @returns the section, or one line saying it could not be rendered
 */
function guarded(label: string, render: () => string | undefined): string | undefined {
  try {
    return render();
  } catch (exception) {
    return `${label} not rendered: ${(exception as Error).message}`;
  }
}

/**
 * words what follows a finish: the tasks that can start now, unless a read of the call already lists them, else the next
 * action the call wrote
 * @param call the working set the write left
 * @param input the call
 * @param deps the collaborators a read needs
 * @returns the section, or undefined when a read of the call covers it
 */
function nextAfter(call: Call, input: StateUpdateInput, deps: UpdateDeps): string | undefined {
  const stream = loadDraft(call, `${call.scope}/state.mdcx`, "stream");
  const { runnable } = outlook(tasksOf(stream));

  // with no task to start, the next step is what the call wrote as the next action, in its words
  if (runnable.length === 0) return `next · ${String((rootOf(parsedOf(stream), "stream").node as NodeView).attributes?.nextAction)}`;

  if ((input.read ?? []).some((item) => "view" in item && item.view === "runnable")) return undefined;

  const session = overlaySession(call.session, call.drafts);
  // the change line states a task's status or summary only when an op of the call set it
  const named = (ref: string): boolean =>
    call.applied.some((applied) => applied.ref === ref && (applied.change.startsWith(`${ref}.status → `) || applied.change.startsWith(`${ref}.summary → `)));
  const groups = [
    { tasks: runnable.filter((task) => named(task.ref)), fields: NAMED_TASK_FIELDS },
    { tasks: runnable.filter((task) => !named(task.ref)), fields: TASK_FIELDS },
  ].filter(({ tasks }) => tasks.length > 0);
  const rendered = groups.map(
    ({ tasks, fields }) => readBatch(session, { stream: posix.basename(call.scope), items: [{ ref: tasks.map((task) => task.ref), fields }] }, deps.read ?? {}).text,
  );

  return `## next runnable\n${rendered.join("\n")}`;
}

/**
 * tells whether the ops so far left any task in a status other than the one it held on disk
 * @param draft the stream document
 * @returns whether a task's status moved
 */
function statusesMoved(draft: Draft): boolean {
  const before = new Map(select(parse(draft.original), { node: "state:task" }).map((match) => [match.node.ref, (match.node as NodeView).attributes?.status]));

  return tasksOf(draft).some((task) => before.get(task.ref) !== task.attributes?.status);
}

/**
 * lists a stream document's tasks as its draft stands
 * @param draft the stream document
 * @returns the task nodes in document order
 */
function tasksOf(draft: Draft): readonly (NodeView & { readonly ref: string })[] {
  return select(parsedOf(draft), { node: "state:task" })
    .map((match) => match.node as NodeView)
    .filter(isEntity);
}

/**
 * applies the ops and writes what they leave
 * @param root absolute state root
 * @param input the call
 * @param deps the lease, the citing trace, the writer, and the clock
 * @returns the reply, and the working set when the call got as far as opening one
 */
function write(root: string, input: StateUpdateInput, deps: UpdateDeps): { readonly result: StateUpdateResult; readonly call?: Call } {
  let call: Call | undefined;

  try {
    call = openCall(root, input, deps);

    applyOps(call, input);
    refuseMixed(call);

    rebuildDerived(call);
    fillHashes(call);
    checkLimits(call);

    // a memory belongs to no stream, so it has no stream graph to check; decoding it in applyOps is its whole check
    if (call.memory === undefined) checkGraph(call);

    const citing = citersOf(call, deps);
    const header = headerOf(call, input);

    if (input.dryRun === true) return { result: flagged(call, { status: "dry_run", text: reply(`dry run · would write · ${header}`, call, citing) }), call };

    const success = reply(`ok · ${header}`, call, citing);

    return { result: flagged(call, call.memory === undefined ? commit(call, deps, success, readKeys(call, input)) : commitMemory(call, success, readKeys(call, input))), call };
  } catch (exception) {
    if (exception instanceof Halt) return { result: exception.result, ...(call === undefined ? {} : { call }) };

    throw exception;
  }
}

/**
 * carries the call's stale rows and warnings on a write that landed or would land; a write that did not land has
 * nothing to flag
 * @param call the working set
 * @param result how the write ended
 * @returns the result, with its stale rows and warning when it has them
 */
function flagged(call: Call, result: StateUpdateResult): StateUpdateResult {
  if (result.status !== "ok" && result.status !== "dry_run" && result.status !== "unverified") return result;

  return {
    ...result,
    ...(call.stale.length > 0 ? { stale: call.stale } : {}),
    ...(call.warnings.length > 0 ? { warning: call.warnings.join(" | ") } : {}),
  };
}

/**
 * runs the reads of a call, each under its own section, so a failing read never fails the write
 * @param session the state the reads see
 * @param input the call, whose stream the reads default to
 * @param suffix what the headers add to say which state the reads saw
 * @param deps the collaborators a search needs
 * @returns the sections
 */
function reads(session: StateSession, input: StateUpdateInput, suffix: string, deps: UpdateDeps, statuses: string[]): string {
  const memory = input.stream === undefined ? input.agent : undefined;
  const items = (input.read ?? []).map((item, index) => ({
    // with no stream, a read naming no document reads the memory the call wrote
    ...(memory === undefined || "find" in item || item.doc !== undefined || item.stream !== undefined ? {} : { doc: "memory", agent: memory }),
    ...item,
    label: `${typeof item.label === "string" && item.label !== "" ? item.label : `read ${index + 1}`}${suffix}`,
  })) as readonly ReadItem[];
  const [only] = items;

  try {
    const batch = readBatch(session, { ...(input.stream === undefined ? {} : { stream: input.stream }), items }, deps.read ?? {});

    statuses.push(...(batch.results?.map(item => item.status) ?? [batch.status]));
    // a batch of one, or one refused whole, carries no section header of its own
    return items.length === 1 || batch.results === undefined
      ? `## ${items.length === 1 ? (only?.label as string) : `read${suffix}`}${batch.status === "ok" ? "" : ` · ${batch.status}`}\n${batch.text}`
      : batch.text;
  } catch (exception) {
    statuses.push("failed");
    return `## read${suffix} · failed\n${(exception as Error).message}`;
  }
}

/**
 * checks the call can start and opens its working set
 * @param root absolute state root
 * @param input the call
 * @param deps the clock
 * @returns the working set
 */
function openCall(root: string, input: StateUpdateInput, deps: UpdateDeps): Call {
  // the server names the caller, never the call, so a missing one is a server that did not say who writes
  if ((deps.caller as Caller | undefined) === undefined) throw new Halt({ status: "refused", text: `refused · ${NOTHING_WRITTEN}: no caller names who sends this write` });

  if (input.ops.length === 0) throw new Halt({ status: "refused", text: "refused · no ops" });

  // a phase move adds its own ops to the caller's, which staging them has already counted
  if (input.ops.length > OP_LIMIT && deps.lifecycle !== true) {
    throw new Halt({ status: "refused", text: `refused · ${input.ops.length} ops; a call carries at most ${OP_LIMIT}` });
  }

  const inputBytes = byteLength(JSON.stringify(input.ops));

  if (inputBytes > INPUT_LIMIT) {
    throw new Halt({ status: "refused", text: `refused · the ops are ${grouped(inputBytes)} bytes; a call carries at most ${grouped(INPUT_LIMIT)}` });
  }

  // the agent names a folder, so it is checked before any path is built from it
  if (input.agent !== undefined && !SLUG.test(input.agent)) {
    throw new Halt({ status: "refused", text: `refused · agent '${input.agent}' is not a slug (lowercase words joined by hyphens)` });
  }

  const named = input.agent === undefined ? undefined : input.ops.map((op) => documentOf(op, input)).find((target) => target.kind === "memory" && target.slug !== input.agent);

  if (named !== undefined) throw new Halt({ status: "refused", text: `refused · ${named.byPath === true ? "memory path" : "slug"} names agent ${String(named.slug)} but the call names agent ${String(input.agent)}` });

  const refusal = callerRefusal(deps.caller, input);

  if (refusal !== undefined) throw new Halt({ status: "refused", text: `refused · ${refusal}` });

  if (input.stream === undefined && input.agent !== undefined) return openMemory(root, input, input.agent, deps);

  if (input.stream === undefined) {
    throw new Halt({ status: "refused", text: "refused · pass stream: writes hold that stream's lease" });
  }

  const session = openSession(root);
  const resolved = resolveScope(session, input.stream);

  if ("invalid" in resolved) throw new Halt({ status: "refused", text: `refused · ${resolved.invalid}` });

  if ("known" in resolved) {
    throw new Halt({ status: "not_found", text: `no stream '${input.stream}'. Streams: ${resolved.known.join(", ") || "none"}` });
  }

  if (resolved.scope.startsWith("archive/")) {
    throw new Halt({ status: "refused", text: `refused · ${posix.basename(resolved.scope)} is archived; archived streams are read-only` });
  }

  const legacy = legacyPredecessor(root, `${resolved.scope}/state.mdcx`);

  if (legacy !== undefined) {
    throw new Halt({ status: "legacy_stream", text: `legacy Markdown stream: ${legacyStreamIssue(legacy).message}` });
  }

  return callOf(session, resolved.scope, input.ops, deps);
}

/**
 * opens the working set of a call that writes one agent's memory without a lease, per `essential:references/state-systems.md`
 * @param root absolute state root
 * @param input the call
 * @param agent the agent, already checked as a slug
 * @param deps the clock
 * @returns the working set
 */
function openMemory(root: string, input: StateUpdateInput, agent: string, deps: UpdateDeps): Call {
  // the memory route takes no lease, so nothing else may ride it
  if (!input.ops.every((op) => targetsMemory(op, input, agent))) throw new Halt({ status: "refused", text: "refused · write memory in its own call" });

  const hazard = memoryHazard(root, agent);

  if (hazard !== undefined) throw new Halt({ status: "refused", text: `refused · ${NOTHING_WRITTEN}: ${hazard}` });

  return { ...callOf(openSession(root), posix.dirname(memoryPath(agent)), input.ops, deps), memory: agent };
}

/**
 * opens an empty working set
 * @param session the state root
 * @param scope the folder the call writes in
 * @param ops the call's ops
 * @param deps the clock
 * @returns the working set
 */
function callOf(session: StateSession, scope: string, ops: StateUpdateInput["ops"], deps: UpdateDeps): Call {
  return {
    session,
    scope,
    drafts: new Map(),
    applied: [],
    derived: [],
    fills: [],
    moved: new Map(),
    rolledInto: new Map(),
    notes: [],
    warnings: [],
    stale: [],
    landed: [],
    rerouted: new Set(),
    intents: new Map(),
    now: deps.now?.() ?? new Date(),
    approval: deps.approval === true,
    lifecycle: deps.lifecycle === true,
    unblocks: new Set(ops.flatMap((op) => ("set" in op && op.set.endsWith(".unblock") ? [op.set] : []))),
  };
}

/**
 * names an agent's memory document
 * @param agent the agent, a slug
 * @returns its state-root-relative path
 */
function memoryPath(agent: string): string {
  return `memories/${agent}/MEMORY.mdcx`;
}

/**
 * tells whether an op writes an agent's memory and nothing else
 * @param op the op
 * @param input the call, whose document and slug an op without its own takes
 * @param agent the agent
 * @returns true for an op on that agent's memory
 */
function targetsMemory(op: UpdateOp, input: StateUpdateInput, agent: string): boolean {
  const target = documentOf(op, input);

  return target.kind === "memory" && target.slug === agent;
}

/** the document an op writes, as the op and its call name it */
interface OpDocument {
  /** a kind or a path, as `state_read` takes it */
  readonly doc: string;
  /** the kind the document is, or `doc` as written when it names none the tools know */
  readonly kind: string;
  /** picks one file of a kind that has several; for a memory, the agent it belongs to */
  readonly slug?: string;
  /** whether `slug` was read from a path rather than given as a slug */
  readonly byPath?: true;
}

/**
 * derives the document an op writes from the op and its call alone, before any disk access; every rule that reads
 * which document an op writes, the caller's included, takes it from here
 * @param op the op
 * @param input the call, whose document and slug an op without its own takes
 * @returns the document
 */
function documentOf(op: UpdateOp, input: StateUpdateInput): OpDocument {
  // every intent edits the stream
  if (isIntent(op)) return { doc: "stream", kind: "stream" };

  // the agent picks a memory, never a file of another kind
  const agentOf = (kind: string): string | undefined => (kind === "memory" ? input.agent : undefined);

  if ("create" in op) {
    const slug = op.slug ?? agentOf(op.create);

    return { doc: op.create, kind: op.create, ...(slug === undefined ? {} : { slug }) };
  }

  // with an agent and no stream, the call writes that agent's memory
  const doc = op.doc ?? input.doc ?? (input.stream === undefined && input.agent !== undefined ? "memory" : "stream");

  if (!doc.includes("/") && !doc.endsWith(".mdcx")) {
    const slug = op.slug ?? input.slug ?? agentOf(doc);

    return { doc, kind: doc, ...(slug === undefined ? {} : { slug }) };
  }

  const file = doc.endsWith(".mdcx") ? doc : `${doc}.mdcx`;
  const scope = input.stream === undefined ? undefined : `works/${input.stream.replace(/^(?:works|archive)\//, "")}`;
  const candidates = [...(scope === undefined ? [] : [posix.normalize(posix.join(scope, file))]), posix.normalize(file)];
  const found = candidates.map((path) => ({ path, kind: kindForPath(path) })).find(({ kind }) => kind !== undefined);

  if (found === undefined) return { doc, kind: doc };

  // a path names its own file, so a memory's agent is its folder
  const slug = found.kind === "memory" ? slugOf("memory", found.path) : (op.slug ?? input.slug);

  return { doc, kind: found.kind as string, byPath: true, ...(slug === undefined ? {} : { slug }) };
}

/**
 * words why an agent's memory cannot be written safely: a lease-free write must land inside the state root, so no
 * folder on the way and not the file itself may be a symbolic link, and each must be what its place calls for
 * @param root absolute state root
 * @param agent the agent
 * @returns the hazard, or undefined when the path is safe to write
 */
function memoryHazard(root: string, agent: string): string | undefined {
  const path = memoryPath(agent);
  const segments = path.split("/");

  for (const [position] of segments.entries()) {
    const prefix = segments.slice(0, position + 1).join("/");
    const entry = lstatSync(join(root, prefix), { throwIfNoEntry: false });

    // what is absent is created as a plain folder or file
    if (entry === undefined) return undefined;

    if (entry.isSymbolicLink()) return `${prefix} is a symbolic link; a memory is written only inside the state root`;

    const file = position === segments.length - 1;

    if (file ? !entry.isFile() : !entry.isDirectory()) return `${prefix} is not a ${file ? "regular file" : "folder"}`;
  }

  return isContained(root, path) ? undefined : `${path} resolves outside the state root`;
}

/**
 * refuses a call under a stream's lease that writes a memory beside other documents: a memory is written in its own call
 * @param call the working set
 */
function refuseMixed(call: Call): void {
  const isMemory = new Set(call.applied.map((applied) => (call.drafts.get(applied.path) as Draft).kind === "memory"));

  if (isMemory.size > 1) throw new Halt({ status: "refused", text: "refused · write memory in its own call" });
}

/**
 * words why the caller may not send a call: the main agent writes everything the tool allows, and a subagent nothing
 * but its own memory, per `essential:references/state-systems.md`
 * @param caller who sends the call
 * @param input the call
 * @returns the refusal, or undefined when the caller may send every op
 */
function callerRefusal(caller: Caller, input: StateUpdateInput): string | undefined {
  if (caller.role === "main") return undefined;

  // a subagent writes its own memory alone, which takes no lease
  const agent = caller.agent;
  // a subagent whose type has no installed agent definition owns no memory
  const own = input.stream === undefined && agent !== undefined && input.agent === agent;
  const denied = input.ops.find((op) => !own || !targetsMemory(op, input, agent ?? ""));

  return denied === undefined ? undefined : subagentWriteRefusal(kindNamed(denied, input));
}

/**
 * names the kind of document an op writes from the op alone, so a refusal can name it before any disk access
 * @param op the op
 * @param input the call, whose document an op without its own defaults to
 * @returns the kind, or the document as written when it names no kind
 */
function kindNamed(op: UpdateOp, input: StateUpdateInput): string {
  return documentOf(op, input).kind;
}

/** consecutive ops on one document, planned against one parse and applied in one patch */
interface Run {
  readonly draft: Draft;
  /** the parse every op of the run is planned against */
  readonly document: Mdcx<ParsedNamespace>;
  readonly planned: Planned[];
  /** refs an op of the run inserted, removed, or edited the text of, which a later op cannot plan against the run's parse */
  readonly reshaped: Set<string>;
  /** `<ref>.<attribute>` or `@<attribute>` an op of the run set, which a second set or an `expect` must see written */
  readonly keys: Set<string>;
  /** where the run's ops edit the source */
  readonly footprints: Footprint[];
}

/** one op planned against its run's parse */
interface Planned {
  readonly op: UpdateOp;
  readonly index: number;
  readonly step: Step;
}

/** the source an edit touches: a node it rewrites or an attribute it sets, or the place it inserts at */
type Footprint =
  | { readonly kind: "rewrite" | "set"; readonly start: number; readonly end: number }
  | { readonly kind: "insert"; readonly offset: number; readonly place: string };

/**
 * stages every op, each document's consecutive ops planned against one parse and applied in one patch, then checks each
 * document once; a failure names the first op that fails when the ops are applied one at a time
 * @param call the working set
 * @param input the call
 */
function applyOps(call: Call, input: StateUpdateInput): void {
  let run: Run | undefined;

  try {
    input.ops.forEach((op, index) => {
      if (isIntent(op)) {
        run = flush(call, run);
        intend(call, op, index);

        return;
      }

      if ("create" in op) {
        run = flush(call, run);
        create(call, op, index);

        return;
      }

      const { doc, slug } = documentOf(op, input);
      if (isNewEvidence(call, op, doc, slug)) {
        // the segment is measured with every earlier op applied
        run = flush(call, run);

        const routed = routedEvidence(call, op, doc, slug, index);

        run = joinRun(call, run, routed.draft, routed.op, index);

        return;
      }

      run = joinRun(call, run, draftOf(call, doc, slug), op, index);
    });
    flush(call, run);
    deriveNext(call, input);
  } catch (exception) {
    if (!(exception instanceof Halt)) throw exception;

    // an earlier op's failure wins, as it did when every op was checked on its own
    settle(call, input);

    throw exception;
  }

  settle(call, input);
}

/**
 * plans an op into the run on its document, starting a new run when the op edits another document or needs the run's result
 * @param call the working set
 * @param run the current run
 * @param draft the op's document
 * @param op the op
 * @param index its position
 * @returns the run now holding the op
 */
function joinRun(call: Call, run: Run | undefined, draft: Draft, op: UpdateOp, index: number): Run {
  return place(call, run?.draft === draft && !reshapes(run, op) ? run : (flush(call, run, draft) as Run), op, index);
}

/**
 * tells whether an op adds an evidence node to the stream's registry or to any evidence-log document, which the tools
 * send to the current evidence segment instead
 * @param call the working set
 * @param op the op
 * @param doc the document it names
 * @param slug the file of a kind that has several
 * @returns true for an append or insert of `state:evidence` into `state.mdcx` or an evidence-log document
 */
function isNewEvidence(call: Call, op: UpdateOp, doc: string, slug: string | undefined): boolean {
  const node = "append" in op ? op.append : "insert" in op ? op.insert : undefined;

  if (node === undefined) return false;

  // an evidence log holds only evidence, and the tools own which of its segments takes a new node
  if (doc === EVIDENCE.kind) return true;

  const path = node.type.replace(/^state:/, "") === "evidence" ? draftOf(call, doc, slug).path : undefined;

  return path !== undefined && (isRegistry(path) || kindForPath(path) === EVIDENCE.kind);
}

/**
 * sends a generic op's new evidence to the current segment: a ref any evidence node of the stream holds is refused, and
 * a path is rebased from the document the op names onto the segment, as an intent's is
 * @param call the working set
 * @param op the append or insert
 * @param doc the document it names
 * @param slug the file of a kind that has several
 * @param index its position
 * @returns the segment and the append it takes
 */
function routedEvidence(call: Call, op: UpdateOp, doc: string, slug: string | undefined, index: number): { readonly draft: Draft; readonly op: UpdateOp } {
  const node = ("append" in op ? op.append : (op as Extract<UpdateOp, { readonly insert: NodeInput }>).insert) as NodeInput;
  const holder = evidenceRefs(call).get(node.ref);

  if (holder !== undefined) {
    throw new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: ${node.ref} already names evidence in ${displayOf(call, holder)}; pick another ref`]));
  }

  // every evidence-log document sits in the stream's `state/` folder, which the segment shares
  const named = doc === EVIDENCE.kind ? `${call.scope}/state/${EVIDENCE.name}.mdcx` : draftOf(call, doc, slug).path;
  const folder = `${call.scope}/state`;
  const moved: NodeInput = node.attrs === undefined ? node : { ...node, attrs: rebasedUris(node.attrs, named, folder) as Readonly<Record<string, StateValue>> };
  const draft = evidenceHome(call, nodeBytes(call, moved, op, index), new Map());

  call.rerouted.add(index);

  return { draft, op: { doc: draft.path, append: moved } };
}

/**
 * rebases every relative uri in a value from one document's folder onto another's
 * @param value the value
 * @param from the document the uris are relative to
 * @param folder the folder of the document that will hold them
 * @returns the value with each uri rebased
 */
function rebasedUris(value: StateValue, from: string, folder: string): StateValue {
  if (Array.isArray(value)) return value.map((item: StateValue) => rebasedUris(item, from, folder));

  if (typeof value !== "object" || value === null) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, key === "uri" && typeof item === "string" ? rebased(item, from, folder) : rebasedUris(item, from, folder)]),
  );
}

/**
 * maps every evidence ref of the stream, in its registry and its evidence logs as this call leaves them, to its document
 * @param call the working set
 * @returns ref → state-root-relative path, the first document holding it winning
 */
function evidenceRefs(call: Call): ReadonlyMap<string, string> {
  const stream = `${call.scope}/state.mdcx`;
  const logs = [...new Set([...call.session.documents(call.scope), ...call.drafts.keys()])].filter((path) => kindForPath(path) === EVIDENCE.kind);
  const refs = new Map<string, string>();

  for (const [path, parsed] of [[stream, parsedOf(loadDraft(call, stream, "stream"))] as const, ...logs.map((path) => [path, parsedOf(loadDraft(call, path, EVIDENCE.kind))] as const)]) {
    for (const match of select(parsed, { node: "state:evidence" })) {
      if (match.node.ref !== undefined && !refs.has(match.node.ref)) refs.set(match.node.ref, path);
    }
  }

  return refs;
}

/**
 * writes the next action and owner once every op of the call has run, so they follow every roll-up; only a call that
 * finishes a task writes them. Per key, an explicit value wins over the derived one, and of the explicit ones the later
 * op's: a finish's `next`, which is written here, or a `set` of the key, which already wrote it
 * @param call the working set
 * @param input the call
 */
function deriveNext(call: Call, input: StateUpdateInput): void {
  const path = `${call.scope}/state.mdcx`;
  // any change of a task's status, by intent, sweep or generic set, can move the next step
  const moved = call.applied.findLast((applied) => applied.path === path && "set" in applied.op && !applied.op.set.startsWith("@") && applied.op.set.endsWith(".status"));
  const finished = input.ops.findLastIndex((op) => "finish" in op);

  if (finished < 0 && moved === undefined) return;

  const stream = loadDraft(call, path, "stream");
  // a status set that left every task as it stood moves nothing, so the call stays a no-op
  const index = Math.max(finished, moved !== undefined && statusesMoved(stream) ? moved.index : -1);

  if (index < 0) return;

  const root = (rootOf(parsedOf(stream), "stream").node as NodeView).attributes ?? {};
  const fields = { nextAction: "action", nextOwner: "owner" } as const;
  const next: { action?: string; owner?: string } = {};
  const setKeys = new Set<string>();

  for (const [key, field] of Object.entries(fields)) {
    const named = input.ops.findLastIndex((op) => "finish" in op && op.next?.[field] !== undefined);
    const set = call.applied.findLast((applied) => applied.path === stream.path && "set" in applied.op && applied.op.set === `@${key}` && !isIntent(input.ops[applied.index] as UpdateOp));

    if (set !== undefined && set.index > named) setKeys.add(`@${key}`);
    else if (named >= 0) next[field] = (input.ops[named] as Extract<IntentOp, { readonly finish: string }>).next?.[field];
  }

  // an owner is derived only with the action it owns, so an explicit action alone leaves the owner as it stood
  if ((setKeys.has("@nextAction") || next.action !== undefined) && next.owner === undefined) setKeys.add("@nextOwner");

  let run: Run | undefined;

  for (const op of nextOps(root, tasksOf(stream), next)) {
    if (!setKeys.has((op as Extract<UpdateOp, { readonly set: string }>).set)) run = joinRun(call, run, stream, op, index);
  }

  flush(call, run);
}

/**
 * stages an intent as the generic ops it stands for, planned against the stream as the ops before it left it
 * @param call the working set
 * @param op the intent
 * @param index its position
 */
function intend(call: Call, op: IntentOp, index: number): void {
  const stream = loadDraft(call, `${call.scope}/state.mdcx`, "stream");
  const plan = planIntent(intentState(call, stream, op, index), op);

  call.intents.set(index, labelOf(op));

  if ("refusal" in plan) {
    throw new Halt({ status: plan.status, text: refusedLines([`op ${index + 1} ${labelOf(op)}: ${plan.refusal}`]).text });
  }

  let run: Run | undefined;

  for (const generic of plan.ops) {
    if ("create" in generic) {
      run = flush(call, run);
      create(call, generic, index);
      continue;
    }

    const target = generic as OpTarget;

    run = joinRun(call, run, draftOf(call, target.doc ?? "stream", target.slug), generic, index);
  }

  flush(call, run);
  call.derived.push(...(plan.notes ?? []));
}

/**
 * reads the stream an intent is planned against
 * @param call the working set
 * @param stream the stream's draft
 * @returns the state
 */
function intentState(call: Call, stream: Draft, op: IntentOp, index: number): IntentState {
  const root = (rootOf(parsedOf(stream), "stream").node as NodeView).attributes ?? {};
  const pending = new Map<string, number>();
  // an intent may append several events, all planned before the first is applied
  let issued = 0;

  return {
    streamPath: stream.path,
    tasks: tasksOf(stream),
    evidence: evidenceRefs(call),
    event: () => {
      const [, at, sequence] = /^event-(\d+)-(\d+)$/.exec(eventRef(call, root.stateRevision)) as RegExpExecArray;

      issued += 1;

      return `event-${at}-${Number(sequence) + issued - 1}`;
    },
    evidenceHome: (node) => evidenceHome(call, nodeBytes(call, node, op as UpdateOp, index), pending).path,
    now: timestamp(call.now),
    revision: typeof root.stateRevision === "number" ? root.stateRevision : 0,
    phase: root.phase,
    read: (path) => call.drafts.get(path)?.source ?? call.session.content(path),
    list: (folder) => [...new Set([...call.session.documents(call.scope), ...call.drafts.keys()])].filter((path) => path.startsWith(`${folder}/`)),
  };
}

/**
 * assigns the next event ref, `event-<stateRevision>-<sequence>`, at the revision this call writes
 * @param call the working set
 * @param revision the stream's revision before the call
 * @returns the ref
 */
function eventRef(call: Call, revision: unknown): string {
  const at = (typeof revision === "number" ? revision : 0) + 1;

  return `event-${at}-${nextEventSequence(call.session, call.scope, at, new Map([...call.drafts.values()].map((draft) => [draft.path, draft.source])))}`;
}

/**
 * numbers a revision's next event after those every journal file of the stream holds, since a full journal continues in another file
 * @param session the open state root
 * @param scope the stream's folder
 * @param revision the revision the event carries
 * @param changed path → source of each document the write has already changed, read in place of the one on disk
 * @returns the sequence
 */
export function nextEventSequence(session: Pick<StateSession, "documents" | "content">, scope: string, revision: number, changed: ReadonlyMap<string, string> = new Map()): number {
  const pattern = new RegExp(`#event-${revision}-(\\d+)\\b`, "g");
  const journals = [...new Set([...session.documents(scope), ...changed.keys()])].filter((path) => kindForPath(path) === "journal");
  const taken = journals.flatMap((path) => [...(changed.get(path) ?? session.content(path) ?? "").matchAll(pattern)].map((match) => Number(match[1])));

  return Math.max(0, ...taken) + 1;
}

/**
 * plans an op into a run, cutting the run first when the op's edits meet an earlier op's
 * @param call the working set
 * @param run the run the op joins
 * @param op the op
 * @param index its position
 * @returns the run now holding the op
 */
function place(call: Call, run: Run, op: UpdateOp, index: number): Run {
  const planned = plan(call, run, op, index);
  const footprints = footprintsOf(planned.step);

  if (footprints.some((footprint) => run.footprints.some((earlier) => meets(footprint, earlier)))) {
    return place(call, flush(call, run, run.draft) as Run, op, index);
  }

  run.planned.push(planned);
  run.footprints.push(...footprints);
  refsOf(op).written.forEach((ref) => run.reshaped.add(ref));

  if ("set" in op) run.keys.add(op.set);

  return run;
}

/**
 * plans one op against its run's parse; a refusal first applies the run's earlier ops, so their own failures come first
 * @param call the working set
 * @param run the run
 * @param op the op
 * @param index its position
 * @returns the planned op
 */
function plan(call: Call, run: Run, op: UpdateOp, index: number): Planned {
  try {
    return { op, index, step: stepOf(call, run.draft, run.document, op, index) };
  } catch (exception) {
    if (exception instanceof Halt) flush(call, run);

    throw exception;
  }
}

/**
 * tells whether an op names a node an earlier op of the run inserted, removed, or edited the text of, or sets an
 * attribute the run already set, so it must be planned against the run's result
 * @param run the run
 * @param op the op
 * @returns true when the op needs a run of its own
 */
function reshapes(run: Run, op: UpdateOp): boolean {
  return refsOf(op).named.some((ref) => run.reshaped.has(ref)) || ("set" in op && run.keys.has(op.set));
}

/**
 * lists the refs an op names and those whose node it adds, removes, or edits the text of
 * @param op the op
 * @returns the refs
 */
function refsOf(op: UpdateOp): { readonly named: readonly string[]; readonly written: readonly string[] } {
  if ("set" in op) return { named: op.set.startsWith("@") ? [] : [op.set.slice(0, Math.max(op.set.indexOf("."), 0))], written: [] };

  if ("replace" in op) {
    const ref = op.replace.replace(/\.(?:body|text)$/, "");

    return { named: [ref], written: [ref] };
  }

  if ("insert" in op) return { named: [op.insert.ref, ...[op.before, op.after].filter((ref) => ref !== undefined)], written: [op.insert.ref] };

  if ("append" in op) return { named: [op.append.ref], written: [op.append.ref] };

  return "remove" in op ? { named: [op.remove], written: [op.remove] } : { named: [], written: [] };
}

/**
 * finds where a step's edits touch the source; a front-matter set touches only the front matter, which no node edit reaches
 * @param step the planned step
 * @returns the footprints
 */
function footprintsOf(step: Step): readonly Footprint[] {
  return step.edits.flatMap((edit): readonly Footprint[] => {
    const range = "range" in edit.target ? (edit.target as NodeMatch).range : undefined;
    const [start, end] = [range?.start.offset, range?.end.offset];

    // a target without offsets leaves the check to the patch, whose refusal replays the run op by op
    if (start === undefined || end === undefined || ((edit.target as NodeMatch).path.length === 0 && edit.action === "setAttribute")) return [];

    if (edit.action === "insert") {
      return [{ kind: "insert", offset: edit.position === "before" ? start : end, place: `${start}:${end}:${edit.position}:${step.mode ?? "anchor"}` }];
    }

    return [{ kind: edit.action === "setAttribute" ? "set" : "rewrite", start, end }];
  });
}

/**
 * tells whether two edits of one run would meet: a rewritten node that another edit touches, or two inserts at one offset
 * that separate ops would not write side by side
 * @param footprint the later edit's
 * @param earlier an earlier edit's
 * @returns true when the later op needs a run of its own
 */
function meets(footprint: Footprint, earlier: Footprint): boolean {
  if (footprint.kind === "insert" && earlier.kind === "insert") return footprint.offset === earlier.offset && footprint.place !== earlier.place;

  if (footprint.kind === "insert" || earlier.kind === "insert") {
    const [point, span] = footprint.kind === "insert" ? [footprint, earlier] : [earlier as Extract<Footprint, { kind: "insert" }>, footprint];

    return span.kind === "rewrite" && span.start <= point.offset && point.offset <= span.end;
  }

  return (footprint.kind === "rewrite" || earlier.kind === "rewrite") && footprint.start < earlier.end && earlier.start < footprint.end;
}

/**
 * applies a run in one patch, replaying it op by op when the patch is refused so the refusal names its op
 * @param call the working set
 * @param run the run, absent before the first op
 * @param next the document the next run edits
 * @returns a new, empty run on that document
 */
function flush(call: Call, run: Run | undefined, next?: Draft): Run | undefined {
  if (run !== undefined && run.planned.length > 0) {
    try {
      const patched = patch(run.draft.source, combined(run));

      run.draft.source = patched.source;
      run.draft.parsed = { source: patched.source, document: patched.document };
      run.planned.forEach((planned) => record(call, run.draft, planned));
    } catch (exception) {
      if (exception instanceof Halt) throw exception;

      run.planned.forEach(({ op, index }) => applyOne(call, run.draft, op, index));
    } finally {
      run.planned.length = 0;
    }
  }

  return next === undefined
    ? undefined
    : { draft: next, document: parsedOf(next), planned: [], reshaped: new Set(), keys: new Set(), footprints: [] };
}

/**
 * joins a run's edits into one batch, writing the nodes ops insert at one place as one insert in the order the ops would leave them
 * @param run the run
 * @returns the edits
 */
function combined(run: Run): readonly PatchEdit[] {
  const edits: PatchEdit[] = [];
  const places = new Map<string, number>();

  for (const { step } of run.planned) {
    for (const edit of step.edits) {
      const [footprint] = footprintsOf({ ...step, edits: [edit] });
      const at = footprint?.kind === "insert" ? places.get(footprint.place) : undefined;

      if (footprint?.kind === "insert" && at === undefined) places.set(footprint.place, edits.length);

      if (at === undefined || edit.action !== "insert") {
        edits.push(edit);
        continue;
      }

      const earlier = edits[at] as Extract<PatchEdit, { readonly action: "insert" }>;
      const content = [earlier.content].flat() as NodeShape[];

      // each insert after an anchor lands next to it, ahead of what earlier ops put there
      edits[at] = { ...earlier, content: earlier.position === "after" && step.mode !== "end" ? [edit.content as NodeShape, ...content] : [...content, edit.content as NodeShape] };
    }
  }

  return edits;
}

/**
 * applies one op on its own, as a replay of a refused run does
 * @param call the working set
 * @param draft the document
 * @param op the op
 * @param index its position
 */
function applyOne(call: Call, draft: Draft, op: UpdateOp, index: number): void {
  record(call, draft, { op, index, step: applyStep(call, draft, op, index) });
}

/**
 * accounts for an op that landed in its draft
 * @param call the working set
 * @param draft the document
 * @param planned the op and its step
 */
function record(call: Call, draft: Draft, planned: Planned): void {
  call.applied.push({ index: planned.index, path: draft.path, op: planned.op, ...planned.step.applied });
  call.fills.push(...(planned.step.fills ?? []));
}

/**
 * checks each document the ops landed in once: it must decode; a failure replays that document's ops one at a time
 * from disk to name the first op that fails, and the earliest such op across documents wins
 * @param call the working set
 * @param input the call
 */
function settle(call: Call, input: StateUpdateInput): void {
  const failures = [...new Set(call.applied.map((applied) => applied.path))].flatMap((path) => {
    const draft = call.drafts.get(path) as Draft;

    if (decodeAnyDocument(draft.source, draft.kind, draft.path).status !== "invalid") return [];

    return [firstFailure(call, draft, call.applied.filter((applied) => applied.path === path), input)];
  });
  const [first] = failures.sort((left, right) => left.index - right.index);

  if (first !== undefined) throw new Halt(first.result);
}

/**
 * applies a document's ops from its bytes on disk one call op at a time, checking after each, to find the first that
 * fails; the generic ops an intent stands for are applied together, since the document passes through invalid states
 * between them, such as a finding set fixed before its evidence
 * @param call the working set
 * @param draft the document
 * @param applied its ops, in the order they landed
 * @param input the call
 * @returns the failing op's position and its refusal
 */
function firstFailure(
  call: Call,
  draft: Draft,
  applied: readonly Applied[],
  input: StateUpdateInput,
): { readonly index: number; readonly result: StateUpdateResult } {
  const scratch: Draft = { path: draft.path, kind: draft.kind, original: draft.original, read: draft.read, source: draft.created ?? draft.original };
  const issuesOf = (source: string): string | undefined => {
    const decoded = decodeAnyDocument(source, draft.kind, draft.path);

    return decoded.status === "invalid" ? decoded.issues.map((issue) => issue.message).join("; ") : undefined;
  };
  const labelAt = (index: number): string => `op ${index + 1} ${labelOf(input.ops[index] as UpdateOp)}`;

  for (const group of byCallOp(applied)) {
    const { index } = group[0] as Applied;

    try {
      // a create op's bytes are already the scratch's
      for (const { op } of group) if (!("create" in op)) applyStep(call, scratch, op, index);
    } catch (exception) {
      if (exception instanceof Halt) return { index, result: exception.result };

      throw exception;
    }

    const issues = issuesOf(scratch.source);

    if (issues !== undefined) return { index, result: refusedLines([`${labelAt(index)}: ${issues}`]) };
  }

  // the ops pass one at a time yet not together, which only their combined effect on the document explains
  const index = (applied.at(-1) as Applied).index;
  const issues = issuesOf(draft.source);

  if (issues === undefined) throw new Error(`${draft.path} decodes, so no op of it failed`);

  return { index, result: refusedLines([`${labelAt(index)}: ${issues}`]) };
}

/**
 * splits applied ops into runs of one call op each, keeping their order
 * @param applied the ops, in the order they landed
 * @returns consecutive ops sharing a call op's position
 */
function byCallOp(applied: readonly Applied[]): readonly (readonly Applied[])[] {
  return applied.reduce<Applied[][]>((groups, entry) => {
    const last = groups.at(-1);

    if (last?.[0]?.index === entry.index) last.push(entry);
    else groups.push([entry]);

    return groups;
  }, []);
}

/**
 * plans one op against a draft's current bytes and patches it in, without accounting for it
 * @param call the working set
 * @param draft the document
 * @param op the op
 * @param index its position
 * @returns the step it applied
 */
function applyStep(call: Call, draft: Draft, op: UpdateOp, index: number): Step {
  const document = parsedOf(draft);
  const step = stepOf(call, draft, document, op, index);

  try {
    const patched = patch(draft.source, step.edits);

    draft.source = patched.source;
    draft.parsed = { source: patched.source, document: patched.document };
  } catch (exception) {
    throw new Halt(patchFailure(call, draft, document, op, index, exception));
  }

  return step;
}

/**
 * stages a new document as a create op names it: a file of a kind that has many, or the absent file of a kind that has
 * one in this stream's folder
 * @param call the working set
 * @param op the op
 * @param index its position
 */
function create(call: Call, op: Extract<UpdateOp, { readonly create: string }>, index: number): void {
  const refuse = (reason: string): Halt => new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: ${reason}`]));
  const routed = REFUSED_KINDS[op.create as DocumentKind];

  if (routed !== undefined) throw new Halt({ status: "refused", text: `refused · ${routed}` });

  if (!Object.hasOwn(STATE_DOCUMENTS, op.create)) throw refuse(`unknown kind '${op.create}'. Kinds: ${Object.keys(STATE_DOCUMENTS).join(", ")}`);

  const kind = op.create as DocumentKind;
  const uncreated = UNCREATED_KINDS[kind];

  // an intent's own create, such as decide's, is the route the refusal names
  if (uncreated !== undefined && !call.intents.has(index)) throw refuse(uncreated);

  const single = singleFiles(call, kind);

  // the lease guards this stream's folder only, so a file elsewhere is never this call's to make
  if (single?.length === 0) throw refuse(`${kind} lives outside this stream's folder; create writes only under ${call.scope}/`);

  const inside = scopedPaths(call, kind).filter((pattern) => pattern.includes("*") && pattern.startsWith(`${call.scope}/`));

  // a lease-free call creates the memory it writes, which openMemory already matched to the call's agent
  const own = kind === "memory" && call.memory !== undefined ? memoryPath(call.memory) : undefined;

  if (single === undefined && own === undefined && inside.length === 0) throw refuse(`${kind} files live outside this stream's folder; create writes only under ${call.scope}/`);

  const path = own ?? (single === undefined ? slugged(kind, inside, op.slug, refuse) : singleFile({ call, kind, files: single, slug: op.slug, refuse }));

  if (call.drafts.has(path) || call.session.content(path) !== undefined || existsSync(join(call.session.root, path))) {
    throw refuse(`${displayOf(call, path)} already exists; edit it with doc: ${kind}${op.slug === undefined ? "" : `, slug: ${op.slug}`}`);
  }

  // the patcher cannot insert into a document with no children, so a started document that grows by appends must hold something first
  if (single !== undefined && op.body === undefined && (op.nodes ?? []).length === 0 && holdsNodes(kind)) {
    throw refuse(`${kind} starts with its first nodes or a title body; a document holding neither takes no appended node`);
  }

  const engine = Object.keys(op.attrs).find((key) => ENGINE_KEYS.has(key));

  if (engine !== undefined) throw refuse(`${engine} is written by the tools, never set by an op`);

  const attributes = { ...refuseHash(op.attrs, op, index), ...toolWritten(call, kind, refuse) };
  const nodes = op.nodes ?? [];
  const twice = nodes.find((node, position) => nodes.findIndex((other) => other.ref === node.ref) !== position);

  if (twice !== undefined) throw refuse(`${twice.ref} is given twice`);

  for (const node of nodes) refuseNodeKeys(kind, node, op, index);

  // a ledger's first nodes are held to what an append to it may add
  if (LEDGER_KINDS.has(kind)) for (const node of nodes) refuseLedgerNode({ kind, path }, node, refuse);

  if (kind === "stream") {
    // a child refines registry tasks and introduces none, per essential:references/state-format.md
    const registered = new Set(tasksOf(loadDraft(call, `${call.scope}/state.mdcx`, "stream")).map((task) => task.ref));
    const parent = op.attrs.parentTask;
    const introduced = nodes.find((node) => node.type.replace(/^state:/, "") === "task" && !registered.has(node.ref));

    if (typeof parent === "string" && !registered.has(parent)) throw refuse(`parentTask ${parent} is not a task in state.mdcx; a child stream document refines a registry task`);

    if (introduced !== undefined) throw refuse(`${introduced.ref} is not a task in state.mdcx; a child stream document cannot introduce a task absent from the root registry`);
  }

  // a body is checked as an inserted node's is, so it adds no MDCX structure
  for (const text of [op.body, ...nodes.map((node) => node.body)]) bodyNodes(text ?? "", op, index);

  const blocks = [
    ...(op.body === undefined ? [] : [{ prose: op.body }]),
    ...nodes.map((node) => ({
      type: node.type.replace(/^state:/, ""),
      ref: node.ref,
      attributes: node.attrs === undefined ? {} : refuseHash(node.attrs, op, index),
      ...(node.body === undefined ? {} : { body: node.body }),
    })),
  ];
  const source = encoded(kind, attributes, blocks, refuse);
  const draft: Draft = { path, kind, original: "", read: undefined, source, created: source };
  const located = (ref: string | undefined, values: Readonly<Record<string, StateValue>>): readonly Fill[] => {
    const keys = Object.keys(values).filter((key) => holdsUri(values[key]));

    return keys.length === 0 ? [] : [{ path, ...(ref === undefined ? {} : { ref }), keys }];
  };
  const fills = [...located(undefined, attributes), ...nodes.flatMap((node) => located(node.ref, node.attrs ?? {}))];

  call.drafts.set(path, draft);
  record(call, draft, { op, index, step: { edits: [], applied: { change: `+${displayOf(call, path)}`, cites: false, added: false }, fills } });
}

/**
 * lists a kind's path patterns with the stream folder filled in as the call's
 * @param call the working set
 * @param kind the kind
 * @returns its paths and patterns
 */
function scopedPaths(call: Call, kind: DocumentKind): readonly string[] {
  return STATE_DOCUMENTS[kind].paths.map((pattern) => pattern.replace(/^works\/\*\//, `${call.scope}/`));
}

/**
 * lists the files of a kind that has a fixed set of them, such as `discovery` or the record indexes, that sit in this stream's folder
 * @param call the working set
 * @param kind the kind
 * @returns the paths, empty when every file sits outside the folder, or undefined when the kind has a file per slug
 */
function singleFiles(call: Call, kind: DocumentKind): readonly string[] | undefined {
  const paths = scopedPaths(call, kind);

  return paths.some((path) => path.includes("*")) ? undefined : paths.filter((path) => path.startsWith(`${call.scope}/`));
}

/**
 * tells whether a kind's document takes state nodes under its root, rather than only prose
 * @param kind the kind
 * @returns whether it does
 */
function holdsNodes(kind: DocumentKind): boolean {
  const rules = STATE_DOCUMENTS[kind].nodes as Readonly<Record<string, { readonly children?: readonly { readonly node: readonly string[] }[] } | undefined>>;

  return (rules[STATE_DOCUMENTS[kind].root]?.children ?? []).some((child) => child.node.some((selector) => selector !== "common:*"));
}

/**
 * picks the file a create of a single-file kind starts
 * @param input the create to place
 * @param input.call the working set
 * @param input.kind the kind
 * @param input.files its files in this stream's folder
 * @param input.slug the slug the op gives, which only a kind with several files takes
 * @param input.refuse words a refusal
 * @returns the path
 */
function singleFile(input: { call: Call; kind: DocumentKind; files: readonly string[]; slug: string | undefined; refuse: (reason: string) => Halt }): string {
  const { call, kind, files, slug, refuse } = input;

  if (files.length === 1) {
    const only = files[0] as string;

    if (slug !== undefined) throw refuse(`${kind} has one file, ${displayOf(call, only)}; create it without slug`);

    return only;
  }

  const path = files.find((candidate) => posix.basename(candidate, ".mdcx") === slug);

  if (path === undefined) throw refuse(`${kind} is one of ${files.map((candidate) => posix.basename(candidate, ".mdcx")).join(", ")}; name it with slug`);

  return path;
}

/**
 * places a new file of a kind with many files by its slug
 * @param kind the kind
 * @param inside its path patterns inside the stream's folder
 * @param slug the slug the op gives
 * @param refuse words a refusal
 * @returns the path
 */
function slugged(kind: DocumentKind, inside: readonly string[], slug: string | undefined, refuse: (reason: string) => Halt): string {
  if (slug === undefined) throw refuse("name the new file with slug");

  if (!slug.split("/").every((segment) => SLUG.test(segment))) throw refuse(`slug '${slug}' is not lowercase words joined by hyphens`);

  const path = inside.map((pattern) => pathOf(pattern, slug)).find((candidate) => candidate !== undefined && kindForPath(candidate) === kind);

  if (path === undefined) throw refuse(`slug '${slug}' names no ${kind} file; ${kind} files live at ${inside.join(", ")}`);

  return path;
}

/**
 * writes the front-matter keys a created document's kind declares that only the tools write: the stream it belongs to,
 * the revision this call writes, and the time
 * @param call the working set
 * @param kind the created document's kind
 * @param refuse words a refusal of the create
 * @returns the keys and their values
 */
function toolWritten(call: Call, kind: DocumentKind, refuse: (reason: string) => Halt): Readonly<Record<string, StateValue>> {
  const declared = attributeNames(kind, STATE_DOCUMENTS[kind].root);
  const values: Readonly<Record<string, () => StateValue>> = {
    workId: () => posix.basename(call.scope),
    // stampRoots raises the registry's revision by one for the call, which a document the call creates is written under
    stateRevision: () => {
      const revision = (rootOf(parsedOf(loadDraft(call, `${call.scope}/state.mdcx`, "stream")), "stream").node as NodeView).attributes?.stateRevision;

      if (!Number.isInteger(revision)) throw refuse("state.mdcx has no stateRevision for the new document to be written under");

      return (revision as number) + 1;
    },
    updated: () => timestamp(call.now),
    agent: () => call.memory as string,
  };

  return Object.fromEntries(Object.entries(values).filter(([key]) => declared.includes(key)).map(([key, value]) => [key, value()]));
}

/**
 * lists the attributes a node type of a kind declares
 * @param kind the document kind
 * @param type the node type, such as `state:event`
 * @returns the attribute names, empty when the schema does not list them
 */
function attributeNames(kind: DocumentKind, type: string): readonly string[] {
  const nodes = STATE_DOCUMENTS[kind].nodes as Readonly<Record<string, { readonly attributes?: unknown } | undefined>>;

  return namesOf(nodes[type]?.attributes);
}

/**
 * reads the keys of an object schema, or of every object of a union
 * @param schema the schema
 * @returns the keys
 */
function namesOf(schema: unknown): readonly string[] {
  const { shape, options } = (schema ?? {}) as { readonly shape?: object; readonly options?: readonly unknown[] };

  if (shape !== undefined) return Object.keys(shape);

  return Array.isArray(options) ? [...new Set(options.flatMap(namesOf))] : [];
}

/**
 * fills a kind's path pattern with a slug, whose last segment names the file and whose earlier ones the folders above it
 * @param pattern the pattern, its stream folder already the call's
 * @param slug the slug
 * @returns the path, or undefined when the slug has more or fewer segments than the pattern has wildcards
 */
function pathOf(pattern: string, slug: string): string | undefined {
  const parts = slug.split("/");
  const segments = pattern.split("/");
  const wild = segments.filter((segment) => segment.includes("*")).length;
  const named = segments.at(-1)?.includes("*") === true;

  if (parts.length !== wild || segments.some((segment) => segment.includes("**"))) return undefined;

  let next = 0;

  return segments
    .map((segment, position) => {
      if (!segment.includes("*")) return segment;

      const part = parts[next++] as string;

      return named && position === segments.length - 1 ? `${part}.mdcx` : part;
    })
    .join("/");
}

/**
 * writes a new document, refusing what its kind does not accept
 * @param kind the kind
 * @param attributes the front matter after `kind`, `type` and `schema`
 * @param blocks the body: Markdown, then state nodes
 * @param refuse builds the op's refusal
 * @returns the source
 */
function encoded(kind: DocumentKind, attributes: Readonly<Record<string, StateValue>>, blocks: readonly object[], refuse: (reason: string) => Halt): string {
  try {
    return encodeDocument(kind, { attributes: { schema: "essential.state/v1", ...attributes }, blocks } as never);
  } catch (exception) {
    if (exception instanceof StateValidationFailure) throw refuse(exception.issues.map((issue) => issue.message).join("; "));

    throw exception;
  }
}

/**
 * parses a draft's current bytes, reusing the parse a patch returned for them
 * @param draft the document
 * @returns its parse
 */
function parsedOf(draft: Draft): Mdcx<ParsedNamespace> {
  if (draft.parsed?.source === draft.source) return draft.parsed.document;

  const document = parse(draft.source);

  draft.parsed = { source: draft.source, document };

  return document;
}

/** the edits one op makes and what it did */
interface Step {
  readonly edits: readonly PatchEdit[];
  readonly applied: Omit<Applied, "index" | "path" | "op">;
  /** attributes whose locators need receipt hashes once every op has run */
  readonly fills?: readonly Fill[];
  /** `end` for a node that goes at the end of a section or document, after whatever earlier ops put there */
  readonly mode?: "end";
}

/**
 * plans one op's edits against the document's current source
 * @param call the working set
 * @param draft the document
 * @param document its parse
 * @param op the op
 * @param index its position
 * @returns the edits and the op's account
 */
function stepOf(call: Call, draft: Draft, document: Mdcx<ParsedNamespace>, op: UpdateOp, index: number): Step {
  if (LEDGER_KINDS.has(draft.kind)) refuseLedgerEdit(draft, op, index);

  // only state_stream's phase moves and the start that moves a planned stream to working write a lifecycle key
  if (draft.kind === "stream" && !call.lifecycle && !startsWorking(call, op, index)) refuseLifecycleEdit(document, op, index);

  if (draft.kind === "journal" && !call.approval) refuseApprovalSummary(op, index);

  if ("set" in op) return setStep(call, draft, document, op, index);

  if ("replace" in op) {
    const ref = op.replace.replace(/\.(?:body|text)$/, "");
    const target = nodeOf(document, ref, index);

    return {
      edits: [{ action: "replaceText", target, search: op.old, replacement: op.new }],
      applied: { ref, change: `${ref} text edited`, cites: true, added: false },
    };
  }

  if ("insert" in op) return insertStep(draft, document, op, index);

  if ("append" in op) return appendStep(draft, document, op, index);

  if ("remove" in op) {
    return {
      edits: [{ action: "remove", target: nodeOf(document, op.remove, index) }],
      applied: { ref: op.remove, change: `-${op.remove}`, cites: true, added: false },
    };
  }

  throw new Halt(
    refusedLines([`op ${index + 1}: unsupported op; ops: set, replace, insert, append, remove, create, finish, start, record. See essential:references/state-tools.md`]),
  );
}

/**
 * refuses an op that would change what a ledger already records: a ledger takes a new node at its end and nothing else,
 * and an approval of a plan or a charter only through the route that checks the user's receipt
 * @param draft the ledger
 * @param op the op
 * @param index its position
 */
function refuseLedgerEdit(draft: Draft, op: UpdateOp, index: number): void {
  const refuse = (reason: string): Halt => new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: ${reason}`]));

  // a node placed before the end would read as older than nodes already recorded, and the newest node decides
  if (!("append" in op) || op.section !== undefined) {
    throw refuse(`${draft.kind} only grows: append a new node at its end; an existing node, its body, and the front matter never change`);
  }

  refuseLedgerNode(draft, op.append, refuse);
}

/**
 * refuses a node a ledger never takes, whether appended or written by the create that starts the ledger: a legacy approval,
 * or an approval of a plan or a charter, which only the route that checks the user's receipt records
 * @param draft the ledger's kind and path
 * @param node the node
 * @param refuse words a refusal
 */
function refuseLedgerNode(draft: Pick<Draft, "kind" | "path">, node: NodeInput, refuse: (reason: string) => Halt): void {
  if (draft.kind !== "approvals") return;

  const attributes = node.attrs ?? {};
  const { subject } = attributes;
  const uri = typeof subject === "object" && subject !== null && !Array.isArray(subject) ? (subject as Readonly<Record<string, StateValue>>).uri : undefined;

  // a legacy node approves whatever file a migrated document's origin names, so it could approve a plan or a charter by another name
  if (attributes.state === "legacy") throw refuse("a legacy approval records a migration, which the tools never run; append a requested, approved, rejected, or withdrawn node");

  // only an approval or a legacy node grants anything; a requested, rejected, or withdrawn node for a plan or a charter lets the user retract an approval through the tool
  if (typeof uri !== "string" || attributes.state !== "approved") return;

  // approvalOf resolves a subject as a locator and the reference as a link; neither may land on a plan or a charter
  const targets = [resolveLink(draft.path, uri), locatorTarget(draft.path, uri)].flatMap((resolved) => (resolved === undefined ? [] : [resolved.target]));

  if (targets.some((target) => { const kind = kindForPath(target); return kind !== undefined && ROUTED_SUBJECTS.has(kind); })) {
    throw refuse("plan and charter approvals change only through state_stream approve-plan");
  }
}

/**
 * tells whether an op is the phase move a start intent plans for a planned stream: an op the call sent itself never is,
 * since only an intent's own ops carry its position in `call.intents`
 * @param call the working set
 * @param op the op
 * @param index its position
 * @returns true for the intent's `@phase` → working
 */
function startsWorking(call: Call, op: UpdateOp, index: number): boolean {
  return call.intents.get(index)?.startsWith("start ") === true && "set" in op && op.set === "@phase" && op.to === "working";
}

/**
 * refuses a generic op on a stream's lifecycle: its phase, completion, and submission move only through `state_stream` (SEC-7)
 * @param document the stream document's parse
 * @param op the op
 * @param index its position
 */
function refuseLifecycleEdit(document: Mdcx<ParsedNamespace>, op: UpdateOp, index: number): void {
  const typeAt = (ref: string): string | undefined => {
    try {
      return (nodeOf(document, ref, index).node as NodeView).type;
    } catch {
      // a missing ref is the op's own refusal to give
      return undefined;
    }
  };
  const touched =
    "set" in op ? (op.set.startsWith("@") ? (LIFECYCLE_KEYS.has(op.set.slice(1)) ? op.set.slice(1) : undefined) : typeAt(op.set.slice(0, Math.max(op.set.indexOf("."), 0))))
    : "replace" in op ? typeAt(op.replace.split(".")[0] as string)
    : "remove" in op ? typeAt(op.remove)
    : "insert" in op ? op.insert.type.replace(/^state:/, "")
    : "append" in op ? op.append.type.replace(/^state:/, "")
    : undefined;

  if (touched !== undefined && LIFECYCLE_KEYS.has(touched)) {
    throw new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: a stream's ${touched} moves only through state_stream submit, complete, reopen, park, or unpark, or the first start of a planned stream`]));
  }
}

/**
 * refuses a journal event whose summary records a plan approval: approve-plan alone journals one, and it skips a save whose approval the journal already records
 * @param op the op
 * @param index its position
 */
function refuseApprovalSummary(op: UpdateOp, index: number): void {
  const node = "append" in op ? op.append : "insert" in op ? op.insert : undefined;
  const summary = node === undefined ? ("set" in op && op.set.endsWith(".summary") ? op.to : undefined) : node.type.replace(/^state:/, "") === "event" ? node.attrs?.summary : undefined;

  if (typeof summary === "string" && APPROVAL_SUMMARY.test(summary.normalize("NFKC").replace(INVISIBLE, ""))) {
    throw new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: an approved-plan summary is journaled only by state_stream approve-plan`]));
  }
}

/**
 * plans a `set`, refusing a stale `expect` and an agent-written hash
 * @param call the working set
 * @param draft the document
 * @param document its parse
 * @param op the op
 * @param index its position
 * @returns the edit and the op's account
 */
function setStep(
  call: Call,
  draft: Draft,
  document: Mdcx<ParsedNamespace>,
  op: Extract<UpdateOp, { readonly set: string }>,
  index: number,
): Step {
  const front = op.set.startsWith("@");
  const dot = op.set.indexOf(".");
  const ref = front ? undefined : op.set.slice(0, Math.max(dot, 0));
  const key = front ? op.set.slice(1) : op.set.slice(dot + 1);

  if (!front && (dot <= 0 || key === "")) {
    throw new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: name an attribute as <ref>.<attribute>`]));
  }

  const target = ref === undefined ? rootOf(document, draft.kind) : nodeOf(document, ref, index);
  const node = target.node as NodeView;
  const current = node.attributes?.[key];

  if (front ? ENGINE_KEYS.has(key) : node.type === "area-summary" && (COUNTS as readonly string[]).includes(key)) {
    throw new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: ${key} is written by the tools, never set by an op`]));
  }

  // every status move carries the event, and acceptance the sweep, essential:directions/decisions.md mandates, so only decide moves one
  if (front && draft.kind === "decision" && key === "status" && !call.intents.has(index)) {
    const slug = posix.basename(draft.path, ".mdcx");

    throw new Halt(
      refusedLines([
        `op ${index + 1} ${labelOf(op)}: a decision's status moves only through decide: {decide: ${slug}, status: accepted} or {decide: ${slug}, status: rejected} for a proposed one, or a successor's decide with supersedes: ${slug} to reverse an accepted one`,
      ]),
    );
  }

  // acceptance sweeps what affects and invalidates name, so editing them afterwards would claim a sweep that never ran
  if (front && draft.kind === "decision" && CAUSAL_KEYS.has(key) && !call.intents.has(index) && node.attributes?.status !== "proposed") {
    const slug = posix.basename(draft.path, ".mdcx");

    throw new Halt(
      refusedLines([
        `op ${index + 1} ${labelOf(op)}: ${key} is fixed once ${slug} leaves proposed; record the change as a successor's decide with supersedes: ${slug}`,
      ]),
    );
  }

  if ("expect" in op && !expected(current, op.expect)) {
    throw new Halt(stale(call, `op ${index + 1} ${labelOf(op)}: is ${shown(current)}, expected ${shown(op.expect)}`, target.node as NodeView));
  }

  const value = refuseHash(op.to, op, index);

  // null removes the attribute, as `expect` reads null for absent
  if (value === null) {
    return {
      edits: current === undefined ? [] : [{ action: "deleteAttribute", target, key }],
      applied: { ...(ref === undefined ? {} : { ref }), change: `${op.set.replace(/^@/, "")} → absent`, cites: ref !== undefined, added: false },
    };
  }

  // only a blocked task may hold a condition that unblocks it, so the op that ends the block ends that too
  const unblocked = node.type === "task" && key === "status" && value !== "blocked" && node.attributes?.unblock !== undefined && !call.unblocks.has(`${ref}.unblock`);

  return {
    edits: [{ action: "setAttribute", target, key, value: value as never }, ...(unblocked ? [{ action: "deleteAttribute", target, key: "unblock" } as const] : [])],
    ...(holdsUri(value) ? { fills: [{ path: draft.path, ...(ref === undefined ? {} : { ref }), keys: [key] }] } : {}),
    applied: {
      ...(ref === undefined ? {} : { ref }),
      change: `${op.set.replace(/^@/, "")} → ${shown(op.to)}${unblocked ? `, ${ref}.unblock → absent` : ""}`,
      cites: ref !== undefined,
      added: false,
    },
  };
}

/**
 * tells whether an attribute holds what an op expects, `null` standing for absent too
 * @param current the attribute as it stands
 * @param expect the value the agent read
 * @returns true when they agree
 */
function expected(current: unknown, expect: StateValue | undefined): boolean {
  return expect === null ? current === undefined || current === null : isDeepStrictEqual(current, expect);
}

/**
 * plans an `insert` beside a ref
 * @param draft the document
 * @param document its parse
 * @param op the op
 * @param index its position
 * @returns the edit and the op's account
 */
function insertStep(
  draft: Draft,
  document: Mdcx<ParsedNamespace>,
  op: Extract<UpdateOp, { readonly insert: NodeInput }>,
  index: number,
): Step {
  const anchor = op.before ?? op.after;

  if (anchor === undefined) throw new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: name before or after`]));

  const target = nodeOf(document, anchor, index);
  const { content, fills } = nodeShape(draft, document, op.insert, op, index);

  return {
    edits: [{ action: "insert", target, position: op.before === undefined ? "after" : "before", content }],
    applied: addedNode(op.insert.ref),
    fills,
  };
}

/**
 * plans an `append` at the end of a section or of the document
 * @param draft the document
 * @param document its parse
 * @param op the op
 * @param index its position
 * @returns the edit and the op's account
 */
function appendStep(
  draft: Draft,
  document: Mdcx<ParsedNamespace>,
  op: Extract<UpdateOp, { readonly append: NodeInput }>,
  index: number,
): Step {
  const { content, fills } = nodeShape(draft, document, op.append, op, index);

  if (op.section === undefined) {
    return {
      edits: [{ action: "insert", target: rootOf(document, draft.kind), position: "last", content }],
      applied: addedNode(op.append.ref),
      fills,
      mode: "end",
    };
  }

  const owned = select(document, { section: op.section });
  const [heading] = owned;

  if (heading === undefined) {
    const headings = select(document, { node: "common:heading" }).map((match) => bodyOf(match.node as NodeView));

    throw new Halt({
      status: "not_found",
      text: `refused · ${NOTHING_WRITTEN}\nop ${index + 1} ${labelOf(op)}: no section '${op.section}'. Headings: ${headings.join(", ")}`,
    });
  }

  const siblings = owned.filter((match) => match.path.length === heading.path.length);

  return {
    edits: [{ action: "insert", target: siblings.at(-1) as NodeMatch, position: "after", content }],
    applied: addedNode(op.append.ref),
    fills,
    mode: "end",
  };
}

/**
 * accounts for a node an op added
 * @param ref the new node's ref
 * @returns the account
 */
function addedNode(ref: string): Step["applied"] {
  return { ref, change: `+${ref}`, cites: false, added: true };
}

/**
 * builds the node an insert writes, refusing a ref already taken and an agent-written hash
 * @param draft the document
 * @param document its parse
 * @param input the node
 * @param op the op
 * @param index its position
 * @returns the node, and its attributes whose locators need receipt hashes
 */
function nodeShape(
  draft: Draft,
  document: Mdcx<ParsedNamespace>,
  input: NodeInput,
  op: UpdateOp,
  index: number,
): { readonly content: NodeShape; readonly fills: readonly Fill[] } {
  if (select(document, { ref: input.ref }).length > 0) {
    throw new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: ${input.ref} already exists`]));
  }

  refuseNodeKeys(draft.kind, input, op, index);

  const attributes = input.attrs === undefined ? undefined : refuseHash(input.attrs, op, index);

  const children = bodyNodes(input.body ?? "", op, index);

  const keys = Object.entries(attributes ?? {}).filter(([, value]) => holdsUri(value));

  return {
    content: {
      kind: "state",
      type: input.type.replace(/^state:/, ""),
      form: "block",
      ref: input.ref,
      ...(attributes === undefined ? {} : { attributes }),
      children,
    } as unknown as NodeShape,
    fills: keys.length === 0 ? [] : [{ path: draft.path, ref: input.ref, keys: keys.map(([key]) => key) }],
  };
}

/**
 * refuses a node input whose attributes take a name the node itself carries, naming the shape it accepts
 * @param kind the kind of the document the node goes in
 * @param input the node
 * @param op the op
 * @param index its position
 */
function refuseNodeKeys(kind: DocumentKind, input: NodeInput, op: UpdateOp, index: number): void {
  const clash = Object.keys(input.attrs ?? {}).find((key) => NODE_KEYS.has(key));

  if (clash === undefined) return;

  const type = `state:${input.type.replace(/^state:/, "")}`;
  const names = attributeNames(kind, type);
  const accepted = `send {type: "${input.type}", ref: "${input.ref}", attrs: {…}, body: "…"}`;

  throw new Halt(
    refusedLines([`op ${index + 1} ${labelOf(op)}: ${clash} names the node, not an attribute; ${accepted}${names.length === 0 ? "" : ` with ${type} attributes: ${names.join(", ")}`}`]),
  );
}

/** a node of a parsed body, as `json()` gives it */
interface BodyNode {
  readonly kind?: string;
  readonly children?: readonly BodyNode[];
}

/**
 * parses a node's body as Markdown, so its links are real links, refusing anything that would add MDCX structure
 * @param body the agent's Markdown
 * @param op the op
 * @param index its position
 * @returns the body's nodes
 */
function bodyNodes(body: string, op: UpdateOp, index: number): readonly BodyNode[] {
  if (body.trim() === "") return [];

  const refusal = refusedLines([
    `op ${index + 1} ${labelOf(op)}: body is Markdown; MDCX annotations, custom blocks and front matter are refused; put such text in a code block`,
  ]);
  const children = markdownOf(body);

  // a body that does not parse holds an MDCX marker without its block, such as a stray `;;` or an unclosed `{`
  if (children === undefined || /^\s*---\s*\n/.test(body) || children.some(isAnnotated)) throw new Halt(refusal);

  return children;
}

/**
 * parses a body on its own
 * @param body the agent's Markdown
 * @returns its top-level nodes, or undefined when it does not parse
 */
function markdownOf(body: string): readonly BodyNode[] | undefined {
  try {
    return (parse(body).json() as BodyNode).children ?? [];
  } catch (exception) {
    if (exception instanceof ParseError) return undefined;

    throw exception;
  }
}

/**
 * tells whether a body node or any node inside it is an MDCX annotation or custom block
 * @param node the node
 * @returns true when a namespace other than `common` appears
 */
function isAnnotated(node: BodyNode): boolean {
  return (node.kind !== undefined && node.kind !== "common") || (node.children ?? []).some(isAnnotated);
}

/**
 * finds the one node a ref names
 * @param document the parse
 * @param ref the ref
 * @param index the op's position
 * @returns the match
 */
function nodeOf(document: Mdcx<ParsedNamespace>, ref: string, index: number): NodeMatch {
  const matches = select(document, { ref });
  const [match] = matches;

  if (match === undefined) {
    const near = select(document, { node: "state:*" })
      .map((candidate) => (candidate.node as NodeView).ref)
      .find((candidate): candidate is string => candidate !== undefined && isTypo(ref, candidate));

    throw new Halt({
      status: "not_found",
      text: `refused · ${NOTHING_WRITTEN}\nop ${index + 1}: ${ref} not found${near === undefined ? "" : ` (did you mean ${near}?)`}`,
    });
  }

  if (matches.length > 1) throw new Halt(refusedLines([`op ${index + 1}: ${ref} names ${matches.length} nodes`]));

  return match;
}

/**
 * finds a document's root node
 * @param document the parse
 * @param kind the document kind, which is the root's type
 * @returns the match
 */
function rootOf(document: Mdcx<ParsedNamespace>, kind: DocumentKind): NodeMatch {
  return select(document, { node: `state:${kind}` }).find((match) => match.path.length === 0) as NodeMatch;
}

/**
 * loads, once per call, the document an op names
 * @param call the working set
 * @param doc the kind or path
 * @param slug the file of a kind that has several
 * @returns the staged document
 */
function draftOf(call: Call, doc: string, slug: string | undefined): Draft {
  const refusal = Object.hasOwn(REFUSED_KINDS, doc) ? REFUSED_KINDS[doc as DocumentKind] : undefined;

  if (refusal !== undefined) throw new Halt({ status: "refused", text: `refused · ${refusal}` });

  const created = [...call.drafts.values()].find(
    (draft) =>
      draft.created !== undefined &&
      (doc === draft.kind
        ? slug === slugOf(draft.kind, draft.path) || (slug === undefined && singleFiles(call, draft.kind)?.length === 1)
        : [doc, `${doc}.mdcx`].some((file) => [file, posix.join(call.scope, file)].includes(draft.path))),
  );

  if (created !== undefined) return created;

  const choice = chooseDocument(call.session, { doc, scope: call.scope, slug });

  if (choice.status === "legacy_stream") {
    throw new Halt({ status: "legacy_stream", text: `legacy Markdown stream: ${choice.issue.message}` });
  }

  if (choice.status === "missing") throw new Halt({ status: "not_found", text: `${choice.message}${startHint({ call, doc, slug })}` });

  if (choice.status === "listing") {
    const names = choice.paths.map((path) => basename(path, ".mdcx"));

    throw new Halt({ status: "not_found", text: `${choice.kind} names several documents; pass slug: ${names.join(", ")}` });
  }

  const routed = REFUSED_KINDS[choice.kind];

  if (routed !== undefined) throw new Halt({ status: "refused", text: `refused · ${routed}` });

  // new events go to the newest segment unless the op names a file
  const path = doc === "journal" && slug === undefined ? newestSegment(call, choice.path) : choice.path;


  return loadDraft(call, path, choice.kind);
}

/**
 * names the create op that starts an absent document an op addresses, when it is a single-file document of this stream
 * an op may create
 * @param address the document the op addresses
 * @param address.call the working set
 * @param address.doc the kind or path the op names
 * @param address.slug the file of a kind that has several
 * @returns `; start it with {create: …}`, or nothing when no create starts it
 */
function startHint(address: { call: Call; doc: string; slug: string | undefined }): string {
  const { call, doc, slug } = address;
  const named = Object.hasOwn(STATE_DOCUMENTS, doc) ? (doc as DocumentKind) : undefined;
  const file = doc.endsWith(".mdcx") ? doc : `${doc}.mdcx`;
  // a path names the document from the stream's folder or from the state root, as chooseDocument reads it
  const paths = named === undefined ? [posix.normalize(posix.join(call.scope, file)), posix.normalize(file)] : [];
  const kind = named ?? paths.map(kindForPath).find((candidate) => candidate !== undefined);

  if (kind === undefined || REFUSED_KINDS[kind] !== undefined || UNCREATED_KINDS[kind] !== undefined) return "";

  const files = singleFiles(call, kind) ?? [];
  const target = named === undefined ? paths.find((path) => files.includes(path)) : files.length === 1 ? files[0] : files.find((candidate) => posix.basename(candidate, ".mdcx") === slug);

  if (target === undefined) return "";

  return `; start it with {create: "${kind}"${files.length === 1 ? "" : `, slug: "${posix.basename(target, ".mdcx")}"`}, attrs: {…}${holdsNodes(kind) ? ", nodes: […]" : ""}}`;
}

/**
 * returns a document's draft, staging it from disk the first time; a document that does not parse refuses the call
 * @param call the working set
 * @param path state-root-relative path of a file that exists
 * @param kind its kind
 * @returns the staged document
 */
function loadDraft(call: Call, path: string, kind: DocumentKind): Draft {
  const staged = call.drafts.get(path);

  if (staged !== undefined) return staged;

  const loaded = call.session.load(path) as NonNullable<ReturnType<StateSession["load"]>>;

  if (isParseFailure(loaded)) {
    throw new Halt({ status: "parse_error", text: `${describeParseFailure(loaded)}; writes to it refused` });
  }

  return stage(call, path, kind);
}

/**
 * stages a document that parses, as it stands on disk
 * @param call the working set
 * @param path state-root-relative path
 * @param kind its kind
 * @returns the staged document
 */
function stage(call: Call, path: string, kind: DocumentKind): Draft {
  const original = call.session.content(path) as string;
  const draft: Draft = { path, kind, original, read: digest(original), source: original };

  call.drafts.set(path, draft);

  return draft;
}

/**
 * picks the journal file new events go to: the newest numbered segment, else the journal itself
 * @param call the working set
 * @param journal the stream's `state/journal.mdcx`
 * @returns the path
 */
function newestSegment(call: Call, journal: string): string {
  const [newest] = segmentsOf(call, JOURNAL).slice(-1);

  return newest === undefined ? journal : `${call.scope}/state/${newest}`;
}

/**
 * lists the stream's numbered segments of a family, on disk and opened by this call
 * @param call the working set
 * @param family the family
 * @returns their file names in order
 */
function segmentsOf(call: Call, family: Family): readonly string[] {
  const pattern = segmentPattern(family);

  return [...new Set([...call.session.documents(call.scope), ...call.drafts.keys()])]
    .filter((path) => path.startsWith(`${call.scope}/state/`))
    .map((path) => posix.basename(path))
    .filter((name) => pattern.test(name))
    .sort();
}

/**
 * matches a family's segment file names
 * @param family the family
 * @returns `<NNN>-<name>.mdcx`, capturing the number
 */
function segmentPattern(family: Family): RegExp {
  return new RegExp(`^(\\d{3})-${family.name}\\.mdcx$`);
}

/**
 * names the segment after the given ones
 * @param family the family
 * @param names segment file names already taken
 * @returns the next file name
 */
function nextSegment(family: Family, names: readonly string[]): string {
  const numbers = names.map((name) => Number(segmentPattern(family).exec(name)?.[1]));

  return `${String(Math.max(0, ...numbers) + 1).padStart(3, "0")}-${family.name}.mdcx`;
}

/**
 * picks the evidence segment new evidence goes to: the newest while it holds the node within the size limit, else a new
 * one, opening the index on first use; the newest is measured as it will be written, with the receipt hashes of what
 * earlier ops put in it, which are filled in only after every op has run
 * @param call the working set
 * @param bytes what the node adds, with its receipt hashes
 * @param pending bytes already routed to a segment by ops not yet applied
 * @returns the segment's draft
 */
function evidenceHome(call: Call, bytes: number, pending: Map<string, number>): Draft {
  const names = segmentsOf(call, EVIDENCE);
  const newest = names.at(-1);
  const current = newest === undefined ? undefined : loadDraft(call, `${call.scope}/state/${newest}`, "evidence-log");

  if (current !== undefined && byteLength(current.source) + unfilledHashes(call, current.path) + (pending.get(current.path) ?? 0) + bytes <= DOCUMENT_LIMIT) {
    pending.set(current.path, (pending.get(current.path) ?? 0) + bytes);

    return current;
  }

  const name = nextSegment(EVIDENCE, names);
  const path = `${call.scope}/state/${name}`;
  const index = `${call.scope}/state/${EVIDENCE.name}.mdcx`;
  const source = segmentSource(EVIDENCE, call.scope, []);
  const draft: Draft = { path, kind: EVIDENCE.kind, original: "", read: undefined, source, created: source };

  call.drafts.set(path, draft);
  pending.set(path, bytes);

  if (call.drafts.has(index) || call.session.content(index) !== undefined) {
    linkSegments(call, EVIDENCE, [name]);
    call.derived.push(`evidence rolled into state/${name}`);
  } else {
    const opened = segmentSource(EVIDENCE, call.scope, [], [name]);

    call.drafts.set(index, { path: index, kind: EVIDENCE.kind, original: "", read: undefined, source: opened, created: opened });
    call.derived.push(`state/${EVIDENCE.name}.mdcx opened with state/${name}`);
  }

  return draft;
}

/**
 * measures what a node adds to a segment, counting the receipt hashes the tools will fill in
 * @param call the working set
 * @param node the node
 * @param op the op that writes it
 * @param index its position
 * @returns the bytes
 */
function nodeBytes(call: Call, node: NodeInput, op: UpdateOp, index: number): number {
  const shell = segmentSource(EVIDENCE, call.scope, []);
  const document = parse(shell);
  const scratch: Draft = { path: "", kind: EVIDENCE.kind, original: shell, read: undefined, source: shell };
  const { content } = nodeShape(scratch, document, node, op, index);
  const written = patch(shell, [{ action: "insert", target: rootOf(document, EVIDENCE.kind), position: "last", content }]).source;

  return byteLength(written) - byteLength(shell) + HASH_BYTES * hashedLocators(node.attrs);
}

/**
 * measures the receipt hashes the tools will add to a document for what the call's ops already wrote there
 * @param call the working set
 * @param path state-root-relative path
 * @returns the bytes
 */
function unfilledHashes(call: Call, path: string): number {
  return call.applied
    .filter((applied) => applied.path === path)
    .reduce((bytes, { op }) => bytes + HASH_BYTES * hashedLocators("append" in op ? op.append.attrs : "insert" in op ? op.insert.attrs : "set" in op ? op.to : undefined), 0);
}

/**
 * counts the locators in a value whose uri the tools hash: those without a scheme
 * @param value the value
 * @returns the count
 */
function hashedLocators(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((count: number, item) => count + hashedLocators(item), 0);

  if (typeof value !== "object" || value === null) return 0;

  const uri = (value as { readonly uri?: unknown }).uri;
  const own = typeof uri === "string" && !SCHEME.test(uri) ? 1 : 0;

  return own + Object.values(value).reduce((count: number, item) => count + hashedLocators(item), 0);
}

/**
 * refuses a value carrying a `hash` beside a `uri`: agents write evidence as a uri alone
 * @param value the value an agent wrote
 * @param op the op
 * @param index its position
 * @returns the value unchanged
 */
function refuseHash<Value>(value: Value, op: UpdateOp, index: number): Value {
  if (carriesHash(value)) {
    throw new Halt(refusedLines([`op ${index + 1} ${labelOf(op)}: evidence is written as a uri alone; the tools fill in any hash`]));
  }

  return value;
}

/**
 * tells whether a value holds a locator with a hash
 * @param value the value
 * @returns true when any object in it has both `uri` and `hash`
 */
function carriesHash(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(carriesHash);

  if (typeof value !== "object" || value === null) return false;

  return ("uri" in value && "hash" in value) || Object.values(value).some(carriesHash);
}

/** a cited document's receipt hasher, kept while its bytes stay the same */
interface Hasher {
  readonly source: string | Uint8Array;
  readonly hash: (uri: string) => ReceiptHashResult;
}

/** the attribute of one node whose locators an op wrote */
interface Holder {
  /** `<path>#<ref>`, or `<path>#` for front matter */
  readonly id: string;
  readonly path: string;
  readonly ref?: string;
  readonly key: string;
  readonly value: unknown;
  /** what the reply calls it: `<ref>.<key>`, or `@<key>` for front matter */
  readonly label: string;
}

/**
 * fills in the receipt hash of every locator the ops wrote, against the bytes the call leaves, so op order never matters:
 * the holders form a citation graph, filled once with what each cites first; locators that cite each other through
 * that graph can never all match, so they are left without a hash
 * @param call the working set
 */
function fillHashes(call: Call): void {
  const holders = holdersOf(call);

  if (holders.length === 0) return;

  const graph = citationGraph(call, holders);
  const components = stronglyConnected(graph);
  const component = new Map(components.flatMap((members, index) => members.map((id) => [id, index] as const)));
  const hashers = new Map<string, Hasher>();
  // a level holds components citing only lower levels, so one patch per document fills a level against final targets
  for (const level of levelsOf(graph, components, component)) {
    const edits = new Map<string, PatchEdit[]>();

    const members = new Set(level);

    // in op order, so the reply lists what it left out as the ops wrote it
    for (const holder of holders.filter((candidate) => members.has(candidate.id))) {
      const draft = call.drafts.get(holder.path) as Draft;
      const cyclic = (uri: string): boolean =>
        (graph.get(holder.id)?.get(uri) ?? []).some((cited) => component.get(cited) === component.get(holder.id));
      const hashed = filled(call, draft, holder, holder.value, cyclic, hashers);

      if (isDeepStrictEqual(hashed, holder.value)) continue;

      const target = holder.ref === undefined ? rootOf(parsedOf(draft), draft.kind) : { ref: holder.ref };

      edits.set(holder.path, [...(edits.get(holder.path) ?? []), { action: "setAttribute", target, key: holder.key, value: hashed as never }]);
    }

    for (const [path, batch] of edits) {
      const draft = call.drafts.get(path) as Draft;
      const patched = patch(draft.source, batch);

      draft.source = patched.source;
      draft.parsed = { source: patched.source, document: patched.document };
    }
  }
}

/**
 * groups holders into levels: a component's level is one above the highest component it cites outside itself
 * @param graph holder id → uri → cited holder ids
 * @param components the components, cited first
 * @param component holder id → its component's index
 * @returns the holder ids of each level, lowest first
 */
function levelsOf(
  graph: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>,
  components: readonly (readonly string[])[],
  component: ReadonlyMap<string, number>,
): readonly (readonly string[])[] {
  const levels: number[] = [];

  components.forEach((members, index) => {
    const cited = members.flatMap((id) => [...(graph.get(id)?.values() ?? [])].flat()).map((id) => component.get(id) as number);

    levels[index] = Math.max(-1, ...cited.filter((other) => other !== index).map((other) => levels[other] as number)) + 1;
  });

  return [...Map.groupBy(components.keys(), (index) => levels[index] as number).entries()]
    .sort(([left], [right]) => left - right)
    .map(([, indexes]) => indexes.flatMap((index) => components[index] as readonly string[]));
}

/**
 * reads every attribute whose locators an op wrote, parsing each document once
 * @param call the working set
 * @returns the holders, skipping nodes a later op removed
 */
function holdersOf(call: Call): readonly Holder[] {
  return call.fills.flatMap((fill) => {
    const path = call.moved.get(`${fill.path}#${fill.ref}`) ?? fill.path;
    const draft = call.drafts.get(path) as Draft;
    const document = parsedOf(draft);

    const target = fill.ref === undefined ? rootOf(document, draft.kind) : select(document, { ref: fill.ref })[0];

    // a later op removed the node
    if (target === undefined) return [];

    return fill.keys.map((key) => ({
      id: `${path}#${fill.ref ?? ""}`,
      path,
      ...(fill.ref === undefined ? {} : { ref: fill.ref }),
      key,
      value: (target.node as NodeView).attributes?.[key],
      label: fill.ref === undefined ? `@${key}` : `${fill.ref}.${key}`,
    }));
  });
}

/**
 * links each holder, by each uri it writes, to the holders whose bytes that uri's hash covers: the cited node, or every
 * holder of a cited whole document
 * @param call the working set
 * @param holders the holders
 * @returns holder id → uri → cited holder ids
 */
function citationGraph(call: Call, holders: readonly Holder[]): ReadonlyMap<string, ReadonlyMap<string, readonly string[]>> {
  const ids = new Set(holders.map((holder) => holder.id));
  const graph = new Map<string, Map<string, readonly string[]>>();

  for (const holder of holders) {
    const edges = graph.get(holder.id) ?? new Map<string, readonly string[]>();

    for (const uri of urisOf(holder.value)) {
      const resolved = SCHEME.test(uri) ? undefined : resolveLink(holder.path, uri);
      const cited =
        resolved === undefined
          ? []
          : resolved.targetRef === undefined
            ? // a document citing itself whole is left out by hashOf, never filled
              resolved.target === holder.path
              ? []
              : [...ids].filter((id) => id.startsWith(`${resolved.target}#`))
            : [`${resolved.target}#${resolved.targetRef}`].filter((id) => ids.has(id));

      edges.set(uri, cited);
    }

    graph.set(holder.id, edges);
  }

  return graph;
}

/**
 * lists the uris a value holds
 * @param value an attribute's value
 * @returns every string `uri` inside it
 */
function urisOf(value: unknown): readonly string[] {
  if (Array.isArray(value)) return value.flatMap(urisOf);

  if (typeof value !== "object" || value === null) return [];

  const uri = (value as { readonly uri?: unknown }).uri;

  return [...(typeof uri === "string" ? [uri] : []), ...Object.values(value).flatMap(urisOf)];
}

/**
 * splits a citation graph into strongly connected components (Tarjan), each listed after every component it cites
 * @param graph holder id → uri → cited holder ids
 * @returns the components, cited first
 */
function stronglyConnected(graph: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>): readonly (readonly string[])[] {
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const components: string[][] = [];

  const visit = (id: string): void => {
    order.set(id, order.size);
    low.set(id, order.get(id) as number);
    stack.push(id);

    for (const cited of new Set([...(graph.get(id)?.values() ?? [])].flat())) {
      if (!order.has(cited)) {
        visit(cited);
        low.set(id, Math.min(low.get(id) as number, low.get(cited) as number));
      } else if (stack.includes(cited)) {
        low.set(id, Math.min(low.get(id) as number, order.get(cited) as number));
      }
    }

    if (low.get(id) !== order.get(id)) return;

    const component: string[] = [];

    for (let member = stack.pop(); member !== undefined; member = member === id ? undefined : stack.pop()) component.push(member);

    components.push(component);
  };

  for (const id of graph.keys()) if (!order.has(id)) visit(id);

  return components;
}

/**
 * fills in the receipt hash of every locator in a value that cites a state document the call can read
 * @param call the working set
 * @param draft the document the value goes into
 * @param holder the attribute holding it, which the reply names
 * @param value the value
 * @param cyclic tells whether a uri cites back into the holder's own cycle
 * @param hashers each cited document's hasher, parsed once per version of its bytes
 * @returns the value with hashes added
 */
function filled<Value>(
  call: Call,
  draft: Draft,
  holder: Holder,
  value: Value,
  cyclic: (uri: string) => boolean,
  hashers: Map<string, Hasher>,
): Value {
  if (Array.isArray(value)) return value.map((item: unknown) => filled(call, draft, holder, item, cyclic, hashers)) as Value;

  if (typeof value !== "object" || value === null) return value;

  const record = value as Readonly<Record<string, unknown>>;
  const entries = Object.fromEntries(Object.entries(record).map(([key, item]) => [key, filled(call, draft, holder, item, cyclic, hashers)]));

  if (typeof record.uri !== "string") return entries as Value;

  if (cyclic(record.uri)) {
    note(call, `${holder.label} ${record.uri} left without a hash: what it cites cites it back`);

    return entries as Value;
  }

  const hash = hashOf(call, draft, holder, record.uri, hashers);

  return (hash === undefined ? entries : { ...entries, hash }) as Value;
}

/**
 * computes the receipt hash for a uri citing a state document: a node's tagged canonical hash, or a whole file's `file:sha256`
 * @param call the working set
 * @param draft the document holding the uri
 * @param holder the attribute holding it, which the reply names
 * @param uri the uri as written
 * @param hashers each cited document's hasher, parsed once per version of its bytes
 * @returns the hash, or undefined for a uri outside the state root, an absent target, or a node that cannot be hashed
 */
function hashOf(
  call: Call,
  draft: Draft,
  holder: Holder,
  uri: string,
  hashers: Map<string, Hasher>,
): string | undefined {
  const resolved = SCHEME.test(uri) ? undefined : resolveLink(draft.path, uri);

  if (resolved === undefined) return undefined;

  // writing the hash would change the bytes it hashes
  if (resolved.targetRef === undefined && resolved.target === draft.path) {
    note(call, `${holder.label} ${uri} left without a hash: a document cannot hash itself`);

    return undefined;
  }

  const staged = call.drafts.get(resolved.target)?.source;

  if (staged === undefined && !isContained(call.session.root, resolved.target)) {
    note(call, `${holder.label} ${uri} left without a hash: not a regular file inside the state root`);

    return undefined;
  }

  const source = staged ?? call.session.bytes(resolved.target);

  if (source === undefined || source === "unreadable") return undefined;

  const cached = hashers.get(resolved.target);
  const hasher =
    cached?.source === source ? cached : { source, hash: receiptHasher(typeof source === "string" ? new TextEncoder().encode(source) : source) };

  hashers.set(resolved.target, hasher);

  const result = hasher.hash(resolved.targetRef === undefined ? resolved.target : `${resolved.target}#${resolved.targetRef}`);

  return result.status === "hashed" ? result.hash : undefined;
}

/**
 * tells whether a cited path may be hashed: absent, or a regular file whose real path stays under the state root
 * @param root absolute state root
 * @param path state-root-relative path
 * @returns false for a symlink out of the root, a directory, or any other non-regular file
 */
function isContained(root: string, path: string): boolean {
  const file = join(root, path);
  const entry = lstatSync(file, { throwIfNoEntry: false });

  if (entry === undefined) return true;

  const real = realpathSync(file);

  return real.startsWith(`${realpathSync(root)}${sep}`) && lstatSync(real).isFile();
}

/**
 * tells whether a value holds a locator, so its hash needs filling
 * @param value the value an op wrote
 * @returns true when any object in it has a string `uri`
 */
function holdsUri(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(holdsUri);

  if (typeof value !== "object" || value === null) return false;

  return typeof (value as { readonly uri?: unknown }).uri === "string" || Object.values(value).some(holdsUri);
}

/**
 * adds a reply line once, however many locators find it
 * @param call the working set
 * @param line the line
 */
function note(call: Call, line: string): void {
  if (!call.notes.includes(line)) call.notes.push(line);
}

/**
 * words a refused patch
 * @param call the working set
 * @param draft the document
 * @param document its parse before the op
 * @param op the op
 * @param index its position
 * @param exception what `patch` threw
 * @returns the reply
 */
function patchFailure(
  call: Call,
  draft: Draft,
  document: Mdcx<ParsedNamespace>,
  op: UpdateOp,
  index: number,
  exception: unknown,
): StateUpdateResult {
  const label = `op ${index + 1} ${labelOf(op)}`;

  if ("replace" in op && exception instanceof PatchError && exception.code === "no-match") {
    const [match] = select(document, { ref: op.replace.replace(/\.(?:body|text)$/, "") });
    const node = (match as NodeMatch).node as NodeView;

    return stale(call, `${label}: '${op.old}' matches nothing`, node, bodyOf(node));
  }

  if ("replace" in op && exception instanceof PatchError && exception.code === "ambiguous") {
    return refusedLines([`${label}: '${op.old}' matches more than once; quote more of the text`]);
  }

  return refusedLines([`${label}: ${(exception as Error).message} (${draft.path})`]);
}

/**
 * words a stale op with the current value and the journal event that last touched the node
 * @param call the working set
 * @param line the op's own line
 * @param node the node as it stands
 * @param body the node's text, for a stale replace
 * @returns the reply
 */
function stale(call: Call, line: string, node: NodeView, body?: string): StateUpdateResult {
  const event = node.ref === undefined ? undefined : lastEvent(call, node.ref);
  const attributes = node.attributes ?? {};
  const summary = [node.ref, attributes.status, attributes.summary].filter((part) => typeof part === "string");

  return {
    status: "stale",
    text: [
      `stale · ${NOTHING_WRITTEN}`,
      line,
      ...(event === undefined ? [] : [`  (changed by ${event})`]),
      ...(summary.length > 0 ? [summary.join(" · ")] : []),
      ...(body === undefined ? [] : [body]),
    ].join("\n"),
  };
}

/**
 * finds the newest journal event about a ref
 * @param call the working set
 * @param ref the subject
 * @returns `<event> at <time>`, or undefined when no event names it
 */
function lastEvent(call: Call, ref: string): string | undefined {
  const events = call.session
    .documents(call.scope)
    .filter((path) => kindForPath(path) === "journal")
    .flatMap((path) => {
      const loaded = call.session.load(path);

      return loaded === undefined || isParseFailure(loaded)
        ? []
        : select(loaded.document, { node: "state:event", where: { subject: ref } }).map((match) => match.node as NodeView);
    })
    .sort((left, right) => String(left.attributes?.at).localeCompare(String(right.attributes?.at)));
  const newest = events.at(-1);

  if (newest === undefined) return undefined;

  const at = String(newest.attributes?.at);

  return `${newest.ref} at ${at.slice(0, 10)} ${at.slice(11, 16)}`;
}

/**
 * rebuilds what the ops make stale: a full journal's segment, the review roll-up, the stream revision, and update times
 * @param call the working set
 */
function rebuildDerived(call: Call): void {
  rollJournals(call);
  rebuildReview(call);
  stampRoots(call);
}

/**
 * bumps the stream's revision once for a call that changes anything, per `essential:references/state-format.md`, and sets
 * the update time of every changed document whose root carries one, in one patch per document
 * @param call the working set
 */
function stampRoots(call: Call): void {
  const changed = changedDrafts(call);

  if (changed.length === 0) return;

  // a memory belongs to no stream, so its write raises no stream's revision
  const stream = call.memory === undefined ? loadDraft(call, `${call.scope}/state.mdcx`, "stream") : undefined;

  for (const draft of new Set([...(stream === undefined ? [] : [stream]), ...changed])) {
    const target = rootOf(parsedOf(draft), draft.kind);
    const attributes = (target.node as NodeView).attributes ?? {};
    const revision = draft === stream ? attributes.stateRevision : undefined;
    const edits: PatchEdit[] = typeof revision === "number" ? [{ action: "setAttribute", target, key: "stateRevision", value: revision + 1 }] : [];

    if ("updated" in attributes && (edits.length > 0 || changed.includes(draft))) {
      edits.push({ action: "setAttribute", target, key: "updated", value: timestamp(call.now) });
    }

    if (edits.length === 0) continue;

    const patched = patch(draft.source, edits);

    draft.source = patched.source;
    draft.parsed = { source: patched.source, document: patched.document };
  }
}

/**
 * sets one front-matter attribute of a staged document in place
 * @param draft the document
 * @param key the attribute
 * @param value its value
 */
function setRoot(draft: Draft, key: string, value: StateValue): void {
  draft.source = patch(draft.source, [
    { action: "setAttribute", target: rootOf(parsedOf(draft), draft.kind), key, value: value as never },
  ]).source;
}

/**
 * writes a time as state stores it
 * @param now the time
 * @returns ISO 8601 in UTC to the second
 */
function timestamp(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * recounts every area summary of the review roll-up whose area the ops changed
 * @param call the working set
 */
function rebuildReview(call: Call): void {
  const changed = [...call.drafts.values()].filter((draft) => draft.kind === "review-area" && draft.source !== draft.original);

  if (changed.length === 0) return;

  const path = `${call.scope}/review.mdcx`;

  if (!call.drafts.has(path) && call.session.content(path) === undefined) return;

  const draft = loadDraft(call, path, "review");
  // a roll-up this call opens covers every area, the unchanged ones too
  const areas =
    draft.created === undefined
      ? changed
      : [...new Set([...call.session.documents(call.scope), ...call.drafts.keys()])].filter((area) => kindForPath(area) === "review-area").toSorted().map((area) => loadDraft(call, area, "review-area"));
  const summaries = select(parse(draft.source), { node: "state:area-summary" });

  // an area the roll-up does not list yet gets its row, counted below with the rest
  for (const area of areas) {
    if (summaries.some((summary) => resolveLink(path, String((summary.node as NodeView).attributes?.path))?.target === area.path)) continue;

    const content = { kind: "state", type: "area-summary", form: "block", ref: posix.basename(area.path, ".mdcx"), attributes: { path: posix.relative(posix.dirname(path), area.path), ...countsOf(area.source) }, children: [] };

    draft.source = patch(draft.source, [{ action: "insert", target: rootOf(parse(draft.source), "review"), position: "last", content: content as unknown as NodeShape }]).source;
  }

  for (const summary of select(parse(draft.source), { node: "state:area-summary" })) {
    const attributes = (summary.node as NodeView).attributes ?? {};
    const area = areas.find((candidate) => candidate.path === resolveLink(path, String(attributes.path))?.target);

    if (area === undefined) continue;

    const counts = countsOf(area.source);

    for (const key of COUNTS.filter((name) => attributes[name] !== counts[name])) {
      draft.source = patch(draft.source, [
        { action: "setAttribute", target: { ref: summary.node.ref as string }, key, value: counts[key] },
      ]).source;
    }
  }

  if (draft.source !== draft.original) call.derived.push("review.mdcx rebuilt");
}

/**
 * counts a review area's findings by disposition
 * @param source the area's source
 * @returns the five counts and the two derived ones
 */
function countsOf(source: string): Readonly<Record<(typeof COUNTS)[number], number>> {
  const statuses = select(parse(source), { node: "state:finding" }).map((match) => (match.node as NodeView).attributes?.status);
  const count = (status: string): number => statuses.filter((value) => value === status).length;
  const [open, fixed, acknowledged, deferred, skipped] = ["open", "fixed", "acknowledged", "deferred", "skipped"].map(count) as [
    number,
    number,
    number,
    number,
    number,
  ];

  return { open, fixed, acknowledged, deferred, skipped, closed: fixed + acknowledged + skipped, outstanding: open + deferred };
}

/**
 * moves the events added to a full journal into a new numbered segment and links it from the journal index
 * @param call the working set
 */
function rollJournals(call: Call): void {
  const names: string[] = [];

  for (const draft of [...call.drafts.values()]) {
    const ops = call.applied.filter((applied) => applied.path === draft.path);
    const full = draft.kind === "journal" && byteLength(draft.source) > DOCUMENT_LIMIT;

    if (!full || !ops.every((applied) => applied.added)) continue;

    const patched = parse(draft.source);
    const nodes = ops.map((applied) => {
      const range = (select(patched, { ref: applied.ref as string })[0] as NodeMatch).range as NonNullable<NodeMatch["range"]>;

      return draft.source.slice(range.start.offset, range.end.offset);
    });
    // segments this loop already opened count too, so two rolls in one call never share a number
    const name = nextSegment(JOURNAL, [...segmentsOf(call, JOURNAL), ...names]);
    const segment = `${call.scope}/state/${name}`;

    draft.source = draft.original;
    names.push(name);
    ops.forEach((applied) => call.moved.set(`${draft.path}#${applied.ref}`, segment));
    call.rolledInto.set(draft.path, segment);
    call.drafts.set(segment, {
      path: segment,
      kind: "journal",
      original: "",
      read: undefined,
      source: segmentSource(JOURNAL, call.scope, nodes),
    });
    call.derived.push(`journal rolled into state/${name}`);
  }

  if (names.length > 0) linkSegments(call, JOURNAL, names);
}

/**
 * lists new segments in a family's index, after every roll so a rolled index keeps them
 * @param call the working set
 * @param family the family
 * @param names the new segments' file names
 */
function linkSegments(call: Call, family: Family, names: readonly string[]): void {
  const index = `${call.scope}/state/${family.name}.mdcx`;
  const draft = call.drafts.get(index) ?? stage(call, index, family.kind);
  const linked = (rootOf(parsedOf(draft), family.kind).node as NodeView).attributes?.segments;

  setRoot(draft, "segments", [...((linked as readonly string[] | undefined) ?? []), ...names]);
}

/**
 * writes a new segment of a family, or its index
 * @param family the family
 * @param scope the stream directory
 * @param nodes the source of the nodes it holds
 * @param segments for an index, the segments it lists
 * @returns the source
 */
function segmentSource(family: Family, scope: string, nodes: readonly string[], segments?: readonly string[]): string {
  const shell = encodeDocument(family.kind, {
    attributes: { schema: "essential.state/v1", workId: posix.basename(scope), ...(segments === undefined ? {} : { segments }) } as never,
    blocks: [{ prose: family.title }],
  });

  return nodes.reduce(
    (source, node) => patch(source, [{ action: "insert", target: rootOf(parse(source), family.kind), position: "last", content: node }]).source,
    shell,
  );
}

/**
 * warns about each document the call leaves past its limit, writing it all the same: an agent memory's lines, any
 * other document's bytes as written; a rolled journal is left out, since its events moved to a segment checked whole
 * @param call the working set
 */
function checkLimits(call: Call): void {
  for (const draft of changedDrafts(call)) {
    if (call.rolledInto.has(draft.path)) continue;

    const warning = sizeWarning(call, draft);

    if (warning !== undefined) call.warnings.push(warning);

    if (draft.path === OVERVIEW) flagOverview(call, draft);
  }
}

/**
 * notes the overview rows with no progress for longer than `STALE_DAYS`, whose updates may have been forgotten,
 * changing nothing
 * @param call the working set
 * @param draft the overview as the call leaves it
 */
function flagOverview(call: Call, draft: Draft): void {
  call.stale = select(parsedOf(draft), { node: "state:stream-row" }).flatMap((match) => {
    const { ref, attributes } = match.node as NodeView;
    const progress = attributes?.lastProgress;

    return typeof progress === "string" && isStale(progress, call.now) ? [(ref as string).replace(/^stream-/, "")] : [];
  });
}

/**
 * words a document past its limit, with what shrinks a document of its kind; a size-exempt document has no limit
 * @param call the working set
 * @param draft the document as the call leaves it
 * @returns the warning, or undefined when the document is within its limit
 */
function sizeWarning(call: Call, draft: Draft): string | undefined {
  const where = displayOf(call, draft.path);
  const advice = draft.kind === "journal" && ![...call.rolledInto.values()].includes(draft.path)
    ? call.applied.some((applied) => applied.path === draft.path && applied.added) ? UNROLLED_JOURNAL_ADVICE : EDITED_JOURNAL_ADVICE
    : (SIZE_ADVICE[draft.kind] ?? CHILD_ADVICE);
  const lines = draft.source.replace(/\n$/, "").split("\n").length;

  if (draft.kind === "memory" && lines > MEMORY_LINE_LIMIT) return `${where} is ${lines} lines, over its ${MEMORY_LINE_LIMIT}-line soft limit; ${advice}`;

  const bytes = byteLength(draft.source);

  return !isExempt(draft.path) && bytes > DOCUMENT_LIMIT
    ? `${where} is ${grouped(bytes)} bytes, over its ${grouped(DOCUMENT_LIMIT)}-byte soft limit; ${advice}`
    : undefined;
}

/**
 * tells whether a document is a stream's task registry, which has no byte limit: it keeps one entry per task, and new
 * evidence goes to segments, per `essential:references/output-manifest.md`
 * @param path state-root-relative path
 * @returns true for `works/<id>/state.mdcx`
 */
function isRegistry(path: string): boolean {
  return /^works\/[^/]+\/state\.mdcx$/.test(path);
}

/**
 * tells whether a document is exempt from the byte limit, per `essential:references/output-manifest.md`
 * @param path state-root-relative path
 * @returns true for working memory and the two root indexes
 */
function isExempt(path: string): boolean {
  return path.endsWith("/state/working.mdcx") || path === "journals.mdcx" || path === "backlogs.mdcx" || isRegistry(path);
}

/**
 * validates the staged set against the whole stream it overlays
 * @param call the working set
 */
function checkGraph(call: Call): void {
  const refusal = checkStateTransaction({
    workDirectory: join(call.session.root, call.scope),
    documents: stagedOf(call),
    listed: call.session.documents(call.scope),
  });

  if (refusal !== undefined) throw new Halt(issueReply(call, refusal.issues));
}

/**
 * words graph issues, naming the op that caused each where one did
 * @param call the working set
 * @param issues the issues
 * @returns the refusal
 */
function issueReply(call: Call, issues: readonly StateIssue[]): StateUpdateResult {
  const lines = issues.map((issue) => {
    const ops = call.applied.filter((applied) => applied.path === issue.path);
    const cause = ops.findLast((applied) => applied.ref === issue.ref) ?? ops.at(-1);

    return cause === undefined
      ? `${displayOf(call, issue.path)}${issue.ref === undefined ? "" : `#${issue.ref}`}: ${issue.message}`
      : `op ${cause.index + 1} ${labelAt(cause)}: ${issue.message}`;
  });

  return refusedLines([...new Set(lines)]);
}

/**
 * asks the trace for every node citing a changed or removed node
 * @param call the working set
 * @param deps the trace
 * @returns the citing nodes
 */
function citersOf(call: Call, deps: UpdateDeps): Citations {
  const cited = call.applied
    .filter((applied) => applied.cites)
    .map((applied) => ({ path: applied.path, ref: applied.ref as string }))
    .filter((node, index, all) => all.findIndex((other) => other.path === node.path && other.ref === node.ref) === index);

  return cited.length === 0 ? { nodes: [], unreadable: [] } : deps.citing(call.session, cited, CITING_DEPTH);
}

/**
 * writes the staged set under the lease
 * @param call the working set
 * @param deps the lease and the writer
 * @param success the reply when every document lands
 * @param covered `<path>#<ref>` of each node the call's reads render, which an unverified reply leaves to them
 * @returns the reply
 */
function commit(call: Call, deps: UpdateDeps, success: string, covered: ReadonlySet<string>): StateUpdateResult {
  // a call that changes nothing writes nothing, so it needs no lease
  if (changedDrafts(call).length === 0) return { status: "ok", unchanged: true, text: `${success}\nunchanged · ${NOTHING_WRITTEN}` };

  const workDirectory = join(call.session.root, call.scope);
  const documents = stagedOf(call);
  deps.staged?.(documents);
  const grant = leaseFor(call, deps);

  if (grant.status === "lost") return leaseLost(call, [], grant.detail);

  const changed = changedDrafts(call).filter((draft) => digest(onDisk(call, draft.path)) !== draft.read);

  if (changed.length > 0) return changedSince(call, changed);

  const outcome: TransactionOutcome = commitStateTransaction({
    workDirectory,
    token: grant.token,
    documents,
    // the writer checks each target still holds what the call read, closing the gap after the check above
    expected: new Map(changedDrafts(call).map((draft) => [draft.path, draft.read ?? "none"])),
    listed: grant.isTaken === true ? undefined : call.session.documents(call.scope),
    ...(deps.writer === undefined ? {} : { writer: deps.writer(workDirectory, grant.token) }),
  });

  switch (outcome.status) {
    case "committed":
      return verified(call, success, covered, outcome.marked);
    case "lease_lost":
      call.landed.push(...outcome.written);

      return leaseLost(call, outcome.written, outcome.detail);
    case "rolled_back":
      call.landed.push(...outcome.unrestored);

      return rolledBack(call, outcome);
    default:
      return issueReply(call, outcome.issues);
  }
}

/**
 * writes an agent's memory without a lease: through a temporary file in its folder renamed over it, refused as stale
 * when the file moved since the call read it
 * @param call the working set of a memory call
 * @param success the reply when the memory lands
 * @param covered `<path>#<ref>` of each node the call's reads render
 * @returns the reply
 */
function commitMemory(call: Call, success: string, covered: ReadonlySet<string>): StateUpdateResult {
  const [draft] = changedDrafts(call);

  if (draft === undefined) return { status: "ok", unchanged: true, text: `${success}\nunchanged · ${NOTHING_WRITTEN}` };

  const target = join(call.session.root, draft.path);
  const refused = (hazard: string): StateUpdateResult => ({ status: "refused", text: `refused · ${NOTHING_WRITTEN}: ${hazard}` });

  try {
    const before = memoryHazard(call.session.root, call.memory as string);

    if (before !== undefined) return refused(before);

    mkdirSync(dirname(target), { recursive: true });

    // a folder swapped for a link while the call ran is caught before anything is written through it
    const after = memoryHazard(call.session.root, call.memory as string);

    if (after !== undefined) return refused(after);

    const expected = join(realpathSync(call.session.root), draft.path);
    let swapped: string | undefined;
    // the last look before the rename: the temporary file's folder must still be the memory's own
    const unchanged = (): boolean => {
      swapped = memoryHazard(call.session.root, call.memory as string) ?? (realpathSync(dirname(target)) === dirname(expected) ? undefined : `${dirname(draft.path)} resolves outside the state root`);

      return swapped === undefined && digest(onDisk(call, draft.path)) === draft.read;
    };

    if (!replaceFile(target, draft.source, { unchanged })) return swapped === undefined ? changedSince(call, [draft]) : refused(swapped);

    // a link swapped in between that look and the rename moves the write; say where it went rather than claim it
    const landed = realpathSync(target);

    if (landed !== expected) return { status: "write_failed", text: `write failed · the memory landed at ${landed}, not ${draft.path} under the state root; remove it there and resend` };
  } catch (exception) {
    return { status: "write_failed", text: `write failed · ${NOTHING_WRITTEN}: ${(exception as Error).message}` };
  }

  return verified(call, success, covered, false);
}

/**
 * re-reads every file the call wrote: when each holds the bytes the call staged, the reply names the files and renders
 * no node, since those bytes are what the call sent; a file that differs is named, with what disk holds for the nodes
 * the ops touched that the call's reads do not already render
 * @param call the working set
 * @param success the reply when every document landed
 * @param covered `<path>#<ref>` of each node the call's reads render
 * @param marked whether the writer marked the owner's checkpoint pending
 * @returns the reply, never thrown away by a failing re-read or render once the files are written
 */
function verified(call: Call, success: string, covered: ReadonlySet<string>, marked: boolean): StateUpdateResult {
  const written = changedDrafts(call);

  const unverified = (lines: readonly string[]): StateUpdateResult => ({ status: "unverified", text: [success.replace(/^ok · /, "unverified · "), ...lines].join("\n") });
  let differ: readonly Draft[];

  try {
    differ = written.filter((draft) => bytesOnDisk(call, draft.path)?.equals(Buffer.from(draft.source, "utf8")) !== true);
  } catch (exception) {
    return unverified([`unverified · could not re-read what this call wrote: ${(exception as Error).message}; read it before writing again`]);
  }

  // the writer marks the checkpoint pending only for a session that owns the stream, per `essential:directions/checkpoint.md`
  if (differ.length === 0) return { status: "ok", text: `${success}\nverified · ${written.map((draft) => displayOf(call, draft.path)).join(", ")}${marked ? " · checkpoint marked pending" : ""}` };

  const homeOf = (applied: Applied): string => call.moved.get(`${applied.path}#${applied.ref}`) ?? applied.path;
  const touched = Map.groupBy(
    call.applied.filter((applied) => applied.ref !== undefined && !applied.change.startsWith("-") && !covered.has(`${homeOf(applied)}#${applied.ref}`)),
    homeOf,
  );
  const items = differ.flatMap((draft) => {
    const applied = touched.get(draft.path);

    return applied === undefined ? [] : [{ doc: draft.path, ref: [...new Set(applied.map(({ ref }) => ref as string))], label: `${displayOf(call, draft.path)} (on disk)` }];
  });
  const [only] = items;
  const rendered =
    items.length === 0
      ? undefined
      : guarded(items.map(({ label }) => label).join(", "), () => {
          const batch = readBatch(openSession(call.session.root), { items });

          return items.length === 1 ? `## ${only?.label}\n${batch.text}` : batch.text;
        });

  return unverified([
    ...differ.map((draft) => `unverified · ${displayOf(call, draft.path)} on disk does not match what this call wrote; read it before writing again`),
    ...(rendered === undefined ? [] : [rendered]),
  ]);
}

/**
 * lists the nodes a call's reads name, each in the document the read addresses
 * @param call the working set
 * @param input the call
 * @returns `<path>#<ref>` of each
 */
function readKeys(call: Call, input: StateUpdateInput): ReadonlySet<string> {
  return new Set(
    (input.read ?? []).flatMap((item) => {
      const { doc, slug, stream, ref } = item as { readonly doc?: string; readonly slug?: string; readonly stream?: string; readonly ref?: string | readonly string[] };

      if (ref === undefined || (stream !== undefined && stream !== input.stream)) return [];

      const memory = call.memory !== undefined && doc === undefined && stream === undefined;
      const choice = chooseDocument(call.session, { doc: memory ? "memory" : (doc ?? "stream"), scope: call.scope, ...(memory ? { slug: call.memory } : slug === undefined ? {} : { slug }) });

      return choice.status === "found" ? [ref].flat().map((one) => `${choice.path}#${one}`) : [];
    }),
  );
}

/**
 * words documents another writer changed after the call read them
 * @param call the working set
 * @param drafts the changed documents
 * @returns the stale reply
 */
function changedSince(call: Call, drafts: readonly Draft[]): StateUpdateResult {
  return {
    status: "stale",
    text: [
      `stale · ${NOTHING_WRITTEN}`,
      ...drafts.map((draft) => `${displayOf(call, draft.path)} changed since this call read it; read it again, then resend`),
    ].join("\n"),
  };
}

/**
 * words a commit whose earlier writes were rolled back
 * @param call the working set
 * @param outcome the rollback
 * @returns stale when the writer refused a target another writer changed, else the failure
 */
function rolledBack(call: Call, outcome: Extract<TransactionOutcome, { readonly status: "rolled_back" }>): StateUpdateResult {
  if (outcome.unrestored.length > 0) {
    return {
      status: "write_failed",
      text: `write failed: ${outcome.detail}; not restored: ${outcome.unrestored.map((path) => displayOf(call, path)).join(", ")}`,
    };
  }

  // the writer refused a target that changed since the call read it, and the rollback left that writer's bytes in place
  if (outcome.stale === true) return changedSince(call, [call.drafts.get(outcome.failed) as Draft]);

  return { status: "write_failed", text: `write failed · ${NOTHING_WRITTEN}: ${outcome.detail}` };
}

/**
 * words a lost lease
 * @param call the working set
 * @param written paths written before the loss
 * @param detail why the lease is gone
 * @returns the reply
 */
function leaseLost(call: Call, written: readonly string[], detail: string): StateUpdateResult {
  if (written.length === 0) {
    return { status: "lease_lost", text: `lease_lost · ${NOTHING_WRITTEN}: ${detail}. Run state_stream lease ensure, then resend` };
  }

  // the margin keeps expiry out of a commit, so only an explicit takeover mid-commit reaches here
  const wrote = written.map((path) => displayOf(call, path)).join(", ");

  return {
    status: "lease_lost",
    text: `lease_lost · incomplete write: wrote ${wrote} before the lease was taken: ${detail}. Run state_stream check, then resend`,
  };
}

/**
 * makes sure the lease outlives the commit, renewing it when it is close to expiry
 * @param call the working set
 * @param deps the lease
 * @returns a grant good for the whole commit, or why there is none
 */
function leaseFor(call: Call, deps: UpdateDeps): LeaseGrant {
  const workId = posix.basename(call.scope);
  const current = timed(deps.lease.status(workId));
  const grant = current.status === "held" && current.remainingMs < LEASE_MARGIN_MS ? timed(deps.lease.renew(workId)) : current;

  if (grant.status === "held" && grant.remainingMs < LEASE_MARGIN_MS) {
    return {
      status: "lost",
      detail: `the lease has ${Math.floor(grant.remainingMs / 1000)} s left after renewal; a commit needs ${LEASE_MARGIN_MS / 1000} s`,
    };
  }

  return grant;
}

/**
 * treats a held grant without a usable remaining time as lost, so a bad report never passes the margin
 * @param grant the grant as the lease reported it
 * @returns the grant, or a loss naming the bad time
 */
function timed(grant: LeaseGrant): LeaseGrant {
  return grant.status === "held" && !Number.isFinite(grant.remainingMs)
    ? { status: "lost", detail: `the lease reports ${grant.remainingMs} ms left, which is not a time` }
    : grant;
}

/**
 * reads a document as it stands on disk now
 * @param call the working set
 * @param path state-root-relative path
 * @returns its content, or undefined when absent
 */
function onDisk(call: Call, path: string): string | undefined {
  const file = join(call.session.root, path);

  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

/**
 * reads a document's raw bytes as they stand on disk now, so a damaged byte never decodes into a match
 * @param call the working set
 * @param path state-root-relative path
 * @returns its bytes, or undefined when absent
 */
function bytesOnDisk(call: Call, path: string): Buffer | undefined {
  const file = join(call.session.root, path);

  return existsSync(file) ? readFileSync(file) : undefined;
}

/**
 * digests content the call read
 * @param content the content, undefined for an absent file
 * @returns its SHA-256 hex, or undefined for an absent file
 */
function digest(content: string | undefined): string | undefined {
  return content === undefined ? undefined : createHash("sha256").update(content).digest("hex");
}

/**
 * collects the documents the call changes
 * @param call the working set
 * @returns path → new source
 */
function stagedOf(call: Call): ReadonlyMap<string, string> {
  return new Map(changedDrafts(call).map((draft) => [draft.path, draft.source]));
}

/**
 * lists the staged documents whose bytes differ from disk
 * @param call the working set
 * @returns the drafts
 */
function changedDrafts(call: Call): readonly Draft[] {
  return [...call.drafts.values()].filter((draft) => draft.source !== draft.original);
}

/**
 * writes the reply's first line after its status: the stream, its revision, and the main document's size
 * @param call the working set
 * @param input the call
 * @returns the header
 */
function headerOf(call: Call, input: StateUpdateInput): string {
  if (call.memory !== undefined) {
    const draft = call.drafts.get(memoryPath(call.memory)) as Draft;

    return `${draft.path} ${sizeOf(draft)}`;
  }

  const rootPath = `${call.scope}/state.mdcx`;
  const staged = call.drafts.get(rootPath);
  const rootDocument = staged === undefined ? parse(call.session.content(rootPath) as string) : parsedOf(staged);
  const revision = (rootOf(rootDocument, "stream").node as NodeView).attributes?.stateRevision;
  const [first] = call.applied;
  const path = (first as Applied).path;
  // after a roll the new events live in the segment, which is what the size describes
  const main = call.drafts.get(call.rolledInto.get(path) ?? path) as Draft;
  const size = sizeOf(main);

  return [
    `${posix.basename(call.scope)}${typeof revision === "number" ? ` state r${revision}` : ""}`,
    `${displayOf(call, main.path)} ${size}`,
  ].join(" · ");
}

/**
 * words a document's size in the reply header
 * @param draft the document
 * @returns its bytes, against the limit unless it is exempt, and how far over when it is over; the warning `sizeWarning`
 * words says what shrinks it
 */
function sizeOf(draft: Draft): string {
  const bytes = byteLength(draft.source);

  if (isExempt(draft.path)) return `${grouped(bytes)} bytes`;

  const size = `${grouped(bytes)} of ${grouped(DOCUMENT_LIMIT)} bytes`;

  return bytes > DOCUMENT_LIMIT ? `${size}, ${grouped(bytes - DOCUMENT_LIMIT)} over` : size;
}

/**
 * writes the reply: header, what changed, what was rebuilt, and who cites it
 * @param header the first line
 * @param call the working set
 * @param citing the citing nodes
 * @returns the reply text
 */
function reply(header: string, call: Call, citing: Citations): string {
  const [first] = call.applied;
  const main = (first as Applied).path;
  // a key set twice holds only the later value, so only that one is reported, and the events of the ops that set it say which op each is
  const collapsed = new Set<number>();
  const shown = call.applied.filter((applied, position) => {
    const later = "set" in applied.op ? call.applied.slice(position + 1).find((other) => other.path === applied.path && "set" in other.op && other.op.set === (applied.op as { readonly set: string }).set) : undefined;

    // a node's attribute, such as a task's status, two intents changed; a front-matter key says nothing of which op is which
    if (later !== undefined && !(applied.op as { readonly set: string }).set.startsWith("@")) collapsed.add(applied.index).add(later.index);

    return later === undefined;
  });
  const changes = shown.map((applied) => {
    // new evidence an op named another document for says where it went
    if (applied.added && call.rerouted.has(applied.index)) return `${applied.change} → ${displayOf(call, applied.path)}`;

    const intent = collapsed.has(applied.index) && "append" in applied.op && applied.op.append.type.replace(/^state:/, "") === "event" ? call.intents.get(applied.index) : undefined;
    const change = intent === undefined ? applied.change : `${applied.change} (${intent})`;

    // a created document's change is its path already
    return applied.path === main || "create" in applied.op ? change : `${basename(applied.path, ".mdcx")} ${change}`;
  });
  // a journal event is history: it records what held when it was written, so a hash it holds going stale is expected
  const listed = citing.nodes.filter((node) => kindForPath(node.path) !== "journal");

  return [
    header,
    [...changes, ...call.derived].join(" · "),
    ...call.notes,
    ...(listed.length > CITER_LINES
      ? [`cited by: ${listed.length} (${listed.slice(0, CITER_LINES).map((node) => `${displayOf(call, node.path)}${whereIn(node)}`).join(", ")}, …)`]
      : listed.map(
          (node) =>
            `cited by: ${displayOf(call, node.path)}${whereIn(node)} (cites ${node.cites}${node.depth > 1 ? `, ${node.depth} links away` : ""})`,
        )),
    ...(citing.unreadable.length === 0 ? [] : [`citing trace could not read: ${citing.unreadable.map((path) => displayOf(call, path)).join(", ")}`]),
  ].join("\n");
}

/**
 * places a citing node inside its document
 * @param node the citing node
 * @returns `#ref`, else ` § heading`, else nothing
 */
function whereIn(node: CitingNode): string {
  if (node.ref !== undefined) return `#${node.ref}`;

  return node.section === undefined ? "" : ` § ${node.section}`;
}

/**
 * names an op in a reply line
 * @param op the op
 * @returns `<verb> <target>`
 */
function labelOf(op: UpdateOp): string {
  if ("set" in op) return `set ${op.set}`;

  if ("replace" in op) return `replace ${op.replace}`;

  if ("insert" in op) return `insert ${op.insert.ref}`;

  if ("append" in op) return `append ${op.append.ref}`;

  if ("create" in op) return `create ${op.create}${op.slug === undefined ? "" : ` ${op.slug}`}`;

  if ("finish" in op) return `finish ${op.finish}`;

  if ("start" in op) return `start ${op.start}`;

  if ("record" in op) return `record ${op.record}`;

  if ("decide" in op) return `decide ${op.decide}`;

  if ("review" in op) return `review ${op.review}`;

  return `remove ${op.remove}`;
}

/**
 * names an applied op by its account
 * @param applied the account
 * @returns `<verb> <target>`
 */
function labelAt(applied: Applied): string {
  const change = applied.change;

  if (change.startsWith("+")) return applied.ref === undefined ? `create ${change.slice(1)}` : `add ${applied.ref}`;

  if (change.startsWith("-")) return `remove ${applied.ref}`;

  return change.endsWith(" text edited") ? `replace ${applied.ref}` : `set ${change.split(" → ")[0]}`;
}

/**
 * wraps refusal lines
 * @param lines the reasons
 * @returns the refusal
 */
function refusedLines(lines: readonly string[]): StateUpdateResult {
  return { status: "refused", text: [`refused · ${NOTHING_WRITTEN}`, ...lines].join("\n") };
}

/**
 * writes a path the way a reply names it
 * @param call the working set
 * @param path state-root-relative path
 * @returns the path inside the stream, or as given for a root document
 */
function displayOf(call: Call, path: string): string {
  // a memory is named in full, since every memory file has the same name
  return call.memory === undefined && path.startsWith(`${call.scope}/`) ? path.slice(call.scope.length + 1) : path;
}

/**
 * writes a value in a reply line
 * @param value the value
 * @returns a string as written, `absent` for undefined, otherwise JSON
 */
function shown(value: unknown): string {
  if (value === undefined) return "absent";

  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * writes a count with thousands separators
 * @param count the count
 * @returns e.g. `16,384`
 */
export function grouped(count: number): string {
  return count.toLocaleString("en-US");
}

/**
 * measures text in UTF-8
 * @param text the text
 * @returns its byte length
 */
function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}
