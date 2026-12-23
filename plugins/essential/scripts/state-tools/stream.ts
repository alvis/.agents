import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, realpathSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { runStateDoctor } from "../../skills/doctor/scripts/state-doctor.ts";
import { bootstrapDocuments, stateContractRevision } from "../state-bootstrap.ts";
import { LegacyStream, runOwnerAction } from "../state-checkpoint.ts";
import { decodeDocument, describeIssue, entitiesOf } from "../state-codec.ts";
import { publishRetrospective } from "../state-journals.ts";
import { CompletionAttributes, stream as streamModel } from "../state-model/stream.ts";
import { ACTORS, attempt, checkStateTransaction, commitStateTransaction, stateWriter } from "../state-transaction.ts";
import { ARCHIVE_DAYS, progressDate } from "./ages.ts";
import { approvalRecordDirectory, checkApprovalSource, consumeApproval } from "./approval-record.ts";
import { citingNodes } from "./backlinks.ts";
import { READ_ONLY as NON_MUTATING, SUBAGENT_ACTIONS, subagentStreamRefusal } from "./caller-rules.ts";
import { openSession } from "./documents.ts";
import { listsStream, outlook } from "./intents.ts";
import { park, parkedIn, unpark } from "./park.ts";
import { buildProjections } from "./plan-projection.ts";
import { fieldText } from "./prose.ts";
import { stateRead } from "./read.ts";
import { describeLoss, isoSeconds, SessionLeases } from "./stream-lease.ts";
import { DOCUMENT_LIMIT, grouped, nextEventSequence, stageUpdate, stateUpdate } from "./update.ts";

import type { Finding } from "../../skills/doctor/scripts/state-doctor.ts";
import type { PublicationOutcome } from "../state-journals.ts";
import type { StateWriter } from "../state-transaction.ts";
import type { ProjectionOutcome } from "./plan-projection.ts";
import type { TaskNode } from "./presets.ts";
import type { ParkCapabilities, UnparkCapabilities } from "./park.ts";
import type { LeaseOutcome } from "./stream-lease.ts";
import type { Caller, LeaseAccess, LeaseGrant, NodeInput, StagedUpdate, StateUpdateResult, StateValue, UpdateOp } from "./update.ts";

/** the actions of `state_stream`, in the order a refusal of an unknown one lists them */
export const STREAM_ACTIONS = ["open", "resume", "status", "lease", "check-plan", "approve-plan", "checkpoint", "handover", "submit", "complete", "reopen", "publish", "park", "unpark", "check", "archive"] as const;

/** an action of `state_stream` */
export type StreamAction = (typeof STREAM_ACTIONS)[number];

/** how an action ended */
export type StreamStatus = "ok" | "refused" | "stale" | "not_found" | "lease_lost" | "partial" | "failed" | "legacy_stream" | "needs_repair";

/** the `state_stream` input */
export interface StreamInput {
  readonly action: StreamAction;
  /** Work ID; defaults to the session's open stream, except `unpark`, which names the parked stream */
  readonly stream?: string;
  /** `lease`: `ensure`, `renew`, or `release`; `checkpoint`: `track`, `dirty`, or `complete` */
  readonly op?: string;
  /** `check`: `work` diagnoses the stream, the default; `state` diagnoses the whole state root and takes no stream */
  readonly scope?: "work" | "state";
  /** `checkpoint dirty`: why the stream's state changed materially; `park`: why the stream is set aside */
  readonly reason?: string;
  /** `checkpoint dirty`: the event this change belongs to, so a repeated handback does not advance the generation */
  readonly eventId?: string;
  /** `checkpoint complete`: the generation being acknowledged; defaults to the record's current one */
  readonly generation?: number;
  /** `checkpoint complete`: work-relative tables reconciled beyond the journal and the root */
  readonly files?: readonly string[];
  /** `approve-plan`: the approved plan, exactly as approved, or the absolute path of the file holding it; the tool splits it by the plan direction's headings into the three projections */
  readonly plan?: string;
  /** `approve-plan`: the approved plan with only its format repaired, projected in place of `plan` under the same approval; `plan` stays the approval's evidence */
  readonly repaired?: string;
  /** `publish`, `park`: the retrospective, exactly as it is filed, or the absolute path of the file holding it */
  readonly retrospective?: string;
  /** `approve-plan`: the identity of the approving submission */
  readonly source?: string;
  /** `handover`, `submit`, `complete`, `reopen`: what happened, for the journal event */
  readonly summary?: string;
  /** `handover`: the next action for the overview row, at most 200 characters; `submit`, `complete`, `reopen`: replaces the next action the move derives */
  readonly next?: string;
  /** `submit`, `complete`: `state_update` ops applied first, in the write that moves the phase; the move's gates judge the stream as they leave it */
  readonly ops?: readonly UpdateOp[];
  /** `submit`, and `complete` on a stream that was never submitted: the `state:submission` attributes, `{ delivery: "coding", pullRequests }` or `{ delivery: "non-coding", deliverables, accepter }` */
  readonly submission?: Readonly<Record<string, StateValue>>;
  /** `submit`: the landing or acceptance wait; `complete`: a separate blocker that is still unresolved */
  readonly blockedOn?: string;
  /** `complete`: links to the evidence nodes showing the work landed */
  readonly landing?: readonly StateValue[];
  /** `complete`: the coding submission's pull requests as they landed, replacing the recorded ones */
  readonly pullRequests?: readonly StateValue[];
  /** `complete`: the promotion receipt, `{ mode: "paths", paths }` or `{ mode: "not-required", evidence }` */
  readonly promotion?: Readonly<Record<string, StateValue>>;
  /** `complete`: every outlives-me item with the owner that took it; default none */
  readonly outlives?: readonly StateValue[];
  /** `complete`: each decision's disposition; default none */
  readonly decisionDispositions?: readonly StateValue[];
  /** `complete`: when the work landed, never in the future; default now */
  readonly completedAt?: string;
  /** `handover`: steps an earlier partial reply says landed: `journal`, `overview`, `checkpoint` */
  readonly skip?: readonly string[];
  /** `open`, `resume`, and `lease` with op `ensure`: take the lease when its holder's has expired; an unexpired lease is never taken */
  readonly takeover?: boolean;
}

/** what an action returns: prose, and how it ended */
export interface StreamResult {
  readonly unchanged?: boolean;
  readonly leaseState?: LeaseOutcome["status"];
  /** work IDs whose overview row the action's overview write left stale */
  readonly stale?: readonly string[];
  /** what a write that landed should not stay in, such as an overview over its soft limit */
  readonly warning?: string;
  readonly status: StreamStatus;
  readonly text: string;
}

/** the session the tool serves; the lease tokens live in it and in no reply */
export interface StreamSession {
  /** absolute state root */
  readonly root: string;
  /** who the harness says the session is; a subagent session reads and checks only */
  readonly caller: Caller;
  /** the exact runtime session id */
  readonly runtime: string;
  /** the leases this session holds */
  readonly leases: SessionLeases;
  /** the stream later calls use when they name none */
  open?: string;
}

/** collaborators a caller may replace */
export interface StreamDeps {
  readonly now?: () => Date;
  /** replaces the lease-verified writer, as `UpdateDeps.writer` does */
  readonly writer?: (workDirectory: string, token: string) => StateWriter;
  /** replaces the checkpoint library; a test seam */
  readonly checkpoint?: typeof runOwnerAction;
  /** where the approval helper runs: its resolver finds the state root from the checkout and `HOME`, so a test points both at a sandbox */
  readonly helper?: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv };
  /** where the approval hook records the sources it announced; a test points it at a sandbox */
  readonly approvals?: string;
}

/** the actions a subagent session may run: neither writes state */
export const READ_ONLY: ReadonlySet<StreamAction> = NON_MUTATING as ReadonlySet<StreamAction>;

/** the shape of a Work ID, as `resolve-state-workspace` enforces it */
const WORK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** the capability a lease taken through this tool names */
const CAPABILITY = "essential:state-stream";

/** the most characters of an overview row's `nextAction` */
const NEXT_ACTION_LIMIT = 200;

/**
 * starts a session
 * @param root absolute state root
 * @param options the runtime session id, the caller the harness identified, and the clock
 * @returns a session holding no lease
 */
export function newStreamSession(
  root: string,
  options: { readonly runtime: string; readonly caller: Caller; readonly clock?: () => Date },
): StreamSession {
  return { root, caller: options.caller, runtime: options.runtime, leases: new SessionLeases(options.runtime, CAPABILITY, options.clock, undefined, true) };
}

/**
 * runs one lifecycle action
 * @param session the session, which holds the lease tokens
 * @param input the action and its arguments
 * @param deps replacements for collaborators
 * @returns prose for the agent and how the action ended; never a lease token
 */
export function stateStream(session: StreamSession, input: StreamInput, deps: StreamDeps = {}): StreamResult {
  const result = run(session, input, deps);

  return { ...result, text: session.leases.scrub(result.text) };
}

/**
 * checks who calls and which stream, then dispatches the action
 * @param session the session
 * @param input the action and its arguments
 * @param deps replacements for collaborators
 * @returns the reply, before the tokens are scrubbed from it
 */
function run(session: StreamSession, input: StreamInput, deps: StreamDeps): StreamResult {
  if (session.caller.role === "subagent" && !SUBAGENT_ACTIONS.has(input.action)) {
    return refused(subagentStreamRefusal(input.action));
  }

  if (input.action === "check" && input.scope !== undefined && input.scope !== "work") return checkState(session, input, deps);

  const workId = input.stream ?? session.open;

  if (workId === undefined) return refused("pass stream: the Work ID, or open a stream first");

  if (!WORK_ID.test(workId)) return refused(`'${workId}' is not a Work ID: lowercase words joined by single hyphens`);

  const call: Call = { session, input, workId, work: join(session.root, "works", workId), deps, notes: [], unused: false };
  const result = dispatch(call);

  // nothing was written under it, so a lease taken only for this call would just keep other sessions out for its whole lifetime
  if (call.unused && !TAKES_LEASE.has(input.action)) session.leases.release(call.work, workId);

  const [first, ...rest] = result.text.split("\n");

  return { ...result, text: [first, ...call.notes, ...rest].join("\n") };
}

/**
 * runs the call's action
 * @param call the call
 * @returns the action's reply
 */
function dispatch(call: Call): StreamResult {
  const { input } = call;

  try {
    switch (input.action) {
      case "open":
        return open(call);
      case "resume":
        return resume(call);
      case "status":
        return status(call);
      case "lease":
        return leaseAction(call);
      case "check-plan":
        return checkPlan(call);
      case "approve-plan":
        return approvePlan(call);
      case "checkpoint":
        return checkpoint(call);
      case "handover":
        return handover(call);
      case "submit":
        return submit(call);
      case "complete":
        return complete(call);
      case "reopen":
        return reopen(call);
      case "publish":
        return publish(call);
      case "park":
        return park(call, parkCapabilities(call));
      case "unpark":
        return unpark(call, unparkCapabilities(call));
      case "check":
        return check(call);
      case "archive":
        return archive(call);
      default:
        return refused(`unknown action '${String(input.action)}'; the actions are ${STREAM_ACTIONS.join(", ")}`);
    }
  } catch (exception) {
    if (exception instanceof LegacyStream) return { status: "legacy_stream", text: `legacy_stream · ${exception.issue.message}` };

    return { status: "failed", text: `failed · ${(exception as Error).message}` };
  }
}

/** what an action works on */
interface Call {
  readonly session: StreamSession;
  readonly input: StreamInput;
  readonly workId: string;
  /** absolute work directory */
  readonly work: string;
  readonly deps: StreamDeps;
  /** what the call did beyond its action, such as taking a lease over, which its reply says right after the first line */
  readonly notes: string[];
  /** whether the call took the lease and has written nothing under it, so it gives the lease back when it ends */
  unused: boolean;
}

/** the actions that take the lease to keep it, whatever else they answer; an unpark takes it once the stream is back in `works/` */
const TAKES_LEASE: ReadonlySet<StreamAction> = new Set(["open", "resume", "lease", "unpark"]);

/** a lease this session holds */
type Held = Extract<LeaseOutcome, { status: "held" }>;

/**
 * wraps a refusal
 * @param text why
 * @returns the reply
 */
function refused(text: string): StreamResult {
  return { status: "refused", text: `refused · ${text}` };
}

/**
 * the reply for a stream `works/` does not hold; a parked one is pointed to `unpark`, which alone brings it back
 * @param call the call
 * @param then what the caller does next when no stream holds the id at all
 * @returns the `not_found` reply
 */
function noStream(call: Call, then = ""): StreamResult {
  const { session, workId } = call;

  return { status: "not_found", text: parkedIn(session.root, workId) ? `not_found · ${workId} is parked in archive/; bring it back with state_stream unpark` : `not_found · no stream ${workId}${then}` };
}

/**
 * opens a stream: selects it, or bootstraps it when no stream owns the id, then holds its lease
 * @param call the call
 * @returns the reply listing every write
 */
function open(call: Call): StreamResult {
  const { session, workId, work } = call;
  const writes: string[] = [];

  if (existsSync(join(session.root, "archive", workId))) return refused(parkedIn(session.root, workId) ? `${workId} is parked in archive/; bring it back with state_stream unpark, since a Work ID is never reused` : `${workId} is archived; a Work ID is never reused, so open a stream under a new id`);

  if (!existsSync(work)) {
    mkdirSync(join(work, "state"), { recursive: true });
    writes.push(`works/${workId}/`);
  }

  const held = acquire(call);

  if (held.status !== "held") return held;

  const fresh = !existsSync(join(work, "state.mdcx")) && !existsSync(join(work, "state.md"));

  if (fresh) {
    const created = bootstrap(call);

    if (created.status !== "ok") return created;

    writes.push(...created.text.split("\n"));
  }

  session.open = workId;

  return {
    status: "ok",
    text: [`ok · ${fresh ? "opened" : "selected"} ${workId} · ${leaseLine(held)}`, ...writes.map((path) => `wrote ${path}`)].join("\n"),
  };
}

/**
 * writes the documents a new stream starts with, and the state root's actors when no stream has created them
 * @param call the call
 * @returns the paths written, one per line, or a refusal
 */
function bootstrap(call: Call): StreamResult {
  const { session, workId, work, deps } = call;
  const token = session.leases.tokenFor(workId, work);

  if (token === undefined) return { status: "lease_lost", text: `lease_lost · ${describeLoss(workId, { status: "free" })}` };

  const missing = new Map(
    bootstrapDocuments({
      workId,
      writtenUnder: stateContractRevision(),
      timestamp: stampOf(call),
    })
      .filter((document) => !existsSync(join(session.root, document.path)))
      .map((document) => [document.path, document.content]),
  );
  const actors = missing.get(ACTORS);
  const created: string[] = [];

  // every stream shares the actors, so they are created outside this stream's transaction, whose rollback could not remove them
  if (actors !== undefined) {
    const result = attempt((deps.writer ?? stateWriter)(work, token), { path: ACTORS, content: actors, expected: "none" });

    // stale: another stream created them first, and its file stays
    if (result.status !== "written" && result.status !== "stale") return { status: "failed", text: `failed · bootstrap of ${workId} wrote nothing: ${result.detail}` };

    if (result.status === "written") created.push(ACTORS);

    missing.delete(ACTORS);
  }

  const outcome = commitStateTransaction({
    workDirectory: work,
    token,
    documents: missing,
    ...(deps.writer === undefined ? {} : { writer: deps.writer(work, token) }),
  });

  if (outcome.status !== "committed") return { status: "failed", text: `failed · bootstrap of ${workId} wrote ${created.length > 0 ? `only ${ACTORS}` : "nothing"}: ${JSON.stringify(outcome)}` };

  return { status: "ok", text: [...created, ...outcome.written].join("\n") };
}

/**
 * takes the lease and answers everything the next step needs in one reply
 * @param call the call
 * @returns the brief, the runnable tasks, and the open findings, with the worst status the reads returned
 */
function resume(call: Call): StreamResult {
  const { session, workId, work } = call;

  if (!existsSync(work)) return noStream(call, "; open it first");

  const held = acquire(call);

  if (held.status !== "held") return held;

  session.open = workId;

  const summary = summaryOf(call);

  return { status: summary.status, text: `resumed ${workId} · ${leaseLine(held)}\n${summary.text}` };
}

/**
 * answers what `resume` does, taking no lease
 * @param call the call
 * @returns the same reply, with the lease as it stands
 */
function status(call: Call): StreamResult {
  const { session, workId, work } = call;

  if (!existsSync(work)) return noStream(call);

  const found = session.leases.inspect(work);
  const lease =
    found.kind === "present"
      ? session.leases.owns(workId, found.record)
        ? `lease held by this session until ${found.record.expires_at}`
        : `lease held by session ${found.record.owner_session} until ${found.record.expires_at}${found.expired ? " (expired)" : ""}`
      : found.kind === "free"
        ? "no lease"
        : "lease file unreadable";
  const summary = summaryOf(call);

  return { status: summary.status, text: [`status ${workId} · ${lease}`, summary.text].join("\n") };
}

/**
 * reads the resume view as one batch, so the engine's budget caps it; the brief already shows the newest journal events, so no separate tail repeats them
 * @param call the call
 * @returns the batch's prose and the worst status any item returned, so a caller that branches on status sees a legacy, unparsable, or refused read
 */
function summaryOf(call: Call): StreamResult {
  const { session, workId } = call;
  const reply = stateRead(session.root, {
    stream: workId,
    items: [
      { view: "brief" },
      { view: "runnable" },
      { find: { kinds: ["review-area"], type: "finding", where: { status: "open" }, in: "stream" } },
    ],
  });
  const statuses: readonly string[] = [reply.status, ...(reply.results ?? []).map((entry) => entry.status)];
  const worst = (["legacy_stream", "parse_error", "refused", "not_found"] as const).find((candidate) => statuses.includes(candidate));

  return { status: worst === undefined ? "ok" : worst === "parse_error" ? "failed" : worst, text: reply.text };
}

/**
 * ensures, renews, or releases the lease
 * @param call the call
 * @returns the reply; the token is in no case part of it
 */
function leaseAction(call: Call): StreamResult {
  const { session, workId, work, input } = call;
  const op = input.op ?? "ensure";

  if (!existsSync(work)) return noStream(call);

  if (op === "ensure") {
    const held = acquire(call);

    return held.status === "held" ? { status: "ok", text: `ok · ${leaseLine(held)}` } : held;
  }

  if (input.takeover === true) return refused(`lease op '${op}' never takes a lease; send op ensure with takeover: true to take an expired one`);

  if (op === "renew") {
    const held = session.leases.renew(work, workId);

    return held.status === "held" ? { status: "ok", text: `ok · renewed · ${leaseLine(held)}` } : leaseRefusal(call, held);
  }

  if (op === "release") {
    const released = session.leases.release(work, workId);

    if (released.status !== "released") return leaseRefusal(call, released);

    return { status: "ok", unchanged: !released.held, text: `ok · ${released.held ? "released the lease on" : "no lease to release on"} ${workId}` };
  }

  return refused(`lease op '${op}' is not ensure, renew, or release`);
}

/**
 * words a lease the session does not hold, with the step to take
 * @param call the call
 * @param outcome why
 * @returns `lease_lost`, or `failed` for a lease file it cannot trust
 */
function leaseRefusal(call: Call, outcome: LeaseOutcome): StreamResult {
  const { workId } = call;
  const why = describeLoss(workId, outcome);

  if (outcome.status === "free") return { leaseState: outcome.status, status: "lease_lost", text: `lease_lost · ${why}; send lease with op ensure to take it` };

  if (outcome.status === "foreign") {
    const next = outcome.expired
      ? "it has expired: resend open, resume, or lease ensure with takeover: true to take it, which journals a lease event; never write under it before"
      : "another session is writing it: wait until it expires or ask the user; never write under it, and takeover is refused while it is live";

    return { leaseState: outcome.status, status: "lease_lost", text: `lease_lost · ${why}; ${next}` };
  }

  if (outcome.status === "orphaned" || outcome.status === "expired") {
    const expired = outcome.status === "expired" || outcome.expired;

    return { leaseState: outcome.status, status: "lease_lost", text: `lease_lost · ${why}; ${expired ? "resend open, resume, or lease ensure with takeover: true to take it, which journals a lease event" : "if this server restarted, resend the same call: the session gets its lease back once the old process is gone and the heartbeat is over a minute old; if another process of this session still runs, leave the write to it, or wait for the lease to expire and take it with takeover: true"}` };
  }

  if (outcome.status === "corrupt") return { leaseState: outcome.status, status: "failed", text: `failed · ${why}; ${outcome.recent === true ? "ask the user, then run essential:doctor with their approval" : "if it has not changed for 30 minutes, resend open, resume, or lease ensure with takeover: true to replace it, which journals a lease event with its hash and size; otherwise ask the user and run essential:doctor with their approval"}` };

  if (outcome.status === "busy") return { leaseState: outcome.status, status: "failed", text: `failed · ${why}; nothing changed, so resend the same call` };

  return { leaseState: outcome.status, status: "failed", text: `failed · ${why}` };
}

/**
 * holds the stream's lease for a call and journals it when it replaced another
 * @param call the call, whose notes say what was replaced
 * @returns the held lease, or why the call cannot go on
 */
function acquire(call: Call): Held | StreamResult {
  const held = hold(call);

  if (held.status !== "held") return held;

  return recordTaken(call, held) ?? held;
}

/**
 * journals a lease that replaced another before the call writes under it, and notes it for the reply
 * @param call the call
 * @param held the lease the call holds
 * @returns undefined once recorded or when nothing was replaced, or the reply of a journal that could not take the event
 */
function recordTaken(call: Call, held: Held): StreamResult | undefined {
  const taken = journalTaken(call, held);

  if (taken === undefined) return undefined;

  call.unused = false;

  if (!taken.journaled) return { status: "partial", text: `partial · ${taken.text}` };

  call.notes.push(taken.text);

  return undefined;
}

/**
 * holds the stream's lease: takes a free one, renews this session's, takes this session's own back after a restart, or, only when asked, takes another over under the rules of `SessionLeases.takeover`
 * @param call the call
 * @returns the held lease, whose `previous` or `replaced` is still to be journaled, or the refusal
 */
function hold(call: Call): Held | StreamResult {
  const { session, workId, work, input } = call;
  let held = session.leases.ensure(work, workId);

  if (input.takeover === true && (held.status === "foreign" || held.status === "orphaned" || held.status === "corrupt")) {
    held = session.leases.takeover(work, workId);

    if (held.status === "foreign" && !held.expired) return { status: "lease_lost", text: `lease_lost · ${describeLoss(workId, held)}; takeover is allowed only when the holder's lease has expired, and this one is live, so wait or ask the user` };
  }

  if (held.status !== "held") return leaseRefusal(call, held);

  call.unused = held.acquired;

  return held;
}

/**
 * journals a lease that replaced another; it writes to the journal and the root, so it runs before a call reads them or after the call has written them
 * @param call the call
 * @param held the lease the call holds
 * @returns what was replaced and whether the journal says so, or undefined when nothing was replaced
 */
function journalTaken(call: Call, held: Held): { readonly journaled: boolean; readonly text: string } | undefined {
  const replaced = replacedLease(call, held);

  if (replaced === undefined) return undefined;

  const { took, event } = replaced;

  try {
    return { journaled: true, text: `${took}; journal ${appendEvent(call, event)}` };
  } catch (exception) {
    return { journaled: false, text: `${took}, and the lease is held, but the journal event failed: ${(exception as Error).message}; append a lease event to state/journal.mdcx` };
  }
}

/**
 * words the lease a held one replaced
 * @param call the call
 * @param held the lease the call holds
 * @returns what was replaced and the event that journals it, or undefined when nothing was replaced
 */
function replacedLease(call: Call, held: Held): { readonly took: string; readonly event: StreamEvent } | undefined {
  if (held.previous === undefined && held.replaced === undefined) return undefined;

  const took =
    held.kind === "corrupt"
      ? `replaced an unreadable lease.json (sha256 ${held.replaced?.sha256.slice(0, 12)}, ${held.replaced?.size} bytes)`
      : held.kind === "restart"
        ? `took back this session's own lease after a server restart (server process ${held.previous?.server_pid} gone, last heartbeat ${held.previous?.heartbeat_at})`
        : `took over the expired lease of session ${held.previous?.owner_session} (expired ${held.previous?.expires_at})`;

  return { took, event: { eventType: "lease", summary: `${took}; ${CAPABILITY} holds ${call.workId} from ${held.record.acquired_at}` } };
}

/**
 * runs one `state_update` under the session's lease, holding it only once the engine has validated the call and asks for it; a lease that replaced another is journaled after the write, because the engine has read the journal by then
 * @param session the session
 * @param write runs the engine under the lease access it is given
 * @returns the engine's reply, or why the lease could not be held
 */
export function updateUnderLease(session: StreamSession, write: (lease: LeaseAccess) => StateUpdateResult): StateUpdateResult | StreamResult {
  const directory = (workId: string) => join(session.root, "works", workId);
  const lease = session.leases.access(directory);
  let refusal: StreamResult | undefined;
  let taken: { readonly call: Call; readonly held: Held } | undefined;
  let result: StateUpdateResult;
  let note: ReturnType<typeof journalTaken>;
  const markTaken = (grant: LeaseGrant): LeaseGrant => (taken === undefined || grant.status === "lost" ? grant : { ...grant, isTaken: true });

  try {
    result = write({
      renew: (workId) => markTaken(lease.renew(workId)),
      status(workId) {
        if (session.caller.role === "main" && session.leases.tokenFor(workId, directory(workId)) === undefined) {
          const call: Call = { session, input: { action: "lease" }, workId, work: directory(workId), deps: {}, notes: [], unused: false };
          const held = hold(call);

          if (held.status !== "held") {
            refusal = held;

            return { status: "lost", detail: held.text };
          }

          taken = { call, held };
        }

        return markTaken(lease.status(workId));
      },
    });
  } finally {
    // also after a write that threw: the session keeps the lease, and no later call knows what it replaced
    note = taken === undefined ? undefined : journalTaken(taken.call, taken.held);
  }

  return refusal ?? (note === undefined ? result : { ...result, text: `${result.text}\n${note.text}` });
}

/**
 * words a held lease without its token
 * @param held the lease
 * @returns when it expires
 */
function leaseLine(held: Held): string {
  return `lease held until ${held.record.expires_at}`;
}

/**
 * the engine's lease access, bound to this session
 * @param call the call
 * @returns what `stateUpdate` asks the lease through
 */
function accessOf(call: Call): ReturnType<SessionLeases["access"]> {
  return call.session.leases.access((workId) => join(call.session.root, "works", workId));
}

/**
 * applies ops through the write engine under this session's lease
 * @param call the call
 * @param ops the ops
 * @param doc the document they edit, default the stream
 * @param route the internal route sending the ops: approve-plan journaling the approval it saved, or a phase move writing the lifecycle keys
 * @returns the engine's reply
 */
function update(call: Call, ops: readonly UpdateOp[], doc?: string, route: { readonly approval?: true; readonly lifecycle?: true } = {}): StateUpdateResult {
  const reply = stateUpdate(
    call.session.root,
    { stream: call.workId, ...(doc === undefined ? {} : { doc }), ops },
    {
      lease: accessOf(call),
      caller: call.session.caller,
      citing: (session, refs, depth) => citingNodes(session, refs, depth),
      ...(call.deps.writer === undefined ? {} : { writer: call.deps.writer }),
      ...(call.deps.now === undefined ? {} : { now: call.deps.now }),
      ...route,
    },
  );

  if (REACHED_FILES.has(reply.status) && reply.unchanged !== true) call.unused = false;

  return reply;
}

/** the engine statuses of a write that reached the files, whole or in part */
const REACHED_FILES: ReadonlySet<StateUpdateResult["status"]> = new Set(["ok", "unverified", "lease_lost", "write_failed"]);

/**
 * records the approval, then builds the three projections from the approved plan or its format repair, saves them through the approval helper, and only then journals the approval; a projection problem keeps the recorded approval and comes back as findings
 * @param call the call
 * @returns the reply naming what was recorded, built, and written
 */
function approvePlan(call: Call): StreamResult {
  const { session, workId, work, input, deps } = call;

  if (typeof input.plan !== "string" || input.plan.trim() === "") return refused("approve-plan needs plan: the approved plan, exactly as approved");

  const plan = inputText(input.plan, "plan");

  if (typeof plan !== "string") return refused(plan.refusal);

  if (input.repaired !== undefined && typeof input.repaired !== "string") return refused("repaired must be the repaired plan's text, or the absolute path of the file holding it");

  const repaired = input.repaired === undefined || input.repaired.trim() === "" ? undefined : inputText(input.repaired, "repaired");

  if (repaired !== undefined && typeof repaired !== "string") return refused(repaired.refusal);

  if (input.source === undefined || input.source === "") return refused("approve-plan needs source: the approval source the hook announced for the approving submission");

  const source = input.source;
  const records = deps.approvals ?? approvalRecordDirectory();
  const provenance = checkApprovalSource(records, input.source, plan, { workId, session: session.runtime });

  if (provenance.status === "refused") return refused(provenance.reason);

  if (!existsSync(work)) return noStream(call, "; open it first");

  const held = acquire(call);

  if (held.status !== "held") return held;

  const token = session.leases.tokenFor(workId, work);

  if (token === undefined) return { status: "lease_lost", text: `lease_lost · ${describeLoss(workId, { status: "free" })}` };

  const read = (name: string): string | undefined => {
    try {
      return readFileSync(join(work, name), "utf8");
    } catch {
      return undefined;
    }
  };
  const state = read("state.mdcx");

  if (state === undefined) return refused(`${workId} has no state.mdcx; open the stream first`);

  if (openSession(session.root).content(`works/${workId}/state/journal.mdcx`) === undefined) return refused(`${workId} has no state/journal.mdcx to record the approval in; open the stream first`);

  // a redelivered approval that already landed and was journaled changes nothing: the journal event moved state.mdcx, so the helper would see new projections for an old approval
  if (approvalJournaled(session.root, workId, input.source, plan)) return { status: "ok", unchanged: true, text: `ok · plan already approved and journaled\njournal · already records this approval` };

  // the record is stamped with this stream before anything is built or saved, so a second stream cannot spend the same approval while this save is in flight or awaits a repair; a replay here passes the check, which accepts the stream the record names
  const unbound = consumeApproval(records, input.source, workId);

  if (unbound !== undefined) return refused(`the approval record could not be stamped for ${workId}: ${unbound}; nothing was written`);

  // a format repair replaces only the text projected; the approved plan stays the evidence the approval binds
  const repair = repaired === plan ? undefined : repaired;
  // the projections are built from the state as it stands; the helper's check returns an invalid set as findings before it publishes, and an oversized one as warnings on its reply
  const documents = { workId, goal: read("goal.mdcx"), state, remainder: read("plan.mdcx"), citations: citationSources(work), now: stampOf(call) };
  const build = (text: string): ProjectionOutcome => buildProjections({ ...documents, plan: text });
  const chosen = chooseProjection(build, plan, repair);

  if (chosen.kind === "unprojectable_repair") return { status: "refused", text: [`refused · the repaired plan cannot be projected, so nothing was published or journaled`, ...chosen.findings.map((finding) => `finding · ${finding}`), "fix the repair's format and resend with the same plan and source"].join("\n") };

  // a private directory holds the staged files, so no other user reads them while the helper runs
  const staging = mkdtempSync(join(tmpdir(), "state-stream-plan-"));

  try {
    const stage = (name: string, text: string): string => {
      writeFileSync(join(staging, name), text, { mode: 0o600 });

      return join(staging, name);
    };
    const approved = ["--plan-file", stage("approved.txt", plan)];
    // a plan that cannot be projected still records its approval, so the agent repairs the format without asking the user again
    const args =
      chosen.kind === "record_only"
        ? ["--record-only", ...approved]
        : [
            ...approved,
            "--goal-file", stage("goal.mdcx", chosen.built.goal),
            "--state-file", stage("state.mdcx", chosen.built.state),
            "--remainder-file", stage("plan.mdcx", chosen.built.remainder),
            ...(repair === undefined ? [] : ["--repair-file", stage("repair.txt", repair)]),
          ];
    // the token rides the environment of the one child that needs it, which only this user can read, never the argv every local `ps` shows
    const run = (helperArgs: readonly string[], build: { readonly notes: readonly string[]; readonly findings: readonly string[] }): StreamResult => {
      call.unused = false;

      const completed = spawnSync(resolve(import.meta.dirname, "../save-approved-plan"), ["--work-id", workId, ...helperArgs, "--source", source], {
        encoding: "utf8",
        cwd: deps.helper?.cwd,
        env: { ...process.env, ...deps.helper?.env, ESSENTIAL_LEASE_TOKEN: token },
      });

      if (completed.error !== undefined) return { status: "failed", text: `failed · the approval helper could not start: ${completed.error.message}` };

      return planReply(call, { stdout: completed.stdout, code: completed.status }, build);
    };
    // a repair that answers the plan's own findings first records the approval those findings license, even when no earlier call did, so the approval is saved before anything else
    const recordedFirst = chosen.kind === "projected" && chosen.recordFirst ? run(["--record-only", ...approved], { notes: [], findings: [] }) : undefined;

    if (recordedFirst !== undefined && recordedFirst.status !== "needs_repair") return recordedFirst;

    const notes = [...(chosen.kind === "projected" ? chosen.built.notes : []), provenance.note];
    const saved = run(args, { notes, findings: chosen.kind === "record_only" ? chosen.findings : [] });

    if (saved.status !== "ok") return saved;

    const recordedWrites = (recordedFirst?.text.split("\n") ?? []).filter((line) => line.startsWith("wrote "));

    return journalApproval(call, { ...saved, text: [saved.text, ...recordedWrites].join("\n") }, { plan, source: input.source, repair });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** what an approval saves: the projections built from the plan or its repair, the approval alone, or nothing when only the repair is malformed */
type ProjectionChoice =
  | {
      readonly kind: "projected";
      readonly built: Extract<ProjectionOutcome, { status: "built" }>;
      /** whether the repair answers the approved plan's own findings, whose approval is recorded first */
      readonly recordFirst: boolean;
    }
  | { readonly kind: "record_only"; readonly findings: readonly string[] }
  | { readonly kind: "unprojectable_repair"; readonly findings: readonly string[] };

/**
 * chooses what the helper saves, judging the approved plan on its own first: only a plan that cannot itself be projected records its approval alone, so a malformed repair never stands in for findings the plan does not have
 * @param build builds the projections of one text
 * @param plan the approved plan
 * @param repair its format repair, if any
 * @returns the projections to save, the findings that record the approval alone, or the findings of a repair to refuse
 */
function chooseProjection(build: (text: string) => ProjectionOutcome, plan: string, repair: string | undefined): ProjectionChoice {
  const own = build(plan);
  const built = repair === undefined ? own : build(repair);

  if (built.status === "built") return { kind: "projected", built, recordFirst: own.status === "refused" };

  return own.status === "refused" ? { kind: "record_only", findings: built.findings } : { kind: "unprojectable_repair", findings: built.findings };
}

/** how a refusal of a text input names what it expected, and whether the call spent anything by failing */
const TEXT_INPUTS = {
  plan: { kind: "a plan", owner: "the plan's", approved: "the approved plan's", retry: "; the approval is not spent, so resend with the same source" },
  repaired: { kind: "a plan", owner: "the plan's", approved: "the approved plan's", retry: "; the approval is not spent, so resend with the same source" },
  retrospective: { kind: "a retrospective", owner: "the retrospective's", approved: "the retrospective's", retry: "" },
} as const;

/**
 * reads a text input: its text, or the text of the file an absolute path names, since an approved plan or a retrospective is never a single line
 * @param value the input as sent
 * @param field the input's name, for the refusal
 * @returns the text, or why it cannot be taken, leaving an approval unspent
 */
function inputText(value: string, field: keyof typeof TEXT_INPUTS): string | { readonly refusal: string } {
  const line = value.trim();
  const { kind, owner, approved, retry } = TEXT_INPUTS[field];

  if (line.includes("\n")) return value;

  const bytes = regularFileBytes(line);

  if (bytes !== undefined) {
    try {
      // a fatal decoder refuses invalid UTF-8 rather than recording replacement characters, and a kept byte-order mark keeps the recorded bytes the file's
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return { refusal: `${line} is not UTF-8 text; send ${approved} text instead${retry}` };
    }
  }

  return { refusal: `${field} is one line, not ${kind}: send ${owner} text, or the absolute path of the regular file holding it${retry}` };
}

/**
 * reads the regular file an absolute path names
 * @param line the path as sent
 * @returns its bytes, or undefined when the line names no readable regular file
 */
function regularFileBytes(line: string): Buffer | undefined {
  try {
    if (!isAbsolute(line) || !lstatSync(line).isFile()) return;
    const fd = openSync(line, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      return fstatSync(fd).isFile() ? readFileSync(fd) : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/**
 * reads the documents of a stream that may cite a criterion or scope id: decisions, reviews, and journal segments
 * @param work absolute work directory
 * @returns each Markdown file's path under the stream and its text
 */
function citationSources(work: string): { readonly path: string; readonly text: string }[] {
  const found: { path: string; text: string }[] = [];

  for (const directory of ["decisions", "reviews", "state"]) {
    let names: string[];

    try {
      names = readdirSync(join(work, directory), { recursive: true, encoding: "utf8" }).sort();
    } catch {
      continue;
    }

    for (const name of names) {
      const path = join(work, directory, name);

      try {
        if (/\.(md|mdcx)$/.test(name) && lstatSync(path).isFile()) found.push({ path: `${directory}/${name}`, text: readFileSync(path, "utf8") });
      } catch {
        // an unreadable file cites nothing this build can see
      }
    }
  }

  return found;
}

/**
 * whether the journal already holds the event of this exact approval: a decoded event whose summary names the source and the plan's full SHA-256, with or without the format repair it projected, never a substring of the journal text
 * @param root the state root
 * @param workId the stream
 * @param source the approving submission
 * @param plan the approved plan
 * @returns true when the approval was journaled
 */
function approvalJournaled(root: string, workId: string, source: string, plan: string): boolean {
  const path = `works/${workId}/state/journal.mdcx`;
  const decoded = decodeDocument(openSession(root).content(path) ?? "", "journal", path);

  if (decoded.status !== "decoded") return false;

  const summary = approvalSummary(source, plan);
  // the marker has a fixed length, so the summary of this approval with a repair extends it only after a comma
  const repaired = `${summary.slice(0, -1)}, format repair `;

  return decoded.document.blocks.some((block) => {
    const text = "type" in block && block.type === "event" ? (block.attributes as { summary?: unknown }).summary : undefined;

    return typeof text === "string" && (text === summary || text.startsWith(repaired));
  });
}

/**
 * the journal summary of one approval
 * @param source the approving submission
 * @param plan the approved plan
 * @param repair the format repair projected in its place, if any
 * @returns the summary, which carries the plan's full SHA-256, the source-and-plan marker, and the repair's SHA-256 when one was projected
 */
function approvalSummary(source: string, plan: string, repair?: string): string {
  const repaired = repair === undefined ? "" : `, format repair ${createHash("sha256").update(repair).digest("hex")}`;

  return `Approved plan ${createHash("sha256").update(plan).digest("hex")} (${approvalMarker(source, plan)}${repaired})`;
}

/**
 * names one approval in the journal: the source and the plan's SHA-256 together, so the same source for another plan is another approval
 * @param source the approving submission
 * @param plan the approved plan
 * @returns the marker the journal event carries
 */
function approvalMarker(source: string, plan: string): string {
  const digest = createHash("sha256").update(plan).digest("hex");

  return `approval ${createHash("sha256").update(`${source}\n${digest}`).digest("hex").slice(0, 16)}`;
}

/**
 * journals an approval that is already saved, once per source and plan
 * @param call the call
 * @param saved the helper's ok reply
 * @param approval the approved plan, its approving submission, and the format repair projected in its place, if any
 * @param approval.plan the approved plan
 * @param approval.source the approving submission
 * @param approval.repair the format repair, if any
 * @returns the reply with the journal line, or `partial` naming the resend when the append failed
 */
function journalApproval(call: Call, saved: StreamResult, approval: { readonly plan: string; readonly source: string; readonly repair: string | undefined }): StreamResult {
  const { plan, source, repair } = approval;

  try {
    const line = `journal · ${appendEvent(call, { eventType: "revision", capability: "essential:approve-plan", summary: approvalSummary(source, plan, repair) })}`;

    return { status: "ok", text: `${saved.text}\n${line}` };
  } catch (exception) {
    const resend = repair === undefined ? "the same plan and source" : "the same plan, source, and repaired";

    return { status: "partial", text: `partial · the plan is saved, but the journal event failed: ${(exception as Error).message}\n${saved.text}\nresend approve-plan with ${resend} to append it; the save is idempotent` };
  }
}

/**
 * words the approval helper's JSON result
 * @param call the call
 * @param helper what the helper printed and how it exited
 * @param helper.stdout what it printed
 * @param helper.code how it exited
 * @param build what the build found
 * @param build.notes what the build and the provenance check did, which an ok reply lists
 * @param build.findings the build's findings, which a record-only save returns for repair
 * @returns the reply
 */
function planReply(call: Call, helper: { readonly stdout: string; readonly code: number | null }, build: { readonly notes: readonly string[]; readonly findings: readonly string[] }): StreamResult {
  const { stdout, code } = helper;
  const { notes, findings } = build;
  const result = parseJson(stdout);
  // the helper exits 3 when it recorded the approval but its projections need repair
  const repairable = code === 3 && result?.status === "needs_repair";

  if (result === undefined || (code !== 0 && result.status !== "error" && !repairable)) {
    return { status: "failed", text: `failed · the approval helper answered nothing usable (exit ${code ?? "none"})` };
  }

  if (code === 6) return { status: "legacy_stream", text: `legacy_stream · ${String(result.error ?? "a legacy stream")}` };

  const generated = Array.isArray(result.generated_files) ? (result.generated_files as string[]) : [];
  const wrote = generated.map((path) => `wrote ${path.replace(`${call.session.root}/`, "")}`);
  // the helper's soft-limit notices ride whichever reply it gave, since size never decides it
  const warnings = (Array.isArray(result.warnings) ? result.warnings : []).filter((warning): warning is string => typeof warning === "string").map((warning) => `warning · ${warning}`);

  if (repairable || result.status === "recorded") {
    const problems = repairable && Array.isArray(result.findings) ? result.findings.filter((finding): finding is string => typeof finding === "string") : findings;

    return {
      status: "needs_repair",
      text: [
        `needs_repair · approval recorded · approval sha256 ${String(result.sha256)}; no projection was saved`,
        ...problems.map((problem) => `finding · ${problem}`),
        ...warnings,
        ...notes,
        ...wrote,
        "resend approve-plan with the same plan and source, adding as repaired the plan with only its format fixed; a change to its scope, tasks, owners, or decisions needs the user's new approval instead",
      ].join("\n"),
    };
  }

  if (result.status === "saved" || result.status === "unchanged") {
    const projections = Object.entries((result.projections ?? {}) as Record<string, { sha256?: string }>);

    return {
      status: "ok",
      text: [
        `ok · plan ${result.status} · approval sha256 ${String(result.sha256)}`,
        ...(typeof result.repair_sha256 === "string" ? [`projected the format repair sha256 ${result.repair_sha256}`] : []),
        ...notes,
        ...warnings,
        ...projections.map(([name, value]) => `${name} sha256 ${String(value.sha256)}`),
        ...wrote,
      ].join("\n"),
    };
  }

  return { status: "refused", text: `refused · ${String(result.error ?? "the approval was not saved")}; nothing was published or journaled, though the approved bytes may already be recorded and the source is bound to this stream, so resend with the same source` };
}

/**
 * parses a helper's one JSON line
 * @param text its output
 * @returns the object, or undefined
 */
function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(text.trim().split("\n").at(-1) ?? "") as unknown;

    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * runs a checkpoint action under the held lease
 * @param call the call
 * @returns the record's state
 */
function checkpoint(call: Call): StreamResult {
  const { session, workId, work, input, deps } = call;
  const op = input.op;

  if (op !== "track" && op !== "dirty" && op !== "complete") return refused("checkpoint needs op: track, dirty, or complete");

  if (op === "dirty" && (input.reason === undefined || input.reason === "")) return refused("checkpoint dirty needs reason");

  const held = acquire(call);

  if (held.status !== "held") return held;

  const token = session.leases.tokenFor(workId, work);

  if (token === undefined) return { status: "lease_lost", text: `lease_lost · ${describeLoss(workId, { status: "free" })}` };

  const run: typeof runOwnerAction = (action, params) => {
    const saved = (deps.checkpoint ?? runOwnerAction)(action, params);

    // one the library refuses has saved nothing
    call.unused = false;

    return saved;
  };
  const options = {
    work,
    token,
    session: session.runtime,
    reason: input.reason,
    eventId: input.eventId,
    generation: input.generation,
    files: [...(input.files ?? [])],
    prompt: "",
  };
  const record = run(op, op === "complete" && input.generation === undefined ? { ...options, generation: generationOf(run, options) } : options) as { status?: string; generation?: number };

  return { status: "ok", text: `ok · checkpoint ${op} · generation ${record.generation ?? "?"} ${record.status ?? ""}`.trim() };
}

/**
 * reads the record's current generation by registering again, which never discards pending work
 * @param run the checkpoint library
 * @param options the call's options
 * @returns the generation
 */
function generationOf(run: typeof runOwnerAction, options: Parameters<typeof runOwnerAction>[1]): number {
  return ((run("track", options) as { generation?: number }).generation ?? 0);
}

/**
 * hands a stream over: journal event, overview row, checkpoint, then the lease, each reported
 * @param call the call
 * @returns the reply listing each step; a failed step keeps the lease and says what to resend
 */
function handover(call: Call): StreamResult {
  const { session, workId, work, input } = call;

  if (input.summary === undefined || input.summary.trim() === "") return refused("handover needs summary");

  if (input.next !== undefined && input.next.length > NEXT_ACTION_LIMIT) return refused(`next is ${input.next.length} characters; an overview row takes at most ${NEXT_ACTION_LIMIT}`);

  if (!existsSync(work)) return noStream(call);

  const held = acquire(call);

  if (held.status !== "held") return held;

  // a handover that stops partway keeps the lease for its resend, even when its first step is what failed
  call.unused = false;

  const skipped = new Set(input.skip ?? []);
  let flags: OverviewFlags = {};
  const steps: { readonly name: string; readonly run: () => string }[] = [
    { name: "journal", run: () => journalStep(call) },
    {
      name: "overview",
      run: () => {
        const step = overviewStep(call);

        flags = step.flags;

        return step.report;
      },
    },
    { name: "checkpoint", run: () => checkpointStep(call) },
  ];
  const lines: string[] = [];
  const ran: string[] = [];

  for (const step of steps) {
    if (skipped.has(step.name)) {
      lines.push(`${step.name} · skipped, landed earlier`);
      continue;
    }

    try {
      lines.push(`${step.name} · ${step.run()}`);
      ran.push(step.name);
    } catch (exception) {
      const resend = [...new Set([...skipped, ...ran])].map((name) => `"${name}"`).join(", ");

      return {
        status: "partial",
        text: [
          `partial · handover of ${workId} stopped at ${step.name}; the lease is kept`,
          ...lines,
          `${step.name} · failed: ${(exception as Error).message}`,
          `resend handover with skip: [${resend}] once the cause is fixed`,
        ].join("\n"),
      };
    }
  }

  const released = session.leases.release(work, workId);

  if (released.status !== "released") {
    // only a busy guard is worth resending for: a lease that now belongs to someone else, or is gone, cannot be released by this session
    const next = released.status === "busy" ? "resend handover with every step in skip to release it" : `a resend cannot release it: ${leaseRefusal(call, released).text}`;

    return { status: "partial", text: [`partial · every step of the handover of ${workId} landed, but the lease was not released`, ...lines, `lease · ${describeLoss(workId, released)}`, next].join("\n") };
  }

  lines.push("lease · released");

  if (session.open === workId) session.open = undefined;

  return { status: "ok", text: [`ok · handed over ${workId}`, ...lines].join("\n"), ...flags };
}

/**
 * appends the handover event to the journal
 * @param call the call
 * @returns the step's report
 */
function journalStep(call: Call): string {
  return appendEvent(call, { eventType: "status", summary: (call.input.summary as string).slice(0, 200), capability: "essential:handover" });
}

/** one journal event an action writes */
export interface StreamEvent {
  readonly eventType: "status" | "decision" | "revision" | "sync" | "sweep" | "lease";
  readonly summary: string;
  readonly capability?: string;
}

/**
 * appends one event to the stream's journal under the held lease
 * @param call the call
 * @param event what happened
 * @returns the step's report naming the event
 * @throws when the journal is missing or the engine refuses the append
 */
function appendEvent(call: Call, event: StreamEvent): string {
  const ops = eventOps(call, [event]);
  const reply = update(call, ops, undefined, event.capability === "essential:approve-plan" ? { approval: true } : {});

  return expectOk(reply, `appended ${(ops[0] as { readonly append: NodeInput }).append.ref} to the journal`);
}

/**
 * plans the journal events of one write, numbered after the events of the revision it will carry
 * @param call the call
 * @param events what happened, in order
 * @param staged the ops the same write applies first, whose events come before these
 * @returns the append ops
 * @throws when the journal is missing
 */
function eventOps(call: Call, events: readonly StreamEvent[], staged?: StagedUpdate): readonly UpdateOp[] {
  const { session, workId } = call;
  const opened = openSession(session.root);

  if (opened.load(`works/${workId}/state/journal.mdcx`) === undefined) throw new Error(`works/${workId}/state/journal.mdcx is missing; open the stream first`);

  const stream = decodeDocument(opened.content(`works/${workId}/state.mdcx`) ?? "", "stream", `works/${workId}/state.mdcx`);
  const current = stream.status === "decoded" ? Number((stream.document.attributes as { stateRevision?: number }).stateRevision ?? 0) : 0;
  const revision = current + 1;
  const first = nextEventSequence(opened, `works/${workId}`, revision, staged?.documents);

  return events.map((event, index) => ({
    doc: "journal",
    append: {
      type: "event",
      ref: `event-${revision}-${first + index}`,
      attrs: { at: stampOf(call), actor: "main-agent", capability: event.capability ?? CAPABILITY, eventType: event.eventType, subject: workId, summary: event.summary },
    },
  }));
}

/**
 * tells whether the journal already holds an event whose summary starts with this label under the revision the next write will carry, which an interrupted transaction left before it reached the stream root
 * @param call the call
 * @param label the lead of the event's summary
 * @returns true when that event is in place
 */
function pendingEvent(call: Call, label: string): boolean {
  const { session, workId } = call;
  const opened = openSession(session.root);
  const stream = decodeDocument(opened.content(`works/${workId}/state.mdcx`) ?? "", "stream", `works/${workId}/state.mdcx`);
  const events = decodeDocument(opened.content(`works/${workId}/state/journal.mdcx`) ?? "", "journal", `works/${workId}/state/journal.mdcx`);

  if (stream.status !== "decoded" || events.status !== "decoded") return false;

  // the root is written last, so an event its revision does not yet count belongs to the write that was cut short
  const revision = Number((stream.document.attributes as { stateRevision?: number }).stateRevision ?? 0) + 1;

  return entitiesOf(events.document, "event").some(({ ref, attributes }) => ref.startsWith(`event-${revision}-`) && String(attributes.summary).startsWith(label));
}

/**
 * the clock reading of a call
 * @param call the call
 * @returns the injected clock's instant, or the system's
 */
function nowOf(call: Pick<Call, "deps">): Date {
  return (call.deps.now ?? (() => new Date()))();
}

/**
 * the instant of a call, in the form the state files record
 * @param call the call
 * @returns an ISO-8601 UTC instant without milliseconds
 */
function stampOf(call: Pick<Call, "deps">): string {
  return isoSeconds(nowOf(call));
}

/**
 * refreshes the stream's overview row
 * @param call the call
 * @returns the step's report, and the stale rows and warning the overview write carried
 */
function overviewStep(call: Call): { readonly report: string; readonly flags: OverviewFlags } {
  const { input } = call;
  const row = overviewOps(call, { next: input.next ?? (input.summary as string).slice(0, NEXT_ACTION_LIMIT) });
  const reply = update(call, row.ops, "overview");

  return { report: expectOk(reply, `${row.has ? "updated" : "added"} the overview row stream-${call.workId}`), flags: flagsOf(reply) };
}

/** what an overview write leaves for the caller to act on */
type OverviewFlags = Pick<StreamResult, "stale" | "warning">;

/**
 * keeps the stale rows and warning of an overview write for the action's reply
 * @param reply the write's reply
 * @returns the flags it carried
 */
function flagsOf(reply: StateUpdateResult): OverviewFlags {
  return { ...(reply.stale === undefined ? {} : { stale: reply.stale }), ...(reply.warning === undefined ? {} : { warning: reply.warning }) };
}

/** what an action writes to the stream's overview row */
interface RowFields {
  readonly next: string;
  /** the phase a move sets; a handover leaves an existing row's phase as it stands */
  readonly phase?: string;
  /** the blocker the stream root carries after a move, which the row copies; undefined clears it */
  readonly blockedOn?: string;
}

/**
 * plans the stream's overview row after a status event: the fields on the row it has, or a new row in the Streams
 * section; `lastProgress` takes the event's date, per `essential:references/overviews.md`
 * @param call the call, whose summary heads a new row
 * @param fields what the row records
 * @returns the ops, and whether the row existed
 * @throws when the overview is missing or does not parse
 */
function overviewOps(call: Call, fields: RowFields): { readonly ops: readonly UpdateOp[]; readonly has: boolean } {
  const { session, workId, input } = call;
  const overview = openSession(session.root).load("overview.mdcx");

  if (overview === undefined || "error" in overview) throw new Error("overview.mdcx is missing or does not parse");

  const row = `stream-${workId}`;
  const has = listsStream(openSession(session.root).content("overview.mdcx"), workId);
  const lastProgress = progressDate(nowOf(call));
  const moved = fields.phase === undefined ? [] : [
    { doc: "overview", set: `${row}.phase`, to: fields.phase },
    { doc: "overview", set: `${row}.blockedOn`, to: fields.blockedOn ?? null },
  ] as const;
  const ops: readonly UpdateOp[] = has
    ? [{ doc: "overview", set: `${row}.nextAction`, to: fields.next }, { doc: "overview", set: `${row}.lastProgress`, to: lastProgress }, ...moved]
    : [
        {
          doc: "overview",
          append: {
            type: "stream-row",
            ref: row,
            attrs: {
              phase: fields.phase ?? "working",
              ...(fields.blockedOn === undefined ? {} : { blockedOn: fields.blockedOn }),
              lastProgress,
              headline: (input.summary as string).slice(0, 120),
              nextAction: fields.next,
              state: `works/${workId}/state.mdcx`,
            },
          },
          section: "Streams",
        },
      ];

  return { ops, has };
}

/**
 * acknowledges the checkpoint when this session registered one
 * @param call the call
 * @returns the step's report
 */
function checkpointStep(call: Call): string {
  const { session, workId, work, deps } = call;
  const token = session.leases.tokenFor(workId, work);

  if (token === undefined) throw new Error(describeLoss(workId, { status: "free" }));

  const run = deps.checkpoint ?? runOwnerAction;
  const options = { work, token, session: session.runtime, files: [], prompt: "" };
  const tracked = run("track", options) as { generation?: number; status?: string };

  if (tracked.status === "current") return `generation ${tracked.generation ?? 0} already current`;

  const done = run("complete", { ...options, generation: tracked.generation }) as { generation?: number };

  return `acknowledged generation ${done.generation ?? tracked.generation ?? 0}`;
}

/**
 * turns an engine reply into a step report or a failure
 * @param reply the engine's reply
 * @param report what a success says
 * @returns the report
 */
function expectOk(reply: StateUpdateResult, report: string): string {
  if (reply.status !== "ok") throw new Error(reply.text.split("\n")[0]);

  return `${report} (${reply.text.split("\n")[0]})`;
}

/** a decoded block as the phase moves and the archive gates read it */
type Node = { readonly type: string; readonly ref: string; readonly attributes: Readonly<Record<string, unknown>> };

/** the stream root as the phase moves and the archive gates read it */
interface StreamView {
  readonly attributes: { readonly phase?: string; readonly blockedOn?: string; readonly nextAction?: string };
  readonly nodes: readonly Node[];
}

/** the schema a submission node's attributes meet */
const SUBMISSION = streamModel.nodes["state:submission"].attributes;

/** the schema a recorded completion receipt meets; the other member of the union only quotes a migrated legacy file */
const COMPLETION = CompletionAttributes.options[0];

/**
 * reads the stream root through the codec
 * @param call the call
 * @param staged the ops applied first, whose stream root is read in place of the one on disk
 * @returns its front matter and nodes, or the refusal when it is missing or does not parse
 */
function streamOf(call: Call, staged?: StagedUpdate): StreamView | StreamResult {
  const { session, workId } = call;
  const path = `works/${workId}/state.mdcx`;
  const text = staged?.documents.get(path) ?? openSession(session.root).content(path);
  const decoded = text === undefined ? undefined : decodeDocument(text, "stream", path);

  if (decoded === undefined || decoded.status !== "decoded") return refused(`${workId}'s state.mdcx is missing or does not parse; run check first`);

  return {
    attributes: decoded.document.attributes as unknown as StreamView["attributes"],
    nodes: decoded.document.blocks.filter((block): block is typeof block & Node => "type" in block) as readonly Node[],
  };
}

/** what a phase move writes beside its journal event, the root's phase, blocker and next action, and the overview row */
interface Move {
  /** the stream document's own ops, such as the submission it records */
  readonly ops: readonly UpdateOp[];
  /** the blocker the stream carries after the move; undefined clears it, unless the caller's ops set one */
  readonly blockedOn?: string;
  /** the next action the move derives, which one the caller's ops set, or the call's own `next`, replaces */
  readonly next: string;
}

/**
 * moves a stream to `reviewing` on its recorded submission, or replaces the submission of a stream already reviewing
 * @param call the call
 * @returns the reply listing every write, or the gate that failed
 */
function submit(call: Call): StreamResult {
  const { input, workId } = call;

  if (input.submission === undefined) return refused("submit needs submission: { delivery: \"coding\", pullRequests } or { delivery: \"non-coding\", deliverables, accepter }");

  const malformed = checkSubmission(input);

  if (malformed !== undefined) return malformed;

  return moveStream(call, "reviewing", (stream) => {
    const { phase } = stream.attributes;

    if (phase !== "planned" && phase !== "working" && phase !== "reviewing") return refused(`${workId} is ${phase}; submit takes a planned or working stream, or a reviewing one whose submission it replaces`);

    const pending = pendingRefusal(stream, "submitting");

    if (pending !== undefined) return pending;

    const wait = input.blockedOn ?? "the submission's landing";
    // a blocker the caller names is the submission's wait; without one, a blocker the stream already carries stands
    const blockedOn = input.blockedOn ?? stream.attributes.blockedOn;

    return {
      ops: singletonOps(stream, "submission", input.submission as Readonly<Record<string, StateValue>>),
      ...(blockedOn === undefined ? {} : { blockedOn }),
      next: fitted(`Await ${wait}, then state_stream complete with the landing evidence, or reopen if the verdict sends the work back.`, "Await the landing that blockedOn names, then state_stream complete, or reopen if the verdict sends the work back."),
    };
  });
}

/**
 * refuses a submission the schema does not accept
 * @param input the call's input, whose submission may be absent
 * @returns the refusal, or undefined when there is no submission or it is valid
 */
function checkSubmission(input: StreamInput): StreamResult | undefined {
  const checked = input.submission === undefined ? undefined : SUBMISSION.safeParse(input.submission);

  return checked === undefined || checked.success ? undefined : refused(`submission does not meet the schema: ${schemaMessage(checked.error)}; nothing was written`);
}

/**
 * moves a stream to `completed` on its submission and landing evidence, recording the completion receipt; a stream that was never submitted passes its submission here, so work that already landed takes one call
 * @param call the call
 * @returns the reply listing every write, or the gate that failed
 */
function complete(call: Call): StreamResult {
  const { input, workId } = call;

  if (input.landing === undefined) return refused("complete needs landing: links to the evidence nodes showing the work landed");

  if (input.promotion === undefined) return refused("complete needs promotion: { mode: \"paths\", paths } or { mode: \"not-required\", evidence }");

  const completion = {
    completedAt: input.completedAt ?? stampOf(call),
    landing: input.landing,
    promotion: input.promotion,
    outlives: input.outlives ?? [],
    decisionDispositions: input.decisionDispositions ?? [],
  };
  const checked = COMPLETION.safeParse(completion);

  if (!checked.success) return refused(`the completion receipt does not meet the schema: ${schemaMessage(checked.error)}; nothing was written`);

  // a landing time ahead of the clock is no landing yet; a backdated one shortens archive's rest, but a stream submitted after its merge lands earlier than it completes, so no lower bound holds
  if (Date.parse(completion.completedAt) > nowOf(call).getTime()) return refused(`completedAt ${completion.completedAt} is in the future; give the time the work landed`);

  const malformed = checkSubmission(input);

  if (malformed !== undefined) return malformed;

  return moveStream(call, "completed", (stream) => {
    const { phase } = stream.attributes;

    if (phase !== "reviewing" && (input.submission === undefined || (phase !== "planned" && phase !== "working"))) return refused(`${workId} is ${phase}; complete takes a reviewing stream, or a planned or working one with the submission it never recorded`);

    const pending = pendingRefusal(stream, "completing");

    if (pending !== undefined) return pending;

    const submitted = stream.nodes.find((node) => node.type === "submission")?.attributes;

    // the gate reads the pull requests already recorded, so a call never replaces them and completes at once
    if (submitted !== undefined && input.submission !== undefined) return refused(`${workId} already records its submission; ${phase === "reviewing" ? "pass what merged in pullRequests, or submit again to replace it" : "submit it again, then complete it"}`);

    const recorded = submitted ?? input.submission;

    if (recorded === undefined) return refused(`${workId} records no submission; submit it first`);

    const pulls = landedPulls(call, recorded);

    if ("status" in pulls) return pulls;

    const unmerged = pulls.list.find((pull) => pull.status !== "merged");

    if (unmerged !== undefined) return refused(`pull request #${unmerged.number} is ${unmerged.status}, not merged; coding work completes only once every recorded pull request merged, so pass each one in pullRequests as merged with its mergedRevision`);

    return {
      ops: [
        ...(input.submission === undefined ? [] : singletonOps(stream, "submission", input.submission)),
        ...(pulls.written === undefined ? [] : [{ doc: "stream", set: "submission.pullRequests", to: pulls.written } as UpdateOp]),
        ...singletonOps(stream, "completion", completion as Readonly<Record<string, StateValue>>),
      ],
      ...(input.blockedOn === undefined ? {} : { blockedOn: input.blockedOn }),
      next: `Triage the backlog and publish the retrospective with state_stream publish, then state_stream archive once ${ARCHIVE_DAYS} days have passed since landing.`,
    };
  });
}

/** a recorded pull request as the completion gate reads it */
type Pull = { readonly number: number; readonly status: string } & Readonly<Record<string, unknown>>;

/**
 * merges the pull requests a complete passes into the recorded ones by number: a recorded one the input leaves out keeps
 * its status, so leaving a stack member out never drops it from the merge gate
 * @param call the call, whose `pullRequests` update the recorded ones
 * @param recorded the submission's attributes
 * @returns every recorded pull request with its update, none for a non-coding submission, or the refusal
 */
function landedPulls(call: Call, recorded: Readonly<Record<string, unknown>>): { readonly list: readonly Pull[]; readonly written?: StateValue } | StreamResult {
  const { input, workId } = call;
  const list = recorded.delivery === "coding" ? (recorded.pullRequests as readonly Pull[]) : [];

  if (input.pullRequests === undefined) return { list };

  if (recorded.delivery !== "coding") return refused(`pullRequests updates a coding submission, and ${workId}'s is ${String(recorded.delivery)}`);

  if (!Array.isArray(input.pullRequests)) return refused("pullRequests is a list of pull requests, each naming the recorded one it updates by number");

  const given = input.pullRequests as readonly (Partial<Pull> | null)[];
  const unknown = given.find((pull) => !list.some((held) => held.number === pull?.number));

  if (unknown !== undefined) return refused(`pull request #${String(unknown?.number)} is not in ${workId}'s submission; pullRequests updates the recorded ones by number, so submit again to change which it records`);

  const merged = list.map((held) => (given.find((pull) => pull?.number === held.number) as Pull | undefined) ?? held);
  const updated = SUBMISSION.safeParse({ ...recorded, pullRequests: merged });

  if (!updated.success) return refused(`pullRequests do not meet the schema: ${schemaMessage(updated.error)}; nothing was written`);

  return { list: merged, written: updated.data.delivery === "coding" ? updated.data.pullRequests : [] };
}

/**
 * refuses a move while a required executable leaf is not done, naming each one
 * @param stream the stream as it stands
 * @param doing what the move is, in words
 * @returns the refusal, or undefined when every required leaf is done
 */
function pendingRefusal(stream: StreamView, doing: string): StreamResult | undefined {
  const { pending } = outlook(stream.nodes.filter((node) => node.type === "task") as readonly TaskNode[]);

  return pending.length === 0 ? undefined : refused(`required tasks are not done: ${pending.map((task) => `${task.ref} (${fieldText(task, "status")})`).join(", ")}; finish them, or revise the plan, before ${doing}`);
}

/**
 * moves a reviewing stream back to `working` when a review verdict sends the work back, keeping its submission
 * @param call the call
 * @returns the reply listing every write, or the gate that failed
 */
function reopen(call: Call): StreamResult {
  const { workId } = call;

  return moveStream(call, "working", (stream) => {
    if (stream.attributes.phase !== "reviewing") return refused(`${workId} is ${stream.attributes.phase}; reopen takes a reviewing stream whose verdict sent the work back`);

    // a reviewing stream's blocker is the submission's wait, which the verdict answered
    return { ops: [], next: "Plan the work the review sent back, then state_stream submit again." };
  });
}

/**
 * runs a phase move in one engine call under the held lease: the caller's ops, the move's own, the root's phase, blocker
 * and next action, the journal event, and the overview row, all or none
 * @param call the call
 * @param phase the phase the stream moves to
 * @param gate checks the move against the stream as the caller's ops leave it and plans it, or refuses
 * @returns the reply listing every write, or why nothing was written
 */
function moveStream(call: Call, phase: "reviewing" | "completed" | "working", gate: (stream: StreamView) => Move | StreamResult): StreamResult {
  const { workId, work, input } = call;
  const ops = input.ops ?? [];

  if (input.summary === undefined || input.summary.trim() === "") return refused(`${input.action} needs summary: what happened, for the journal event`);

  if (!existsSync(work)) return noStream(call);

  const held = acquire(call);

  if (held.status !== "held") return held;

  const before = streamOf(call);

  if ("status" in before) return before;

  // the phase the first send left is what stops a resend from applying the ops twice
  if (input.ops !== undefined && before.attributes.phase === phase) return refused(`${workId} is already ${phase}, so these ops may have landed with the ${input.action} that moved it; read what they change, and send what is missing with state_update`);

  // staged outside the lifecycle route, so an op of the caller that moves a phase is refused here as state_update refuses it
  const staged = input.ops === undefined ? undefined : stageStream(call, ops);

  if (staged !== undefined && staged.status !== "staged") return staged;

  const stream = staged === undefined ? before : streamOf(call, staged);

  if ("status" in stream) return stream;

  const move = gate(stream);

  if ("status" in move) return move;

  // a next action or blocker the caller's ops name stands, unless the call's own input replaces it
  const named = ops.some((op) => ("set" in op && op.set === "@nextAction") || ("next" in op && op.next?.action !== undefined)) ? stream.attributes.nextAction : undefined;
  const next = input.next ?? named ?? move.next;

  if (next.length > NEXT_ACTION_LIMIT) return refused(`next is ${next.length} characters; an overview row takes at most ${NEXT_ACTION_LIMIT}`);

  const blockedOn = move.blockedOn ?? (ops.some((op) => "set" in op && op.set === "@blockedOn") ? stream.attributes.blockedOn : undefined);
  const reply = update(
    call,
    [
      ...ops,
      ...move.ops,
      { doc: "stream", set: "@phase", to: phase },
      ...(blockedOn === undefined && stream.attributes.blockedOn === undefined ? [] : [{ doc: "stream", set: "@blockedOn", to: blockedOn ?? null } as UpdateOp]),
      { doc: "stream", set: "@nextAction", to: next },
      ...eventOps(call, [{ eventType: "status", summary: input.summary.slice(0, 200) }], staged),
      ...overviewOps(call, { next, phase, ...(blockedOn === undefined ? {} : { blockedOn }) }).ops,
    ],
    undefined,
    { lifecycle: true },
  );

  if (reply.status !== "ok") return { status: STREAM_STATUS[reply.status] ?? "failed", text: reply.text };

  return { status: "ok", text: [`ok · ${workId} is ${phase}`, ...reply.text.split("\n")].join("\n"), ...flagsOf(reply) };
}

/** the engine statuses a phase move passes on as they are; any other is a failure */
const STREAM_STATUS: Partial<Record<StateUpdateResult["status"], StreamStatus>> = { refused: "refused", stale: "stale", not_found: "not_found", lease_lost: "lease_lost", legacy_stream: "legacy_stream" };

/**
 * plans a singleton node's write: the node replaces the one the stream holds, or is added
 * @param stream the stream as it stands
 * @param type the node's type, which is also its ref
 * @param attrs its attributes
 * @returns the ops
 */
function singletonOps(stream: StreamView, type: "submission" | "completion", attrs: Readonly<Record<string, StateValue>>): readonly UpdateOp[] {
  const held = stream.nodes.some((node) => node.type === type);

  return [...(held ? [{ doc: "stream", remove: type } as UpdateOp] : []), { doc: "stream", append: { type, ref: type, attrs } }];
}

/**
 * keeps a derived next action within an overview row's limit
 * @param text the action
 * @param fallback a shorter one, used when the action is too long
 * @returns the action that fits
 */
function fitted(text: string, fallback: string): string {
  return text.length <= NEXT_ACTION_LIMIT ? text : fallback;
}

/**
 * words a schema failure as one line
 * @param error the failure
 * @returns each issue as `<path>: <message>`
 */
function schemaMessage(error: { readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] }): string {
  return error.issues.map((issue) => `${issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".")}: ${issue.message}`).join("; ");
}

/**
 * runs the doctor's structural check, read-only
 * @param call the call
 * @returns the findings in prose
 */
function check(call: Call): StreamResult {
  const { workId, work } = call;

  if (!existsSync(work)) return noStream(call);

  const report = runStateDoctor("work", work, nowOf(call).getTime());

  if ("error" in report) return { status: "failed", text: `failed · the check could not run: ${report.error}` };

  return findingsReply(workId, report.findings, false);
}

/**
 * runs the doctor's structural check over the whole state root, read-only; the server resolved the root, so the call names no path, stream, or lease
 * @param session the session, whose root is the state root
 * @param input the call, whose scope is not `work`
 * @param deps replacements for collaborators
 * @returns the findings in prose
 */
function checkState(session: StreamSession, input: StreamInput, deps: StreamDeps): StreamResult {
  if (input.scope !== "state") return refused(`check scope is 'work' or 'state', not '${String(input.scope)}'`);

  if (input.stream !== undefined) return refused("check scope state takes no stream");

  const report = runStateDoctor("state", session.root, nowOf({ deps }).getTime());

  if ("error" in report) return { status: "failed", text: `failed · the check could not run: ${report.error}` };

  return findingsReply("the state root", report.findings, true);
}

/**
 * words a check's findings
 * @param subject what was checked
 * @param findings the doctor's findings
 * @param labelled whether each line names the stream it concerns, which only a check over many streams needs
 * @returns the reply: a one-line all clear, or a count and one line per finding
 */
function findingsReply(subject: string, findings: readonly Finding[], labelled: boolean): StreamResult {
  if (findings.length === 0) return { status: "ok", text: `ok · ${subject} has no structural findings` };

  return { status: "ok", text: [`${subject} has ${findings.length} structural finding(s)`, ...findings.map((finding) => `${finding.severity}: ${labelled ? `[${finding.work}] ` : ""}${finding.check}: ${finding.message}`)].join("\n") };
}

/**
 * publishes a completed stream's retrospective, its journals index entry, and the overview's landed entries in-process under the held lease; a resend of what is in place writes nothing
 * @param call the call
 * @returns the reply listing every file written, or why nothing was published
 */
function publish(call: Call): StreamResult {
  const { session, workId, work, input, deps } = call;

  if (typeof input.retrospective !== "string" || input.retrospective.trim() === "") return refused("publish needs retrospective: the retrospective's text, or the absolute path of the file holding it");

  if (!existsSync(work)) return noStream(call);

  const retrospective = inputText(input.retrospective, "retrospective");

  if (typeof retrospective !== "string") return refused(retrospective.refusal);

  const held = acquire(call);

  if (held.status !== "held") return held;

  const token = session.leases.tokenFor(workId, work);

  if (token === undefined) return { status: "lease_lost", text: `lease_lost · ${describeLoss(workId, { status: "free" })}` };

  return publicationReply(
    call,
    publishRetrospective({ stateRoot: session.root, workId, retrospective, token, ...(deps.writer === undefined ? {} : { writer: deps.writer(work, token) }) }),
  );
}

/**
 * words how a publication ended, listing each file it left written as a `wrote` line
 * @param call the call
 * @param outcome the publication's outcome
 * @returns the reply
 */
function publicationReply(call: Call, outcome: PublicationOutcome): StreamResult {
  const { workId } = call;
  const wrote = (paths: readonly string[]): string[] => {
    if (paths.length > 0) call.unused = false;

    return paths.map((path) => `wrote ${path}`);
  };

  if (outcome.status === "legacy_stream") return { status: "legacy_stream", text: `legacy_stream · ${outcome.issues.map(describeIssue).join("; ")}` };

  if (outcome.status === "published") {
    if (outcome.generatedFiles.length === 0) return { status: "ok", unchanged: true, text: `ok · ${workId}'s retrospective is already published; nothing was written` };

    return { status: "ok", text: [`ok · published ${workId} · ${outcome.entries} journal entries`, ...wrote(outcome.generatedFiles)].join("\n") };
  }

  if (outcome.code === "invalid_lease") {
    const resend = outcome.written.length === 0 ? "run state_stream lease ensure, then resend publish" : "another session took the lease mid-write; run state_stream check, then resend publish from the session holding the lease";

    return { status: "lease_lost", text: [`lease_lost · ${outcome.message}; ${resend}`, ...wrote(outcome.written)].join("\n") };
  }

  if (outcome.code === "write_failed") return { status: "failed", text: [`failed · ${outcome.message}; fix the cause, then resend publish`, ...wrote(outcome.unrestored)].join("\n") };

  // these codes indict the state root, not the request, so the caller repairs before resending
  const repair = ["missing_path", "invalid_state", "invalid_overview", "invalid_history", "identity_conflict"].includes(outcome.code) ? "; diagnose it with state_stream check or essential:doctor" : "";

  return refused(`${outcome.message}; nothing was written${repair}`);
}

/**
 * moves a landed stream out of `works/` once every gate of `directions/retirement.md` that can be checked mechanically holds
 * @param call the call
 * @returns the reply listing both writes, or the first gate that fails
 */
function archive(call: Call): StreamResult {
  const { session, workId, work } = call;

  if (!existsSync(work)) return noStream(call, " in works/");

  const stream = streamOf(call);

  if ("status" in stream) return stream;

  const { attributes, nodes } = stream;

  if (attributes.phase !== "completed") return refused(`${workId} is ${attributes.phase ?? "of unknown phase"}; only a completed stream archives, and completion needs landing evidence`);

  const completion = nodes.find((node) => node.type === "completion")?.attributes;

  if (completion === undefined) return refused(`${workId} records no completion receipt; the receipt comes first`);

  // gate 3: landing evidence, which elapsed idle time never substitutes for
  if (completion.state === "legacy" || typeof completion.completedAt !== "string") {
    return refused(`landing evidence: ${workId}'s completion only quotes a legacy file and records no landing evidence or completion time; it stays in works/ until a completion receipt names its evidence`);
  }

  const submission = nodes.find((node) => node.type === "submission")?.attributes;
  const unmerged = submission?.delivery === "coding" ? ((submission.pullRequests ?? []) as readonly { readonly number?: number; readonly status?: string }[]).find((pull) => pull.status !== "merged") : undefined;

  if (unmerged !== undefined) return refused(`landing evidence: pull request #${unmerged.number ?? "?"} is ${unmerged.status ?? "of unknown status"}, not merged; coding work lands only on a merged pull request`);

  const completedMs = Date.parse(completion.completedAt);

  if (!Number.isFinite(completedMs)) return refused(`landing evidence: ${workId}'s completedAt '${completion.completedAt}' is not a date, so the rest period cannot be measured`);

  const days = (nowOf(call).getTime() - completedMs) / 86_400_000;

  if (days < ARCHIVE_DAYS) return refused(`${workId} landed ${days.toFixed(1)} days ago; it rests ${ARCHIVE_DAYS} days in works/ first`);

  // gate 4: a named blocker is an open question the archive would bury
  const blocked = attributes.blockedOn?.trim();

  if (blocked !== undefined && blocked !== "unknown") return refused(`${workId} is blocked on '${blocked}'; archiving would bury that question, so answer or hand it to a durable carrier first`);

  // gate 5: completed-work history is published before the stream retires
  const unpublished = retrospectiveGap(session.root, workId, "completed");

  if (unpublished !== undefined) return refused(`retrospective publication: ${unpublished}; publish it with state_stream publish, then archive`);

  const held = acquire(call);

  if (held.status !== "held") return held;

  const stopped = retire(call);

  if (stopped !== undefined) return stopped;

  return { status: "ok", text: [`ok · archived ${workId}`, `moved works/${workId}/ to archive/${workId}/`, "removed the lease from the archived directory", "the overview row is dropped by the next handover of the state root; no write was made to it here"].join("\n") };
}

/**
 * refuses an archive target that is already taken, by a directory, a file, or a link
 * @param call the call
 * @returns the refusal, or undefined when the target is free
 */
function archiveOccupied(call: Call): StreamResult | undefined {
  const { session, workId } = call;
  const target = join(session.root, "archive", workId);

  return existsSync(target) || isLink(target) ? refused(`archive/${workId} already exists`) : undefined;
}

/**
 * moves `works/<id>/` to `archive/<id>/` under the held lease, forgets it as the open stream, and releases the lease in its new place
 * @param call the call, whose action a failed move tells the caller to resend
 * @returns undefined once both landed, or the reply naming what stopped
 */
function retire(call: Call): StreamResult | undefined {
  const { session, workId, work, input } = call;
  const target = join(session.root, "archive", workId);
  const occupied = archiveOccupied(call);

  if (occupied !== undefined) return occupied;

  // a move that fails keeps the lease for its resend
  call.unused = false;

  // the move happens while the lease is still held, so no other session can acquire it in between and have it archived under them
  try {
    mkdirSync(join(session.root, "archive"), { recursive: true });
    renameSync(work, target);
  } catch (exception) {
    return { status: "failed", text: `failed · the move of works/${workId}/ to archive/${workId}/ failed: ${(exception as Error).message}; nothing moved and the lease is kept; fix the cause, then resend ${input.action}` };
  }

  if (session.open === workId) session.open = undefined;

  return releaseArchived(call);
}

/**
 * releases the lease of a stream already moved to `archive/<id>/`
 * @param call the call
 * @returns undefined once released, or the partial reply naming why the lease file stays
 */
function releaseArchived(call: Call): StreamResult | undefined {
  const { session, workId } = call;
  const released = session.leases.release(join(session.root, "archive", workId), workId);

  if (released.status !== "released") return { status: "partial", text: [`partial · moved works/${workId}/ to archive/${workId}/, but its lease.json could not be removed: ${describeLoss(workId, released)}`, `remove archive/${workId}/lease.json once the lease has expired`].join("\n") };

  return undefined;
}

/**
 * the lifecycle steps a park runs, bound to the call
 * @param call the call
 * @returns the capabilities `park` takes
 */
function parkCapabilities(call: Call): ParkCapabilities {
  return {
    text: (value) => inputText(value, "retrospective"),
    take: () => {
      const held = hold(call);

      if (held.status !== "held") return held;

      const replaced = replacedLease(call, held);

      return { record: () => recordTaken(call, held), ...(replaced === undefined ? {} : { replaced }) };
    },
    leaseRefusal: (outcome) => leaseRefusal(call, outcome),
    journal: (summary, label, replaced) => eventOps(call, [...(replaced === undefined ? [] : [replaced]), ...(pendingEvent(call, label) ? [] : [{ eventType: "status", summary } as const])]),
    stamp: () => stampOf(call),
    stage: (ops) => stageStream(call, ops, { lifecycle: true }),
    published: () => retrospectiveGap(call.session.root, call.workId, "parked"),
    occupied: () => archiveOccupied(call),
    retire: () => retire(call),
    release: () => releaseArchived(call),
  };
}

/**
 * the lifecycle steps an unpark runs, bound to the call
 * @param call the call
 * @returns the capabilities `unpark` takes
 */
function unparkCapabilities(call: Call): UnparkCapabilities {
  const { session, workId, work } = call;

  return {
    leaseRefusal: (outcome) => leaseRefusal(call, outcome),
    journal: (summary, label) => (pendingEvent(call, label) ? [] : eventOps(call, [{ eventType: "status", summary }])),
    stage: (ops) => stageStream(call, ops, { lifecycle: true }),
    occupied: () => (existsSync(work) || isLink(work) ? refused(`works/${workId} already exists`) : undefined),
    row: ({ summary, phase, next, blockedOn }) => {
      // a parked root that records no next action gets the one every unparked stream starts from
      const recorded = next?.trim() ?? "";
      const action = recorded === "" ? `Continue the ${phase} work that was parked; state_stream resume shows where it stopped.` : recorded.slice(0, NEXT_ACTION_LIMIT);

      try {
        return overviewOps({ ...call, input: { ...call.input, summary } }, { next: action, phase, ...(blockedOn === undefined ? {} : { blockedOn }) });
      } catch (exception) {
        return refused(`${(exception as Error).message}; nothing was written or moved; run state_stream check state or essential:doctor`);
      }
    },
    restore: () => restore(call),
    take: () => {
      const held = acquire(call);

      if (held.status !== "held") return held;

      session.open = workId;

      return { line: leaseLine(held) };
    },
  };
}

/**
 * moves `archive/<id>/` to `works/<id>/`, the inverse of the move `retire` makes
 * @param call the call, whose action a failed move tells the caller to resend
 * @returns undefined once the stream is back in `works/`, or the reply naming what stopped
 */
function restore(call: Call): StreamResult | undefined {
  const { session, workId, work, input } = call;

  try {
    mkdirSync(join(session.root, "works"), { recursive: true });
    renameSync(join(session.root, "archive", workId), work);
  } catch (exception) {
    return { status: "failed", text: `failed · the move of archive/${workId}/ to works/${workId}/ failed: ${(exception as Error).message}; nothing moved; fix the cause, then resend ${input.action}` };
  }

  return undefined;
}

/**
 * stages ops on the stream through the write engine, writing nothing
 * @param call the call
 * @param ops the ops
 * @param route the lifecycle route, for the ops of an action that writes the lifecycle keys itself
 * @returns the staged documents, or the engine's refusal
 */
function stageStream(call: Call, ops: readonly UpdateOp[], route: { readonly lifecycle?: true } = {}): StagedUpdate | StreamResult {
  const staged = stageUpdate(
    call.session.root,
    { stream: call.workId, ops },
    {
      lease: accessOf(call),
      caller: call.session.caller,
      citing: (session, refs, depth) => citingNodes(session, refs, depth),
      ...(call.deps.now === undefined ? {} : { now: call.deps.now }),
      ...route,
    },
  );

  return staged.status === "staged" ? staged : { status: STREAM_STATUS[staged.status] ?? "failed", text: staged.text };
}

/**
 * finds what is missing of a departed stream's published retrospective: the `journals.mdcx` entry that lists it, of the outcome the stream left with, and the detailed record it names
 * @param root the state root
 * @param workId the stream
 * @param departure how the stream left live work, which the listed entry must name
 * @returns the first thing missing, or undefined when the listed retrospective exists and parses
 */
function retrospectiveGap(root: string, workId: string, departure: "completed" | "parked"): string | undefined {
  // the index lists one entry per stream, so a parked retrospective a later one replaced is never taken for it
  const filed = new RegExp(`^journals/[a-z0-9]+(?:-[a-z0-9]+)*/\\d{4}-\\d{2}-\\d{2}-${workId}\\.mdcx$`);
  const indexed = decodeDocument(openSession(root).content("journals.mdcx") ?? "", "journals", "journals.mdcx");
  const entry = indexed.status === "decoded" ? entitiesOf(indexed.document, "journal-entry").find(({ attributes }) => filed.test(attributes.path)) : undefined;

  if (entry === undefined) return `journals.mdcx has no entry for ${workId}'s detailed retrospective at journals/<domain>/<date>-${workId}.mdcx`;

  const { path, outcome } = entry.attributes;

  if ((outcome ?? "completed") !== departure) return outcome === "parked" ? `journals.mdcx lists only ${path}, ${workId}'s parked retrospective, not its completion's` : `journals.mdcx lists ${path}, ${workId}'s completion retrospective, not its parked one`;

  if (!existsSync(join(root, path))) return `journals.mdcx lists ${path}, which is missing`;

  return decodeDocument(readFileSync(join(root, path), "utf8"), "retrospective", path).status === "decoded" ? undefined : `${path} does not parse`;
}

/**
 * whether a path is a symlink
 * @param path the path
 * @returns true for a symlink, including a dangling one
 */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Restrict previews to the stream's content-addressed approval snapshots. */
export const PLAN_SNAPSHOT = /^artifacts\/plan-approvals\/([a-f0-9]{64})\.txt$/;

/** Give the same recovery steps for missing, unsafe and mismatched snapshots. */
export const PLAN_PREVIEW_HINT =
  "check-plan needs multiline text or a stream-relative artifacts/plan-approvals/<sha256>.txt snapshot. " +
  "Pass the multiline plan directly or verify the snapshot is a regular UTF-8 file inside the stream with no symlinks and its filename matches the SHA-256 of its bytes.";

/**
 * reads the plan a check-plan call previews, from inline text or a digest-verified snapshot inside the stream
 * @param call the call
 * @returns the plan text, or undefined for any missing, unsafe or mismatched snapshot
 */
function previewText(call: Call): string | undefined {
  const plan = call.input.plan ?? "";
  if (plan.trim().includes("\n")) return plan;
  const match = PLAN_SNAPSHOT.exec(plan);
  if (!match) return;
  const file = join(realpathSync(call.session.root), "works", call.workId, plan);
  try {
    if (realpathSync(file) !== file) return;
    const bytes = regularFileBytes(file);
    if (bytes && createHash("sha256").update(bytes).digest("hex") === match[1])
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return;
  }
}

/**
 * previews a plan's projections without taking a lease or consuming approval
 * @param call the call
 * @returns a refusal naming every finding, or ok when the projections would save; either lists the size warnings the save would give
 */
function checkPlan(call: Call): StreamResult {
  const { workId, work, session } = call;
  const plan = previewText(call);
  if (!plan) return refused(PLAN_PREVIEW_HINT);
  const files = openSession(session.root);
  const prefix = "works/" + workId + "/";
  const state = files.content(prefix + "state.mdcx");
  if (!state) return { status: "not_found", text: "Open the stream first" };
  const built = buildProjections({ workId, plan, state, goal: files.content(prefix + "goal.mdcx"),
    remainder: files.content(prefix + "plan.mdcx"), citations: citationSources(work), now: stampOf(call) });
  if (built.status === "refused") return refused(built.findings.join("\n"));
  const documents = new Map([[prefix + "goal.mdcx", built.goal], [prefix + "state.mdcx", built.state], [prefix + "plan.mdcx", built.remainder]]);
  // the size limit is soft and the task registry is exempt, so an oversized charter or plan warns as the save would, and never refuses; the advice is output-manifest.md's charter-and-plan row
  const warnings = [...documents]
    .filter(([path, content]) => path !== prefix + "state.mdcx" && Buffer.byteLength(content) > DOCUMENT_LIMIT)
    .map(([path, content]) => `warning · ${path.slice(prefix.length)} is ${grouped(Buffer.byteLength(content))} bytes, over its ${grouped(DOCUMENT_LIMIT)}-byte soft limit; condense its sections without changing what they commit to`);
  const invalid = checkStateTransaction({ workDirectory: work, documents });
  if (invalid) return refused([...invalid.issues.map(issue => issue.message), ...warnings].join("\n"));
  return { status: "ok", text: ["Plan projections validated", ...built.notes, ...warnings].join("\n") };
}
