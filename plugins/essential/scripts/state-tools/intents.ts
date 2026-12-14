/**
 * plans the intent ops of `state_update` — finish, start, and record — as the generic ops they stand for, deriving what
 * `essential:references/state-format.md` mandates: roll-ups, the event and its ref, and, once the call's ops have all run,
 * the next action
 */

import { posix } from "node:path";

import { journal } from "../state-model/stream.ts";
import { fieldText } from "./prose.ts";
import { graphOf, parentOf, runnableTasks, SETTLED, waitingOn } from "./presets.ts";

import type { TaskNode } from "./presets.ts";
import type { NodeInput, StateValue, UpdateOp } from "./update.ts";

/** proof an intent cites: the ref of an evidence node the stream holds, or a new node the tools write, whose uri is a URL or a path relative to the stream directory */
export type EvidenceInput = string | { readonly uri: string; readonly summary?: string; readonly revision?: string };

/** an op that states what happened and leaves the derived writes to the tools; it always writes the call's stream */
export type IntentOp =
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
    };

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
}

/** what an intent comes to: the generic ops, or why it is refused */
export type IntentPlan =
  | { readonly ops: readonly UpdateOp[] }
  | { readonly refusal: string; readonly status: "refused" | "not_found" };

/** who the tools write as: only the main agent holds the lease a write needs */
export const ACTOR = "main-agent";

/** the capability the main agent writes state under, as leases record it */
const CAPABILITY = "essential:main";

/** the journal's event types, from its schema */
export const EVENT_TYPES: readonly string[] = journal.nodes["state:event"].attributes.shape.eventType.options;

/** what the next action says once every required task is done, per `essential:directions/stream-completion.md` */
export const SUBMISSION_NEXT = "Record the submission, then move the stream to reviewing (stream-completion.md).";

/**
 * tells whether an op is an intent
 * @param op the op
 * @returns true for finish, start, and record
 */
export function isIntent(op: UpdateOp | IntentOp): op is IntentOp {
  return "finish" in op || "start" in op || "record" in op;
}

/**
 * plans one intent against the stream as the ops before it left it
 * @param state the stream
 * @param op the intent
 * @returns the generic ops, or the refusal
 */
export function planIntent(state: IntentState, op: IntentOp): IntentPlan {
  if ("record" in op) return planRecord(state, op);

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

  if (op.evidence.length === 0) return refused("name at least one evidence entry");

  const proof = evidenceOps(state, op.evidence, op.finish, op.summary);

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
      eventOp(state, "status", op.finish, op.summary, proof.cited),
    ],
  };
}

/**
 * plans a start: the task's status, the roll-up, and the event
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
      eventOp(state, "status", op.start, `Started: ${fieldText(checked.task, "summary")}`, []),
    ],
  };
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
function eventOp(state: IntentState, type: string, subject: string, summary: string, cited: readonly Cited[]): UpdateOp {
  // every journal file sits in the stream's `state/` folder
  const journalFile = `${posix.dirname(state.streamPath)}/state/journal.mdcx`;
  const attrs: Record<string, StateValue> = { at: state.now, actor: ACTOR, capability: CAPABILITY, eventType: type, subject, summary };

  if (cited.length > 0) attrs.evidence = cited.map((node) => linkFrom(journalFile, node));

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
  const remaining = tasks.filter((task) => task.attributes?.required === true && !graph.parents.has(task.ref) && fieldText(task, "status") !== "done");
  const waited = [...new Set(remaining.flatMap((task) => (["planned", "working"].includes(fieldText(task, "status")) ? waitingOn(graph, task) : [task.ref])))];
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
  const { runnable, remaining } = outlook(tasks);
  const [first] = runnable;
  const owner = first?.attributes?.owner as { readonly agent?: string; readonly role: string } | undefined;
  const action = next?.action ?? (first === undefined ? (remaining ? blockedNext(tasks) : SUBMISSION_NEXT) : `${first.ref}: ${fieldText(first, "summary")}`);
  const nextOwner = next?.owner ?? (owner === undefined ? ACTOR : (owner.agent ?? owner.role));

  return [
    ...(action === root.nextAction ? [] : [{ doc: "stream", set: "@nextAction", to: action } as UpdateOp]),
    ...(nextOwner === root.nextOwner ? [] : [{ doc: "stream", set: "@nextOwner", to: nextOwner } as UpdateOp]),
  ];
}

/**
 * reads where a stream stands for its next step: the tasks that can start now, and whether a required task remains
 * @param tasks every task of the stream
 * @returns the runnable tasks and whether any required executable task is not done
 */
export function outlook(tasks: readonly TaskNode[]): { readonly runnable: readonly TaskNode[]; readonly remaining: boolean } {
  const graph = graphOf(tasks);

  return {
    runnable: runnableTasks(graph),
    remaining: tasks.some((task) => task.attributes?.required === true && !graph.parents.has(task.ref) && fieldText(task, "status") !== "done"),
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
