import { entitiesOf } from "../../../../../scripts/state-codec.ts";

import type { DecodedDocument } from "../../../../../scripts/state-codec.ts";
import type { Phase, Task as TaskAttributes } from "../../../../../scripts/state-model.ts";

/** a task's lifecycle status, as the state model enumerates it */
export type TaskStatus = TaskAttributes["status"];

/** one task, as the board draws it from a decoded task block. */
export interface Task {
  /** the task's ref, unique within its stream */
  id: string;
  /** its lifecycle status */
  status: TaskStatus;
  /** what the task is */
  task: string;
  /** the files it names */
  targets: string[];
  /** who it sits with: the delivery role, then the agent where one is named */
  owner: string;
  /** the refs of the tasks it waits on */
  depends: string[];
  /** whether the plan requires it */
  required: boolean;
  /** the success-criterion links that would show it is finished */
  acceptance: string[];
  /** the summaries of the evidence nodes it links, or the link where its node is in another document */
  evidence: string[];
  /** what would free it, recorded only on a blocked task */
  unblock: string;
}

/** one workstream, as the board draws it from its decoded root `state.mdcx`. */
export interface Stream {
  /** the work id, which is its directory name */
  id: string;
  /**
   * records a Work ID that differs from the directory identity
   *
   * displayed without using it as the stream's address
   */
  claimed: string;
  /** the lifecycle phase it reports */
  phase: Phase;
  /** when it was last written, as the UTC timestamp it records */
  updated: string;
  /** who it is waiting on */
  owner: string;
  /** what happens next */
  next: string;
  /** what has stopped it, empty where it records no blocker */
  blockedOn: string;
  /** its tasks, in document order */
  tasks: Task[];
}

/** the statuses an approved revision closes a task with, without completing it */
const RETIRED: ReadonlySet<TaskStatus> = new Set(["superseded", "cancelled"]);

/**
 * builds the board's view of one stream from its decoded root registry
 * @param id the directory the stream was found in
 * @param document the decoded `works/<id>/state.mdcx`
 * @returns the stream, or undefined where the document is a child mirror rather than a root
 */
export function streamFrom(id: string, document: DecodedDocument<"stream">): Stream | undefined {
  const { attributes } = document;
  if (attributes.role !== "root") return undefined;

  // only this document's evidence nodes are decoded here; a link elsewhere shows as itself
  const summaries = new Map(
    entitiesOf(document, "evidence").map(({ ref, attributes: { summary } }) => [`#${ref}`, summary]),
  );

  return {
    id,
    claimed: attributes.workId === id ? "" : attributes.workId,
    phase: attributes.phase,
    updated: attributes.updated,
    owner: attributes.nextOwner ?? "",
    next: attributes.nextAction ?? "",
    blockedOn: attributes.blockedOn ?? "",
    tasks: entitiesOf(document, "task").map(({ ref, attributes: task }) => ({
      id: ref,
      status: task.status,
      task: task.summary,
      targets: task.targets,
      owner: task.owner.agent ? `${task.owner.role} (${task.owner.agent})` : task.owner.role,
      depends: task.dependsOn,
      required: task.required,
      acceptance: task.acceptance,
      evidence: (task.evidence ?? []).map((link) => summaries.get(link) ?? link),
      unblock: "unblock" in task ? task.unblock : "",
    })),
  };
}

/**
 * whether a task is stuck
 * @param task the task
 * @returns true where it is blocked
 */
export function isBlocked(task: Task): boolean {
  return task.status === "blocked";
}

/**
 * returns whether a task remains open for work
 * @param task task to inspect
 * @returns true when the task is neither done nor retired
 */
export function isOpen(task: Task): boolean {
  return !isDone(task) && !isRetired(task);
}

/**
 * whether a task is finished
 * @param task the task
 * @returns true where it is done
 */
export function isDone(task: Task): boolean {
  return task.status === "done";
}

/**
 * returns whether an approved revision closed the task without completing it
 * @param task task to inspect
 * @returns true when the task was superseded or cancelled
 */
export function isRetired(task: Task): boolean {
  return RETIRED.has(task.status);
}
