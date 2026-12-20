import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { onTestFinished } from "vitest";

import type { DocumentKind } from "../state-model.ts";

/** the Work ID every fixture stream uses */
export const WORK = "atlas-billing";

/** the header macOS writes into an AppleDouble `._<name>` sidecar: magic, version, padding */
export const APPLE_DOUBLE = "\u0000\u0005\u0016\u0007\u0000\u0002\u0000\u0000Mac OS X        ";

/** where each fixture document sits, and which example supplies it */
const LAYOUT: readonly (readonly [string, DocumentKind])[] = [
  ["overview.mdcx", "overview"],
  ["journals.mdcx", "journals"],
  ["journals/essential/2026-12-01-state-lease.mdcx", "retrospective"],
  ["backlogs.mdcx", "backlogs"],
  ["backlogs/backlog-12-html-comments.mdcx", "backlog"],
  ["actors.mdcx", "actors"],
  [`works/${WORK}/state.mdcx`, "stream"],
  [`works/${WORK}/goal.mdcx`, "charter"],
  [`works/${WORK}/state/working.mdcx`, "working"],
  [`works/${WORK}/state/journal.mdcx`, "journal"],
  [`works/${WORK}/state/unresolved.mdcx`, "unresolved"],
  [`works/${WORK}/state/revisions.mdcx`, "revisions"],
  [`works/${WORK}/approvals.mdcx`, "approvals"],
  [`works/${WORK}/legacy/journal.mdcx`, "history"],
  [`works/${WORK}/decisions.mdcx`, "record-index"],
  [`works/${WORK}/decisions/zod-only.mdcx`, "decision"],
  [`works/${WORK}/decisions/json-schema.mdcx`, "decision"],
  [`works/${WORK}/proposals/zod-only.mdcx`, "proposal"],
  [`works/${WORK}/changes/vendored-zod.mdcx`, "change"],
  [`works/${WORK}/review.mdcx`, "review"],
  [`works/${WORK}/reviews/correctness.mdcx`, "review-area"],
];

const examples = resolve(import.meta.dirname, "../../examples/state");

/** a disposable state root holding one consistent graph built from the examples */
export interface StateTree {
  /** absolute state root */
  readonly root: string;
  /** writes a file under the state root, creating its directories */
  write(path: string, content: string): void;
  /** reads a file under the state root */
  read(path: string): string;
}

/**
 * reads the example document of one kind
 * @param kind document kind
 * @returns its MDCX source
 */
export function example(kind: DocumentKind): string {
  return readFileSync(join(examples, `${kind}.mdcx`), "utf8");
}

/**
 * replaces one exact substring of a kind's example; a stale anchor fails loudly
 * @param kind document kind
 * @param from substring the example must contain
 * @param to replacement
 * @returns the edited source
 */
export function edit(kind: DocumentKind, from: string, to: string): string {
  const source = example(kind);

  if (!source.includes(from)) {
    throw new Error(`the ${kind} example no longer contains: ${from}`);
  }

  return source.replace(from, to);
}

/** the parking node a parked fixture stream records, authorized by the example's approved plan */
export const PARKING =
  ":: state:parking {parkedAt: 2026-12-07T09:00:00Z, reason: The billing provider has not opened its API, from: working, approval: approvals.mdcx#approval-plan-1} #parking";

/**
 * the example stream parked: phase `parked`, and a parking node in place of its completion
 * @param source a stream source holding the example's phase and completion lines
 * @param parking the parking node line, or an empty string for none
 * @returns the parked stream source
 */
export function parkedStream(source: string, parking: string = PARKING): string {
  const phase = /^phase: completed$/m;
  const completion = /^:: state:completion .*$/m;

  if (!phase.test(source) || !completion.test(source))
    throw new Error("the stream source no longer holds the example's phase and completion lines");

  return source.replace(phase, "phase: parked").replace(completion, parking);
}

/**
 * builds the example graph in a fresh temporary state root removed after the test
 * @returns the tree
 */
export function createStateTree(): StateTree {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "state-tree-")));
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };

  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  for (const [path, kind] of LAYOUT) write(path, example(kind));

  return {
    root,
    write,
    read: (path) => readFileSync(join(root, path), "utf8"),
  };
}
