import { existsSync } from "node:fs";
import { join } from "node:path";

import { approvalOf, decodeDocument, describeIssue, entitiesOf, loadStateGraph, resolveLink } from "../state-codec.ts";
import { stagePublication } from "../state-journals.ts";
import { commitStateTransaction } from "../state-transaction.ts";
import { openSession } from "./documents.ts";
import { listsStream } from "./intents.ts";

import type { ApprovalNode, DecodedDocument } from "../state-codec.ts";
import type { LeaseOutcome } from "./stream-lease.ts";
import type { StreamDeps, StreamEvent, StreamInput, StreamResult, StreamSession } from "./stream.ts";
import type { StagedUpdate, UpdateOp } from "./update.ts";

/** what a park works on, as `state_stream` dispatches it */
export interface ParkCall {
  readonly session: StreamSession;
  readonly input: StreamInput;
  readonly workId: string;
  /** absolute work directory */
  readonly work: string;
  readonly deps: StreamDeps;
  /** whether the call took the lease and has written nothing under it */
  unused: boolean;
}

/** the lease a park holds */
export interface ParkLease {
  /** the lease it replaced, in words, and the event that journals it; absent when it replaced none */
  readonly replaced?: { readonly took: string; readonly event: StreamEvent };
  /** journals the replaced lease in a write of its own, or says why it could not */
  readonly record: () => StreamResult | undefined;
}

/** the lifecycle tool's own steps a park runs, so `state_stream` keeps one implementation of each */
export interface ParkCapabilities {
  /** reads the retrospective input: its text, or the text of the file an absolute path names */
  readonly text: (value: string) => string | { readonly refusal: string };
  /** holds the lease of `works/<id>/`, or says why it is not held */
  readonly take: () => ParkLease | StreamResult;
  /** words a lease this session does not hold */
  readonly leaseRefusal: (outcome: LeaseOutcome) => StreamResult;
  /** plans the park's journal events: the lease it replaced, then the park, unless an interrupted park already journaled an event whose summary starts with `label` */
  readonly journal: (summary: string, label: string, replaced?: StreamEvent) => readonly UpdateOp[];
  /** the call's clock reading, to the second */
  readonly stamp: () => string;
  /** stages ops through the write engine on the lifecycle route, or refuses them */
  readonly stage: (ops: readonly UpdateOp[]) => StagedUpdate | StreamResult;
  /** finds what is missing of the stream's parked retrospective in `journals.mdcx`, or nothing */
  readonly published: () => string | undefined;
  /** refuses an occupied archive target, or passes */
  readonly occupied: () => StreamResult | undefined;
  /** moves `works/<id>/` to `archive/<id>/` and releases the lease, or says what stopped either */
  readonly retire: () => StreamResult | undefined;
  /** releases the lease of a stream already in `archive/<id>/`, or says why it stays */
  readonly release: () => StreamResult | undefined;
}

/** the lifecycle tool's own steps an unpark runs, beside those it shares with a park */
export interface UnparkCapabilities extends Pick<ParkCapabilities, "leaseRefusal" | "journal" | "stage"> {
  /** holds the lease of `works/<id>/`, giving the line a reply says it with, or says why it is not held */
  readonly take: () => { readonly line: string } | StreamResult;
  /** refuses a `works/<id>` that is already taken, or passes */
  readonly occupied: () => StreamResult | undefined;
  /** plans the stream's overview row from what the parked root says, or refuses an overview that cannot take it */
  readonly row: (fields: RowPlan) => { readonly ops: readonly UpdateOp[] } | StreamResult;
  /** moves `archive/<id>/` to `works/<id>/`, or says what stopped it */
  readonly restore: () => StreamResult | undefined;
}

/** what the overview row of an unparked stream is built from */
export interface RowPlan {
  /** the unpark's journal event summary, which heads the row */
  readonly summary: string;
  /** the live phase the stream returns to */
  readonly phase: string;
  /** the next action the parked root records; the row derives one when there is none */
  readonly next?: string;
  /** the blocker the parked root records */
  readonly blockedOn?: string;
}

/** the phases a stream parks from; a landed or retired stream has no live work to set aside */
const PARKABLE: ReadonlySet<string> = new Set(["planned", "working", "reviewing"]);

/** the most characters of a journal event's summary: one line, cut to the 200-character budget `references/overviews.md` gives a next action, as handover and the phase moves cut theirs */
const SUMMARY_LIMIT = 200;

/** the lead of every park event's summary, which a resend matches whatever reason it carries */
const PARK_LABEL = "Parked:";

/** the lead of every unpark event's summary, which a resend matches whatever the park's reason */
const UNPARK_LABEL = "Unparked:";

/** the one document both stages write: the park drops the stream's row and the publication refreshes the landed entries */
const OVERVIEW = "overview.mdcx";

/**
 * parks a stream: under the user's approval of its root as it stands, records phase `parked` with its parking receipt,
 * journals it, drops its overview row, and files its parked retrospective in one transaction, then moves it to
 * `archive/` and releases the lease; a resend after the commit finishes the move or the release without rewriting
 * @param call the call
 * @param capabilities the lifecycle tool's steps the park runs
 * @returns the reply listing every write and the move, or why nothing was written or moved
 */
export function park(call: ParkCall, capabilities: ParkCapabilities): StreamResult {
  const { workId, work, input } = call;
  const reason = input.reason?.trim();

  if (reason === undefined || reason === "") return refused("park needs reason: why the stream is set aside");

  if (typeof input.retrospective !== "string" || input.retrospective.trim() === "") return refused("park needs retrospective: the parked retrospective's text, or the absolute path of the file holding it");

  if (!existsSync(work)) return finishRelease(call, capabilities);

  const retrospective = capabilities.text(input.retrospective);

  if (typeof retrospective !== "string") return refused(retrospective.refusal);

  const held = capabilities.take();

  if ("status" in held) return held;

  const occupied = capabilities.occupied();

  if (occupied !== undefined) return occupied;

  const root = streamRoot(call, rootPath("works", workId));

  if ("status" in root) return root;

  const phase = root.attributes.role === "root" ? root.attributes.phase : undefined;

  if (phase === "parked") return finishMove(call, capabilities, root, held);

  if (phase === undefined || !PARKABLE.has(phase)) return refused(`${workId} is ${phase ?? "of unknown phase"}; only a planned, working, or reviewing stream parks`);

  const approval = parkingApproval(call);

  if (typeof approval === "string") return refused(`${approval}; the user must approve parking first: record their approval of works/${workId}/state.mdcx at its current checksum, then resend park`);

  return commitPark(call, capabilities, { reason, retrospective, from: phase, approval, ...(held.replaced === undefined ? {} : { replaced: held.replaced }) });
}

/**
 * finishes a park whose commit landed and whose move did not; the move rewrites nothing
 * @param call the call
 * @param capabilities the lifecycle tool's steps
 * @param root the stream root, which says `parked`
 * @param held the lease the park holds
 * @returns the reply, or the refusal of a root whose park did not land whole
 */
function finishMove(call: ParkCall, capabilities: ParkCapabilities, root: DecodedDocument<"stream">, held: ParkLease): StreamResult {
  const { workId } = call;
  const gap = departureGap(call, capabilities, root, rootPath("works", workId));

  if (gap !== undefined) return refused(`${workId} says parked, but ${gap}; nothing moved; run state_stream check or essential:doctor`);

  return held.record() ?? capabilities.retire() ?? { status: "ok", text: [`ok · ${workId} was already parked; nothing was rewritten`, ...retiredLines(workId)].join("\n") };
}

/**
 * finishes a park whose move landed and whose release did not: an archived parked root still holding its `lease.json`; a park that landed whole, whose reply alone was lost, is answered as done
 * @param call the call
 * @param capabilities the lifecycle tool's steps
 * @returns the reply, or `not_found` when `archive/` holds no parked stream of that id
 */
function finishRelease(call: ParkCall, capabilities: ParkCapabilities): StreamResult {
  const { session, workId } = call;
  const path = rootPath("archive", workId);
  const missing: StreamResult = { status: "not_found", text: `not_found · no stream ${workId} in works/` };

  if (!existsSync(join(session.root, path))) return missing;

  const root = streamRoot(call, path);

  if ("status" in root || root.attributes.role !== "root" || root.attributes.phase !== "parked") return missing;

  if (!existsSync(join(session.root, "archive", workId, "lease.json"))) return { status: "ok", text: `ok · ${workId} is already parked in archive/${workId}/; nothing was rewritten` };

  const gap = departureGap(call, capabilities, root, path);

  if (gap !== undefined) return refused(`archive/${workId} says parked, but ${gap}; its lease is kept; run state_stream check or essential:doctor`);

  return capabilities.release() ?? { status: "ok", text: [`ok · ${workId} was already parked and archived; nothing was rewritten`, "removed the lease from the archived directory"].join("\n") };
}

/**
 * finds what a park that says it landed lacks: a parking node whose approval link resolves, and the parked
 * retrospective's `journals.mdcx` entry
 * @param call the call
 * @param capabilities the lifecycle tool's steps
 * @param root the stream root
 * @param path the root's state-root-relative path
 * @returns the first thing missing, or undefined when the park landed whole
 */
function departureGap(call: ParkCall, capabilities: ParkCapabilities, root: DecodedDocument<"stream">, path: string): string | undefined {
  const parking = entitiesOf(root, "parking")[0];

  if (parking === undefined) return "its root records no parking node";

  const link = resolveLink(path, parking.attributes.approval);
  const source = link === undefined ? undefined : openSession(call.session.root).content(link.target);
  const ledger = source === undefined || link === undefined ? undefined : decodeDocument(source, "approvals", link.target);
  const node = ledger?.status === "decoded" ? entitiesOf(ledger.document, "approval").find(({ ref }) => ref === link?.targetRef) : undefined;

  if (link === undefined || node === undefined) return `its parking node's approval ${parking.attributes.approval} does not resolve`;

  // the root was rewritten by the park, so its checksum no longer matches; the node must still be the user's approval of this root
  const { attributes } = node;
  const approvesRoot = attributes.state === "approved" && resolveLink(link.target, attributes.subject.uri)?.target === path;

  if (!approvesRoot || !approvedByHuman(call.session.root, link.target, attributes.approver)) return `its parking node's approval ${parking.attributes.approval} is not a human's approval of ${path}`;

  return capabilities.published();
}

/** what the park's transaction records */
interface Parking {
  readonly reason: string;
  readonly retrospective: string;
  /** the live phase the stream leaves */
  readonly from: string;
  /** the approval node that authorizes the park */
  readonly approval: ApprovalNode;
  /** the lease the park's own replaced; journaled apart it would rewrite the root, whose checksum the approval names, before the park is sure to land */
  readonly replaced?: ParkLease["replaced"];
}

/**
 * stages the parked root, its journal event, and the overview without its row; stages the parked retrospective against
 * that root and overview; commits both as one transaction, and retires the stream once it lands
 * @param call the call
 * @param capabilities the lifecycle tool's steps
 * @param parking what the transaction records
 * @returns the reply
 */
function commitPark(call: ParkCall, capabilities: ParkCapabilities, parking: Parking): StreamResult {
  const { session, workId } = call;
  const path = rootPath("works", workId);
  const journal = capabilities.journal(`${PARK_LABEL} ${parking.reason}`.slice(0, SUMMARY_LIMIT), PARK_LABEL, parking.replaced?.event);
  const listed = listsStream(openSession(session.root).content(OVERVIEW), workId);
  const staged = capabilities.stage([
    { doc: "stream", set: "@phase", to: "parked" },
    // the approval node sits in the stream's approvals.mdcx, beside the root that links it
    { doc: "stream", append: { type: "parking", ref: "parking", attrs: { parkedAt: capabilities.stamp(), reason: parking.reason, from: parking.from, approval: `approvals.mdcx#${parking.approval.ref}` } } },
    ...journal,
    // a parked stream is no live work, so the overview stops listing it
    ...(listed ? [{ doc: "overview", remove: `stream-${workId}` } as UpdateOp] : []),
  ]);

  if (staged.status !== "staged") return staged;

  const parked = decodeDocument(staged.documents.get(path) ?? "", "stream", path);

  if (parked.status !== "decoded") return { status: "failed", text: `failed · the staged parked root does not decode; nothing was written` };

  const overview = staged.documents.get(OVERVIEW);
  const publication = stagePublication({ stateRoot: session.root, workId, retrospective: parking.retrospective, stream: parked.document, ...(overview === undefined ? {} : { overview }) });

  if (publication.status === "legacy_stream") return { status: "legacy_stream", text: `legacy_stream · ${publication.issues.map(describeIssue).join("; ")}` };

  if (publication.status === "refused") return refused(`${publication.message}; nothing was written`);

  const documents = composed(publication.documents, staged.documents);

  if (typeof documents === "string") return { status: "failed", text: `failed · ${documents}; nothing was written` };

  return commitStaged(call, capabilities, { staged, documents, stays: "nothing moved" }, (written) => {
    const header = [`ok · parked ${workId} from ${parking.from}`, ...(parking.replaced === undefined ? [] : [parking.replaced.took]), ...wrote(written)];
    const stopped = capabilities.retire();

    if (stopped !== undefined) return { ...stopped, text: [stopped.text, ...header.slice(1)].join("\n") };

    return { status: "ok", text: [...header, ...retiredLines(workId)].join("\n") };
  });
}

/** what a lifecycle transaction commits */
interface Commit {
  /** the engine's staging of the root, whose guards the commit checks and whose flags the reply carries */
  readonly staged: StagedUpdate;
  /** every document the transaction writes, the staging's own or those composed with it */
  readonly documents: ReadonlyMap<string, string>;
  /** what a transaction that did not land says about the stream, such as where it stays */
  readonly stays: string;
}

/**
 * commits a lifecycle transaction under the session's lease and words how it ended
 * @param call the call, whose action a refused commit tells the caller to resend
 * @param capabilities the lifecycle tool's steps
 * @param commit what the transaction writes
 * @param landed the reply of a transaction that landed, given the paths it wrote
 * @returns the reply, which carries the stale rows and warning of the staged write
 */
function commitStaged(call: ParkCall, capabilities: Pick<ParkCapabilities, "leaseRefusal">, commit: Commit, landed: (written: readonly string[]) => StreamResult): StreamResult {
  const { session, workId, work, deps, input } = call;
  const { staged, documents, stays } = commit;
  const token = session.leases.tokenFor(workId, work);

  if (token === undefined) return capabilities.leaseRefusal({ status: "free" });

  const outcome = commitStateTransaction({ workDirectory: work, token, documents, expected: staged.expected, ...(deps.writer === undefined ? {} : { writer: deps.writer(work, token) }) });
  const flags = { ...(staged.stale === undefined ? {} : { stale: staged.stale }), ...(staged.warning === undefined ? {} : { warning: staged.warning }) };
  const left = outcome.status === "lease_lost" ? outcome.written : outcome.status === "rolled_back" ? outcome.unrestored : [];

  // a transaction that stopped partway keeps the lease for its resend
  if (left.length > 0) call.unused = false;

  switch (outcome.status) {
    case "committed":
      return { ...landed(outcome.written), ...flags };
    case "lease_lost":
      return { status: "lease_lost", text: [`lease_lost · lease lost writing ${outcome.failed}: ${outcome.detail}; ${stays}; run state_stream check, then resend ${input.action} from the session holding the lease`, ...wrote(outcome.written)].join("\n") };
    case "rolled_back":
      return { status: "failed", text: [`failed · ${outcome.failed}: ${outcome.detail}; earlier writes were rolled back and ${stays}; fix the cause, then resend ${input.action}`, ...wrote(outcome.unrestored)].join("\n") };
    case "legacy_stream":
      return { status: "legacy_stream", text: `legacy_stream · ${outcome.issues.map(describeIssue).join("; ")}` };
    default:
      return refused(`${outcome.issues.map(describeIssue).join("; ")}; nothing was written`);
  }
}

/**
 * lists the files a transaction wrote, one `wrote <path>` line each
 * @param paths the paths
 * @returns the lines
 */
function wrote(paths: readonly string[]): string[] {
  return paths.map((written) => `wrote ${written}`);
}

/**
 * joins the publication's documents and the park's own into one transaction: the publication's overview is built on the
 * park's, so it carries both edits; any other path both stage is a conflict, never silently overwritten
 * @param publication the publication's documents, in write order
 * @param own the park's staged documents
 * @returns the transaction's documents, the publication's first, or the conflict
 */
function composed(publication: ReadonlyMap<string, string>, own: ReadonlyMap<string, string>): ReadonlyMap<string, string> | string {
  const clashes = [...publication.keys()].filter((path) => path !== OVERVIEW && own.has(path));

  if (clashes.length > 0) return `the park and its publication both stage ${clashes.join(", ")}`;

  return new Map([...publication, ...[...own].filter(([path]) => !publication.has(path))]);
}

/**
 * finds the user's approval of the stream root as it stands: the newest approval node naming `state.mdcx` at its
 * current checksum, decided `approved` by a human actor; `references/approvals.md` owns the rule `approvalOf` implements
 * @param call the call
 * @returns the approval node, or why none authorizes the park
 */
function parkingApproval(call: ParkCall): ApprovalNode | string {
  const { session, workId } = call;
  const path = rootPath("works", workId);
  const ledger = `works/${workId}/approvals.mdcx`;
  const opened = openSession(session.root);
  const graph = loadStateGraph(
    session.root,
    [path, ledger, "actors.mdcx"].filter((candidate) => opened.content(candidate) !== undefined),
  );

  if (!graph.documents.has(path)) return `works/${workId}/state.mdcx does not decode`;

  const { decision } = approvalOf(graph, path);

  if (decision === undefined) return `no approval names works/${workId}/state.mdcx at its current checksum`;

  if (decision.attributes.state !== "approved") return `the newest approval of works/${workId}/state.mdcx at its current checksum, ${decision.ref}, is ${decision.attributes.state}`;

  return approvedByHuman(session.root, ledger, decision.attributes.approver) ? decision : `${decision.ref} was approved by ${decision.attributes.approver}, not a human actor`;
}

/**
 * tells whether an approval's approver resolves to a `party: human` actor
 * @param stateRoot absolute state root
 * @param ledger the approval ledger's state-root-relative path, which the link is relative to
 * @param approver the approval's approver link
 * @returns true when the approver is a human actor
 */
function approvedByHuman(stateRoot: string, ledger: string, approver: string): boolean {
  const link = resolveLink(ledger, approver);
  const source = link === undefined ? undefined : openSession(stateRoot).content(link.target);
  const actors = source === undefined || link === undefined ? undefined : decodeDocument(source, "actors", link.target);

  return actors?.status === "decoded" && entitiesOf(actors.document, "actor").find(({ ref }) => ref === link?.targetRef)?.attributes.party === "human";
}

/**
 * unparks a stream: moves `archive/<id>/` back to `works/<id>/`, takes the session's lease, then in one transaction
 * restores the phase the parking node records, removes that node, journals the unpark, and restores the overview row;
 * the parked retrospective stays filed as the history of the park. A `works/<id>/` that already holds the parked root,
 * left by a crash between the move and the transaction, is finished in place; a resend after `lease_lost` journals once
 * @param call the call
 * @param capabilities the lifecycle tool's steps the unpark runs
 * @returns the reply listing the move and every write, or why nothing was written or moved
 */
export function unpark(call: ParkCall, capabilities: UnparkCapabilities): StreamResult {
  const { session, workId } = call;
  const occupied = capabilities.occupied();
  const resting = occupied === undefined ? "archive" : "works";

  if (occupied === undefined && !existsSync(join(session.root, "archive", workId))) return { status: "not_found", text: `not_found · no parked stream ${workId} in archive/` };

  const root = streamRoot(call, rootPath(resting, workId));

  // an occupied works/ is a resend only while it holds the parked root and the archive holds nothing; anything else is a stream in the way
  if ("status" in root) return occupied ?? root;

  const { attributes } = root;
  const phase = attributes.role === "root" ? attributes.phase : undefined;

  if (occupied !== undefined && (phase !== "parked" || existsSync(join(session.root, "archive", workId)))) return occupied;

  if (attributes.role !== "root" || phase !== "parked") return refused(`${resting}/${workId} is ${phase ?? "of unknown phase"}; only a parked stream unparks`);

  const parking = entitiesOf(root, "parking")[0];

  if (parking === undefined) return refused(`${resting}/${workId} says parked, but its root records no parking node; nothing moved; run state_stream check or essential:doctor`);

  const { from, reason } = parking.attributes;
  const summary = `${UNPARK_LABEL} back to ${from}, parked for: ${reason}`.slice(0, SUMMARY_LIMIT);
  // planned before anything moves, so an overview that cannot take the row refuses with the stream still in archive/
  const row = capabilities.row({ summary, phase: from, ...(attributes.nextAction === undefined ? {} : { next: attributes.nextAction }), ...(attributes.blockedOn === undefined ? {} : { blockedOn: attributes.blockedOn }) });

  if ("status" in row) return row;

  if (occupied === undefined) {
    const stopped = capabilities.restore();

    if (stopped !== undefined) return stopped;
  }

  const leased = capabilities.take();

  if ("status" in leased) return leased;

  const journal = capabilities.journal(summary, UNPARK_LABEL);
  const staged = capabilities.stage([
    { doc: "stream", set: "@phase", to: from },
    { doc: "stream", remove: "parking" },
    ...journal,
    ...row.ops,
  ]);

  if (staged.status !== "staged") return staged;

  return commitStaged(call, capabilities, { staged, documents: staged.documents, stays: `the stream stays in works/${workId}/, still parked` }, (written) => ({
    status: "ok",
    text: [`ok · unparked ${workId} to ${from}`, ...wrote(written), occupied === undefined ? `moved archive/${workId}/ to works/${workId}/` : `works/${workId}/ already held the parked root; nothing moved`, leased.line].join("\n"),
  }));
}

/**
 * tells whether `archive/<id>/` holds a parked stream, which `unpark` brings back rather than a new Work ID replacing it
 * @param stateRoot the state root
 * @param workId the stream
 * @returns true when the archived root says phase `parked`
 */
export function parkedIn(stateRoot: string, workId: string): boolean {
  const path = rootPath("archive", workId);
  const decoded = decodeDocument(openSession(stateRoot).content(path) ?? "", "stream", path);

  return decoded.status === "decoded" && decoded.document.attributes.role === "root" && decoded.document.attributes.phase === "parked";
}

/**
 * reads a stream root through the codec
 * @param call the call
 * @param path the root's state-root-relative path
 * @returns the decoded root, or the refusal when it is missing or does not parse
 */
function streamRoot(call: ParkCall, path: string): DecodedDocument<"stream"> | StreamResult {
  const decoded = decodeDocument(openSession(call.session.root).content(path) ?? "", "stream", path);

  return decoded.status === "decoded" ? decoded.document : refused(`${call.workId}'s state.mdcx is missing or does not parse; run check first`);
}

/**
 * the lines a retired stream's reply ends with
 * @param workId the stream
 * @returns the move and the release
 */
function retiredLines(workId: string): string[] {
  return [`moved works/${workId}/ to archive/${workId}/`, "removed the lease from the archived directory"];
}

/**
 * a stream root's state-root-relative path
 * @param area `works` for a live stream, `archive` for a retired one
 * @param workId the stream
 * @returns `<area>/<id>/state.mdcx`
 */
function rootPath(area: "works" | "archive", workId: string): string {
  return `${area}/${workId}/state.mdcx`;
}

/**
 * wraps a refusal
 * @param text why
 * @returns the reply
 */
function refused(text: string): StreamResult {
  return { status: "refused", text: `refused · ${text}` };
}
