import { rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { WORK, createStateTree } from "../state-codec/test-support.ts";
import { stateRead } from "./read.ts";

import type { StateReadInput, StateReadResult } from "./read.ts";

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

/** reads the fixture stream */
function read(input: StateReadInput, files: Record<string, string> = {}): StateReadResult {
  const tree = createStateTree();

  tree.write(`works/${WORK}/state.mdcx`, HEAD);
  tree.write(`works/${WORK}/state/plan.mdcx`, PLAN);
  tree.write(`works/${WORK}/state/journal.mdcx`, JOURNAL);

  for (const [path, content] of Object.entries(files)) tree.write(path, content);

  return stateRead(tree.root, { stream: WORK, ...input });
}

/** reads a task view with every part it can include */
function task(input: StateReadInput, files?: Record<string, string>): StateReadResult {
  return read({ view: "task", include: "all", ...input }, files);
}

/** reads a task view with the parts it shows unasked */
function plainTask(input: StateReadInput, files?: Record<string, string>): StateReadResult {
  return read({ view: "task", ...input }, files);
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

describe("the task view", () => {
  it("should answer one task whole: the task, dependencies and verdict, plan section, cites, and recent events in order", () => {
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

  it("should answer by default with the task, parent, dependencies and verdict only", () => {
    const text = plainTask({ ref: "task-PRB" }).text;

    expect(text).toBe(
      ["task-PRB · Status: planned", "Probe the models", "Acceptance: Every document kind validates.", "Dependencies:", "task-GOL (done)", "runnable"].join("\n"),
    );
    expect(plainTask({ ref: "task-RUN01" }).text).toContain("parent task-RUN (planned)");
  });

  it("should not repeat the ref under a header, and keep it for a single task or a list of one", () => {
    const list = plainTask({ ref: ["task-PRB", "task-GOL"] }).text;

    expect(list).toMatch(/^## task-PRB\nStatus: planned/);
    expect(list).toContain("## task-GOL\nStatus: done");
    expect(list).not.toContain("task-PRB · ");
    expect(plainTask({ ref: "task-GOL" }).text).toMatch(/^task-GOL · Status: done/);
    expect(plainTask({ ref: ["task-GOL"] }).text).toMatch(/^task-GOL · Status: done/);
  });

  it("should print a parent's summary once and a dependency's summary only while it is not done or not yet printed", () => {
    const text = plainTask({ ref: ["task-RUN01", "task-RUN02"] }).text;

    expect(text.match(/parent task-RUN \(planned\): Run the work/g)).toHaveLength(1);
    expect(text.match(/\nparent task-RUN \(planned\)\n/g)).toHaveLength(1);
    expect(text.match(/Probe the models/g)).toHaveLength(1);
    expect(text).toContain("task-PRB (planned)\nblocked by task-PRB");
  });

  it("should print only the verdict for a task that is already done or cancelled", () => {
    for (const [ref, verdict] of [["task-FIN", "already done"], ["task-CNL", "already cancelled"]] as const) {
      const text = plainTask({ ref }).text;

      expect(text).toContain(`\n${verdict}`);
      expect(text).not.toContain("Dependencies:");
      expect(text).not.toContain("task-PRB");
    }
  });

  it("should say blocked by the open predecessors for a blocked task, and just blocked when it waits on nothing in the registry", () => {
    expect(plainTask({ ref: "task-WAT" }).text).toContain("\nblocked by task-PRB");
    expect(plainTask({ ref: "task-WAT" }).text).not.toContain("already");
    expect(plainTask({ ref: "task-BLD" }).text).toMatch(/\nblocked$/);
  });

  it("should print the bare status for a task that is neither startable nor blocked", () => {
    expect(plainTask({ ref: "task-FLD" }).text).toMatch(/\nfailed$/);
  });

  it("should leave a settled task's parent out, and a parent's summary out once the parent is done", () => {
    expect(plainTask({ ref: "task-APP01" }).text).not.toContain("parent");
    expect(plainTask({ ref: "task-APP02" }).text).toContain("\nparent task-APP (done)\n");
    expect(plainTask({ ref: "task-APP02" }).text).not.toContain("Web app");
  });

  it("should print a parent's summary once across the items of a batch, as across a ref list", () => {
    const text = read({
      items: [{ view: "task", ref: "task-RUN01" }, { view: "task", ref: "task-RUN02" }],
    }).text;

    expect(text.match(/Run the work/g)).toHaveLength(1);
  });

  it("should refuse a ref list over the cap the way any list is", () => {
    const refs = Array.from({ length: 21 }, () => "task-GOL");

    expect(task({ ref: refs })).toEqual({ status: "refused", text: "ref takes at most 20 items, got 21" });
  });

  it("should add exactly the parts include names, in the usual order, and every part for all", () => {
    const only = task({ ref: "task-PRB", include: ["events", "plan"] }).text;

    expect(only).toContain("Probe with three models");
    expect(only).toContain("Step 7");
    expect(only).not.toContain("Probe numbers");
    expect(only.indexOf("Probe with three models")).toBeLessThan(only.indexOf("Step 7"));
    expect(task({ ref: "task-PRB", include: "cites" }).text).toContain("Probe numbers");
    expect(task({ ref: "task-PRB", include: ["all"] }).text).toEqual(task({ ref: "task-PRB", include: "all" }).text);
    expect(task({ ref: "task-PRB", include: "all" }).text).toContain("Step 7");
  });

  it("should refuse an include name it does not know, and an include outside the task view", () => {
    expect(task({ ref: "task-PRB", include: ["plan", "bogus"] })).toEqual({
      status: "refused",
      text: "unknown include 'bogus'. Parts: plan, cites, events, all",
    });
    expect(read({ ref: "task-PRB", include: "plan" })).toEqual({
      status: "refused",
      text: "include applies to view 'task'",
    });
  });

  it("should add the parent's predecessors and summary to a subtask", () => {
    const text = task({ ref: "task-RUN01" }).text;

    expect(text).toContain("parent task-RUN (planned): Run the work");
    expect(text).toContain("task-GOL (done)\ntask-PRB (planned) Probe the models\nblocked by task-PRB");
  });

  it("should say a parent is not a leaf", () => {
    expect(task({ ref: "task-RUN" }).text).toContain("not a leaf");
  });

  it("should report a dependency that names no task and a task without dependencies", () => {
    expect(task({ ref: "task-MIS" }).text).toContain("task-NOPE (not in this stream)\nblocked by task-NOPE");
    expect(task({ ref: "task-IND" }).text).not.toContain("Dependencies:");
    expect(task({ ref: "task-IND" }).text).toContain("\nrunnable");
  });

  it("should find the plan section that names the task in a range heading, or its parent, and not one that only starts with its code", () => {
    const text = task({ ref: "task-RUN01" }).text;

    expect(task({ ref: "task-RUN02" }).text).toContain("Run both parts in one pass.");
    expect(text).toContain("Parent notes.");
    expect(text).not.toContain("Not for a task.");
  });

  it("should leave out the parts that are empty", () => {
    const text = task({ ref: "task-GOL" }).text;

    expect(text).toBe(`${plainTask({ ref: "task-GOL" }).text}\nRecent events:\n2026-12-05T20:00:00Z status Other task`);
    expect(task({ ref: "task-GOL", include: ["plan", "cites"] }).text).toBe(plainTask({ ref: "task-GOL" }).text);
    expect(task({ ref: "task-BLK" }).text).toBe(task({ ref: "task-BLK", include: ["plan", "cites"] }).text);
  });

  it("should work without a plan or a journal", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/state.mdcx`, HEAD);
    rmSync(join(tree.root, `works/${WORK}/state/journal.mdcx`));

    const result = stateRead(tree.root, { stream: WORK, view: "task", ref: "task-PRB", include: ["plan", "events"] });

    expect(result.status).toBe("ok");
    expect(result.text).toBe(stateRead(tree.root, { stream: WORK, view: "task", ref: "task-PRB" }).text);
  });

  it("should read on when the journal does not parse", () => {
    const text = task({ ref: "task-PRB" }, { [`works/${WORK}/state/journal.mdcx`]: "---\nkind: state\ntype: journal\n---\n:: state:event {unclosed\n" }).text;

    expect(text).not.toContain("Step 7");
    expect(text).toContain("runnable");
  });

  it("should read on when the plan does not parse", () => {
    const text = task({ ref: "task-PRB" }, { [`works/${WORK}/state/plan.mdcx`]: "---\nkind: state\ntype: plan-detail\n---\n:: state:task-detail {unclosed\n" }).text;

    expect(text).not.toContain("Probe with three models");
    expect(text).toContain("Step 7");
  });

  it("should name no plan section for a task whose code no heading covers", () => {
    expect(task({ ref: "task-RUN03" }).text).not.toContain("Run both parts");
    expect(task({ ref: "task-ZZZ01" }).text).toBe(task({ ref: "task-ZZZ01", include: ["cites", "events"] }).text);
  });

  it("should use a task-detail node as the plan section when the plan has one", () => {
    const detail = `---\nkind: state\ntype: plan-detail\nschema: essential.state/v1\nworkId: ${WORK}\n---\n# Detail\n\n:: state:task-detail #task-PRB\n  Split the probe by model.\n`;
    const text = task({ ref: "task-PRB" }, { [`works/${WORK}/state/plan.mdcx`]: detail }).text;

    expect(text).toContain("Plan:\n");
    expect(text).toContain("Split the probe by model.");
  });

  it("should cut a part that passes its cap and say how much was left", () => {
    const long = PLAN.replace("Probe with three models and record the numbers.", "word ".repeat(600));
    const text = task({ ref: "task-PRB" }, { [`works/${WORK}/state/plan.mdcx`]: long }).text;

    expect(text).toMatch(/… \(\d+ more characters\)/);
    expect(text.length).toBeLessThan(6000);
  });

  it("should answer a list of refs as one section per task and fail only the unknown one", () => {
    const result = task({ ref: ["task-GOL", "task-NOPE", "task-RUN"] });

    expect(result.results).toEqual([
      { label: "task-GOL", status: "ok" },
      { label: "task-NOPE", status: "not_found" },
      { label: "task-RUN", status: "ok" },
    ]);
    expect(result.text).toMatch(/^## task-GOL\n/);
    expect(result.text).toContain("## task-NOPE · not_found\n");
  });

  it("should name a plan section an earlier task of the call already printed instead of printing it again", () => {
    const text = task({ ref: ["task-RUN01", "task-RUN02"] }).text;

    expect(text.match(/Run both parts in one pass\./g)).toHaveLength(1);
    expect(text).toContain("RUN01–RUN02 (shown above)");
  });

  it("should give an unknown ref the helpful not-found reply, with a near ref", () => {
    const result = task({ ref: "task-PRC" });

    expect(result.status).toBe("not_found");
    expect(result.text).toContain("did you mean task-PRB?");
  });

  it("should refuse without a ref, with a range, with a node that is not a task, and with an empty list", () => {
    expect(task({})).toMatchObject({ status: "refused", text: expect.stringContaining("needs a ref") });
    expect(task({ ref: { from: "task-GOL", to: "task-PRB" } }).status).toBe("refused");
    expect(task({ ref: "note-a" })).toMatchObject({ status: "refused", text: expect.stringContaining("'note-a' is not a task") });
    expect(task({ ref: [] }).status).toBe("refused");
  });

  it("should serve a task view inside a batch", () => {
    const result = read({ items: [{ view: "task", include: "events", ref: "task-GOL" }, { ref: "task-PRB" }] });

    expect(result.results?.map(({ status }) => status)).toEqual(["ok", "ok"]);
    expect(result.text).toContain("already done");
  });

  it("should key what a reply has printed by stream, so another stream's parent and plan section are printed in full", () => {
    const other = "other-stream";
    const files = {
      [`works/${other}/state.mdcx`]: HEAD.replace(`workId: ${WORK}`, `workId: ${other}`).replace("Run the work", "Run the other work"),
      [`works/${other}/state/plan.mdcx`]: PLAN.replace(`workId: ${WORK}`, `workId: ${other}`).replace("Parent notes.", "Parent notes of the other stream."),
    };
    const item = (stream: string) => ({ stream, view: "task" as const, ref: "task-RUN01", include: "plan" });
    const text = read({ items: [item(WORK), item(other)] }, files).text;
    const [, second = ""] = text.split(/^## 2$/m);

    expect(second).toContain("parent task-RUN (planned): Run the other work");
    expect(second).toContain("Parent notes of the other stream.");
    expect(second).not.toContain("(shown above)");
  });

  it("should mark a parent as printed only when the section that printed it is kept", () => {
    const text = read(
      { items: [{ view: "task", ref: BIG_REFS }, { view: "task", ref: "task-PAR02" }] },
      { [`works/${WORK}/state.mdcx`]: bigStream(15) },
    ).text;

    expect(text).toContain("## 1 · truncated");
    expect(text).toContain("continue with ref task-PAR01");
    expect(text.split("## 2")[1]).toContain("parent task-PAR (planned): Parent summary");
  });

  it("should name the refs a truncated ref list leaves out", () => {
    const refs = [...BIG_REFS, "task-PAR02"];
    const result = plainTask({ ref: refs }, { [`works/${WORK}/state.mdcx`]: bigStream(15) });

    expect(result.status).toBe("truncated");
    expect(result.text.endsWith("continue with ref task-PAR01, task-PAR02")).toBe(true);
    expect(result.text).toContain("## 16..17 · truncated");
  });

  it("should print no verdict line for a task without a status", () => {
    const bare = HEAD.replace("#task-GOL", "#task-GOL\n\n:: state:task {summary: No status, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-NOS");
    const result = plainTask({ ref: "task-NOS" }, { [`works/${WORK}/state.mdcx`]: bare });

    expect(result.status).toBe("ok");
    expect(result.text).not.toMatch(/\n$/);
    expect(result.text).not.toMatch(/\n\n/);
  });
});
