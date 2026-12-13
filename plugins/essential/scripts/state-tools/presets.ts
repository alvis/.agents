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
import { cap, fieldText, isEntity, renderEntities } from "./prose.ts";

import type { NodeQuery } from "contextual-markdown@1.1.0";

import type { LoadedDocument, StateSession } from "./documents.ts";
import type { NodeView, RenderContext } from "./prose.ts";

/** what a preset may narrow: the node filter and page size every preset accepts */
export interface PresetParams {
  /** attribute filter on the tasks listed, already in `select`'s form */
  readonly where?: NodeQuery["where"];
  /** most tasks listed */
  readonly limit?: number;
  /** receipt and link lookups */
  readonly context?: RenderContext;
}

/** statuses after which a task needs no more work */
const SETTLED: ReadonlySet<string> = new Set(["done", "superseded", "cancelled"]);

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

/**
 * renders the tasks that can start now, as state-format defines them: executable leaves, planned or working, whose own dependencies and whose parent's are all done
 * @param loaded the stream's `state.mdcx`
 * @param params filter and page size
 * @returns prose
 */
export function runnableView(loaded: LoadedDocument, params: PresetParams = {}): string {
  const all = tasksOf(loaded, undefined);
  const byRef = new Map(all.map((task) => [task.ref, task]));
  const done = new Set(all.filter((task) => fieldText(task, "status") === "done").map((task) => task.ref));
  const parents = new Set(all.flatMap((task) => SUBTASK.exec(task.ref)?.[1] ?? []));
  const waitsOn = (task: NodeView | undefined): readonly string[] =>
    task === undefined ? [] : fieldText(task, "dependsOn").split(", ").filter(Boolean);
  const wanted = new Set(tasksOf(loaded, params.where).map((task) => task.ref));
  const runnable = all
    .filter((task) => wanted.has(task.ref) && STARTABLE.has(fieldText(task, "status")) && !parents.has(task.ref))
    .filter((task) =>
      [...waitsOn(task), ...waitsOn(byRef.get(SUBTASK.exec(task.ref)?.[1] ?? ""))].every((ref) => done.has(ref)),
    )
    .slice(0, params.limit);

  return [
    `Runnable (${runnable.length}):`,
    ...(runnable.length > 0
      ? [renderEntities(runnable, { fields: ["status", "summary", "acceptance"], context: params.context })]
      : []),
  ].join("\n");
}
