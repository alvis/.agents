import { drawable, statusLabel, TASK_LANES } from "./lane.ts";
import { factsOf, streamFacts, taskFacts } from "./ledger.ts";

import type { DetailedCard, LedgerFact } from "../types.ts";
import type { Stream, Task } from "./model.ts";

/**
 * builds what opening a task card shows: every field its block records
 * @param task the task
 * @returns the modal's title and facts
 */
export function taskDetail(task: Task): DetailedCard["detail"] {
  return {
    title: `${task.id}: ${task.task}`,
    facts: [...factsOf([["Status", task.status]]), ...taskFacts(task)],
  };
}

/**
 * names a task's lane together with whatever holds it there
 * @param task the task
 * @returns the lane, then the unblock action where the task is blocked
 */
function laneWithReason(task: Task): string {
  const label = statusLabel(task.status);

  return task.unblock ? `${label}: ${task.unblock}` : label;
}

/**
 * counts a stream's drawable tasks by lane, done first
 * @param tasks the stream's drawable tasks
 * @returns the tally as a sentence, or empty where there are none
 */
function tally(tasks: Task[]): string {
  if (!tasks.length) return "";
  const open = TASK_LANES.filter((status) => status !== "done")
    .map((status) => [tasks.filter((task) => task.status === status).length, status] as const)
    .filter(([count]) => count)
    .map(([count, status]) => `${count} ${statusLabel(status).toLowerCase()}`);
  const done = `${tasks.filter((task) => task.status === "done").length} of ${tasks.length} done`;

  return open.length ? `${done}: ${open.join(", ")}` : done;
}

/**
 * builds what opening a stream card shows: its record, then what it still owes
 *
 * each unfinished task is a fact named by its id, so the modal answers "what
 * is left here" without the reader switching to that stream's own board
 * @param stream the stream
 * @returns the modal's title and facts
 */
export function streamDetail(stream: Stream): DetailedCard["detail"] {
  const tasks = drawable(stream);
  const owed: LedgerFact[] = tasks
    .filter((task) => task.status !== "done")
    .map((task) => ({
      label: task.id,
      value: [task.task, { kind: "dim", text: ` · ${laneWithReason(task)}` }],
    }));

  return {
    title: stream.id,
    facts: [
      ...streamFacts(stream),
      ...factsOf([
        ["Blocked on", stream.blockedOn],
        ["Tasks", tally(tasks)],
      ]),
      ...owed,
    ],
  };
}
