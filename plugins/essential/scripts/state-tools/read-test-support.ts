/**
 * fixtures the read specs share: a busy stream with a journal, and a reader over a fresh example tree
 */

import { WORK, createStateTree } from "../state-codec/test-support.ts";
import { stateRead } from "./read.ts";

import type { StateReadInput, StateReadResult } from "./read.ts";

export { WORK };

/** a stream with several tasks, events, and a legacy receipt, so list reads have something to list */
export const BUSY_STREAM = `---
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
currentTask: task-B
nextOwner: tech-lead
nextAction: Build the engine.
updated: 2026-12-05T23:50:47Z
---
# Busy stream

## Evidence

:: state:evidence {summary: Receipt that changed, locator: {uri: "state.mdcx#note-a", hash: "mdcx-c1:sha256:${"0".repeat(64)}"}, inputs: [{uri: ci/runs/1}]} #ev-changed
  A receipt whose cited node differs.

:: state:evidence {summary: Receipt held at an old hash, locator: {uri: "state.mdcx#note-a", hash: "${"1".repeat(64)}"}, inputs: [{uri: ci/runs/2}]} #ev-legacy
  A receipt recorded before node hashes.

## Tasks

:: state:task {status: done, summary: Ship the contract, targets: [a.ts], dependsOn: [], required: true, acceptance: [goal.mdcx#sc-1], owner: {role: Tech lead, agent: tech-lead}, evidence: ["#ev-changed"]} #task-A
  Ship the contract.

:: state:task {status: planned, summary: "${"Build the engine and make it read every document kind through selectors ".repeat(4).trim()}", targets: [b.ts], dependsOn: [task-A], required: true, acceptance: [goal.mdcx#sc-1], owner: {role: Engineer}} #task-B
  Build the engine.
  Acceptance: reads are cheaper than Markdown.

:: state:task {status: planned, summary: Wire the server, targets: [c.ts], dependsOn: [task-B], required: true, acceptance: [], owner: {role: Engineer}} #task-C
  Wire the server.

:: state:task {status: blocked, summary: Wait on review, targets: [], dependsOn: [task-A], required: true, acceptance: [], owner: {role: Engineer}, unblock: A reviewer answers} #task-D

:: state:note {topic: decision, at: 2026-12-05T18:00:00Z, by: user} #note-a
  Keep \`reads\` narrow, see **the ADR** and [a link](https://example.com).

:: state:note {topic: risk} #note-b
  Line one.

  Line two.
`;

export const JOURNAL = `---
kind: state
type: journal
schema: essential.state/v1
workId: ${WORK}
---
# Journal

:: state:event {at: 2026-12-05T10:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-A, summary: Started} #event-1

:: state:event {at: 2026-12-05T11:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-A, summary: Finished, evidence: ["../state.mdcx#ev-changed"]} #event-2

:: state:event {at: 2026-12-05T12:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-B, summary: Began the engine} #event-3

:: state:event {at: 2026-12-05T13:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: decision, subject: task-B, summary: Chose select} #event-4
`;

/**
 * reads a fresh example tree, optionally after replacing files
 * @param input the read
 * @param files replacement files by state-root-relative path
 * @returns the result
 */
export function readTree(input: StateReadInput, files: Readonly<Record<string, string>> = {}): StateReadResult {
  const tree = createStateTree();

  for (const [path, content] of Object.entries(files)) tree.write(path, content);

  return stateRead(tree.root, { stream: WORK, ...input });
}

export const busy = { [`works/${WORK}/state.mdcx`]: BUSY_STREAM, [`works/${WORK}/state/journal.mdcx`]: JOURNAL };


export const lines = (result: StateReadResult): readonly string[] => result.text.split("\n");

