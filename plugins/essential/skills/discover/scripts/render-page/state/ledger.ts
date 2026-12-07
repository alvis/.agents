import { leadRuns } from "./lead.ts";
import { isBlocked, isDone, isOpen, isRetired } from "./model.ts";

import type { LedgerEntry, LedgerFact, LedgerGroup, Section } from "../types.ts";
import type { Stream, Task } from "./model.ts";

/**
 * collects the facts a record actually has.
 *
 * a field the file left empty is dropped rather than drawn as a blank, because
 * a detail pane of eight labels and two values reads as a record that lost its
 * contents; the absent labels say the same thing by not being there.
 * @param pairs each label against what the record wrote under it
 * @returns the facts worth drawing
 */
export function factsOf(pairs: [string, string][]): LedgerFact[] {
  return pairs
    .filter(([, value]) => value.trim())
    .map(([label, value]) => ({ label, value }));
}

/**
 * turns one task into a row that opens for the whole of its record.
 *
 * the tone follows the task's status and the status word is drawn beside it,
 * so the two carry the same claim in colour and in text.
 * @param task the task
 * @returns the row
 */
function taskEntry(task: Task): LedgerEntry {
  return {
    code: task.id,
    title: task.task,
    status: task.status,
    tone: isBlocked(task)
      ? "bad"
      : isDone(task)
        ? "good"
        : task.status === "working"
          ? "busy"
          : "neutral",
    facts: taskFacts(task),
  };
}

/**
 * lists what a task block records beyond its id, description and status
 *
 * shared with the status board's task modal, so a field opened on either board
 * reads the same and a field added to the task reaches both
 * @param task the task
 * @returns the facts worth drawing
 */
export function taskFacts(task: Task): LedgerFact[] {
  return factsOf([
    ["Owner", task.owner],
    ["Targets", task.targets.join(", ")],
    ["Depends on", task.depends.join(", ")],
    ["Required", task.required ? "yes" : "no"],
    ["Acceptance", task.acceptance.join(", ")],
    ["Evidence", task.evidence.join("; ")],
    // a blocked task is read for one thing, and this is it
    ["Unblock", task.unblock],
  ]);
}

/**
 * turns one workstream into a group that opens for its own record.
 *
 * only the unfinished tasks are drawn as rows: a stream of ninety done rows
 * and one working row hides the working row, and what this section answers is
 * what each stream still owes. The finished ones are not lost — the bar counts
 * every task the stream records, so the rows and the ratio disagree on purpose.
 * @param stream the stream
 * @returns the group
 */
function streamGroup(stream: Stream): LedgerGroup {
  const open = stream.tasks.filter(isOpen);

  return {
    label: stream.id,
    note: stream.next
      ? leadRuns(stream.next)
      : [{ kind: "dim", text: "no next action recorded" }],
    ...(stream.tasks.some((task) => !isRetired(task))
      ? {
          progress: {
            done: stream.tasks.filter(isDone).length,
            of: stream.tasks.filter((task) => !isRetired(task)).length,
          },
        }
      : {}),
    facts: streamFacts(stream),
    entries: open.map(taskEntry),
    empty: stream.tasks.length === 0
      ? "this stream records no tasks"
      : stream.tasks.every(isDone)
        ? "every recorded task is done"
        : "no recorded task remains open",
  };
}

/**
 * lists what a stream's state file records about the stream itself
 *
 * shared with the status board's stream modal, for the same reason the task
 * facts are
 * @param stream the stream
 * @returns the facts worth drawing
 */
export function streamFacts(stream: Stream): LedgerFact[] {
  return factsOf([
    ["Phase", stream.phase],
    ["Updated", stream.updated],
    ["Next owner", stream.owner],
    ["Next action", stream.next],
    // the file naming itself something other than its directory is a fact
    // about the record, not an instruction: the directory is what this board
    // addresses a stream by, and obeying the claim would let one stream take
    // another's place, or take the name of one the board excludes
    [
      "Claims work id",
      stream.claimed ? `${stream.claimed}, which is not its directory` : "",
    ],
  ]);
}

/**
 * draws what each stream still owes, one group per stream.
 *
 * a task records more fields than a card can show, so a reader who wants the
 * acceptance criterion or the blocking dependency would have to leave the
 * board for the source. Here every field the task records is one disclosure
 * away.
 * @param streams the streams on the board
 * @returns the section
 */
export function ledgerSection(streams: Stream[]): Section {
  return {
    id: "owed",
    label: "Streams",
    eyebrow: "Open work",
    title: "What each stream still owes",
    blocks: [{ type: "ledger", groups: streams.map(streamGroup) }],
  };
}
