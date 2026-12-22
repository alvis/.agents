import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { runOwnerAction } from "./state-checkpoint.ts";
import { decodeDocument, encodeDocument, scopeFiles } from "./state-codec.ts";
import {
  commitStateTransaction,
  readStagedDirectory,
  stateWriter,
} from "./state-transaction.ts";
import {
  APPLE_DOUBLE,
  createStateTree,
  edit,
  example,
  WORK,
} from "./state-codec/test-support.ts";

import type { StateTree } from "./state-codec/test-support.ts";
import type {
  StagedRemoval,
  StagedWrite,
  StateWriter,
  WriteResult,
} from "./state-transaction.ts";

const work = `works/${WORK}`;
const root = `${work}/state.mdcx`;
const unresolved = `${work}/state/unresolved.mdcx`;
const decision = `${work}/decisions/new-call.mdcx`;

/** a valid staged set touching the root, an existing document, and a new one */
const STAGED = new Map([
  [root, edit("stream", "stateRevision: 7", "stateRevision: 8")],
  [unresolved, edit("unresolved", "awaitingUser: true", "awaitingUser: false")],
  [decision, example("decision")],
]);

/** a task the root registry gains, for sets that also stage a document depending on it */
const NEW_TASK =
  ":: state:task {status: planned, summary: Extra, targets: [], dependsOn: [], required: false, acceptance: [], owner: {role: Tech lead}} #task-NEW\n\n:: state:task {status: superseded";

/** a child stream of task-LFE */
const child = `${work}/state/task-LFE.mdcx`;

/** a child stream whose task depends on task-NEW, which only a root carrying {@link NEW_TASK} registers */
const DEPENDENT_CHILD = [
  "---",
  "kind: state",
  "type: stream",
  "schema: essential.state/v1",
  `workId: ${WORK}`,
  "role: child",
  "parentTask: task-LFE",
  "stateRevision: 1",
  "updated: 2026-12-06T09:00:00Z",
  "---",
  "# Contract tasks",
  "",
  ":: state:task {status: planned, summary: Follow up, targets: [], dependsOn: [task-NEW], required: true, acceptance: [], owner: {role: Tech lead}} #task-LFE01",
  "",
].join("\n");

/** a writer applying writes and removals straight to the tree, failing as scripted */
function recordingWriter(
  tree: StateTree,
  fail: (
    operation: StagedWrite | StagedRemoval,
  ) => WriteResult | undefined = () => undefined,
): { calls: string[]; writer: StateWriter } {
  const calls: string[] = [];

  return {
    calls,
    writer: (operation) => {
      calls.push(operation.path);
      const failure = fail(operation);

      if (failure) return failure;

      if ("remove" in operation)
        rmSync(join(tree.root, operation.path), { force: true });
      else tree.write(operation.path, operation.content);

      return { status: "written" };
    },
  };
}

/** writes documents under a disposable staging directory removed after the test */
function stagingDirectory(documents: ReadonlyMap<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), "state-staged-"));

  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  for (const [path, content] of documents) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  }

  return directory;
}

/** acquires the work's lease through state-lease */
function acquireLease(tree: StateTree): string {
  const completed = spawnSync(
    resolve(import.meta.dirname, "state-lease"),
    [
      "acquire",
      "--work-dir",
      join(tree.root, work),
      "--capability",
      "pm",
      "--session",
      "transaction",
    ],
    { encoding: "utf8" },
  );

  expect(completed.status, completed.stderr).toBe(0);

  return (JSON.parse(completed.stdout) as { token: string }).token;
}

describe("fn:commitStateTransaction", () => {
  it("should write every staged document with the work root last", () => {
    const tree = createStateTree();
    const { calls, writer } = recordingWriter(tree);

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "committed",
      written: [decision, unresolved, root],
      marked: false,
    });
    expect(calls).toEqual([decision, unresolved, root]);
    expect(tree.read(unresolved)).toBe(STAGED.get(unresolved));
  });

  it("should check the listing it is handed in place of the folders", () => {
    const tree = createStateTree();
    const { writer } = recordingWriter(tree);
    const listed = scopeFiles(tree.root, work).entries;
    const transaction = { workDirectory: join(tree.root, work), token: "unused", documents: STAGED, writer };

    tree.write(`${work}/decisions/half-written.mdcx`, "not a document");

    expect(commitStateTransaction(transaction).status).toBe("invalid");
    expect(commitStateTransaction({ ...transaction, listed }).status).toBe("committed");
  });

  it.each([
    [
      "an undecodable document",
      unresolved,
      edit("unresolved", "#q-2", "#q-1"),
      "parse_error",
    ],
    [
      "a graph the invariants refuse",
      root,
      edit("stream", "currentTask: task-LFE", "currentTask: task-ZZZ"),
      "invariant_violation",
    ],
    [
      "a document in another work",
      "works/other-work/state/unresolved.mdcx",
      example("unresolved"),
      "graph_violation",
    ],
    [
      "the approvals of another work",
      "works/other-work/approvals.mdcx",
      example("approvals"),
      "graph_violation",
    ],
    [
      "a document in an archived work",
      "archive/other-work/state/unresolved.mdcx",
      example("unresolved"),
      "graph_violation",
    ],
  ])("should write nothing for %s", (_, path, content, code) => {
    const tree = createStateTree();
    const { calls, writer } = recordingWriter(tree);

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([...STAGED, [path, content]]),
      writer,
    });

    expect(outcome).toEqual({
      status: "invalid",
      issues: [expect.objectContaining({ code, path: expect.any(String) })],
    });
    expect(calls).toEqual([]);
  });

  it("should refuse to create the state root's actors, which only bootstrap creates", () => {
    const tree = createStateTree();
    const { calls, writer } = recordingWriter(tree);

    rmSync(join(tree.root, "actors.mdcx"));

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([...STAGED, ["actors.mdcx", example("actors")]]),
      writer,
    });

    expect(outcome).toEqual({
      status: "invalid",
      issues: [expect.objectContaining({ code: "graph_violation", path: "actors.mdcx" })],
    });
    expect(calls).toEqual([]);
  });

  it("should amend the state root's actors when they exist", () => {
    const tree = createStateTree();
    const { writer } = recordingWriter(tree);
    const amended = example("actors").replace("updated: 2026-12-04T08:00:00Z", "updated: 2026-12-13T10:00:00Z");

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([...STAGED, ["actors.mdcx", amended]]),
      writer,
    });

    expect(outcome.status).toBe("committed");
    expect(tree.read("actors.mdcx")).toBe(amended);
  });

  it("should refuse approvals that drop a node an unstaged revision links", () => {
    const tree = createStateTree();
    const { calls, writer } = recordingWriter(tree);
    const decoded = decodeDocument(example("approvals"), "approvals", "");

    if (decoded.status !== "decoded") throw new Error("approvals example must decode");

    const dropped = encodeDocument("approvals", {
      attributes: decoded.document.attributes,
      blocks: decoded.document.blocks.filter(
        (block) => !("ref" in block) || block.ref !== "approval-plan-1",
      ),
    });

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([[`${work}/approvals.mdcx`, dropped]]),
      writer,
    });

    expect(outcome).toMatchObject({
      status: "invalid",
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "graph_violation", path: `${work}/state/revisions.mdcx` }),
      ]),
    });
    expect(calls).toEqual([]);
  });

  it("should refuse a legacy Markdown document as legacy_stream", () => {
    const tree = createStateTree();
    const { calls, writer } = recordingWriter(tree);

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([
        ...STAGED,
        [`${work}/state/journal.md`, "# Legacy\n"],
      ]),
      writer,
    });

    expect(outcome).toEqual({
      status: "legacy_stream",
      issues: [
        expect.objectContaining({
          code: "legacy_stream",
          path: `${work}/state/journal.md`,
        }),
      ],
    });
    expect(calls).toEqual([]);
  });

  it("should abort without touching the root when the lease is lost", () => {
    const tree = createStateTree();
    const before = tree.read(root);
    const { calls, writer } = recordingWriter(tree, (write) =>
      write.path === unresolved
        ? { status: "lease_lost", detail: "lease_expired" }
        : undefined,
    );

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "lease_lost",
      written: [decision],
      failed: unresolved,
      detail: "lease_expired",
    });
    expect(calls).toEqual([decision, unresolved]);
    expect(tree.read(root)).toBe(before);
  });

  it("should restore prior bytes and remove created files when a later write fails", () => {
    const tree = createStateTree();
    const before = { root: tree.read(root), unresolved: tree.read(unresolved) };
    const { calls, writer } = recordingWriter(tree, (operation) =>
      operation.path === root &&
      "content" in operation &&
      operation.content === STAGED.get(root)
        ? { status: "failed", detail: "disk full" }
        : undefined,
    );

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "rolled_back",
      failed: root,
      detail: "disk full",
      unrestored: [],
    });
    expect(calls).toEqual([decision, unresolved, root, unresolved, decision]);
    expect({
      root: tree.read(root),
      unresolved: tree.read(unresolved),
    }).toEqual(before);
    expect(existsSync(join(tree.root, decision))).toBe(false);
  });

  it("should restore a path its writer replaced before reporting failure", () => {
    const tree = createStateTree();
    const before = { root: tree.read(root), unresolved: tree.read(unresolved) };
    const calls: string[] = [];
    const writer: StateWriter = (operation) => {
      calls.push(operation.path);
      if ("remove" in operation)
        rmSync(join(tree.root, operation.path), { force: true });
      else tree.write(operation.path, operation.content);

      // the writer replaces its target, then its checkpoint record can still fail
      return operation.path === root && !("restore" in operation)
        ? { status: "failed", detail: "invalid checkpoint record" }
        : { status: "written" };
    };

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "rolled_back",
      failed: root,
      detail: "invalid checkpoint record",
      unrestored: [],
    });
    expect(calls).toEqual([decision, unresolved, root, root, unresolved, decision]);
    expect({
      root: tree.read(root),
      unresolved: tree.read(unresolved),
    }).toEqual(before);
    expect(existsSync(join(tree.root, decision))).toBe(false);
  });

  it("should restore a path its writer left partly written before failing", () => {
    const tree = createStateTree();
    const before = { root: tree.read(root), unresolved: tree.read(unresolved) };
    const { writer } = recordingWriter(tree, (operation) => {
      if (operation.path !== root || "remove" in operation || "restore" in operation) return undefined;

      // a copy fallback that dies midway leaves neither the prior nor the staged bytes
      tree.write(root, operation.content.slice(0, 200));

      return { status: "failed", detail: "EIO: copy failed midway" };
    });

    const outcome = commitStateTransaction({ workDirectory: join(tree.root, work), token: "unused", documents: STAGED, writer });

    expect(outcome).toEqual({ status: "rolled_back", failed: root, detail: "EIO: copy failed midway", unrestored: [] });
    expect({ root: tree.read(root), unresolved: tree.read(unresolved) }).toEqual(before);
  });

  it("should still name the failed write and its path when the disk then refuses to read it", () => {
    const tree = createStateTree();
    const before = tree.read(unresolved);
    const { writer } = recordingWriter(tree, (operation) => {
      if (operation.path !== root) return undefined;

      chmodSync(join(tree.root, root), 0o000);

      return { status: "failed", detail: "EIO; its previous bytes are kept at /tmp/state.mdcx.backup" };
    });

    onTestFinished(() => chmodSync(join(tree.root, root), 0o644));

    const outcome = commitStateTransaction({ workDirectory: join(tree.root, work), token: "unused", documents: STAGED, writer });

    expect(outcome).toEqual({ status: "rolled_back", failed: root, detail: `EIO; its previous bytes are kept at /tmp/state.mdcx.backup; restoring ${root}: EIO; its previous bytes are kept at /tmp/state.mdcx.backup`, unrestored: [root] });
    expect(tree.read(unresolved)).toBe(before);
  });

  it("should leave a target another writer changed in place, rolling back only the earlier writes", () => {
    const tree = createStateTree();
    const before = tree.read(unresolved);
    const concurrent = `${tree.read(root)}\n`;
    const { writer, calls } = recordingWriter(tree, (operation) => {
      if (operation.path !== root || "remove" in operation || "restore" in operation) return undefined;

      tree.write(root, concurrent);

      return { status: "stale", detail: "state.mdcx changed" };
    });

    const outcome = commitStateTransaction({ workDirectory: join(tree.root, work), token: "unused", documents: STAGED, writer });

    expect(outcome).toEqual({ status: "rolled_back", failed: root, detail: "state.mdcx changed", unrestored: [], stale: true });
    expect(calls).toEqual([decision, unresolved, root, unresolved, decision]);
    expect(tree.read(root)).toBe(concurrent);
    expect(tree.read(unresolved)).toBe(before);
  });

  it("should leave a written file another writer changed since, listing it as unrestored", () => {
    const tree = createStateTree();
    const before = tree.read("actors.mdcx");
    const amended = before.replace("updated: 2026-12-04T08:00:00Z", "updated: 2026-12-13T10:00:00Z");
    const other = before.replace("updated: 2026-12-04T08:00:00Z", "updated: 2026-12-13T11:00:00Z");
    const { writer } = recordingWriter(tree, (operation) => {
      if (operation.path !== root || "remove" in operation) return undefined;

      // another stream amends the shared actors between this transaction's write of them and its failure
      tree.write("actors.mdcx", other);

      return { status: "failed", detail: "EIO" };
    });

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([...STAGED, ["actors.mdcx", amended]]),
      writer,
    });

    expect(outcome).toEqual({ status: "rolled_back", failed: root, detail: "EIO", unrestored: ["actors.mdcx"] });
    expect(tree.read("actors.mdcx")).toBe(other);
  });

  it("should restore a written file only while it holds this call's bytes, keeping a change that lands as the restore starts", () => {
    const tree = createStateTree();
    const before = tree.read("actors.mdcx");
    const amended = before.replace("updated: 2026-12-04T08:00:00Z", "updated: 2026-12-13T10:00:00Z");
    const other = before.replace("updated: 2026-12-04T08:00:00Z", "updated: 2026-12-13T11:00:00Z");
    const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
    const restores: (string | undefined)[] = [];
    const { writer } = recordingWriter(tree, (operation) => {
      if ("remove" in operation) return undefined;

      if (operation.path === root && operation.restore !== true) return { status: "failed", detail: "EIO" };

      if (operation.path !== "actors.mdcx" || operation.restore !== true) return undefined;

      restores.push(operation.expected);
      // another stream amends the shared actors after the guard read them and before its write starts
      tree.write("actors.mdcx", other);

      // as the lease-verified writer does, a target holding other bytes is left alone
      return operation.expected === sha256(other) ? undefined : { status: "stale", detail: "actors.mdcx changed" };
    });

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([...STAGED, ["actors.mdcx", amended]]),
      writer,
    });

    expect(restores).toEqual([sha256(amended)]);
    expect(outcome).toEqual({ status: "rolled_back", failed: root, detail: "EIO; restoring actors.mdcx: actors.mdcx changed", unrestored: ["actors.mdcx"] });
    expect(tree.read("actors.mdcx")).toBe(other);
  });

  it("should not list a path as unrestored when its restoring writer puts the prior bytes back and then reports failure", () => {
    const tree = createStateTree();
    const before = { root: tree.read(root), unresolved: tree.read(unresolved) };
    const writer: StateWriter = (operation) => {
      if ("remove" in operation)
        rmSync(join(tree.root, operation.path), { force: true });
      else tree.write(operation.path, operation.content);

      // a damaged checkpoint folder stays damaged, so the restore's record fails too
      return operation.path === root
        ? { status: "failed", detail: "invalid checkpoint record" }
        : { status: "written" };
    };

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "rolled_back",
      failed: root,
      detail: "invalid checkpoint record",
      unrestored: [],
    });
    expect({
      root: tree.read(root),
      unresolved: tree.read(unresolved),
    }).toEqual(before);
    expect(existsSync(join(tree.root, decision))).toBe(false);
  });

  it("should list a created path as unrestored when its removing writer reports success but leaves it on disk", () => {
    const tree = createStateTree();
    const { writer } = recordingWriter(tree, (operation) => {
      if ("remove" in operation) return { status: "written" };

      return operation.path === root
        ? { status: "failed", detail: "disk full" }
        : undefined;
    });

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "rolled_back",
      failed: root,
      detail: "disk full",
      unrestored: [decision],
    });
    expect(existsSync(join(tree.root, decision))).toBe(true);
  });

  it("should list a replaced failed path it could not restore as unrestored", () => {
    const tree = createStateTree();
    const writer: StateWriter = (operation) => {
      if ("restore" in operation && operation.path === root)
        return { status: "failed", detail: "busy" };
      if ("remove" in operation)
        rmSync(join(tree.root, operation.path), { force: true });
      else tree.write(operation.path, operation.content);

      return operation.path === root && !("restore" in operation)
        ? { status: "failed", detail: "invalid checkpoint record" }
        : { status: "written" };
    };

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "rolled_back",
      failed: root,
      detail: `invalid checkpoint record; restoring ${root}: busy`,
      unrestored: [root],
    });
    expect(tree.read(root)).toBe(STAGED.get(root));
  });

  it("should write every linked document before the index linking it", () => {
    const tree = createStateTree();
    const decisions = `${work}/decisions.mdcx`;
    const retrospective = "journals/essential/2026-12-01-state-lease.mdcx";
    const { calls, writer } = recordingWriter(tree);

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([
        [root, STAGED.get(root) ?? ""],
        [
          decisions,
          `${example("record-index")}\n:: state:record-row {path: decisions/new-call.mdcx} #new-call\n`,
        ],
        [decision, example("decision")],
        ["journals.mdcx", example("journals")],
        [retrospective, example("retrospective")],
      ]),
      writer,
    });

    expect(outcome).toEqual({
      status: "committed",
      written: [decision, retrospective, decisions, "journals.mdcx", root],
      marked: false,
    });
    expect(calls).toEqual([decision, retrospective, decisions, "journals.mdcx", root]);
  });

  it("should report a path whose prior bytes could not be restored, and where they are kept", () => {
    const tree = createStateTree();
    let failures = 0;
    const { writer } = recordingWriter(tree, (write) => {
      if (write.path === root) return { status: "failed", detail: "disk full" };

      return write.path === unresolved && failures++ > 0
        ? { status: "failed", detail: "EIO; its previous bytes are kept at /tmp/unresolved.mdcx.backup" }
        : undefined;
    });

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "rolled_back",
      failed: root,
      detail: `disk full; restoring ${unresolved}: EIO; its previous bytes are kept at /tmp/unresolved.mdcx.backup`,
      unrestored: [unresolved],
    });
  });

  it.each([
    ["the removal fails", { status: "failed", detail: "busy" } as const],
    [
      "the lease is lost mid-rollback",
      { status: "lease_lost", detail: "lease_expired" } as const,
    ],
  ])(
    "should report a created file it could not remove when %s",
    (_, removal) => {
      const tree = createStateTree();
      const { writer } = recordingWriter(tree, (operation) => {
        if (operation.path === root)
          return { status: "failed", detail: "disk full" };

        return "remove" in operation ? removal : undefined;
      });

      const outcome = commitStateTransaction({
        workDirectory: join(tree.root, work),
        token: "unused",
        documents: STAGED,
        writer,
      });

      expect(outcome).toEqual({
        status: "rolled_back",
        failed: root,
        detail: `disk full; restoring ${decision}: ${removal.detail}`,
        unrestored: [decision],
      });
      expect(existsSync(join(tree.root, decision))).toBe(true);
    },
  );

  it("should keep restoring after a writer throws and report the throwing path", () => {
    const tree = createStateTree();
    const { writer } = recordingWriter(tree, (operation) => {
      if (operation.path === root)
        return { status: "failed", detail: "disk full" };
      if (operation.path === unresolved && !("remove" in operation)) {
        if (tree.read(unresolved) === STAGED.get(unresolved))
          throw new Error("spawn failed");
      }

      return undefined;
    });

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: STAGED,
      writer,
    });

    expect(outcome).toEqual({
      status: "rolled_back",
      failed: root,
      detail: `disk full; restoring ${unresolved}: Error: spawn failed`,
      unrestored: [unresolved],
    });
    expect(existsSync(join(tree.root, decision))).toBe(false);
  });

  it("should refuse review counts an unstaged roll-up no longer matches", () => {
    const tree = createStateTree();
    const { calls, writer } = recordingWriter(tree);
    const area = `${work}/reviews/correctness.mdcx`;

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([
        [
          area,
          `${example("review-area")}\n:: state:finding {severity: P2, status: open, summary: Another} #finding-another\n`,
        ],
      ]),
      writer,
    });

    expect(outcome).toEqual({
      status: "invalid",
      issues: [
        expect.objectContaining({
          code: "invariant_violation",
          path: `${work}/review.mdcx`,
          ref: "correctness",
        }),
      ],
    });
    expect(calls).toEqual([]);
  });

  it("should refuse a root that drops a task an unstaged document links to", () => {
    const tree = createStateTree();
    const { calls, writer } = recordingWriter(tree);
    const working = `${work}/state/working.mdcx`;
    tree.write(root, edit("stream", ":: state:task {status: superseded", NEW_TASK));
    tree.write(
      working,
      edit("working", "tasks: [../state.mdcx#task-LFE]", "tasks: [../state.mdcx#task-NEW]"),
    );

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([[root, example("stream")]]),
      writer,
    });

    expect(outcome).toEqual({
      status: "invalid",
      issues: [
        expect.objectContaining({ code: "graph_violation", path: working }),
      ],
    });
    expect(calls).toEqual([]);
  });

  it("should refuse a staged key that is not its normalized path", () => {
    const tree = createStateTree();
    const { calls, writer } = recordingWriter(tree);
    const path = `works/other-work/../${WORK}/state/unresolved.mdcx`;

    const outcome = commitStateTransaction({
      workDirectory: join(tree.root, work),
      token: "unused",
      documents: new Map([[path, example("unresolved")]]),
      writer,
    });

    expect(outcome).toEqual({
      status: "invalid",
      issues: [expect.objectContaining({ code: "graph_violation", path })],
    });
    expect(calls).toEqual([]);
  });
});

describe("cmd:state-transaction", () => {
  /** runs the CLI against a staging directory holding the staged set */
  const run = (
    tree: StateTree,
    token: string,
    documents: ReadonlyMap<string, string> = STAGED,
  ) => {
    const completed = spawnSync(
      resolve(import.meta.dirname, "state-transaction.ts"),
      [
        "--work-dir",
        join(tree.root, work),
        "--token",
        token,
        "--staged",
        stagingDirectory(documents),
      ],
      { encoding: "utf8" },
    );

    return {
      exitCode: completed.status,
      outcome: JSON.parse(completed.stdout) as unknown,
    };
  };

  it("should commit under the lease", () => {
    const tree = createStateTree();

    const result = run(tree, acquireLease(tree));

    expect(result).toEqual({
      exitCode: 0,
      // no session registered for the stream, so no checkpoint is marked
      outcome: { status: "committed", written: [decision, unresolved, root], marked: false },
    });
    expect(tree.read(root)).toBe(STAGED.get(root));
  });

  it("should abort with exit 4 when the lease is foreign", () => {
    const tree = createStateTree();
    acquireLease(tree);
    const before = tree.read(decision.replace("new-call", "zod-only"));

    const result = run(tree, "wrong-token");

    expect(result).toEqual({
      exitCode: 4,
      outcome: {
        status: "lease_lost",
        written: [],
        failed: decision,
        detail: expect.stringContaining("lease_foreign"),
      },
    });
    expect(existsSync(join(tree.root, decision))).toBe(false);
    expect(tree.read(decision.replace("new-call", "zod-only"))).toBe(before);
  });

  it("should write a child depending on a task only the staged root registers", () => {
    const tree = createStateTree();
    const documents = new Map([
      [root, edit("stream", ":: state:task {status: superseded", NEW_TASK)],
      [child, DEPENDENT_CHILD],
    ]);

    const result = run(tree, acquireLease(tree), documents);

    expect(result).toEqual({
      exitCode: 0,
      outcome: { status: "committed", written: [child, root], marked: false },
    });
  });

  it("should exit 2 without writing on an unusable command line", () => {
    const tree = createStateTree();
    const completed = spawnSync(
      resolve(import.meta.dirname, "state-transaction.ts"),
      ["--work-dir", join(tree.root, "works/missing"), "--check", "--staged", stagingDirectory(STAGED)],
      { encoding: "utf8" },
    );

    expect({
      exitCode: completed.status,
      outcome: JSON.parse(completed.stdout) as unknown,
    }).toEqual({
      exitCode: 2,
      outcome: { status: "error", error: expect.any(String) },
    });
  });

  it.each(["--help", "-h"])(
    "should print usage for %s and exit 0 without validating or writing",
    (flag) => {
      const tree = createStateTree();
      const before = tree.read(root);
      const completed = spawnSync(
        resolve(import.meta.dirname, "state-transaction.ts"),
        [flag, "--work-dir", join(tree.root, work), "--token", "unused", "--staged", stagingDirectory(STAGED)],
        { encoding: "utf8" },
      );

      expect({
        exitCode: completed.status,
        stdout: completed.stdout,
        usage: completed.stderr.length > 0,
        root: tree.read(root),
        created: existsSync(join(tree.root, decision)),
      }).toEqual({ exitCode: 0, stdout: "", usage: true, root: before, created: false });
    },
  );
});

describe("cmd:state-transaction --check", () => {
  /** runs the CLI's check against a staging directory holding the documents */
  const check = (tree: StateTree, documents: ReadonlyMap<string, string>) => {
    const completed = spawnSync(
      resolve(import.meta.dirname, "state-transaction.ts"),
      [
        "--work-dir",
        join(tree.root, work),
        "--check",
        "--staged",
        stagingDirectory(documents),
      ],
      { encoding: "utf8" },
    );

    return {
      exitCode: completed.status,
      outcome: JSON.parse(completed.stdout) as unknown,
    };
  };

  it("should accept a valid set without writing it", () => {
    const tree = createStateTree();
    const before = tree.read(root);

    expect(check(tree, STAGED)).toEqual({
      exitCode: 0,
      outcome: { status: "valid" },
    });
    expect(tree.read(root)).toBe(before);
    expect(existsSync(join(tree.root, decision))).toBe(false);
  });

  it.each([
    [
      "an invalid set",
      unresolved,
      edit("unresolved", "#q-2", "#q-1"),
      2,
      "invalid",
    ],
    [
      "a legacy document",
      `${work}/state/journal.md`,
      "# Legacy\n",
      6,
      "legacy_stream",
    ],
  ])(
    "should refuse %s with its exit code",
    (_, path, content, exitCode, status) => {
      const tree = createStateTree();

      expect(check(tree, new Map([...STAGED, [path, content]]))).toEqual({
        exitCode,
        outcome: { status, issues: [expect.objectContaining({ path })] },
      });
    },
  );
});

describe("fn:stateWriter", () => {
  /** registers a runtime session as the lease's checkpoint owner and reads its record */
  const tracked = (tree: StateTree) => {
    const workDirectory = join(tree.root, work);
    const token = acquireLease(tree);
    const session = "runtime-1";
    const file = join(workDirectory, "state/checkpoints", `${createHash("sha256").update(session).digest("hex")}.json`);

    runOwnerAction("track", { work: workDirectory, token, session, files: [], prompt: "" });

    return { workDirectory, token, session, record: () => JSON.parse(readFileSync(file, "utf8")) as { generation: number; targets: string[] } };
  };

  it("should mark the checkpoint once for a whole set, naming each document it changes", () => {
    const tree = createStateTree();
    const { workDirectory, token, record } = tracked(tree);

    const outcome = commitStateTransaction({ workDirectory, token, documents: new Map([...STAGED, [`${work}/goal.mdcx`, tree.read(`${work}/goal.mdcx`)]]) });

    expect(outcome).toMatchObject({ status: "committed", marked: true });
    expect(record().generation).toBe(1);
    expect(record().targets.toSorted()).toEqual(["decisions/new-call.mdcx", "state.mdcx", "state/unresolved.mdcx"]);
  });

  it("should leave the obligation of a set cut short, whose undone document no longer blocks its acknowledgement", () => {
    const tree = createStateTree();
    const { workDirectory, token, session, record } = tracked(tree);
    const write = stateWriter(workDirectory, token, { changes: [...STAGED.keys()].map((path) => ({ target: { scope: "work", path: path.slice(work.length + 1) }, previous: undefined })) });

    const outcome = commitStateTransaction({
      workDirectory,
      token,
      documents: STAGED,
      writer: (operation) => (operation.path === root ? { status: "failed", detail: "the volume went away" } : write(operation)),
    });

    expect(outcome).toMatchObject({ status: "rolled_back", unrestored: [] });
    expect(record()).toMatchObject({ generation: 1, targets: expect.arrayContaining(["decisions/new-call.mdcx"]) });

    const event = tree.read(`${work}/state/journal.mdcx`).replace(/summary: /, "summary: Recovered. ");

    tree.write(`${work}/state/journal.mdcx`, event);
    expect(runOwnerAction("complete", { work: workDirectory, token, session, generation: 1, files: [], prompt: "" })).toMatchObject({ status: "current" });
  });

  /** a tree whose root registers task-NEW and holds a child depending on it, plus a staged root dropping it */
  const dependentTree = () => {
    const tree = createStateTree();
    tree.write(root, edit("stream", ":: state:task {status: superseded", NEW_TASK));
    tree.write(child, DEPENDENT_CHILD);

    return { tree, registry: example("stream") };
  };

  it("should check a forward write against the staged root registry", () => {
    const { tree, registry } = dependentTree();
    const writer = stateWriter(join(tree.root, work), acquireLease(tree), { registry });

    expect(writer({ path: child, content: DEPENDENT_CHILD }).status).toBe("failed");
  });

  it("should restore prior bytes against the work root on disk, not the staged registry", () => {
    const { tree, registry } = dependentTree();
    const writer = stateWriter(join(tree.root, work), acquireLease(tree), { registry });

    expect(writer({ path: child, content: DEPENDENT_CHILD, restore: true })).toEqual({
      status: "written",
      marked: false,
    });
    expect(tree.read(child)).toBe(DEPENDENT_CHILD);
  });
});

describe("fn:readStagedDirectory", () => {
  it("should key every nested staged file by its state-relative path", () => {
    const directory = stagingDirectory(STAGED);

    // code-unit order puts "state.mdcx" ('.' is 0x2E) before "state/" ('/' is 0x2F)
    expect([...readStagedDirectory(directory).keys()]).toEqual([
      decision,
      root,
      unresolved,
    ]);
    expect(readStagedDirectory(directory)).toEqual(STAGED);
  });

  it("should skip AppleDouble sidecars of staged files and folders", () => {
    const directory = stagingDirectory(STAGED);
    for (const path of [`${work}/._state.mdcx`, `${work}/._decisions`, `${work}/decisions/._new-call.mdcx`])
      writeFileSync(join(directory, path), APPLE_DOUBLE);

    expect(readStagedDirectory(directory)).toEqual(STAGED);
  });
});
