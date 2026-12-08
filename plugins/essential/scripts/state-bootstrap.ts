#!/usr/bin/env -S bun --install=force
/**
 * builds the first-use documents of a new work stream, and of its state root
 * when it has no `actors.mdcx` yet, through the state codec, so
 * `resolve-state-workspace --bootstrap` never hand-writes MDCX.
 *
 * As a command, `state-bootstrap.ts <work-id> <timestamp>` stamps the
 * documents with {@link stateContractRevision} and prints `[{path, content}]`:
 * the state root's `actors.mdcx`, then the stream's children before its root,
 * with each path relative to the state root. The caller writes each
 * no-clobber, so an existing `actors.mdcx` is kept.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { encodeDocument } from "./state-codec.ts";

/** typed values a bootstrap stamps into its documents */
export interface BootstrapInput {
  /** the selected work identity, kept a string however it reads */
  readonly workId: string;
  /** short hash of the state contract the bootstrap followed */
  readonly writtenUnder: string;
  /** ISO-8601 UTC instant of the bootstrap */
  readonly timestamp: string;
}

/** one encoded document and where it lives */
export interface BootstrapDocument {
  /** state-root-relative path */
  readonly path: string;
  /** encoded MDCX source */
  readonly content: string;
}

const header = { schema: "essential.state/v1" } as const;

/**
 * names the state contract this plugin writes under; provenance only, never authority, since the current contracts always judge
 * @returns the first eight hex digits of the SHA-256 of `references/state.md`
 */
export function stateContractRevision(): string {
  return createHash("sha256")
    .update(readFileSync(join(import.meta.dirname, "../references/state.md")))
    .digest("hex")
    .slice(0, 8);
}

/**
 * encodes the state root's actors, then the stream root, its working mirror, and its journal for a new stream
 * @param input identity, contract stamp, and instant of the bootstrap
 * @returns documents in write order: actors first, so approvals can name the owner, and the stream root last
 */
export function bootstrapDocuments(
  input: BootstrapInput,
): readonly BootstrapDocument[] {
  const { workId, timestamp } = input;
  const work = `works/${workId}`;

  return [
    { path: "actors.mdcx", content: actorsDocument(timestamp) },
    { path: `${work}/state/working.mdcx`, content: workingDocument(workId) },
    { path: `${work}/state/journal.mdcx`, content: journalDocument(workId, timestamp) },
    { path: `${work}/state.mdcx`, content: streamDocument(input) },
  ];
}

/**
 * encodes the state root's actors, naming the repository owner
 * @param timestamp ISO-8601 UTC instant of the bootstrap
 * @returns the encoded document
 */
function actorsDocument(timestamp: string): string {
  return encodeDocument("actors", {
    attributes: { ...header, updated: timestamp },
    blocks: [
      { prose: "# Actors" },
      {
        type: "actor",
        ref: "owner",
        attributes: {
          party: "human",
          name: "Repository owner",
          authority: "Approves charters, plans, and risk acceptance",
        },
        body: "The user who owns this repository's work.",
      },
    ],
  });
}

/**
 * encodes the stream's working mirror, focused on writing the charter
 * @param workId the selected work identity
 * @returns the encoded document
 */
function workingDocument(workId: string): string {
  return encodeDocument("working", {
    attributes: {
      ...header,
      workId,
      focus: "Write the charter with the user",
      handback: "First-use bootstrap is complete; discovery has not started",
      nextAction:
        "Confirm the improvement, outcome, scope, and acceptance evidence",
      tasks: ["../state.mdcx#task-GOL"],
    },
    blocks: [{ prose: "# Current focus" }],
  });
}

/**
 * encodes the stream's journal with its bootstrap status event
 * @param workId the selected work identity
 * @param timestamp ISO-8601 UTC instant of the bootstrap
 * @returns the encoded document
 */
function journalDocument(workId: string, timestamp: string): string {
  return encodeDocument("journal", {
    attributes: { ...header, workId },
    blocks: [
      { prose: "# Journal" },
      {
        type: "event",
        ref: "event-1-1",
        attributes: {
          at: timestamp,
          actor: "main-agent",
          capability: "pm",
          eventType: "status",
          subject: workId,
          summary: "Bootstrapped at phase planned",
        },
      },
    ],
  });
}

/**
 * encodes the stream root at phase planned with its first tasks
 * @param input identity, contract stamp, and instant of the bootstrap
 * @returns the encoded document
 */
function streamDocument(input: BootstrapInput): string {
  const { workId, writtenUnder, timestamp } = input;

  return encodeDocument("stream", {
    attributes: {
      ...header,
      workId,
      role: "root",
      phase: "planned",
      stateRevision: 1,
      planRevision: 1,
      writtenUnder,
      syncState: "Not started.",
      reviewState: "Not started.",
      updated: timestamp,
      currentTask: "task-GOL",
      nextOwner: "Main agent",
      nextAction: "Write the charter in goal.mdcx with the user.",
    },
    blocks: [
      { prose: "# Work state" },
      {
        type: "task",
        ref: "task-GOL",
        attributes: {
          status: "planned",
          summary: "Write the charter with the user",
          targets: ["goal.mdcx"],
          dependsOn: [],
          required: true,
          acceptance: [],
          owner: { role: "Main agent" },
        },
        body: "Confirm the improvement, beneficiaries, outcome, scope, and acceptance evidence.",
      },
      {
        type: "task",
        ref: "task-OWN",
        attributes: {
          status: "planned",
          summary: "Select the next owning skill",
          targets: [],
          dependsOn: ["task-GOL"],
          required: true,
          acceptance: [],
          owner: { role: "Main agent" },
        },
        body: "Record the next owning skill and handback point.",
      },
    ],
  });
}

if (import.meta.main) {
  const [workId, timestamp, ...rest] = process.argv.slice(2);

  if (!workId || !timestamp || rest.length) {
    process.stderr.write("usage: state-bootstrap.ts <work-id> <timestamp>\n");
    process.exit(2);
  }

  process.stdout.write(
    `${JSON.stringify(bootstrapDocuments({ workId, writtenUnder: stateContractRevision(), timestamp }))}\n`,
  );
}
