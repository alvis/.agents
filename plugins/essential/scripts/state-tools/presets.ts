/**
 * the documented entry reads: `brief` orients on a stream, `runnable` lists
 * the tasks that can start now
 */

import { posix } from "node:path";

import { select } from "contextual-markdown@1.1.0";

import { approvalOf } from "../state-codec/approval.ts";
import { entitiesOf } from "../state-codec/document.ts";
import { loadStateGraph } from "../state-codec/graph.ts";
import { resolveLink } from "../state-codec/links.ts";
import { cap, fieldText, headingText, isEntity, renderEntities, unknownFields } from "./prose.ts";

import type { NodeQuery } from "contextual-markdown@1.1.0";

import type { LoadedDocument, StateSession } from "./documents.ts";
import type { StateReadInput } from "./read.ts";
import type { FieldSpec, NodeView, RenderContext } from "./prose.ts";

/** what a preset may narrow: the node filter and page size every preset accepts */
export interface PresetParams {
  /** attribute filter on the tasks listed, already in `select`'s form */
  readonly where?: NodeQuery["where"];
  /** most tasks listed */
  readonly limit?: number;
  /** columns requested for runnable tasks */
  readonly fields?: FieldSpec;
  /** receipt and link lookups */
  readonly context?: RenderContext;
}

/** statuses after which a task needs no more work: state-format's terminal statuses */
export const SETTLED: ReadonlySet<string> = new Set(["done", "superseded", "cancelled"]);

/** statuses of a task someone can start or carry on */
const STARTABLE: ReadonlySet<string> = new Set(["planned", "working"]);

/** events `brief` closes with, enough to see what just happened without a journal read */
const BRIEF_EVENTS = 3;

/**
 * selects a document's tasks
 * @param loaded the stream document
 * @param where attribute filter
 * @returns task nodes in document order
 */
function tasksOf(loaded: LoadedDocument, where: NodeQuery["where"]): readonly (NodeView & { readonly ref: string })[] {
  const query: NodeQuery = where === undefined ? { node: "state:task" } : { node: "state:task", where };

  return select(loaded.document, query)
    .map((match) => match.node as NodeView)
    .filter(isEntity);
}

/**
 * renders the brief of a stream: owner, next action, task counts, the open tasks, the plan's approval when it lapsed, and the latest events
 * @param session the state root
 * @param loaded the stream's `state.mdcx`
 * @param params filter and page size for the task list
 * @returns prose
 */
export function briefView(
  session: StateSession,
  loaded: LoadedDocument,
  params: PresetParams = {},
): string {
  const { attributes } = loaded.document.json();
  const rootText = (field: string): string => fieldText({ type: "root", attributes }, field);
  const tasks = tasksOf(loaded, params.where);
  const counts = new Map<string, number>();

  for (const task of tasks) {
    const status = fieldText(task, "status");

    counts.set(status, (counts.get(status) ?? 0) + 1);
  }

  const open = tasks.filter((task) => !SETTLED.has(fieldText(task, "status"))).slice(0, params.limit);
  const scope = posix.dirname(loaded.path);
  const journal = session.load(`${scope}/state/journal.mdcx`);
  const events =
    journal !== undefined && "document" in journal
      ? select(journal.document, { node: "state:event" }).slice(-BRIEF_EVENTS)
      : [];

  return [
    `${rootText("workId")} · ${rootText("phase")} · ${rootText("nextOwner") || "no owner"}`,
    `Next: ${rootText("nextAction") || "-"}`,
    `Tasks: ${[...counts].map(([status, count]) => `${count} ${status}`).join(", ") || "none"}`,
    ...open.map((task) => `${task.ref} (${fieldText(task, "status")}) ${cap(fieldText(task, "summary"))}`),
    ...(planLine(session, scope) ?? []),
    ...(events.length > 0
      ? [
          "Latest events:",
          ...events.map((match) => {
            const event = match.node as NodeView;

            return `${fieldText(event, "at")} ${fieldText(event, "eventType")} ${cap(fieldText(event, "summary"))}`;
          }),
        ]
      : []),
  ].join("\n");
}

/**
 * words the plan's approval when it does not hold: never approved, or its content changed since an approval
 * @param session the state root
 * @param scope `works/<id>` or `archive/<id>`
 * @returns the line, or nothing when the plan is approved or there is none
 */
function planLine(session: StateSession, scope: string): readonly string[] | undefined {
  const plan = `${scope}/plan.mdcx`;
  const ledger = `${scope}/approvals.mdcx`;

  if (session.content(plan) === undefined) return undefined;

  const graph = loadStateGraph(
    session.root,
    [plan, ledger].filter((path) => session.content(path) !== undefined),
  );

  if (!graph.documents.has(plan)) return ["Plan: cannot check its approval (the plan does not decode)"];

  if (approvalOf(graph, plan).approved) return undefined;

  const approvals = graph.documents.get(ledger);
  const earlier =
    approvals?.kind === "approvals"
      ? entitiesOf(approvals, "approval").filter(
          (node) =>
            node.attributes.state === "approved" &&
            resolveLink(ledger, node.attributes.subject.uri)?.target === plan,
        )
      : [];
  const last = earlier.at(-1);

  return [last === undefined ? "Plan: not approved" : `Plan: changed since approval ${last.ref}`];
}

/** a subtask ref: its parent's ref plus two digits, the only child level state-format allows */
const SUBTASK = /^(task-[A-Z]{3})\d{2}$/;

/** a task node, which always carries its ref */
export type TaskNode = NodeView & { readonly ref: string };

/** the tasks of a stream and the facts about them that readiness rests on */
export interface TaskGraph {
  readonly all: readonly TaskNode[];
  readonly byRef: ReadonlyMap<string, TaskNode>;
  /** refs of tasks that are done */
  readonly done: ReadonlySet<string>;
  /** refs of tasks that have subtasks, which are never started themselves */
  readonly parents: ReadonlySet<string>;
}

/**
 * reads the tasks of a stream with their done set and parents
 * @param loaded the stream's `state.mdcx`
 * @returns the task graph
 */
function taskGraph(loaded: LoadedDocument): TaskGraph {
  return graphOf(tasksOf(loaded, undefined));
}

/**
 * builds the task graph of a list of tasks, such as a stream's tasks as a planned change would leave them
 * @param all every task of the stream
 * @returns the task graph
 */
export function graphOf(all: readonly TaskNode[]): TaskGraph {
  return {
    all,
    byRef: new Map(all.map((task) => [task.ref, task])),
    done: new Set(all.filter((task) => fieldText(task, "status") === "done").map((task) => task.ref)),
    parents: new Set(all.flatMap((task) => parentOf(task.ref) ?? [])),
  };
}

/**
 * names the parent of a subtask
 * @param ref a task ref
 * @returns the parent's ref, or undefined for a top-level task
 */
export function parentOf(ref: string): string | undefined {
  return SUBTASK.exec(ref)?.[1];
}

/**
 * lists the predecessors of a task: its own dependencies, then its parent's, as state-format defines them
 * @param graph the stream's tasks
 * @param task the task
 * @returns the refs, each once
 */
export function predecessors(graph: TaskGraph, task: TaskNode): readonly string[] {
  const waitsOn = (node: NodeView | undefined): readonly string[] =>
    node === undefined ? [] : fieldText(node, "dependsOn").split(", ").filter(Boolean);

  return [...new Set([...waitsOn(task), ...waitsOn(graph.byRef.get(parentOf(task.ref) ?? ""))])];
}

/**
 * lists the predecessors a task still waits on: those not done
 * @param graph the stream's tasks
 * @param task the task
 * @returns the refs
 */
export function waitingOn(graph: TaskGraph, task: TaskNode): readonly string[] {
  return predecessors(graph, task).filter((ref) => !graph.done.has(ref));
}

/**
 * selects the tasks that can start now, as state-format defines them: executable leaves, planned or working, whose own dependencies and whose parent's are all done
 * @param graph the stream's tasks
 * @returns the runnable tasks in document order
 */
export function runnableTasks(graph: TaskGraph): readonly TaskNode[] {
  return graph.all.filter((task) => STARTABLE.has(fieldText(task, "status")) && !graph.parents.has(task.ref) && waitingOn(graph, task).length === 0);
}

/**
 * renders the tasks that can start now, as state-format defines them: executable leaves, planned or working, whose own dependencies and whose parent's are all done
 * @param loaded the stream's `state.mdcx`
 * @param params filter and page size
 * @returns prose
 */
export function runnableView(loaded: LoadedDocument, params: PresetParams = {}): string {
  const wanted = new Set(tasksOf(loaded, params.where).map((task) => task.ref));
  const runnable = runnableTasks(taskGraph(loaded))
    .filter((task) => wanted.has(task.ref))
    .slice(0, params.limit);

  return [
    `Runnable (${runnable.length}):`,
    ...(runnable.length > 0
      ? [
          renderEntities(runnable, { fields: params.fields ?? ["status", "summary", "acceptance"], context: params.context }),
          ...unknownFields(runnable, params.fields),
        ]
      : []),
  ].join("\n");
}

/** most characters of one part of a task view: a task's own part, a plan section, and its cites each fit in it in the replay stream, so only a long plan section is cut */
const TASK_PART_CAP = 1_500;

/** events a task view lists: a task's last cycle of start, evidence, review, and fix */
const TASK_EVENTS = 5;

/** the fields a task view shows of the task itself unless the caller names others: ADR-4 makes reads default to narrow fields */
const TASK_FIELDS: readonly string[] = ["status", "summary", "acceptance"];

/** what the tasks of one reply have already printed, so a later task names it instead of repeating it; every entry is keyed by its stream, as `<stream directory>#<ref or heading>`, because two streams reuse task codes */
export interface TaskSeen {
  /** plan sections, by heading or ref */
  readonly plans: Set<string>;
  /** parent tasks whose summary was printed */
  readonly parents: Set<string>;
  /** dependencies whose line was printed */
  readonly dependencies: Set<string>;
}

/** how a task view renders */
export interface TaskViewOptions {
  /** the optional parts to add: `plan`, `cites`, `events` */
  readonly parts: ReadonlySet<string>;
  /** the fields of the task itself, the narrow default when absent */
  readonly fields?: FieldSpec;
  /** true when the task is one section of a list, whose header already names it */
  readonly list: boolean;
  /** what earlier tasks of the reply printed */
  readonly seen: TaskSeen;
}

/**
 * starts the record of what a reply has printed
 * @returns an empty record
 */
export function newTaskSeen(): TaskSeen {
  return { plans: new Set(), parents: new Set(), dependencies: new Set() };
}

/**
 * remembers what a reply has printed so far
 * @param seen the record
 * @returns a function that puts the record back as it was, for a section the reply then drops
 */
export function snapshotSeen(seen: TaskSeen): () => void {
  const saved = { plans: [...seen.plans], parents: [...seen.parents], dependencies: [...seen.dependencies] };
  const put = (set: Set<string>, entries: readonly string[]): void => {
    set.clear();
    for (const entry of entries) set.add(entry);
  };

  return () => {
    put(seen.plans, saved.plans);
    put(seen.parents, saved.parents);
    put(seen.dependencies, saved.dependencies);
  };
}

/** reads a node of a document the way `state_read` would, so a part of a task view renders as the same read does */
export type PartReader = (document: LoadedDocument, input: StateReadInput) => { readonly status: string; readonly text: string };

/** the parts of a task view that come only when asked for, in the order they print */
const TASK_PARTS: readonly string[] = ["plan", "cites", "events"];

/**
 * reads which optional parts a task view was asked for
 * @param include part names, or `all` for every part
 * @returns the parts to print, or the refusal in words for a name that is no part
 */
export function taskParts(include: string | readonly string[] | undefined): ReadonlySet<string> | string {
  const names = [include ?? []].flat();
  const unknown = names.find((name) => name !== "all" && !TASK_PARTS.includes(name));

  return unknown === undefined
    ? new Set(names.includes("all") ? TASK_PARTS : names)
    : `unknown include '${unknown}'. Parts: ${[...TASK_PARTS, "all"].join(", ")}`;
}

/** a heading range such as `RUN01–RUN06` */
const CODE_RANGE = /\b([A-Z]{3})(\d{2})\s*[\u2013-]\s*\1(\d{2})\b/g;

/**
 * tells whether a plan heading names a task, by its code, its parent's code, or a range of codes
 * @param heading the heading's text
 * @param codes the task's code and its parent's
 * @returns true when the heading covers the task
 */
function covers(heading: string, codes: readonly string[]): boolean {
  const tokens: readonly string[] = heading.match(/\b[A-Z]{3}(?:\d{2})?\b/g) ?? [];
  const ranges = [...heading.matchAll(CODE_RANGE)];

  // codes of one prefix and width compare in order, so a code between the bounds shares their prefix
  return (
    tokens.some((token) => codes.includes(token)) ||
    ranges.some(([, prefix, low, high]) => codes.some((code) => code >= `${prefix}${low}` && code <= `${prefix}${high}`))
  );
}

/**
 * cuts a part of a task view at its cap
 * @param text the part
 * @returns the part, with a count of what was left out when it was cut
 */
function clip(text: string): string {
  return text.length <= TASK_PART_CAP ? text : `${text.slice(0, TASK_PART_CAP)}… (${text.length - TASK_PART_CAP} more characters)`;
}

/**
 * renders one task's working context: the task, its dependencies with a runnable verdict, its plan section, what it cites, and its recent events
 * @param session the state root
 * @param loaded the stream's `state.mdcx`
 * @param ref the task's ref
 * @param read renders nodes of a document as a read does
 * @param options the parts and fields asked for, and what earlier tasks of the reply printed: they often share a parent, a plan section, and predecessors
 * @returns the reply; the read's own reply for an unknown ref, a refusal for a node that is not a task
 */
export function taskView(
  session: StateSession,
  loaded: LoadedDocument,
  ref: string,
  read: PartReader,
  options: TaskViewOptions,
): { readonly status: string; readonly text: string } {
  const graph = taskGraph(loaded);
  const task = graph.byRef.get(ref);

  if (task === undefined) {
    const found = read(loaded, { ref });

    return found.status === "ok" ? { status: "refused", text: `'${ref}' is not a task` } : found;
  }

  const { parts, seen } = options;
  const scope = posix.dirname(loaded.path);
  // two streams reuse task codes, so what a reply printed is kept per stream
  const keyed = (name: string): string => `${scope}#${name}`;
  const shown = read(loaded, { ref, fields: options.fields ?? TASK_FIELDS }).text;
  const head = options.list && shown.startsWith(`${ref} · `) ? shown.slice(ref.length + 3) : shown;
  // the cites keep the columns their own types have; the task above them is left to the read with the task's fields
  const around = parts.has("cites") ? read(loaded, { ref, around: { cites: true } }).text : "";
  const marker = `\ncites of ${ref}:\n`;
  const split = around.indexOf(marker);
  const cites = split < 0 ? "" : around.slice(split + marker.length);
  const parent = graph.byRef.get(parentOf(ref) ?? "");
  const refs = predecessors(graph, task);
  const status = fieldText(task, "status");
  const blockers = waitingOn(graph, task);
  const settled = SETTLED.has(status);
  // a blocked task waits on its open predecessors, so its verdict names them; `already` is for a task that needs no more work
  const verdict = settled
    ? `already ${status}`
    : graph.parents.has(ref)
      ? "not a leaf"
      : !STARTABLE.has(status) && status !== "blocked"
        ? status
        : blockers.length > 0
          ? `blocked by ${blockers.join(", ")}`
          : status === "blocked"
            ? "blocked"
            : "runnable";
  // a task that needs no more work has nothing left to wait on
  const dependencies = settled
    ? []
    : refs.map((one) => {
        const node = graph.byRef.get(one);
        const done = node !== undefined && graph.done.has(one);
        const line = node === undefined ? `${one} (not in this stream)` : `${one} (${fieldText(node, "status")})`;
        const summary = node === undefined || done || seen.dependencies.has(keyed(one)) ? "" : ` ${cap(fieldText(node, "summary"))}`;

        seen.dependencies.add(keyed(one));

        return `${line}${summary}`;
      });
  // a settled task needs no parent for context, and a done parent has no summary worth the characters
  const parentLine =
    parent === undefined || settled
      ? []
      : [
          `parent ${parent.ref} (${fieldText(parent, "status")})${seen.parents.has(keyed(parent.ref)) || graph.done.has(parent.ref) ? "" : `: ${cap(fieldText(parent, "summary"))}`}`,
        ];

  if (parent !== undefined && !settled) seen.parents.add(keyed(parent.ref));

  const plan = (parts.has("plan") ? planParts(session, scope, ref, read) : []).map((part) => {
    const named = seen.plans.has(keyed(part.key));

    seen.plans.add(keyed(part.key));

    return named ? `${part.key} (shown above)` : part.text;
  });
  const journal = session.load(`${scope}/state/journal.mdcx`);
  const events =
    parts.has("events") && journal !== undefined && "document" in journal
      ? select(journal.document, { node: "state:event", where: { subject: { in: [ref, ref.replace(/^task-/, "")] } } }).slice(-TASK_EVENTS).reverse()
      : [];

  return {
    status: "ok",
    text: [
      clip(head),
      ...parentLine,
      ...(dependencies.length > 0 ? ["Dependencies:", ...dependencies] : []),
      // a task with no status has no verdict to print
      ...(verdict === "" ? [] : [verdict]),
      ...(plan.length === 0 ? [] : [`Plan:\n${clip(plan.join("\n"))}`]),
      ...(cites === "" ? [] : [`Cites:\n${clip(cites)}`]),
      ...(events.length === 0
        ? []
        : [
            "Recent events:",
            ...events.map((match) => {
              const event = match.node as NodeView;

              return `${fieldText(event, "at")} ${fieldText(event, "eventType")} ${cap(fieldText(event, "summary"))}`;
            }),
          ]),
    ].join("\n"),
  };
}

/**
 * reads the plan detail that names a task: each heading that covers it, and a `task-detail` node of its ref
 * @param session the state root
 * @param scope `works/<id>` or `archive/<id>`
 * @param ref the task's ref
 * @param read renders nodes of a document as a read does
 * @returns the sections, each with the heading or ref that names it; none when the plan names the task nowhere
 */
function planParts(session: StateSession, scope: string, ref: string, read: PartReader): readonly { readonly key: string; readonly text: string }[] {
  const plan = session.load(`${scope}/state/plan.mdcx`);

  if (plan === undefined || !("document" in plan)) return [];

  const codes = [ref.replace(/^task-/, ""), parentOf(ref)?.replace(/^task-/, "")].filter((code): code is string => code !== undefined);
  const keys = [
    ...select(plan.document, { node: "common:heading" })
      .map((match) => headingText(match.node as NodeView))
      .filter((heading) => covers(heading, codes))
      .map((section) => ({ key: section, input: { section } })),
    ...(select(plan.document, { ref }).length > 0 ? [{ key: ref, input: { ref } }] : []),
  ];

  return keys
    .map(({ key, input }) => ({ key, read: read(plan, input) }))
    .filter(({ read: part }) => part.status === "ok")
    .map(({ key, read: part }) => ({ key, text: part.text }));
}
