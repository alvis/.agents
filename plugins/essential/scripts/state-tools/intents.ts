/**
 * plans the intent ops of `state_update` — finish, start, record, decide, and review — as the generic ops they stand for,
 * deriving what `essential:references/state-format.md`, `essential:directions/decisions.md` and
 * `essential:references/reviews.md` mandate: roll-ups, events and their refs, overviews, the acceptance sweep, and, once
 * the call's ops have all run, the next action
 */

import { createHash } from "node:crypto";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { parse, select } from "contextual-markdown@1.1.0";

import { ApprovalLink, CapabilityId, REF } from "../state-model/scalars.ts";
import { journal } from "../state-model/stream.ts";
import { progressDate } from "./ages.ts";
import { fieldText } from "./prose.ts";
import { graphOf, parentOf, runnableTasks, SETTLED, waitingOn } from "./presets.ts";

import type { TaskNode } from "./presets.ts";
import type { NodeInput, StateValue, UpdateOp } from "./update.ts";

/** proof an intent cites: the ref of an evidence node the stream holds, or a new node the tools write, whose uri is a URL or a path relative to the stream directory */
export type EvidenceInput = string | { readonly uri: string; readonly summary?: string; readonly revision?: string | number };

/** an op that states what happened and leaves the derived writes to the tools; it always writes the call's stream */
export type IntentOp =
  | {
      /** finish with one evidence citation and a mechanical status event */
      readonly finish: string;
      readonly proof: EvidenceInput;
      readonly next?: never;
    }
  | {
      /** a planned or working executable leaf, which becomes done */
      readonly finish: string;
      /** at least one proof */
      readonly evidence: readonly EvidenceInput[];
      /** the outcome, which the event and any new evidence node carry */
      readonly summary: string;
      /** the next action and owner; an explicit value wins over the derived one, the call's later finish or `set` winning, and each one no op names is derived once every op has run, except an owner whose action is explicit, which stays as it stood */
      readonly next?: { readonly action?: string; readonly owner?: string };
    }
  | {
      /** a planned executable leaf whose dependencies are done, which becomes working */
      readonly start: string;
    }
  | {
      /** an event type of the journal */
      readonly record: string;
      readonly subject: string;
      readonly summary: string;
      readonly evidence?: readonly EvidenceInput[];
    }
  | DecideOp
  | ReviewOp;

/** a new decision, in the decision template's fields (`essential:templates/state/decisions/decision.mdcx`) */
export interface DecideOp {
  /** the slug of `decisions/<slug>.mdcx` */
  readonly decide: string;
  /** the one-line choice, which is also the title */
  readonly headline: string;
  readonly decision: string;
  readonly rationale: string;
  /** the approval, question, or source the decision came from */
  readonly provenance: readonly string[];
  /** default proposed; accepted runs the blast-radius sweep; accepted or rejected on an existing proposed decision decides it */
  readonly status?: "proposed" | "accepted" | "rejected";
  /** default the main agent */
  readonly owner?: string;
  readonly alternatives?: string | readonly string[];
  readonly tradeoffs?: readonly string[];
  readonly impact?: string;
  /** proof the decision rests on, cited from its Evidence section */
  readonly evidence?: readonly EvidenceInput[];
  /** the slug of the decision it replaces, which becomes superseded */
  readonly supersedes?: string;
  /** what the decision sets direction for; its tasks are swept on acceptance */
  readonly affects?: readonly string[];
  /** what the decision makes stale; its tasks and evidence are swept on acceptance */
  readonly invalidates?: readonly string[];
  readonly preserves?: readonly string[];
  readonly effectiveFrom?: string;
}

/** review findings for one area */
export interface ReviewOp {
  /** one of the seven areas, or `<plugin>:<area>` (written `<plugin>-<area>`) */
  readonly review: string;
  readonly findings: readonly FindingInput[];
  readonly round?: number;
  /** who reviewed, required when the area's file is new */
  readonly reviewer?: { readonly identity: string; readonly authority: string };
  /** the task refs reviewed; default every top-level task */
  readonly tasks?: readonly string[];
}

/** one finding; a ref the area holds updates that finding, any other adds one */
export interface FindingInput {
  readonly ref?: string;
  readonly severity?: string;
  readonly status?: string;
  readonly summary?: string;
  /** where the finding is, written into its body */
  readonly location?: string;
  /** proof of a fix */
  readonly evidence?: readonly { readonly uri: string; readonly summary?: string; readonly revision?: string | number }[];
  readonly rationale?: string;
  readonly owner?: string;
  readonly recheck?: string;
  /** the approval accepting a P0 or P1 risk */
  readonly riskAcceptance?: string;
}

/** the stream as an intent is planned against it */
export interface IntentState {
  /** state-root-relative path of the stream's `state.mdcx` */
  readonly streamPath: string;
  readonly tasks: readonly TaskNode[];
  /** every evidence node the stream holds, in its registry or its evidence segments: ref → state-root-relative path */
  readonly evidence: ReadonlyMap<string, string>;
  /** the state-root-relative path of the evidence segment a new node goes to */
  readonly evidenceHome: (node: NodeInput) => string;
  /** the ref of the next event this call appends */
  readonly event: () => string;
  /** the time the call writes, as state stores it */
  readonly now: string;
  /** the stream's revision before the call */
  readonly revision: number;
  /** the stream's phase as the ops before the intent left it */
  readonly phase: unknown;
  /** a document's text as the call's earlier ops left it, or undefined when there is none */
  readonly read: (path: string) => string | undefined;
  /** the state-root-relative paths of every document under a folder, as the call's earlier ops left them */
  readonly list: (folder: string) => readonly string[];
}

/** what an intent comes to: the generic ops, or why it is refused */
export type IntentPlan =
  | {
      readonly ops: readonly UpdateOp[];
      /** derived changes the ops do not show, such as evidence a sweep made stale */
      readonly notes?: readonly string[];
    }
  | { readonly refusal: string; readonly status: "refused" | "not_found" };

/** who the tools write as: only the main agent holds the lease a write needs */
export const ACTOR = "main-agent";

/** the capability the main agent writes state under, as leases record it */
const CAPABILITY = "essential:main";

/** the journal's event types, from its schema */
export const EVENT_TYPES: readonly string[] = journal.nodes["state:event"].attributes.shape.eventType.options;

/** what the next action says once every required task is done, per `essential:directions/stream-completion.md` */
const SUBMISSION_NEXT = "Submit the work for review: state_stream submit with the pull requests, or the deliverables and their accepter.";

/**
 * tells whether an op is an intent
 * @param op the op
 * @returns true for finish, start, record, decide, and review
 */
export function isIntent(op: UpdateOp | IntentOp): op is IntentOp {
  return "finish" in op || "start" in op || "record" in op || "decide" in op || "review" in op;
}

/**
 * plans one intent against the stream as the ops before it left it
 * @param state the stream
 * @param op the intent
 * @returns the generic ops, or the refusal
 */
export function planIntent(state: IntentState, op: IntentOp): IntentPlan {
  if ("record" in op) return planRecord(state, op);

  if ("decide" in op) return planDecide(state, op);

  if ("review" in op) return planReview(state, op);

  return "finish" in op ? planFinish(state, op) : planStart(state, op);
}

/**
 * plans a finish: the evidence, the task's status, the roll-up, and the event; the next action waits for the whole call
 * @param state the stream
 * @param op the finish
 * @returns the plan
 */
function planFinish(state: IntentState, op: Extract<IntentOp, { readonly finish: string }>): IntentPlan {
  const checked = executable(state, op.finish, ["planned", "working"], "finish takes a planned or working task");

  if ("refusal" in checked) return checked;

  const entries = "proof" in op ? [op.proof] : op.evidence;
  const summary = "proof" in op ? `Finished ${op.finish}` : op.summary;

  if (!Array.isArray(entries) || entries.length === 0) return refused("name at least one evidence entry");

  const proof = evidenceOps(state, entries, op.finish, summary);

  if ("refusal" in proof) return proof;

  const own = state.streamPath;
  const links = proof.cited.map((cited) => linkFrom(own, cited));
  const evidence = [...((checked.task.attributes?.evidence as readonly string[] | undefined) ?? []), ...links];
  const after = replaced(state.tasks, op.finish, { status: "done", evidence });

  return {
    ops: [
      { doc: "stream", set: `${op.finish}.status`, to: "done" },
      { doc: "stream", set: `${op.finish}.evidence`, to: evidence },
      ...rollUpOps(after, op.finish),
      ...proof.ops,
      eventOp(state, "status", op.finish, summary, proof.cited),
    ],
  };
}

/**
 * plans a start: the task's status, the roll-up, and the event; the first start of a planned stream also moves it to
 * working, in its root and its overview row, since a leaf with an owner is now running (`essential:references/state-format.md`)
 * @param state the stream
 * @param op the start
 * @returns the plan
 */
function planStart(state: IntentState, op: Extract<IntentOp, { readonly start: string }>): IntentPlan {
  const checked = executable(state, op.start, ["planned"], "start takes a planned task");

  if ("refusal" in checked) return checked;

  const after = replaced(state.tasks, op.start, { status: "working" });

  return {
    ops: [
      { doc: "stream", set: `${op.start}.status`, to: "working" },
      ...rollUpOps(after, op.start),
      ...(state.phase === "planned" ? workingOps(state) : []),
      eventOp(state, "status", op.start, `Started: ${fieldText(checked.task, "summary")}`, []),
    ],
  };
}

/**
 * plans a planned stream's move to working: its root's phase, and, when the overview lists it, its row's phase and
 * `lastProgress`, since the start journals a status event
 * @param state the stream
 * @returns the ops
 */
function workingOps(state: IntentState): readonly UpdateOp[] {
  const workId = posix.basename(posix.dirname(state.streamPath));
  const row: readonly UpdateOp[] = listsStream(state.read("overview.mdcx"), workId)
    ? [
        { doc: "overview", set: `stream-${workId}.phase`, to: "working" },
        { doc: "overview", set: `stream-${workId}.lastProgress`, to: progressDate(new Date(state.now)) },
      ]
    : [];

  return [{ doc: "stream", set: "@phase", to: "working" }, ...row];
}

/**
 * tells whether an overview holds a stream's row: its exact ref, never one that only shares the ref as a prefix
 * @param overview the overview's text, undefined when there is none
 * @param workId the stream, a Work ID, which holds no character a pattern reads specially
 * @returns true when the overview holds `#stream-<workId>`
 */
export function listsStream(overview: string | undefined, workId: string): boolean {
  return new RegExp(`#stream-${workId}(?![a-z0-9-])`).test(overview ?? "");
}

/**
 * plans a record: any new evidence and one event
 * @param state the stream
 * @param op the record
 * @returns the plan
 */
function planRecord(state: IntentState, op: Extract<IntentOp, { readonly record: string }>): IntentPlan {
  if (!EVENT_TYPES.includes(op.record)) return refused(`no event type '${op.record}'. Types: ${EVENT_TYPES.join(", ")}`);

  if (op.subject.trim() === "" || op.summary.trim() === "") return refused("name a subject and a summary");

  const proof = evidenceOps(state, op.evidence ?? [], op.subject, op.summary);

  return "refusal" in proof ? proof : { ops: [...proof.ops, eventOp(state, op.record, op.subject, op.summary, proof.cited)] };
}

/**
 * finds an executable leaf in a status the intent takes, whose dependencies are done
 * @param state the stream
 * @param ref the task
 * @param statuses the statuses the intent takes
 * @param takes what the intent takes, in words
 * @returns the task, or the refusal
 */
function executable(
  state: IntentState,
  ref: string,
  statuses: readonly string[],
  takes: string,
): { readonly task: TaskNode } | Extract<IntentPlan, { readonly refusal: string }> {
  const task = state.tasks.find((candidate) => candidate.ref === ref);

  if (task === undefined) return { refusal: `no task ${ref} in ${posix.basename(state.streamPath)}`, status: "not_found" };

  const graph = graphOf(state.tasks);

  if (graph.parents.has(ref)) return refused(`${ref} is a parent; its status rolls up from its subtasks`);

  const status = fieldText(task, "status");

  if (!statuses.includes(status)) return refused(`${ref} is ${status}; ${takes}`);

  const waiting = waitingOn(graph, task);

  if (waiting.length > 0) {
    const named = waiting.map((blocker) => {
      const node = state.tasks.find((candidate) => candidate.ref === blocker);

      return `${blocker} (${node === undefined ? "missing" : fieldText(node, "status")})`;
    });

    return refused(`${ref} waits on ${named.join(", ")}`);
  }

  return { task };
}

/**
 * plans the evidence an intent cites: existing nodes by ref, and one new node per entry in the current evidence segment;
 * the one place new evidence is routed
 * @param state the stream
 * @param entries the entries
 * @param subject what the evidence proves, which names new nodes
 * @param summary the outcome, the summary of a new node that names none
 * @returns the append ops and where each cited node lives, or the refusal
 */
function evidenceOps(
  state: IntentState,
  entries: readonly EvidenceInput[],
  subject: string,
  summary: string,
): { readonly ops: readonly UpdateOp[]; readonly cited: readonly Cited[] } | Extract<IntentPlan, { readonly refusal: string }> {
  const ops: UpdateOp[] = [];
  const cited: Cited[] = [];
  const taken = new Set(state.evidence.keys());
  const base = `ev-${subject.replace(/^task-/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "event"}`;
  // every segment sits in the stream's `state/` folder
  const folder = `${posix.dirname(state.streamPath)}/state`;

  for (const entry of entries) {
    if (typeof entry === "string") {
      const ref = entry.replace(/^#/, "");
      const path = state.evidence.get(ref);

      if (path === undefined) return refused(`no evidence node ${ref} in the stream`);

      cited.push({ path, ref });
      continue;
    }

    if (typeof entry.uri !== "string" || entry.uri.trim() === "") return refused("give each evidence entry a uri");

    const ref = unused(base, taken);
    const locator = { uri: rebased(entry.uri, state.streamPath, folder), ...(entry.revision === undefined ? {} : { revision: entry.revision }) };
    const node: NodeInput = { type: "evidence", ref, attrs: { summary: entry.summary ?? summary, locator, inputs: [locator] } };
    const path = state.evidenceHome(node);

    ops.push({ doc: path, append: node });
    cited.push({ path, ref });
    taken.add(ref);
  }

  return { ops, cited };
}

/** a URI with a scheme, which names no file to rebase */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * rewrites a path an op gives relative to the document it names so it resolves from a document in another folder, as a
 * link does; a URL, an absolute path, and a state-root path under `works/` resolve the same from anywhere
 * @param uri the uri as the op gives it
 * @param stream the document the op names, whose folder the path is relative to
 * @param folder the folder of the document that will hold it
 * @returns the uri for that document
 */
export function rebased(uri: string, stream: string, folder: string): string {
  if (SCHEME.test(uri) || uri.startsWith("/") || uri.split("/")[0] === "works") return uri;

  const [path = "", ...fragment] = uri.split("#");
  const target = path === "" ? stream : posix.join(posix.dirname(stream), path);
  const relative = posix.relative(folder, target) || ".";

  return `${relative}${path.endsWith("/") ? "/" : ""}${fragment.length > 0 ? `#${fragment.join("#")}` : ""}`;
}

/** an evidence node an intent cites */
interface Cited {
  /** state-root-relative path of its document */
  readonly path: string;
  readonly ref: string;
}

/**
 * picks the first free ref of a family
 * @param base the family
 * @param taken refs already in use
 * @returns `base`, else `base-2`, `base-3`, …
 */
function unused(base: string, taken: ReadonlySet<string>): string {
  let ref = base;

  for (let count = 2; taken.has(ref); count += 1) ref = `${base}-${count}`;

  return ref;
}

/**
 * writes a link to an evidence node from a document
 * @param from state-root-relative path of the linking document
 * @param cited the node
 * @returns `#ref` within one document, else a relative path and the ref
 */
function linkFrom(from: string, cited: Cited): string {
  return from === cited.path ? `#${cited.ref}` : `${posix.relative(posix.dirname(from), cited.path)}#${cited.ref}`;
}

/**
 * plans one journal event
 * @param state the stream
 * @param type its event type
 * @param subject its subject
 * @param summary its summary
 * @param cited the evidence it cites
 * @returns the append op
 */
function eventOp(state: IntentState, type: string, subject: string, summary: string, cited: readonly Cited[], invalidates: readonly string[] = [], decision?: string): UpdateOp {
  // every journal file sits in the stream's `state/` folder
  const journalFile = `${posix.dirname(state.streamPath)}/state/journal.mdcx`;
  const attrs: Record<string, StateValue> = { at: state.now, actor: ACTOR, capability: CAPABILITY, eventType: type, subject, summary };

  if (cited.length > 0) attrs.evidence = cited.map((node) => linkFrom(journalFile, node));

  if (invalidates.length > 0) attrs.invalidates = invalidates;

  if (decision !== undefined) attrs.decision = posix.relative(posix.dirname(journalFile), decision);

  return { doc: "journal", append: { type: "event", ref: state.event(), attrs } };
}

/**
 * plans the parent's roll-up after a subtask changed; a parent whose roll-up needs fields an intent cannot know, such as
 * a blocked parent's unblock action, is left for the agent
 * @param tasks the tasks after the change
 * @param ref the changed subtask
 * @returns the ops
 */
function rollUpOps(tasks: readonly TaskNode[], ref: string): readonly UpdateOp[] {
  const parent = tasks.find((task) => task.ref === parentOf(ref));

  if (parent === undefined) return [];

  const current = fieldText(parent, "status");
  const children = tasks.filter((task) => parentOf(task.ref) === parent.ref);
  const derived = rollUp(children, new Set(runnableTasks(graphOf(tasks)).map((task) => task.ref)));

  if (derived === current || !["planned", "working"].includes(current) || !["planned", "working", "done"].includes(derived)) return [];

  const evidence = derived === "done" ? [...new Set(children.flatMap((child) => (child.attributes?.evidence as readonly string[] | undefined) ?? []))] : [];

  return [
    { doc: "stream", set: `${parent.ref}.status`, to: derived },
    ...(evidence.length > 0 ? [{ doc: "stream", set: `${parent.ref}.evidence`, to: evidence } as UpdateOp] : []),
  ];
}

/**
 * derives a parent's status from its children, per state-format's roll-up rules
 * @param children the parent's subtasks
 * @param runnable refs of the tasks that can start now
 * @returns the status
 */
function rollUp(children: readonly TaskNode[], runnable: ReadonlySet<string>): string {
  const status = (task: TaskNode): string => fieldText(task, "status");
  const required = children.filter((task) => task.attributes?.required === true);
  const terminal = children.every((task) => SETTLED.has(status(task)));

  if (required.length > 0 ? required.every((task) => status(task) === "done") : terminal && children.some((task) => status(task) === "done")) return "done";

  if (required.some((task) => status(task) === "failed")) return "failed";

  if (required.length === 0 && terminal) return children.every((task) => status(task) === "cancelled") ? "cancelled" : "superseded";

  // a replaced or dropped child is not considered; a done one is
  if (children.filter((task) => status(task) !== "superseded" && status(task) !== "cancelled").every((task) => status(task) === "planned")) return "planned";

  return children.some((task) => status(task) === "working" || runnable.has(task.ref)) ? "working" : "blocked";
}

/** how many waited-on tasks the blocked next action names; past three the line stops being one imperative sentence */
const WAITING_LIMIT = 3;

/**
 * words the next action when required work remains yet no task can start: the tasks the remaining required leaves wait
 * on, a leaf that cannot start in its own status standing for itself, so the agent need not read them
 * @param tasks every task of the stream
 * @returns `No task can start; waiting on <ref> (<status>), …`
 */
function blockedNext(tasks: readonly TaskNode[]): string {
  const graph = graphOf(tasks);
  const statusOf = (ref: string): string => {
    const task = tasks.find((candidate) => candidate.ref === ref);

    return task === undefined ? "missing" : fieldText(task, "status");
  };
  const waited = [...new Set(outlook(tasks).pending.flatMap((task) => (["planned", "working"].includes(fieldText(task, "status")) ? waitingOn(graph, task) : [task.ref])))];
  const named = waited.slice(0, WAITING_LIMIT).map((ref) => `${ref} (${statusOf(ref)})`);

  return `No task can start; waiting on ${named.join(", ")}${waited.length > WAITING_LIMIT ? ", …" : ""}`;
}

/**
 * plans the next action and owner from the tasks as the call leaves them: what the op names, else the first runnable
 * task and its owner's agent or role, which every task names, else submission or what the remaining work waits on, both the
 * main agent's
 * @param root the stream's front matter
 * @param tasks the tasks after every op of the call
 * @param next the explicit values that won
 * @returns the ops for the values that change
 */
export function nextOps(root: Readonly<Record<string, unknown>>, tasks: readonly TaskNode[], next: { readonly action?: string; readonly owner?: string } | undefined): readonly UpdateOp[] {
  const { runnable, pending } = outlook(tasks);
  const [first] = runnable;
  const owner = first?.attributes?.owner as { readonly agent?: string; readonly role: string } | undefined;
  const action = next?.action ?? (first === undefined ? (pending.length > 0 ? blockedNext(tasks) : SUBMISSION_NEXT) : `${first.ref}: ${fieldText(first, "summary")}`);
  const nextOwner = next?.owner ?? (owner === undefined ? ACTOR : (owner.agent ?? owner.role));

  return [
    ...(action === root.nextAction ? [] : [{ doc: "stream", set: "@nextAction", to: action } as UpdateOp]),
    ...(nextOwner === root.nextOwner ? [] : [{ doc: "stream", set: "@nextOwner", to: nextOwner } as UpdateOp]),
  ];
}

/**
 * reads where a stream stands for its next step: the tasks that can start now, and the required tasks still to finish
 * @param tasks every task of the stream
 * @returns the runnable tasks and every required executable task that is not done
 */
export function outlook(tasks: readonly TaskNode[]): { readonly runnable: readonly TaskNode[]; readonly pending: readonly TaskNode[] } {
  const graph = graphOf(tasks);

  return {
    runnable: runnableTasks(graph),
    pending: tasks.filter((task) => task.attributes?.required === true && !graph.parents.has(task.ref) && fieldText(task, "status") !== "done"),
  };
}

/**
 * replaces one task's attributes in a copy of the task list, as a planned change would leave it
 * @param tasks the tasks
 * @param ref the task
 * @param attributes the attributes it changes
 * @returns the new list
 */
function replaced(tasks: readonly TaskNode[], ref: string, attributes: Readonly<Record<string, unknown>>): readonly TaskNode[] {
  return tasks.map((task) => (task.ref === ref ? { ...task, attributes: { ...task.attributes, ...attributes } } : task));
}

/**
 * words a refusal
 * @param refusal the reason
 * @returns the plan
 */
function refused(refusal: string): Extract<IntentPlan, { readonly refusal: string }> {
  return { refusal, status: "refused" };
}

/**
 * statuses a new decision takes; a later decide accepts or rejects a proposed one, and a successor's decide with
 * `supersedes` supersedes it
 */
const DECIDED: readonly string[] = ["proposed", "accepted"];

/**
 * plans a decision: its evidence, the document from the template, its row in the decisions overview (opening the overview
 * with every existing child when it has none), the predecessor it supersedes, its event, and on acceptance the sweep
 * @param state the stream
 * @param op the decide
 * @returns the plan
 */
function planDecide(state: IntentState, op: DecideOp): IntentPlan {
  const folder = posix.dirname(state.streamPath);
  const status = op.status ?? "proposed";
  const record = `decisions/${op.decide}.mdcx`;
  const existing = state.read(`${folder}/${record}`);

  if (existing !== undefined) return planSettle(state, op, `${folder}/${record}`, existing);

  const blank = (["headline", "decision", "rationale"] as const).find((key) => typeof op[key] !== "string" || op[key].trim() === "");

  if (blank !== undefined) return refused(`name the decision's ${blank}`);

  if (!Array.isArray(op.provenance) || op.provenance.length === 0) return refused("name the decision's provenance: the approval, question, or source it came from");

  if (!DECIDED.includes(status)) return refused(`status '${status}' is not one a new decision takes: ${DECIDED.join(", ")}; only a proposed decision is rejected`);

  const predecessor = op.supersedes?.replace(/^decisions\//, "").replace(/\.mdcx$/, "");
  const replacing = predecessor === undefined ? [] : supersedeOps(state, folder, predecessor, op.decide);

  if ("refusal" in replacing) return replacing;

  const proof = evidenceOps(state, op.evidence ?? [], op.decide, op.headline);

  if ("refusal" in proof) return proof;

  const own = `${folder}/${record}`;
  const sections: readonly (readonly [string, string | undefined])[] = [
    ["✅ Decision", op.decision],
    ["🧭 Rationale", op.rationale],
    ["🔀 Alternatives considered", typeof op.alternatives === "string" ? op.alternatives : bulleted(op.alternatives)],
    ["🤝 Accepted Trade Offs", bulleted(op.tradeoffs)],
    ["🧪 Evidence", proof.cited.length === 0 ? undefined : proof.cited.map((cited) => `- [${cited.ref}](${linkFrom(own, cited)})`).join("\n")],
    ["⚖️ Impact", op.impact],
  ];
  const body = [`# ${op.headline}`, ...sections.filter(([, text]) => text !== undefined && text.trim() !== "").map(([heading, text]) => `## ${heading}\n\n${text as string}`)].join("\n\n");
  const causal = Object.fromEntries(
    (["affects", "invalidates", "preserves"] as const).filter((key) => (op[key]?.length ?? 0) > 0).map((key) => [key, op[key] as readonly string[]]),
  );
  const attrs: Record<string, StateValue> = {
    headline: op.headline,
    owner: op.owner ?? ACTOR,
    created: state.now,
    provenance: op.provenance,
    status,
    ...(predecessor === undefined ? {} : { supersedes: [`${predecessor}.mdcx`] }),
    ...causal,
    ...(op.effectiveFrom === undefined ? {} : { effectiveFrom: op.effectiveFrom }),
  };
  // the decision's event comes before the sweep's, in refs as in the journal
  const event = eventOp(state, "decision", posix.basename(folder), `${status} ${record}: ${op.headline}`, proof.cited, [], own);
  const sweep = status === "accepted" ? sweepOps(state, own, [...(op.affects ?? []), ...(op.invalidates ?? [])]) : [];

  return {
    ops: [
      ...proof.ops,
      { create: "decision", slug: op.decide, attrs, body },
      ...indexOps(state, folder, op.decide),
      ...replacing,
      event,
      ...sweep,
    ],
  };
}

/**
 * writes a list as Markdown bullets
 * @param items the list
 * @returns one bullet a line, or undefined for no list
 */
function bulleted(items: readonly string[] | undefined): string | undefined {
  return items?.map((item) => `- ${item}`).join("\n");
}

/** the fields of a new decision's text and provenance, which settling a proposed decision keeps as written */
const TEXT_KEYS = ["headline", "decision", "rationale", "provenance", "owner", "alternatives", "tradeoffs", "impact", "evidence", "supersedes", "effectiveFrom"] as const;

/** the causal fields an acceptance may add to a proposed decision */
const CAUSAL_KEYS = ["affects", "invalidates", "preserves"] as const;

/**
 * plans the settling of a proposed decision: acceptance sets its status, any causal fields the op adds, its event, and
 * the sweep its `affects` and `invalidates` call for; rejection sets its status and its event; any other decide on an
 * existing decision is refused, an accepted one being reversed only by a successor that supersedes it
 * @param state the stream
 * @param op the decide
 * @param path state-root-relative path of the decision
 * @param source the decision as it stands
 * @returns the plan
 */
function planSettle(state: IntentState, op: DecideOp, path: string, source: string): IntentPlan {
  const folder = posix.dirname(state.streamPath);
  const record = posix.relative(folder, path);
  const attributes = rootAttributes(source, "state:decision");
  const settle = `{decide: ${op.decide}, status: accepted} or {decide: ${op.decide}, status: rejected}`;

  if (attributes.status === "accepted") {
    return refused(`${record} is accepted; reverse it by superseding it: decide a successor with supersedes: ${op.decide}`);
  }

  if (attributes.status !== "proposed" || (op.status !== "accepted" && op.status !== "rejected")) {
    return refused(`${record} already exists as ${String(attributes.status)}; decide on an existing decision only settles a proposed one, with ${settle}`);
  }

  const given = [...TEXT_KEYS, ...(op.status === "rejected" ? CAUSAL_KEYS : [])].filter((key) => op[key] !== undefined);
  const allowed = op.status === "rejected" ? "giving only the status" : "giving only affects, invalidates or preserves";

  if (given.length > 0) return refused(`${op.status === "accepted" ? "accepting" : "rejecting"} ${record} keeps its text; drop ${given.join(", ")}, ${allowed}`);

  const event = eventOp(state, "decision", posix.basename(folder), `${op.status} ${record}: ${String(attributes.headline)}`, [], [], path);

  if (op.status === "rejected") return { ops: [{ doc: path, set: "@status", to: "rejected" }, event] };

  const causal = CAUSAL_KEYS.filter((key) => (op[key]?.length ?? 0) > 0);
  const entries = (key: "affects" | "invalidates"): readonly string[] => op[key] ?? (attributes[key] as readonly string[] | undefined) ?? [];

  return {
    ops: [
      { doc: path, set: "@status", to: "accepted" },
      ...causal.map((key): UpdateOp => ({ doc: path, set: `@${key}`, to: op[key] as readonly string[] })),
      event,
      ...sweepOps(state, path, [...entries("affects"), ...entries("invalidates")]),
    ],
  };
}

/**
 * plans a decision's row in `decisions.mdcx`, opening the overview with a row per existing child when it has none
 * @param state the stream
 * @param folder the stream's folder
 * @param slug the new decision
 * @returns the ops
 */
function indexOps(state: IntentState, folder: string, slug: string): readonly UpdateOp[] {
  const index = `${folder}/decisions.mdcx`;
  const row = (name: string): NodeInput => ({ type: "record-row", ref: name, attrs: { path: `decisions/${name}.mdcx` } });

  if (state.read(index) !== undefined) {
    return [
      { doc: index, append: row(slug) },
      { doc: index, set: "@lastReconciled", to: state.now },
    ];
  }

  const existing = state
    .list(`${folder}/decisions`)
    .filter((path) => posix.dirname(path) === `${folder}/decisions` && path.endsWith(".mdcx"))
    .map((path) => posix.basename(path, ".mdcx"))
    .filter((name) => name !== slug && REF.slug.test(name));

  return [{ create: "record-index", slug: "decisions", attrs: { records: "decisions", lastReconciled: state.now }, body: "# Decisions", nodes: [...existing, slug].map(row) }];
}

/**
 * plans the supersession of a decision: its status and the forward link to its successor
 * @param state the stream
 * @param folder the stream's folder
 * @param predecessor the slug it replaces
 * @param successor the new decision's slug
 * @returns the ops, or the refusal
 */
function supersedeOps(state: IntentState, folder: string, predecessor: string, successor: string): readonly UpdateOp[] | Extract<IntentPlan, { readonly refusal: string }> {
  const path = `${folder}/decisions/${predecessor}.mdcx`;
  const source = state.read(path);

  if (source === undefined) return { refusal: `no decision decisions/${predecessor}.mdcx to supersede`, status: "not_found" };

  const attributes = rootAttributes(source, "state:decision");

  if (attributes.status === "superseded") return refused(`decisions/${predecessor}.mdcx is already superseded by ${String(attributes.supersededBy)}; supersede that decision instead`);

  return [
    { doc: path, set: "@status", to: "superseded" },
    { doc: path, set: "@supersededBy", to: `${successor}.mdcx` },
  ];
}

/** statuses a sweep blocks; a blocked, failed or terminal task keeps its status */
const SWEPT: readonly string[] = ["planned", "working"];

/**
 * plans the blast-radius sweep of an accepted decision, per `essential:directions/decisions.md`: each done task it names,
 * or done subtask of a task it names, and each evidence node it names goes stale with its status unchanged; each planned
 * or working leaf that depends, itself or through a parent, on stale work is blocked until revalidated; a task the
 * decision only directs is left as it is; one `sweep` event records what changed, and a sweep that changes nothing writes
 * none
 * @param state the stream
 * @param path state-root-relative path of the decision
 * @param entries its `affects` and `invalidates` entries, each an id or path with its revision
 * @returns the ops
 */
function sweepOps(state: IntentState, path: string, entries: readonly string[]): readonly UpdateOp[] {
  const folder = posix.dirname(state.streamPath);
  const record = posix.relative(folder, path);
  const tokens = new Set(entries.flatMap((entry) => entry.split(/[\s,;()@]+/)).map((token) => token.replace(/^.*#/, "")));
  const graph = graphOf(state.tasks);
  const lineage = (ref: string | undefined): readonly string[] => (ref === undefined ? [] : [ref, ...lineage(parentOf(ref))]);
  const stale = state.tasks.filter((task) => fieldText(task, "status") === "done" && lineage(task.ref).some((ref) => tokens.has(ref))).map((task) => task.ref);
  const evidence = [...state.evidence.entries()].filter(([ref]) => tokens.has(ref));
  // work depends on stale output when it waits on a stale task or on a parent holding one
  const tainted = (ref: string): boolean => stale.some((done) => lineage(done).includes(ref));
  const dependsOn = (ref: string): readonly string[] => (state.tasks.find((task) => task.ref === ref)?.attributes?.dependsOn as readonly string[] | undefined) ?? [];
  const blocked = state.tasks
    .filter((task) => !graph.parents.has(task.ref) && SWEPT.includes(fieldText(task, "status")))
    .filter((task) => lineage(task.ref).some((ref) => dependsOn(ref).some(tainted)))
    .map((task) => task.ref);

  if (stale.length === 0 && evidence.length === 0 && blocked.length === 0) return [];

  const validity = { state: "stale", reason: record };
  const unblock = `revalidate against ${record}`;
  let after = state.tasks;

  for (const ref of blocked) after = replaced(after, ref, { status: "blocked", unblock });

  const parents = [...new Set(blocked.flatMap((ref) => lineage(parentOf(ref))))].toSorted((left, right) => right.length - left.length);
  const rolled: UpdateOp[] = [];

  // the deepest parents roll up first, so an ancestor sees its children as the sweep leaves them
  for (const ref of parents) {
    const parent = after.find((task) => task.ref === ref);
    const current = parent === undefined ? undefined : fieldText(parent, "status");
    const derived = rollUp(after.filter((task) => parentOf(task.ref) === ref), new Set(runnableTasks(graphOf(after)).map((task) => task.ref)));

    if (current === undefined || derived === current || !SWEPT.includes(current) || !["planned", "working", "blocked"].includes(derived)) continue;

    after = replaced(after, ref, derived === "blocked" ? { status: derived, unblock } : { status: derived });
    rolled.push({ doc: "stream", set: `${ref}.status`, to: derived }, ...(derived === "blocked" ? [{ doc: "stream", set: `${ref}.unblock`, to: unblock } as UpdateOp] : []));
  }

  const invalidated = [...stale, ...evidence.map(([ref]) => ref)];
  const parts = [invalidated.length === 0 ? undefined : `stale ${invalidated.join(", ")}`, blocked.length === 0 ? undefined : `blocked ${blocked.join(", ")}`].filter((part) => part !== undefined);

  return [
    ...stale.map((ref): UpdateOp => ({ doc: "stream", set: `${ref}.validity`, to: validity })),
    ...evidence.map(([ref, holder]): UpdateOp => ({ doc: holder, set: `${ref}.validity`, to: validity })),
    ...blocked.flatMap((ref): readonly UpdateOp[] => [
      { doc: "stream", set: `${ref}.status`, to: "blocked" },
      { doc: "stream", set: `${ref}.unblock`, to: unblock },
    ]),
    ...rolled,
    eventOp(state, "sweep", posix.basename(folder), `${record}: ${parts.join("; ")}`, [], invalidated, path),
  ];
}

/** finding statuses, per `essential:references/reviews.md` */
const FINDING_STATUSES: readonly string[] = ["open", "fixed", "acknowledged", "deferred", "skipped"];

/** the closed non-fixed dispositions, which carry a rationale, an owner, and a recheck */
const RISK: readonly string[] = ["acknowledged", "skipped"];

/** the finding attributes a closed non-fixed disposition requires, which a finding keeps as history once reopened or fixed */
const RISK_KEYS = ["rationale", "owner", "recheck", "riskAcceptance"] as const;

/** a finding's own attributes, in the order they are written */
const FINDING_KEYS = ["severity", "status", "summary", "evidence", ...RISK_KEYS] as const;

/**
 * plans review findings for one area: the area's file, opened on first use and bound to the reviewed tasks, each finding
 * added or updated by ref under the disposition rules of `essential:references/reviews.md`, the roll-up's file when the
 * stream has none (its counts are rebuilt by the tools), and one `review` event
 * @param state the stream
 * @param op the review
 * @returns the plan
 */
function planReview(state: IntentState, op: ReviewOp): IntentPlan {
  const folder = posix.dirname(state.streamPath);
  const area = op.review.replace(":", "-");

  if (!REF.reviewArea.test(area)) return refused(`no review area '${op.review}'; name alignment, correctness, security, quality, testing, docs, style, or <plugin>:<area>`);

  if (!Array.isArray(op.findings) || op.findings.length === 0) return refused("name at least one finding");

  const path = `${folder}/reviews/${area}.mdcx`;
  const source = state.read(path);
  const held = new Map(
    source === undefined ? [] : select(parse(source), { node: "state:finding" }).map((match) => [match.node.ref as string, ((match.node as { readonly attributes?: Readonly<Record<string, StateValue>> }).attributes ?? {})] as const),
  );
  const taken = new Set(held.keys());
  const ops: UpdateOp[] = [];
  const added: NodeInput[] = [];
  // every finding's status once the op has run, for the area's counts
  const statuses = new Map([...held].map(([ref, attributes]) => [ref, String(attributes.status)]));
  const changed: string[] = [];
  // collected, so one refusal names everything to correct instead of one thing a call
  const problems = reviewerProblems(op, area, source === undefined);

  for (const [position, finding] of op.findings.entries()) {
    const ref = finding.ref === undefined ? unused(`finding-${slugOf(finding.summary ?? "")}`, taken) : finding.ref.startsWith("finding-") ? finding.ref : `finding-${finding.ref}`;
    const before = held.get(ref);
    const given = findingAttributes(state, finding, `${folder}/reviews`);
    const merged: Record<string, StateValue> = { ...before, ...given };
    const wrong = dispositionProblems(merged);

    if (wrong.length > 0) {
      problems.push(`finding ${position + 1} (${ref}): ${wrong.join("; ")}`);
      continue;
    }

    statuses.set(ref, String(merged.status));
    taken.add(ref);
    changed.push(ref);

    if (before === undefined) {
      added.push({ type: "finding", ref, attrs: Object.fromEntries(FINDING_KEYS.filter((key) => merged[key] !== undefined).map((key) => [key, merged[key] as StateValue])), ...(finding.location === undefined ? {} : { body: `Location: ${finding.location}` }) });
      continue;
    }

    for (const key of FINDING_KEYS.filter((name) => !isDeepStrictEqual(before[name], merged[name]))) ops.push({ doc: path, set: `${ref}.${key}`, to: merged[key] as StateValue });
  }

  if (problems.length > 0) return refused(problems.join("\n"));

  const root = source === undefined ? {} : rootAttributes(source, "state:review-area");
  // a later review keeps the area's task binding unless it names its own, and rehashes what those tasks now define
  const bound = ((root.reviewedTasks as readonly string[] | undefined) ?? []).map((link) => link.replace(/^.*#/, ""));
  const toplevel = state.tasks.filter((task) => parentOf(task.ref) === undefined || !state.tasks.some((other) => other.ref === parentOf(task.ref))).map((task) => task.ref);
  const reviewed = op.tasks ?? (bound.length > 0 ? bound : toplevel);
  const missing = (op.tasks ?? []).find((ref) => !state.tasks.some((task) => task.ref === ref));

  if (missing !== undefined) return { refusal: `no task ${missing} in ${posix.basename(state.streamPath)}`, status: "not_found" };

  const binding = { reviewedTasks: reviewed.map((ref) => `../state.mdcx#${ref}`), taskDefinitionHash: definitionHash(state.tasks, reviewed) };
  const scope = { reviewedAt: state.now, reviewedRevision: state.revision };
  const tally = (statuses: Iterable<string>): string => {
    const all = [...statuses];

    return FINDING_STATUSES.map((status) => [status, all.filter((value) => value === status).length] as const)
      .filter(([, count]) => count > 0)
      .map(([status, count]) => `${count} ${status}`)
      .join(", ");
  };

  if (source === undefined) {
    ops.unshift({ create: "review-area", slug: area, attrs: { area, ...scope, ...binding, reviewer: op.reviewer as NonNullable<ReviewOp["reviewer"]> }, body: `# ${titled(area)}`, nodes: added });
  } else {
    const rebound = Object.entries({ ...scope, ...binding, ...(op.reviewer === undefined ? {} : { reviewer: op.reviewer }) }).filter(([key, value]) => key in scope || !isDeepStrictEqual(root[key], value));

    ops.unshift(...rebound.map(([key, value]): UpdateOp => ({ doc: path, set: `@${key}`, to: value })));
    ops.push(...added.map((node): UpdateOp => ({ doc: path, append: node })));
  }

  return {
    ops: [
      ...ops,
      ...(state.read(`${folder}/review.mdcx`) === undefined ? [{ create: "review", attrs: {}, body: "# Review" } as UpdateOp] : []),
      eventOp(state, "review", posix.basename(folder), `${area}${op.round === undefined ? "" : ` round ${op.round}`}: ${tally(changed.map((ref) => statuses.get(ref) as string))}`, []),
    ],
    // a new area's findings are inside its file, so their refs are listed; every review ends with the area's counts
    notes: [...(source === undefined ? added.map((node) => `+${node.ref} (${String(node.attrs?.severity)} ${String(node.attrs?.status)})`) : []), `${area}: ${tally(statuses.values())}`],
  };
}

/**
 * writes the attributes a finding input gives, its evidence inline as the area stores it
 * @param state the stream
 * @param finding the input
 * @param folder the area's folder, which evidence paths are rebased to
 * @returns the attributes
 */
function findingAttributes(state: IntentState, finding: FindingInput, folder: string): Record<string, StateValue> {
  const evidence = finding.evidence?.map((entry) => {
    const locator = { uri: rebased(entry.uri, state.streamPath, folder), ...(entry.revision === undefined ? {} : { revision: entry.revision }) };

    return { summary: entry.summary ?? finding.summary ?? "Fix verified", locator, inputs: [locator] };
  });
  const values: Record<string, StateValue | undefined> = { ...finding, evidence };

  return Object.fromEntries(FINDING_KEYS.filter((key) => values[key] !== undefined).map((key) => [key, values[key] as StateValue]));
}

/**
 * checks who a review says reviewed, which only an area already on file may leave out
 * @param op the review
 * @param area the area
 * @param opens whether the review opens the area
 * @returns what to correct, empty when nothing
 */
function reviewerProblems(op: ReviewOp, area: string, opens: boolean): string[] {
  if (op.reviewer === undefined) return opens ? [`name the reviewer {identity, authority} of a new area; reviews/${area}.mdcx does not exist yet`] : [];

  return CapabilityId.safeParse(op.reviewer.identity).success ? [] : [`reviewer.identity '${op.reviewer.identity}' is not an agent's capability, such as coding:code-quality-critic`];
}

/**
 * checks a finding against the disposition rules of `essential:references/reviews.md`
 * @param finding the attributes it would hold
 * @returns everything to correct, empty when nothing
 */
function dispositionProblems(finding: Readonly<Record<string, StateValue>>): readonly string[] {
  const status = String(finding.status);
  const severity = String(finding.severity);
  const severe = ["P0", "P1"].includes(severity);
  const problems: string[] = [];

  if (!/^P[0-3]$/.test(severity)) problems.push("give a severity of P0, P1, P2 or P3");

  if (typeof finding.summary !== "string" || finding.summary.trim() === "") problems.push("give a summary");

  if (!FINDING_STATUSES.includes(status)) problems.push(`status '${status}' is not one of ${FINDING_STATUSES.join(", ")}`);

  if (status === "fixed" && !(Array.isArray(finding.evidence) && finding.evidence.length > 0)) problems.push("fixed is closed only by evidence of the fix");

  if (finding.riskAcceptance !== undefined && !ApprovalLink.safeParse(finding.riskAcceptance).success) {
    problems.push(`riskAcceptance must link the approval accepting the risk, such as ../approvals.mdcx#approval-risk-1${severe ? "" : ", or be left out"}`);
  }

  if (!RISK.includes(status)) return problems;

  const absent = (["rationale", "owner", "recheck"] as const).filter((key) => typeof finding[key] !== "string" || (finding[key] as string).trim() === "");

  if (absent.length > 0) problems.push(`${status} needs a rationale, an owner and a recheck; missing ${absent.join(", ")}`);

  if (severe && finding.riskAcceptance === undefined) problems.push(`${status} at ${severity} needs riskAcceptance, a link to the approval accepting the risk, such as ../approvals.mdcx#approval-risk-1`);

  return problems;
}

/**
 * hashes the immutable definitions of the reviewed tasks — summary, targets, requiredness, acceptance — so a reader can
 * tell when a task kept its ref but changed underneath the review
 * @param tasks every task of the stream
 * @param reviewed the reviewed refs
 * @returns the SHA-256 of their definitions, as JSON in ref order
 */
function definitionHash(tasks: readonly TaskNode[], reviewed: readonly string[]): string {
  const definitions = [...reviewed].toSorted().map((ref) => {
    const attributes = tasks.find((task) => task.ref === ref)?.attributes ?? {};

    return { ref, summary: attributes.summary, targets: attributes.targets, required: attributes.required, acceptance: attributes.acceptance };
  });

  return createHash("sha256").update(JSON.stringify(definitions)).digest("hex");
}

/**
 * reads a document's front matter
 * @param source the document
 * @param type its root node type
 * @returns its attributes
 */
function rootAttributes(source: string, type: `${string}:${string}`): Readonly<Record<string, unknown>> {
  return ((select(parse(source), { node: type })[0]?.node as { readonly attributes?: Readonly<Record<string, unknown>> } | undefined)?.attributes) ?? {};
}

/**
 * turns words into a ref slug
 * @param text the words
 * @returns their first six words, lowercase and hyphenated
 */
function slugOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").slice(0, 6).join("-") || "finding";
}

/**
 * titles an area file
 * @param area the area
 * @returns `Correctness`, `Creative render`
 */
function titled(area: string): string {
  const words = area.replace(/-/g, " ");

  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}
