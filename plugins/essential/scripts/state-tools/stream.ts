import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { main as doctorMain } from "../../skills/doctor/scripts/state-doctor.ts";
import { bootstrapDocuments, stateContractRevision } from "../state-bootstrap.ts";
import { LegacyStream, runOwnerAction } from "../state-checkpoint.ts";
import { commitStateTransaction } from "../state-transaction.ts";
import { citingNodes } from "./backlinks.ts";
import { openSession } from "./documents.ts";
import { stateRead } from "./read.ts";
import { describeLoss, SessionLeases } from "./stream-lease.ts";
import { stateUpdate } from "./update.ts";

import type { StateWriter } from "../state-transaction.ts";
import type { LeaseOutcome } from "./stream-lease.ts";
import type { StateUpdateResult, UpdateOp } from "./update.ts";

/** who is calling: a subagent session never runs an action that writes state */
export type StreamRole = "main" | "subagent";

/** the actions of `state_stream` */
export type StreamAction = "open" | "resume" | "status" | "lease" | "approve-plan" | "checkpoint" | "handover" | "check" | "archive";

/** how an action ended */
export type StreamStatus = "ok" | "refused" | "not_found" | "lease_lost" | "partial" | "failed" | "legacy_stream";

/** the `state_stream` input */
export interface StreamInput {
  readonly action: StreamAction;
  /** Work ID; defaults to the session's open stream */
  readonly stream?: string;
  /** `lease`: `ensure`, `renew`, or `release`; `checkpoint`: `track`, `dirty`, or `complete` */
  readonly op?: string;
  /** `checkpoint dirty`: why the stream's state changed materially */
  readonly reason?: string;
  /** `checkpoint dirty`: the event this change belongs to, so a repeated handback does not advance the generation */
  readonly eventId?: string;
  /** `checkpoint complete`: the generation being acknowledged; defaults to the record's current one */
  readonly generation?: number;
  /** `checkpoint complete`: work-relative tables reconciled beyond the journal and the root */
  readonly files?: readonly string[];
  /** `approve-plan`: the approved plan, exactly as approved */
  readonly plan?: string;
  /** `approve-plan`: the `goal.mdcx` projection */
  readonly goal?: string;
  /** `approve-plan`: the `state.mdcx` projection */
  readonly state?: string;
  /** `approve-plan`: the `plan.mdcx` projection */
  readonly remainder?: string;
  /** `approve-plan`: the identity of the approving submission */
  readonly source?: string;
  /** `handover`: what happened, for the journal event */
  readonly summary?: string;
  /** `handover`: the next action for the overview row, at most 200 characters */
  readonly next?: string;
  /** `handover`: steps an earlier partial reply says landed: `journal`, `overview`, `checkpoint` */
  readonly skip?: readonly string[];
}

/** what an action returns: prose, and how it ended */
export interface StreamResult {
  readonly status: StreamStatus;
  readonly text: string;
}

/** the session the tool serves; the lease tokens live in it and in no reply */
export interface StreamSession {
  /** absolute state root */
  readonly root: string;
  /** a subagent session reads and checks only */
  readonly role: StreamRole;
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
}

/** the actions a subagent session may run: neither writes state */
const READ_ONLY: ReadonlySet<StreamAction> = new Set(["status", "check"]);

/** the shape of a Work ID, as `resolve-state-workspace` enforces it */
const WORK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** the capability a lease taken through this tool names */
const CAPABILITY = "essential:state-stream";

/** the most characters of an overview row's `nextAction` */
const NEXT_ACTION_LIMIT = 200;

/** the work-Markdown limit per projection in bytes, `references/output-manifest.md` */
const PROJECTION_LIMIT = 16_384;

/** days a landed stream rests in `works/` before it may archive; `directions/retirement.md` gives the reason */
const ARCHIVE_DAYS = 3;

/**
 * starts a session
 * @param root absolute state root
 * @param options the runtime session id, the role, and the clock
 * @returns a session holding no lease
 */
export function newStreamSession(
  root: string,
  options: { readonly runtime: string; readonly role?: StreamRole; readonly clock?: () => Date },
): StreamSession {
  return { root, role: options.role ?? "main", runtime: options.runtime, leases: new SessionLeases(options.runtime, CAPABILITY, options.clock) };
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

  return { status: result.status, text: session.leases.scrub(result.text) };
}

/**
 * dispatches one action
 * @param session the session
 * @param input the action and its arguments
 * @param deps replacements for collaborators
 * @returns the reply, before the tokens are scrubbed from it
 */
function run(session: StreamSession, input: StreamInput, deps: StreamDeps): StreamResult {
  if (session.role === "subagent" && !READ_ONLY.has(input.action)) {
    return refused(`'${input.action}' writes state, which only the main agent's session may do; return the result to the main agent`);
  }

  const workId = input.stream ?? session.open;

  if (workId === undefined) return refused("pass stream: the Work ID, or open a stream first");

  if (!WORK_ID.test(workId)) return refused(`'${workId}' is not a Work ID: lowercase words joined by single hyphens`);

  const call: Call = { session, input, workId, work: join(session.root, "works", workId), deps };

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
      case "approve-plan":
        return approvePlan(call);
      case "checkpoint":
        return checkpoint(call);
      case "handover":
        return handover(call);
      case "check":
        return check(call);
      case "archive":
        return archive(call);
      default:
        return refused(`unknown action '${String(input.action)}'; the actions are open, resume, status, lease, approve-plan, checkpoint, handover, check, archive`);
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
}

/**
 * wraps a refusal
 * @param text why
 * @returns the reply
 */
function refused(text: string): StreamResult {
  return { status: "refused", text: `refused · ${text}` };
}

/**
 * opens a stream: selects it, or bootstraps it when no stream owns the id, then holds its lease
 * @param call the call
 * @returns the reply listing every write
 */
function open(call: Call): StreamResult {
  const { session, workId, work } = call;
  const writes: string[] = [];

  if (existsSync(join(session.root, "archive", workId))) return refused(`${workId} is archived; a Work ID is never reused, so open a stream under a new id`);

  if (!existsSync(work)) {
    mkdirSync(join(work, "state"), { recursive: true });
    writes.push(`works/${workId}/`);
  }

  const held = session.leases.ensure(work, workId);

  if (held.status !== "held") return leaseRefusal(call, held);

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
 * writes the documents a new stream starts with
 * @param call the call
 * @returns the paths written, one per line, or a refusal
 */
function bootstrap(call: Call): StreamResult {
  const { session, workId, work, deps } = call;
  const token = session.leases.tokenFor(workId, work);

  if (token === undefined) return { status: "lease_lost", text: `lease_lost · ${describeLoss(workId, { status: "free" })}` };

  const clock = deps.now ?? (() => new Date());
  const documents = bootstrapDocuments({
    workId,
    writtenUnder: stateContractRevision(),
    timestamp: clock().toISOString().replace(/\.\d{3}Z$/, "Z"),
  }).filter((document) => !existsSync(join(session.root, document.path)));
  const outcome = commitStateTransaction({
    workDirectory: work,
    token,
    documents: new Map(documents.map((document) => [document.path, document.content])),
    ...(deps.writer === undefined ? {} : { writer: deps.writer(work, token) }),
  });

  if (outcome.status !== "committed") return { status: "failed", text: `failed · bootstrap of ${workId} wrote nothing: ${JSON.stringify(outcome)}` };

  return { status: "ok", text: outcome.written.join("\n") };
}

/**
 * takes the lease and answers everything the next step needs in one reply
 * @param call the call
 * @returns the brief, the newest journal events, the runnable tasks, and the open findings
 */
function resume(call: Call): StreamResult {
  const { session, workId, work } = call;

  if (!existsSync(work)) return { status: "not_found", text: `not_found · no stream ${workId}; open it first` };

  const held = session.leases.ensure(work, workId);

  if (held.status !== "held") return leaseRefusal(call, held);

  session.open = workId;

  return { status: "ok", text: [`resumed ${workId} · ${leaseLine(held)}`, summaryOf(call)].join("\n") };
}

/**
 * answers what `resume` does, taking no lease
 * @param call the call
 * @returns the same reply, with the lease as it stands
 */
function status(call: Call): StreamResult {
  const { session, workId, work } = call;

  if (!existsSync(work)) return { status: "not_found", text: `not_found · no stream ${workId}` };

  const found = session.leases.inspect(work);
  const lease =
    found.kind === "present"
      ? session.leases.owns(workId, found.record)
        ? `lease held by this session until ${found.record.expires_at}`
        : `lease held by session ${found.record.owner_session} until ${found.record.expires_at}${found.expired ? " (expired)" : ""}`
      : found.kind === "free"
        ? "no lease"
        : "lease file unreadable";

  return { status: "ok", text: [`status ${workId} · ${lease}`, summaryOf(call)].join("\n") };
}

/**
 * reads the resume view as one batch, so the engine's budget caps it
 * @param call the call
 * @returns the batch's prose
 */
function summaryOf(call: Call): string {
  const { session, workId } = call;
  const reply = stateRead(session.root, {
    stream: workId,
    items: [
      { view: "brief" },
      { doc: "journal", type: "event", tail: 5 },
      { view: "runnable" },
      { find: { kinds: ["review-area"], type: "finding", where: { status: "open" }, in: "stream" } },
    ],
  });

  return reply.text;
}

/**
 * ensures, renews, or releases the lease
 * @param call the call
 * @returns the reply; the token is in no case part of it
 */
function leaseAction(call: Call): StreamResult {
  const { session, workId, work, input } = call;
  const op = input.op ?? "ensure";

  if (!existsSync(work)) return { status: "not_found", text: `not_found · no stream ${workId}` };

  if (op === "ensure") {
    const held = session.leases.ensure(work, workId);

    return held.status === "held" ? { status: "ok", text: `ok · ${leaseLine(held)}` } : leaseRefusal(call, held);
  }

  if (op === "renew") {
    const held = session.leases.renew(work, workId);

    return held.status === "held" ? { status: "ok", text: `ok · renewed · ${leaseLine(held)}` } : leaseRefusal(call, held);
  }

  if (op === "release") {
    const released = session.leases.release(work, workId);

    if (released.status !== "released") return leaseRefusal(call, released);

    return { status: "ok", text: `ok · ${released.held ? "released the lease on" : "no lease to release on"} ${workId}` };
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

  if (outcome.status === "free") return { status: "lease_lost", text: `lease_lost · ${why}; send lease with op ensure to take it` };

  if (outcome.status === "foreign") {
    const next = outcome.expired
      ? "it has expired, but taking over is an explicit act: ask the user, then run state-lease takeover and journal the lease event; this tool never takes a lease"
      : "another session is writing it: wait until it expires or ask the user; never write under it";

    return { status: "lease_lost", text: `lease_lost · ${why}; ${next}` };
  }

  if (outcome.status === "orphaned" || outcome.status === "expired") {
    return { status: "lease_lost", text: `lease_lost · ${why}; wait for the lease to expire, then send lease with op ensure` };
  }

  return { status: "failed", text: `failed · ${why}` };
}

/**
 * words a held lease without its token
 * @param held the lease
 * @returns when it expires
 */
function leaseLine(held: Extract<LeaseOutcome, { status: "held" }>): string {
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
 * @returns the engine's reply
 */
function update(call: Call, ops: readonly UpdateOp[], doc?: string): StateUpdateResult {
  return stateUpdate(
    call.session.root,
    { stream: call.workId, ...(doc === undefined ? {} : { doc }), ops },
    {
      lease: accessOf(call),
      citing: (session, refs, depth) => citingNodes(session, refs, depth),
      ...(call.deps.writer === undefined ? {} : { writer: call.deps.writer }),
      ...(call.deps.now === undefined ? {} : { now: call.deps.now }),
    },
  );
}

/**
 * saves an approved plan and its three projections through the approval helper
 * @param call the call
 * @returns the reply naming what was written
 */
function approvePlan(call: Call): StreamResult {
  const { session, workId, work, input } = call;
  const texts = { "approved.txt": input.plan, "goal.mdcx": input.goal, "state.mdcx": input.state, "plan.mdcx": input.remainder } as const;

  for (const [name, text] of Object.entries(texts)) {
    if (text === undefined || text.trim() === "") return refused(`approve-plan needs ${name === "approved.txt" ? "plan" : name === "plan.mdcx" ? "remainder" : name.replace(".mdcx", "")}: nonempty text`);

    if (name !== "approved.txt" && Buffer.byteLength(text) > PROJECTION_LIMIT) {
      return refused(`${name} is ${Buffer.byteLength(text)} bytes, over the ${PROJECTION_LIMIT}-byte work-Markdown limit; obtain a revised approved projection`);
    }
  }

  if (input.source === undefined || input.source === "" || input.source.startsWith("fingerprint:")) {
    return refused("approve-plan needs source: the identity of the approving submission, never a payload fingerprint");
  }

  if (!existsSync(work)) return { status: "not_found", text: `not_found · no stream ${workId}; open it first` };

  const held = session.leases.ensure(work, workId);

  if (held.status !== "held") return leaseRefusal(call, held);

  const token = session.leases.tokenFor(workId, work);

  if (token === undefined) return { status: "lease_lost", text: `lease_lost · ${describeLoss(workId, { status: "free" })}` };

  // a private directory holds the staged files, so no other user reads them while the helper runs
  const staging = mkdtempSync(join(tmpdir(), "state-stream-plan-"));

  try {
    for (const [name, text] of Object.entries(texts)) writeFileSync(join(staging, name), text as string, { mode: 0o600 });

    const completed = spawnSync(
      resolve(import.meta.dirname, "../save-approved-plan"),
      [
        "--work-id", workId, "--token", token,
        "--plan-file", join(staging, "approved.txt"),
        "--goal-file", join(staging, "goal.mdcx"),
        "--state-file", join(staging, "state.mdcx"),
        "--remainder-file", join(staging, "plan.mdcx"),
        "--source", input.source,
      ],
      { encoding: "utf8", cwd: call.deps.helper?.cwd, env: { ...process.env, ...call.deps.helper?.env } },
    );

    return planReply(call, completed.stdout, completed.status);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * words the approval helper's JSON result
 * @param call the call
 * @param stdout what it printed
 * @param code how it exited
 * @returns the reply
 */
function planReply(call: Call, stdout: string, code: number | null): StreamResult {
  const result = parseJson(stdout);

  if (result === undefined || (code !== 0 && result.status !== "error")) {
    return { status: "failed", text: `failed · the approval helper answered nothing usable (exit ${code ?? "none"})` };
  }

  if (code === 6) return { status: "legacy_stream", text: `legacy_stream · ${String(result.error ?? "a legacy stream")}` };

  if (result.status === "saved" || result.status === "unchanged") {
    const generated = Array.isArray(result.generated_files) ? (result.generated_files as string[]) : [];
    const projections = Object.entries((result.projections ?? {}) as Record<string, { sha256?: string }>);

    return {
      status: "ok",
      text: [
        `ok · plan ${result.status} · approval sha256 ${String(result.sha256)}`,
        ...projections.map(([name, value]) => `${name} sha256 ${String(value.sha256)}`),
        ...generated.map((path) => `wrote ${path.replace(`${call.session.root}/`, "")}`),
      ].join("\n"),
    };
  }

  return { status: "refused", text: `refused · ${String(result.error ?? "the approval was not saved")}; nothing past the gate was written` };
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

  const held = session.leases.renew(work, workId);

  if (held.status !== "held") return leaseRefusal(call, held);

  const token = session.leases.tokenFor(workId, work) as string;
  const run = deps.checkpoint ?? runOwnerAction;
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

  if (!existsSync(work)) return { status: "not_found", text: `not_found · no stream ${workId}` };

  const held = session.leases.renew(work, workId);

  if (held.status !== "held") return leaseRefusal(call, held);

  const skipped = new Set(input.skip ?? []);
  const steps: { readonly name: string; readonly run: () => string }[] = [
    { name: "journal", run: () => journalStep(call) },
    { name: "overview", run: () => overviewStep(call) },
    { name: "checkpoint", run: () => checkpointStep(call) },
  ];
  const lines: string[] = [];

  for (const step of steps) {
    if (skipped.has(step.name)) {
      lines.push(`${step.name} · skipped, landed earlier`);
      continue;
    }

    try {
      lines.push(`${step.name} · ${step.run()}`);
    } catch (exception) {
      const done = steps.map(({ name }) => name).filter((name) => lines.some((line) => line.startsWith(`${name} · `)));
      const resend = [...skipped, ...done].map((name) => `"${name}"`).join(", ");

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

  lines.push(`lease · ${released.status === "released" ? "released" : describeLoss(workId, released)}`);

  if (session.open === workId) session.open = undefined;

  return { status: "ok", text: [`ok · handed over ${workId}`, ...lines].join("\n") };
}

/**
 * appends the handover event to the journal
 * @param call the call
 * @returns the step's report
 */
function journalStep(call: Call): string {
  const { session, workId, input } = call;
  const clock = call.deps.now ?? (() => new Date());
  const stamp = clock().toISOString().replace(/\.\d{3}Z$/, "Z");
  const journal = openSession(session.root).load(`works/${workId}/state/journal.mdcx`);
  const revision = Number(/stateRevision:\s*(\d+)/.exec(openSession(session.root).content(`works/${workId}/state.mdcx`) ?? "")?.[1] ?? "0") + 1;
  const used = journal === undefined ? "" : (openSession(session.root).content(`works/${workId}/state/journal.mdcx`) ?? "");
  let ordinal = 1;

  while (used.includes(`#event-${revision}-${ordinal}`)) ordinal += 1;

  const reply = update(call, [
    {
      doc: "journal",
      append: {
        type: "event",
        ref: `event-${revision}-${ordinal}`,
        attrs: { at: stamp, actor: "main-agent", capability: "essential:handover", eventType: "status", subject: workId, summary: (input.summary as string).slice(0, 200) },
      },
    },
  ]);

  return expectOk(reply, `appended event-${revision}-${ordinal} to the journal`);
}

/**
 * refreshes the stream's overview row
 * @param call the call
 * @returns the step's report
 */
function overviewStep(call: Call): string {
  const { session, workId, input } = call;
  const overview = openSession(session.root).load("overview.mdcx");

  if (overview === undefined || "error" in overview) throw new Error("overview.mdcx is missing or does not parse");

  const row = `stream-${workId}`;
  const next = input.next ?? (input.summary as string).slice(0, NEXT_ACTION_LIMIT);
  const has = (openSession(session.root).content("overview.mdcx") ?? "").includes(`#${row}`);
  const ops: UpdateOp[] = has
    ? [{ doc: "overview", set: `${row}.nextAction`, to: next }]
    : [
        {
          doc: "overview",
          append: {
            type: "stream-row",
            ref: row,
            attrs: { phase: "working", headline: (input.summary as string).slice(0, 120), nextAction: next, state: `works/${workId}/state.mdcx` },
          },
          section: "Streams",
        },
      ];
  const reply = update(call, ops, "overview");

  return expectOk(reply, `${has ? "updated" : "added"} the overview row ${row}`);
}

/**
 * acknowledges the checkpoint when this session registered one
 * @param call the call
 * @returns the step's report
 */
function checkpointStep(call: Call): string {
  const { session, workId, work, deps } = call;
  const token = session.leases.tokenFor(workId, work) as string;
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

/**
 * runs the doctor's structural check, read-only
 * @param call the call
 * @returns the findings in prose
 */
function check(call: Call): StreamResult {
  const { workId, work } = call;

  if (!existsSync(work)) return { status: "not_found", text: `not_found · no stream ${workId}` };

  const captured = capture(() => doctorMain(["--work-dir", work, "--json"]));
  const parsed = parseJson(captured.output.trim().split("\n").join(" "));
  const findings = Array.isArray(parsed?.findings) ? (parsed.findings as { severity?: string; check?: string; message?: string }[]) : undefined;

  if (captured.code !== 0 && findings === undefined) return { status: "failed", text: `failed · the check could not run: ${captured.error.trim() || captured.output.trim()}` };

  if (findings === undefined || findings.length === 0) return { status: "ok", text: `ok · ${workId} has no structural findings` };

  return { status: "ok", text: [`${workId} has ${findings.length} structural finding(s)`, ...findings.map((finding) => `${finding.severity}: ${finding.check}: ${finding.message}`)].join("\n") };
}

/**
 * captures what a synchronous command line prints
 * @param run the command
 * @returns its exit code, standard output, and standard error
 */
function capture(run: () => number): { readonly code: number; readonly output: string; readonly error: string } {
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  let output = "";
  let error = "";

  process.stdout.write = ((chunk: string | Uint8Array) => ((output += String(chunk)), true)) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => ((error += String(chunk)), true)) as typeof process.stderr.write;

  try {
    return { code: run(), output, error };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

/**
 * moves a landed stream out of `works/`, then drops its overview row
 * @param call the call
 * @returns the reply listing both writes
 */
function archive(call: Call): StreamResult {
  const { session, workId, work } = call;
  const source = openSession(session.root).load(`works/${workId}/state.mdcx`);

  if (!existsSync(work)) return { status: "not_found", text: `not_found · no stream ${workId} in works/` };

  if (source === undefined || "error" in source) return refused(`${workId}'s state.mdcx is missing or does not parse; run check first`);

  const text = openSession(session.root).content(`works/${workId}/state.mdcx`) ?? "";
  const phase = /phase:\s*([a-z-]+)/.exec(text)?.[1];

  if (phase !== "completed") return refused(`${workId} is ${phase ?? "of unknown phase"}; only a completed stream archives, and completion needs landing evidence`);

  const landed = /completedAt:\s*"?([0-9TZ:.-]+)"?/.exec(text)?.[1];

  if (landed === undefined) return refused(`${workId} records no completion time; the completion receipt comes first`);

  const clock = call.deps.now ?? (() => new Date());
  const days = (clock().getTime() - new Date(landed).getTime()) / 86_400_000;

  if (days < ARCHIVE_DAYS) return refused(`${workId} landed ${days.toFixed(1)} days ago; it rests ${ARCHIVE_DAYS} days in works/ first`);

  const blocked = /blockedOn:\s*"?([^",}\n]+)"?/.exec(text)?.[1]?.trim();

  if (blocked !== undefined && blocked !== "unknown") return refused(`${workId} is blocked on '${blocked}'; archiving would bury that question, so answer or hand it to a durable carrier first`);

  const held = session.leases.renew(work, workId);

  if (held.status !== "held") return leaseRefusal(call, held);

  const target = join(session.root, "archive", workId);

  if (existsSync(target) || isLink(target)) return refused(`archive/${workId} already exists`);

  const released = session.leases.release(work, workId);

  if (released.status !== "released") return leaseRefusal(call, released);

  mkdirSync(join(session.root, "archive"), { recursive: true });
  renameSync(work, target);

  if (session.open === workId) session.open = undefined;

  return { status: "ok", text: [`ok · archived ${workId}`, `moved works/${workId}/ to archive/${workId}/`, "released the lease", "the overview row is dropped by the next handover of the state root; no write was made to it here"].join("\n") };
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
