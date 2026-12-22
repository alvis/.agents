import { describe, expect, it } from "vitest";

import { WORK, createStateTree } from "../state-codec/test-support.ts";
import { stateFind } from "./find.ts";
import { stateRead } from "./read.ts";

import type { StateReadInput } from "./read.ts";

const STREAM = `---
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
currentTask: task-SEG
nextOwner: tech-lead
nextAction: Build.
updated: 2026-12-05T23:50:47Z
---
# Stream

## Evidence

:: state:evidence {summary: Old proof in the registry, locator: {uri: ci/runs/1}, inputs: [{uri: ci/runs/1}]} #ev-old

## Tasks

:: state:task {status: done, summary: Closed with new evidence, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}, evidence: ["state/001-evidence.mdcx#ev-seg", "#ev-old"]} #task-SEG
`;

const INDEX = `---
kind: state
type: evidence-log
schema: essential.state/v1
workId: ${WORK}
segments: [001-evidence.mdcx]
---
# Evidence
`;

const SEGMENT = `---
kind: state
type: evidence-log
schema: essential.state/v1
workId: ${WORK}
---
# Evidence 001

:: state:evidence {summary: Segment proof of the migration, locator: {uri: ci/runs/9}, inputs: [{uri: ci/runs/9}]} #ev-seg
  The run that closed the task.
`;

/** a tree whose stream cites evidence that lives in a numbered segment, and whose index lists it */
function tree() {
  const state = createStateTree();

  state.write(`works/${WORK}/state.mdcx`, STREAM);
  state.write(`works/${WORK}/state/evidence.mdcx`, INDEX);
  state.write(`works/${WORK}/state/001-evidence.mdcx`, SEGMENT);

  return state;
}

/** reads the fixture stream */
function read(input: StateReadInput) {
  return stateRead(tree().root, { stream: WORK, ...input });
}

describe("evidence in rolling segments", () => {
  it("should read the segment as a document of the evidence-log kind, and list the files of the kind", () => {
    expect(read({ doc: "evidence-log", slug: "001-evidence", ref: "ev-seg" }).text).toContain("Segment proof of the migration");
    expect(read({ doc: "evidence-log" }).text).toContain("001-evidence");
  });

  it("should find the cited evidence of a task whether it lives in the registry or in a segment", () => {
    const text = read({ ref: "task-SEG", around: { cites: true } }).text;

    expect(text).toContain("Segment proof of the migration");
    expect(text).toContain("Old proof in the registry");
  });

  it("should show the segment evidence in a task view's cites", () => {
    const text = read({ view: "task", ref: "task-SEG", include: "cites" }).text;

    expect(text).toContain("Cites:");
    expect(text).toContain("Segment proof of the migration");
    expect(text).toContain("Old proof in the registry");
  });

  it("should find a text hit in a segment, and the task that cites a segment's node", () => {
    const { root } = tree();

    expect(stateFind(root, { stream: WORK, text: "migration", kinds: ["evidence-log"] }).text).toContain("ev-seg");
    expect(stateFind(root, { stream: WORK, refersTo: "ev-seg" }).text).toContain("task-SEG");
  });

  it("should not count a segment's evidence among the registry's tasks", () => {
    expect(read({ view: "brief" }).text).toContain("Tasks: 1 done");
  });
});
