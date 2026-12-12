import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { decodeDocument, loadStateGraph, scopeFiles } from "../../../scripts/state-codec.ts";
import { main } from "./move-evidence.ts";
import { SIZE_LIMIT } from "./state-doctor.ts";
import { runDoctor, StateRoot } from "./test-support.ts";

const WORK = "evidence-move";
const STREAM = `works/${WORK}`;
const AT = "2026-12-12T11:00:00Z";
const HASH = "a".repeat(64);
const lease = join(import.meta.dirname, "../../../scripts/state-lease");

/**
 * one evidence node line
 * @param ref evidence ref
 * @param uri locator uri
 * @returns the MDCX block
 */
const evidence = (ref: string, uri = `artifacts/${ref}.md`): string =>
  `:: state:evidence {summary: ${ref} proof, locator: {uri: ${uri}, hash: ${HASH}}, inputs: [{uri: ${uri}, hash: ${HASH}}]} #${ref}\n`;

/**
 * one task line
 * @param ref task ref
 * @param status task status
 * @param proof evidence link
 * @returns the MDCX block
 */
const task = (ref: string, status: string, proof: string): string =>
  `:: state:task {status: ${status}, summary: ${ref} work, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}, evidence: ["${proof}"]} #${ref}\n`;

/**
 * one journal status event linking root evidence
 * @param ref event ref
 * @param proof evidence link
 * @returns the MDCX block
 */
const event = (ref: string, proof: string): string =>
  `:: state:event {at: ${AT}, actor: main-agent, capability: pm, eventType: status, subject: ${WORK}, summary: Done, evidence: ["${proof}"]} #${ref}\n`;

/**
 * a backup directory outside the state root, removed after the test
 * @returns its absolute path
 */
function backupDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "move-evidence-backup-"));

  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));

  return join(directory, "backup");
}

/**
 * writes a working stream whose root holds the parent task, two settled evidence nodes, one live one, and a journal linking all three
 * @param padding extra unlinked evidence nodes, enough of them to push a child over the size limit
 * @returns the state root and the absolute stream directory
 */
function fixture(padding = 0): { readonly state: StateRoot; readonly work: string } {
  const state = new StateRoot();

  state.file(
    `${STREAM}/state.mdcx`,
    [
      "---",
      "kind: state",
      "type: stream",
      "schema: essential.state/v1",
      `workId: ${WORK}`,
      "role: root",
      "phase: working",
      "stateRevision: 4",
      "planRevision: 1",
      "writtenUnder: afc05d67",
      "syncState: Not started.",
      "reviewState: Not started.",
      "currentTask: task-AAA03",
      `updated: ${AT}`,
      "---",
      "# Evidence move",
      "",
      "## Evidence",
      evidence("ev-a"),
      ...Array.from({ length: padding }, (_, index) => evidence(`ev-pad-${index}`)),
      evidence("ev-b", "https://example.com/run/2"),
      evidence("ev-live"),
      "## Tasks",
      task("task-AAA", "working", "#ev-live"),
      task("task-AAA01", "done", "#ev-a"),
      task("task-AAA02", "done", "#ev-b"),
      task("task-AAA03", "working", "#ev-live"),
    ].join("\n"),
  );
  state.file(
    `${STREAM}/state/journal.mdcx`,
    [
      "---",
      `{ kind: state, type: journal, schema: essential.state/v1, workId: ${WORK} }`,
      "---",
      "",
      "# Journal",
      "",
      event("event-2-1", "../state.mdcx#ev-a"),
      event("event-3-1", "../state.mdcx#ev-b"),
      event("event-4-1", "../state.mdcx#ev-live"),
    ].join("\n"),
  );

  return { state, work: join(state.root, STREAM) };
}

/**
 * runs one verb and parses its JSON outcome
 * @param args verb and options
 * @returns exit code and outcome
 */
function run(...args: readonly string[]): { readonly code: number; readonly outcome: Record<string, unknown> } {
  const lines: string[] = [];
  const code = main(args, (line) => lines.push(line));

  return { code, outcome: JSON.parse(lines.join("")) as Record<string, unknown> };
}

/**
 * acquires the stream's lease
 * @param work absolute stream directory
 * @returns the plaintext token
 */
function acquire(work: string): string {
  const result = spawnSync(lease, ["ensure", "--work-dir", work, "--capability", "doctor", "--session", "spec"], { encoding: "utf8" });

  return (JSON.parse(result.stdout) as { token: string }).token;
}

/**
 * reads a stream-relative file
 * @param work absolute stream directory
 * @param path stream-relative path
 * @returns its text
 */
const read = (work: string, path: string): string => readFileSync(join(work, path), "utf8");

/**
 * plans and applies the settled move into `state/done.mdcx`
 * @param work absolute stream directory
 * @param root absolute state root
 * @param backupDir backup directory the apply names
 * @returns the apply outcome
 */
function moveSettled(work: string, root: string, backupDir = backupDirectory()): { readonly code: number; readonly outcome: Record<string, unknown> } {
  const options = ["--work-dir", work, "--to", "state/done.mdcx", "--settled", "--parent-task", "task-AAA", "--at", AT];
  const planned = run("plan", ...options);

  return run("apply", ...options, "--approve", String(planned.outcome.digest), "--token", acquire(work), "--backup-dir", backupDir, "--states-parent", join(root, "states-parent"));
}

describe("move-evidence plan", () => {
  it("should select only evidence that settled tasks alone link, and write nothing", () => {
    const { work } = fixture();
    const before = read(work, "state.mdcx");

    const { code, outcome } = run("plan", "--work-dir", work, "--to", "state/done.mdcx", "--settled", "--parent-task", "task-AAA", "--at", AT);
    const plan = outcome.plan as { refs: string[]; sizes: Record<string, { before: number; after: number }> };

    expect(code).toBe(0);
    expect(outcome.status).toBe("planned");
    expect(plan.refs).toEqual(["ev-a", "ev-b"]);
    expect(plan.sizes[`${STREAM}/state.mdcx`]!.after).toBeLessThan(plan.sizes[`${STREAM}/state.mdcx`]!.before);
    expect(read(work, "state.mdcx")).toBe(before);
  });

  it("should refuse a ref the root does not hold as evidence", () => {
    const { work } = fixture();

    const { code, outcome } = run("plan", "--work-dir", work, "--to", "state/done.mdcx", "--ref", "ev-missing", "--parent-task", "task-AAA");

    expect(code).toBe(1);
    expect(outcome.status).toBe("invalid");
  });

  it("should refuse a target path the state model binds to another kind", () => {
    const { work } = fixture();

    const { outcome } = run("plan", "--work-dir", work, "--to", "state/journal.mdcx", "--settled", "--parent-task", "task-AAA");

    expect(outcome.status).toBe("invalid");
  });

  it("should refuse a new child whose parent task the root does not hold", () => {
    const { work } = fixture();

    const { code, outcome } = run("plan", "--work-dir", work, "--to", "state/done.mdcx", "--settled", "--parent-task", "task-ZZZ");

    expect(code).toBe(1);
    expect(outcome).toMatchObject({ status: "invalid", message: "--parent-task task-ZZZ is not a task in state.mdcx" });
  });

  it("should refuse a move that would push the child over the size limit", () => {
    const { work } = fixture(80);

    const { code, outcome } = run("plan", "--work-dir", work, "--to", "state/done.mdcx", "--settled", "--parent-task", "task-AAA");

    expect(code).toBe(1);
    expect(outcome.status).toBe("too_large");
  });
});

describe("move-evidence apply", () => {
  it("should move the nodes, rebase relative locators, relink the root, and journal one sweep", () => {
    const { state, work } = fixture();

    const { code, outcome } = moveSettled(work, state.root);
    const root = read(work, "state.mdcx");
    const child = read(work, "state/done.mdcx");
    const journal = decodeDocument(read(work, "state/journal.mdcx"), "journal", `${STREAM}/state/journal.mdcx`);
    const sweep = journal.status === "decoded" ? journal.document.blocks.at(-1) : undefined;

    expect(code).toBe(0);
    expect(outcome.status).toBe("applied");
    expect(root).not.toContain("#ev-a\n");
    expect(root).toContain("state/done.mdcx#ev-a");
    expect(root).toContain("#ev-live");
    expect(child).toContain("uri: ../artifacts/ev-a.md");
    expect(child).toContain("uri: https://example.com/run/2 }");
    expect(sweep).toMatchObject({
      ref: "event-5-1",
      attributes: { eventType: "sweep", moves: [{ from: "../state.mdcx", to: "done.mdcx", refs: ["ev-a", "ev-b"] }] },
    });
  });

  it("should relink a sibling child's link straight to the new child", () => {
    const { state, work } = fixture();

    state.file(
      `${STREAM}/state/other.mdcx`,
      ["---", "kind: state", "type: stream", "schema: essential.state/v1", `workId: ${WORK}`, "role: child", "parentTask: task-AAA", "stateRevision: 4", `updated: ${AT}`, "---", "# Other", "", task("task-AAA01", "done", "../state.mdcx#ev-a")].join("\n"),
    );

    const { outcome } = moveSettled(work, state.root);
    const sibling = decodeDocument(read(work, "state/other.mdcx"), "stream", `${STREAM}/state/other.mdcx`);
    const links = sibling.status === "decoded" ? sibling.document.blocks.flatMap((block) => ("attributes" in block && "evidence" in block.attributes ? [block.attributes.evidence] : [])) : [];

    expect(outcome.status).toBe("applied");
    expect(outcome.written).toContain(`${STREAM}/state/other.mdcx`);
    expect(links).toEqual([["done.mdcx#ev-a"]]);
  });

  it("should refuse before any write a backup path long enough to push the child over the size limit", () => {
    const options = ["--to", "state/done.mdcx", "--settled", "--parent-task", "task-AAA", "--at", AT];
    const childBytes = (padding: number): number | undefined => {
      const { outcome } = run("plan", "--work-dir", fixture(padding).work, ...options);
      const plan = outcome.plan as { sizes: Record<string, { after: number }> } | undefined;

      return plan?.sizes[`${STREAM}/state/done.mdcx`]!.after;
    };
    // the most padding the plan still accepts leaves the planned child less than one node under the limit
    let [fits, refused] = [0, 80];

    while (refused - fits > 1) {
      const middle = Math.floor((fits + refused) / 2);

      if (childBytes(middle) === undefined) refused = middle;
      else fits = middle;
    }

    const headroom = SIZE_LIMIT - childBytes(fits)!;
    const { state, work } = fixture(fits);
    const before = read(work, "state.mdcx");
    const backupParent = backupDirectory();

    // the child names the backup path twice, so a path longer than the placeholder by half the headroom carries it over
    const { code, outcome } = moveSettled(work, state.root, join(backupParent, "x".repeat(Math.floor(headroom / 2) + 1)));

    expect(code).toBe(1);
    expect(outcome.status).toBe("too_large");
    expect(read(work, "state.mdcx")).toBe(before);
    expect(existsSync(join(work, "state/done.mdcx"))).toBe(false);
    expect(existsSync(backupParent)).toBe(false);
  });

  it("should keep every journal link written before the move resolving", () => {
    const { state, work } = fixture();

    moveSettled(work, state.root);

    const graph = loadStateGraph(state.root, scopeFiles(state.root, STREAM).entries);

    expect(graph.issues).toEqual([]);
    expect(runDoctor("--work-dir", work, "--json").findings.filter((finding) => finding.check === "graph_violation")).toEqual([]);
  });

  it("should report an old link as dangling once its move record names a document without the node", () => {
    const { state, work } = fixture();

    moveSettled(work, state.root);
    writeFileSync(join(work, "state/done.mdcx"), read(work, "state/done.mdcx").replace(/\n\n:: state:evidence [^\n]*#ev-a\n/, "\n"));

    const graph = loadStateGraph(state.root, `${STREAM}/state/journal.mdcx`);

    expect(graph.issues.map((issue) => issue.message)).toContain(`${STREAM}/state.mdcx#ev-a does not exist (moved by event-5-1)`);
  });

  it("should refuse an approval the stream has changed since", () => {
    const { work } = fixture();
    const options = ["--work-dir", work, "--to", "state/done.mdcx", "--settled", "--parent-task", "task-AAA", "--at", AT];
    const planned = run("plan", ...options);

    writeFileSync(join(work, "state.mdcx"), read(work, "state.mdcx").replace("Not started.", "Started."));

    const { code, outcome } = run("apply", ...options, "--approve", String(planned.outcome.digest), "--token", "t", "--backup-dir", "/nowhere");

    expect(code).toBe(3);
    expect(outcome.status).toBe("approval_mismatch");
  });

  it("should write nothing without the stream's lease", () => {
    const { state, work } = fixture();
    const before = read(work, "state.mdcx");
    const options = ["--work-dir", work, "--to", "state/done.mdcx", "--settled", "--parent-task", "task-AAA", "--at", AT];
    const planned = run("plan", ...options);

    acquire(work);

    const { code, outcome } = run("apply", ...options, "--approve", String(planned.outcome.digest), "--token", "not-the-token", "--backup-dir", backupDirectory(), "--states-parent", join(state.root, "states-parent"));

    expect(code).toBe(4);
    expect(outcome).toMatchObject({ status: "lease_lost", written: [] });
    expect(read(work, "state.mdcx")).toBe(before);
  });
});

describe("journal moves", () => {
  it("should refuse moves on an event that is not a sweep", () => {
    const { work } = fixture();
    const source = read(work, "state/journal.mdcx").replace(
      "summary: Done, evidence",
      "summary: Done, moves: [{from: ../state.mdcx, to: done.mdcx, refs: [ev-a]}], evidence",
    );

    expect(decodeDocument(source, "journal", `${STREAM}/state/journal.mdcx`).status).toBe("invalid");
  });
});
