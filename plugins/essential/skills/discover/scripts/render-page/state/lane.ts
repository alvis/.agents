import { isRetired } from "./model.ts";

import type { Stream, Task, TaskStatus } from "./model.ts";

/** what each task status reads as, one label per status the state model enumerates */
const TASK_LABELS = {
  planned: "Planned",
  working: "Working",
  blocked: "Blocked",
  failed: "Failed",
  done: "Done",
  superseded: "Superseded",
  cancelled: "Cancelled",
} as const satisfies Record<TaskStatus, string>;

/** the task lanes, in the order work moves through them; retired statuses have none */
export const TASK_LANES = [
  "planned",
  "working",
  "blocked",
  "failed",
  "done",
] as const satisfies readonly TaskStatus[];

/**
 * lists the tasks a lane can hold: leaves that no revision retired
 *
 * every count on either board is taken over these, so a roll-up parent or a
 * retired row can never be counted as open or as done where no card shows it
 * @param stream the stream
 * @returns its drawable tasks, in document order
 */
export function drawable(stream: Stream): Task[] {
  return stream.tasks.filter((task) => !isRetired(task) && isLeaf(task, stream.tasks));
}

/**
 * names a status as its lane heading reads
 * @param status the status
 * @returns the status's label
 */
export function statusLabel(status: TaskStatus): string {
  return TASK_LABELS[status];
}

/**
 * whether a task is work someone executes rather than a roll-up of its children
 *
 * a parent with subtasks only reports what they report, so a board that drew
 * it beside them would count the same work twice; a subtask's ref is its
 * parent's ref plus two digits, which is how the children are found
 * @param task the task
 * @param tasks every task in the same stream
 * @returns true where no other task is a subtask of it
 */
export function isLeaf(task: Task, tasks: Task[]): boolean {
  // compared as text rather than built into a pattern: the ref comes from a
  // file, and a file is not a place to take regular-expression syntax from
  return !tasks.some(
    (other) =>
      other.id.startsWith(task.id) &&
      /^\d{2}$/u.test(other.id.slice(task.id.length)),
  );
}
