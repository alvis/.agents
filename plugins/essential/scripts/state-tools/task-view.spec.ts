import { describe, expect, it } from "vitest";

import { WORK, createStateTree } from "../state-codec/test-support.ts";
import { stateRead } from "./read.ts";

import type { StateReadInput } from "./read.ts";

const HEAD = `---
kind: state
type: stream
schema: essential.state/v1
workId: ${WORK}
role: root
phase: working
stateRevision: 3
planRevision: 1
writtenUnder: afc05d67e3a1b2c4d5e6f708192a3b4c5d6e7f80
syncState: Synced.
reviewState: Open.
currentTask: task-PRB
nextOwner: tech-lead
nextAction: Build the engine.
updated: 2026-12-05T23:50:47Z
---
# Stream

## Evidence

:: state:evidence {summary: Probe numbers, locator: {uri: "state.mdcx#note-a"}, inputs: [{uri: ci/runs/1}]} #ev-x

## Tasks

:: state:task {status: done, summary: Confirm the goal, targets: [goal.md], dependsOn: [], required: true, acceptance: [], owner: {role: Tech lead}} #task-GOL

:: state:task {status: planned, summary: Probe the models, targets: [probe.md], dependsOn: [task-GOL], required: true, acceptance: [goal.mdcx#sc-1], owner: {role: ML engineer, agent: ml-engineer}, evidence: ["#ev-x"]} #task-PRB
  Probe them.

:: state:task {status: planned, summary: Wait for the probe, targets: [], dependsOn: [task-PRB, task-GOL], required: true, acceptance: [], owner: {role: Engineer}} #task-BLK

:: state:task {status: planned, summary: Run the work, targets: [], dependsOn: [task-PRB], required: true, acceptance: [], owner: {role: Engineer}} #task-RUN

:: state:task {status: planned, summary: Run the first part, targets: [run.ts], dependsOn: [task-GOL], required: true, acceptance: [], owner: {role: Engineer}} #task-RUN01

:: state:task {status: planned, summary: Run the second part, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-RUN02

:: state:task {status: planned, summary: Run the third part, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-RUN03

:: state:task {status: planned, summary: Run a stray part, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-ZZZ01

:: state:task {status: done, summary: Ship it, targets: [], dependsOn: [task-PRB], required: true, acceptance: [], owner: {role: Engineer}} #task-FIN

:: state:task {status: cancelled, summary: Dropped, targets: [], dependsOn: [task-PRB], required: true, acceptance: [], owner: {role: Engineer}} #task-CNL

:: state:task {status: failed, summary: Broke, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}, attempt: {outcome: fail, at: "2026-12-05T12:00:00Z"}, recovery: {kind: retry, detail: Try again}} #task-FLD

:: state:task {status: blocked, summary: Waits on a person, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}, unblock: Someone answers} #task-BLD

:: state:task {status: done, summary: Web app, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-APP

:: state:task {status: done, summary: Web reader, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-APP01

:: state:task {status: planned, summary: Web search, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-APP02

:: state:task {status: blocked, summary: Waits on the probe, targets: [], dependsOn: [task-PRB], required: true, acceptance: [], owner: {role: Engineer}, unblock: The probe lands} #task-WAT

:: state:task {status: planned, summary: Stand alone, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-IND

:: state:task {status: planned, summary: Wait on nothing real, targets: [], dependsOn: [task-NOPE], required: true, acceptance: [], owner: {role: Engineer}} #task-MIS

:: state:note {topic: decision, at: 2026-12-05T18:00:00Z, by: user} #note-a
  A note.
`;

const PLAN = `---
kind: state
type: plan-detail
schema: essential.state/v1
workId: ${WORK}
---
# Implementation detail

## PRB

Probe with three models and record the numbers.

## RUN01–RUN02

Run both parts in one pass.

## RUN

Parent notes.

## RUNNABLE view

Not for a task.
`;

/** seven events about task-PRB, so the cap on recent events bites, and one about another task */
const JOURNAL = `---
kind: state
type: journal
schema: essential.state/v1
workId: ${WORK}
---
# Journal

${[1, 2, 3, 4, 5, 6, 7]
  .map((n) => `:: state:event {at: 2026-12-05T1${n}:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-PRB, summary: Step ${n}} #event-${n}`)
  .join("\n\n")}

:: state:event {at: 2026-12-05T20:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-GOL, summary: Other task} #event-8

:: state:event {at: 2026-12-05T21:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: PRB, summary: Bare subject} #event-9
`;

/** reads a task view over the fixture stream */
function task(input: StateReadInput, files: Record<string, string> = {}) {
  const tree = createStateTree();

  tree.write(`works/${WORK}/state.mdcx`, HEAD);
  tree.write(`works/${WORK}/state/plan.mdcx`, PLAN);
  tree.write(`works/${WORK}/state/journal.mdcx`, JOURNAL);

  for (const [path, content] of Object.entries(files)) tree.write(path, content);

  return stateRead(tree.root, { stream: WORK, view: "task", include: "all", ...input });
}

/** a parent task and subtasks whose summaries fill the cap on a task's own text, so a few of them fill a reply */
function bigStream(count: number): string {
  const long = "x".repeat(1_700);
  const node = (ref: string, summary: string): string =>
    `:: state:task {status: planned, summary: ${summary}, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #${ref}\n`;
  const bigs = Array.from({ length: count }, (_, index) => node(`task-BIG${String(index + 1).padStart(2, "0")}`, long));

  return `${HEAD}\n${node("task-PAR", "Parent summary")}\n${bigs.join("\n")}\n${node("task-PAR01", long)}\n${node("task-PAR02", "Small child")}`;
}

/** fifteen big tasks fill a reply to within a small task of its budget, so the next big one is dropped */
const BIG_REFS = [...Array.from({ length: 15 }, (_, index) => `task-BIG${String(index + 1).padStart(2, "0")}`), "task-PAR01"];

describe("state_read view task", () => {
  it("answers one task whole: the task, dependencies and verdict, plan section, cites, and recent events in order", () => {
    const result = task({ ref: "task-PRB", fields: ["status", "summary", "owner", "acceptance", "targets"] });

    expect(result.status).toBe("ok");
    expect(result.text).toBe(
      [
        "task-PRB · Status: planned · Owner: ML engineer/ml-engineer · Targets: probe.md",
        "Probe the models",
        "Acceptance: Every document kind validates.",
        "Dependencies:",
        "task-GOL (done)",
        "runnable",
        "Plan:",
        "PRB",
        "Probe with three models and record the numbers.",
        "Cites:",
        "task: ref | status | summary",
        "task-GOL | done | Confirm the goal",
        "criterion: ref | text",
        "sc-1 | Every document kind validates.",
        "evidence: ref | summary",
        "ev-x | Probe numbers",
        "Recent events:",
        "2026-12-05T21:00:00Z status Bare subject",
        "2026-12-05T17:00:00Z status Step 7",
        "2026-12-05T16:00:00Z status Step 6",
        "2026-12-05T15:00:00Z status Step 5",
        "2026-12-05T14:00:00Z status Step 4",
      ].join("\n"),
    );
  });

  it("answers by default with the task, parent, dependencies and verdict only", () => {
    const text = task({ ref: "task-PRB", include: undefined }).text;

    expect(text).toContain("Dependencies:\ntask-GOL (done)\nrunnable");
    expect(text).not.toContain("Probe with three models");
    expect(text).not.toContain("Probe numbers");
    expect(text).not.toContain("Step 7");
    expect(task({ ref: "task-PRB" }).text.startsWith(text)).toBe(true);
    expect(task({ ref: "task-RUN01", include: undefined }).text).toContain("parent task-RUN (planned)");
  });

  it("shows status, summary, and acceptance of the task by default, and other fields only when asked", () => {
    const text = task({ ref: "task-PRB", include: undefined }).text;

    expect(text).toMatch(/^task-PRB · Status: planned/);
    expect(text).toContain("Probe the models");
    expect(text).toContain("Acceptance:");
    expect(text).not.toContain("ML engineer");
    expect(text).not.toContain("probe.md");
    expect(task({ ref: "task-PRB", include: undefined, fields: ["owner"] }).text).toContain("ML engineer");
  });

  it("does not repeat the ref under a header, and keeps it for a single task", () => {
    const list = task({ ref: ["task-PRB", "task-GOL"], include: undefined }).text;

    expect(list).toMatch(/^## task-PRB\nStatus: planned/);
    expect(list).toContain("## task-GOL\nStatus: done");
    expect(list).not.toContain("task-PRB · ");
    expect(task({ ref: "task-GOL", include: undefined }).text).toMatch(/^task-GOL · Status: done/);
  });

  it("prints a parent's summary once and a dependency's summary only while it is not done or not yet printed", () => {
    const text = task({ ref: ["task-RUN01", "task-RUN02"], include: undefined }).text;

    expect(text.match(/parent task-RUN \(planned\): Run the work/g)).toHaveLength(1);
    expect(text.match(/\nparent task-RUN \(planned\)\n/g)).toHaveLength(1);
    expect(text.match(/Probe the models/g)).toHaveLength(1);
    expect(text).toContain("task-PRB (planned)\nblocked by task-PRB");
  });

  it("prints only the verdict for a task that is already done or cancelled", () => {
    for (const [ref, verdict] of [["task-FIN", "already done"], ["task-CNL", "already cancelled"]] as const) {
      const text = task({ ref, include: undefined }).text;

      expect(text).toContain(`\n${verdict}`);
      expect(text).not.toContain("Dependencies:");
      expect(text).not.toContain("task-PRB");
    }
  });

  it("says blocked by the open predecessors for a blocked task, and just blocked when it waits on nothing in the registry", () => {
    expect(task({ ref: "task-WAT", include: undefined }).text).toContain("\nblocked by task-PRB");
    expect(task({ ref: "task-WAT", include: undefined }).text).not.toContain("already");
    expect(task({ ref: "task-BLD", include: undefined }).text).toMatch(/\nblocked$/);
  });

  it("prints the bare status for a task that is neither startable nor blocked", () => {
    expect(task({ ref: "task-FLD", include: undefined }).text).toMatch(/\nfailed$/);
  });

  it("prints a one-task list with its ref, as a single task does", () => {
    expect(task({ ref: ["task-GOL"], include: undefined }).text).toMatch(/^task-GOL · Status: done/);
  });

  it("leaves a settled task's parent out, and a parent's summary out once the parent is done", () => {
    expect(task({ ref: "task-APP01", include: undefined }).text).not.toContain("parent");
    expect(task({ ref: "task-APP02", include: undefined }).text).toContain("\nparent task-APP (done)\n");
    expect(task({ ref: "task-APP02", include: undefined }).text).not.toContain("Web app");
  });

  it("prints a parent's summary once across the items of a batch, as across a ref list", () => {
    const text = task({
      view: undefined,
      include: undefined,
      items: [{ view: "task", ref: "task-RUN01" }, { view: "task", ref: "task-RUN02" }],
    }).text;

    expect(text.match(/Run the work/g)).toHaveLength(1);
  });

  it("refuses a ref list over the cap the way any list is", () => {
    const refs = Array.from({ length: 21 }, () => "task-GOL");

    expect(task({ ref: refs })).toEqual({ status: "refused", text: "ref takes at most 20 items, got 21" });
  });

  it("matches a heading's codes as whole words, so an acronym in a title names no task", () => {
    expect(task({ ref: "task-RUN01" }).text).not.toContain("Not for a task.");
  });

  it("adds exactly the parts include names, in the usual order, and every part for all", () => {
    const only = task({ ref: "task-PRB", include: ["events", "plan"] }).text;

    expect(only).toContain("Probe with three models");
    expect(only).toContain("Step 7");
    expect(only).not.toContain("Probe numbers");
    expect(only.indexOf("Probe with three models")).toBeLessThan(only.indexOf("Step 7"));
    expect(task({ ref: "task-PRB", include: "cites" }).text).toContain("Probe numbers");
    expect(task({ ref: "task-PRB", include: ["all"] }).text).toEqual(task({ ref: "task-PRB", include: "all" }).text);
    expect(task({ ref: "task-PRB", include: "all" }).text).toContain("Step 7");
  });

  it("refuses an include name it does not know, and an include outside the task view", () => {
    expect(task({ ref: "task-PRB", include: ["plan", "bogus"] })).toEqual({
      status: "refused",
      text: "unknown include 'bogus'. Parts: plan, cites, events, all",
    });
    expect(task({ view: undefined, ref: "task-PRB", include: "plan" })).toEqual({
      status: "refused",
      text: "include applies to view 'task'",
    });
  });

  it("lists the five newest events, newest first, whether the subject is the ref or its bare code, and none of another task's", () => {
    const text = task({ ref: "task-PRB" }).text;
    const events = text.split("Recent events:\n")[1]?.split("\n") ?? [];

    expect(events).toHaveLength(5);
    expect(events[0]).toContain("Bare subject");
    expect(events[1]).toContain("Step 7");
    expect(events[4]).toContain("Step 4");
    expect(text).not.toContain("Step 3");
    expect(text).not.toContain("Other task");
  });

  it("names the predecessors that block a task", () => {
    expect(task({ ref: "task-BLK" }).text).toContain("task-PRB (planned) Probe the models\ntask-GOL (done)\nblocked by task-PRB");
  });

  it("adds the parent's predecessors and summary to a subtask", () => {
    const text = task({ ref: "task-RUN01" }).text;

    expect(text).toContain("parent task-RUN (planned): Run the work");
    expect(text).toContain("task-GOL (done)\ntask-PRB (planned) Probe the models\nblocked by task-PRB");
  });

  it("says a parent is not a leaf and a settled task is already its status", () => {
    expect(task({ ref: "task-RUN" }).text).toContain("not a leaf");
    expect(task({ ref: "task-GOL" }).text).toContain("already done");
  });

  it("reports a dependency that names no task and a task without dependencies", () => {
    expect(task({ ref: "task-MIS" }).text).toContain("task-NOPE (not in this stream)\nblocked by task-NOPE");
    expect(task({ ref: "task-IND" }).text).not.toContain("Dependencies:");
    expect(task({ ref: "task-IND" }).text).toContain("\nrunnable");
  });

  it("finds the plan section that names the task in a range heading, or its parent", () => {
    expect(task({ ref: "task-RUN02" }).text).toContain("Run both parts in one pass.");
    expect(task({ ref: "task-RUN01" }).text).toContain("Parent notes.");
  });

  it("leaves out the parts that are empty", () => {
    const text = task({ ref: "task-GOL" }).text;

    expect(text).toBe(`${task({ ref: "task-GOL", include: undefined }).text}\nRecent events:\n2026-12-05T20:00:00Z status Other task`);
    expect(task({ ref: "task-GOL", include: ["plan", "cites"] }).text).toBe(task({ ref: "task-GOL", include: undefined }).text);
    expect(task({ ref: "task-BLK" }).text).toBe(task({ ref: "task-BLK", include: ["plan", "cites"] }).text);
  });

  it("works without a plan or a journal", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/state.mdcx`, HEAD);

    const result = stateRead(tree.root, { stream: WORK, view: "task", ref: "task-PRB" });

    expect(result.status).toBe("ok");
    expect(result.text).toBe(stateRead(tree.root, { stream: WORK, view: "task", ref: "task-PRB", include: undefined }).text);
    expect(result.text).not.toContain("Probe with three models");
  });

  it("reads on when the journal does not parse", () => {
    const text = task({ ref: "task-PRB" }, { [`works/${WORK}/state/journal.mdcx`]: "---\nkind: state\ntype: journal\n---\n:: state:event {unclosed\n" }).text;

    expect(text).not.toContain("Step 7");
    expect(text).toContain("runnable");
  });

  it("reads on when the plan does not parse", () => {
    const text = task({ ref: "task-PRB" }, { [`works/${WORK}/state/plan.mdcx`]: "---\nkind: state\ntype: plan-detail\n---\n:: state:task-detail {unclosed\n" }).text;

    expect(text).not.toContain("Probe with three models");
    expect(text).toContain("Step 7");
  });

  it("names no plan section for a task whose code no heading covers", () => {
    expect(task({ ref: "task-RUN03" }).text).not.toContain("Run both parts");
    expect(task({ ref: "task-ZZZ01" }).text).toBe(task({ ref: "task-ZZZ01", include: ["cites", "events"] }).text);
  });

  it("uses a task-detail node as the plan section when the plan has one", () => {
    const detail = `---\nkind: state\ntype: plan-detail\nschema: essential.state/v1\nworkId: ${WORK}\n---\n# Detail\n\n:: state:task-detail #task-PRB\n  Split the probe by model.\n`;
    const text = task({ ref: "task-PRB" }, { [`works/${WORK}/state/plan.mdcx`]: detail }).text;

    expect(text).toContain("Plan:\n");
    expect(text).toContain("Split the probe by model.");
  });

  it("cuts a part that passes its cap and says how much was left", () => {
    const long = PLAN.replace("Probe with three models and record the numbers.", "word ".repeat(600));
    const text = task({ ref: "task-PRB" }, { [`works/${WORK}/state/plan.mdcx`]: long }).text;

    expect(text).toMatch(/… \(\d+ more characters\)/);
    expect(text.length).toBeLessThan(6000);
  });

  it("answers a list of refs as one section per task and fails only the unknown one", () => {
    const result = task({ ref: ["task-GOL", "task-NOPE", "task-RUN"] });

    expect(result.results).toEqual([
      { label: "task-GOL", status: "ok" },
      { label: "task-NOPE", status: "not_found" },
      { label: "task-RUN", status: "ok" },
    ]);
    expect(result.text).toMatch(/^## task-GOL\n/);
    expect(result.text).toContain("## task-NOPE · not_found\n");
  });

  it("names a plan section an earlier task of the call already printed instead of printing it again", () => {
    const text = task({ ref: ["task-RUN01", "task-RUN02"] }).text;

    expect(text.match(/Run both parts in one pass\./g)).toHaveLength(1);
    expect(text).toContain("RUN01–RUN02 (shown above)");
  });

  it("gives an unknown ref the helpful not-found reply, with a near ref", () => {
    const result = task({ ref: "task-PRC" });

    expect(result.status).toBe("not_found");
    expect(result.text).toContain("did you mean task-PRB?");
  });

  it("refuses without a ref, with a range, with a node that is not a task, and with an empty list", () => {
    expect(task({})).toMatchObject({ status: "refused", text: expect.stringContaining("needs a ref") });
    expect(task({ ref: { from: "task-GOL", to: "task-PRB" } }).status).toBe("refused");
    expect(task({ ref: "note-a" })).toMatchObject({ status: "refused", text: expect.stringContaining("'note-a' is not a task") });
    expect(task({ ref: [] }).status).toBe("refused");
  });

  it("serves a task view inside a batch", () => {
    const result = task({ view: undefined, include: undefined, items: [{ view: "task", include: "events", ref: "task-GOL" }, { ref: "task-PRB" }] });

    expect(result.results?.map(({ status }) => status)).toEqual(["ok", "ok"]);
    expect(result.text).toContain("already done");
  });

  it("keys what a reply has printed by stream, so another stream's parent and plan section are printed in full", () => {
    const other = "other-stream";
    const files = {
      [`works/${other}/state.mdcx`]: HEAD.replace(`workId: ${WORK}`, `workId: ${other}`).replace("Run the work", "Run the other work"),
      [`works/${other}/state/plan.mdcx`]: PLAN.replace(`workId: ${WORK}`, `workId: ${other}`).replace("Parent notes.", "Parent notes of the other stream."),
    };
    const item = (stream: string) => ({ stream, view: "task" as const, ref: "task-RUN01", include: "plan" });
    const text = task({ view: undefined, include: undefined, items: [item(WORK), item(other)] }, files).text;
    const [, second = ""] = text.split(/^## 2$/m);

    expect(second).toContain("parent task-RUN (planned): Run the other work");
    expect(second).toContain("Parent notes of the other stream.");
    expect(second).not.toContain("(shown above)");
  });

  it("marks a parent as printed only when the section that printed it is kept", () => {
    const text = task(
      { view: undefined, include: undefined, items: [{ view: "task", ref: BIG_REFS }, { view: "task", ref: "task-PAR02" }] },
      { [`works/${WORK}/state.mdcx`]: bigStream(15) },
    ).text;

    expect(text).toContain("## 1 · truncated");
    expect(text).toContain("continue with ref task-PAR01");
    expect(text.split("## 2")[1]).toContain("parent task-PAR (planned): Parent summary");
  });

  it("names the refs a truncated ref list leaves out", () => {
    const refs = [...BIG_REFS, "task-PAR02"];
    const result = task({ ref: refs, include: undefined }, { [`works/${WORK}/state.mdcx`]: bigStream(15) });

    expect(result.status).toBe("truncated");
    expect(result.text.endsWith("continue with ref task-PAR01, task-PAR02")).toBe(true);
    expect(result.text).toContain("## 16..17 · truncated");
  });

  it("prints no verdict line for a task without a status", () => {
    const bare = HEAD.replace("#task-GOL", "#task-GOL\n\n:: state:task {summary: No status, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-NOS");
    const result = task({ ref: "task-NOS", include: undefined }, { [`works/${WORK}/state.mdcx`]: bare });

    expect(result.status).toBe("ok");
    expect(result.text).not.toMatch(/\n$/);
    expect(result.text).not.toMatch(/\n\n/);
  });
});
