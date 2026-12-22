import { parse, select } from "contextual-markdown@1.1.0";
import { describe, expect, it, vi } from "vitest";

import { createStateTree, WORK } from "../state-codec/test-support.ts";
import { stateUpdate } from "./update.ts";

import type { StateTree } from "../state-codec/test-support.ts";
import type { NodeInput, UpdateDeps, UpdateOp } from "./update.ts";

/** how many times the engine called `patch` and `parse` since the last reset */
const calls = vi.hoisted(() => ({ patches: 0, parses: 0 }));

vi.mock("contextual-markdown@1.1.0", async (original) => {
  const actual = await original<typeof import("contextual-markdown@1.1.0")>();

  return {
    ...actual,
    patch: (...parameters: Parameters<typeof actual.patch>) => {
      calls.patches += 1;

      return actual.patch(...parameters);
    },
    parse: (...parameters: Parameters<typeof actual.parse>) => {
      calls.parses += 1;

      return actual.parse(...parameters);
    },
  };
});

const state = `works/${WORK}/state.mdcx`;

/**
 * the injected dependencies, with a writer applying operations straight to the tree
 * @param tree the state tree
 * @returns the dependencies
 */
function depsFor(tree: StateTree): UpdateDeps {
  const held = { status: "held", token: "token", remainingMs: 1_800_000 } as const;

  return {
    caller: { role: "main" },
    lease: { status: () => held, renew: () => held },
    citing: () => ({ nodes: [], unreadable: [] }),
    writer: () => (operation) => {
      if (!("remove" in operation)) tree.write(operation.path, operation.content);

      return { status: "written" };
    },
    now: () => new Date("2026-12-13T10:00:00Z"),
  };
}

/**
 * runs one call and counts its patches and parses
 * @param tree the state tree
 * @param ops the ops
 * @param dryRun whether to only preview
 * @returns the reply and both counts
 */
function counted(tree: StateTree, ops: readonly UpdateOp[], dryRun = false): { readonly status: string; readonly text: string; readonly warning?: string; readonly patches: number; readonly parses: number } {
  calls.patches = 0;
  calls.parses = 0;

  const result = stateUpdate(tree.root, { stream: WORK, dryRun, ops }, depsFor(tree));

  return { ...result, ...calls };
}

/**
 * lists the refs of a document's state nodes in source order
 * @param source the document
 * @returns the refs
 */
function refsOf(source: string): readonly string[] {
  return select(parse(source), { node: "state:*" }).flatMap((match) => (match.node.ref === undefined ? [] : [match.node.ref]));
}

/**
 * a note node
 * @param ref its ref
 * @returns the node
 */
function note(ref: string): NodeInput {
  return { type: "note", ref, attrs: { topic: "decision", at: "2026-12-13T10:00:00Z", by: "user" }, body: `Note ${ref}.` };
}

describe("fn:stateUpdate", () => {
  describe("one patch per document", () => {
    it("should apply every op on one document in one patch, then stamp it in one more", () => {
      const tree = createStateTree();

      const result = counted(tree, [
        { set: "ev-contract-tests.summary", to: "Contract tests still pass" },
        { set: "task-LFE.summary", to: "Define the typed contract" },
        { set: "task-JSN.summary", to: "Generate a JSON Schema" },
        { set: "@nextAction", to: "Merge the contract pull request." },
      ]);

      expect(result.status).toBe("ok");
      expect(result.patches).toBe(2);
      expect(tree.read(state)).toContain("summary: Define the typed contract");
      expect(tree.read(state)).toContain("stateRevision: 8");
    });

    it("should start a new patch when an op addresses a node an earlier op of the call inserted", () => {
      const tree = createStateTree();

      const result = counted(tree, [
        { insert: note("note-new"), after: "note-zod-only" },
        { set: "note-new.topic", to: "dependency" },
        { set: "task-LFE.summary", to: "Define the typed contract" },
      ]);
      const written = tree.read(state);

      expect(result.status).toBe("ok");
      expect(result.patches).toBe(3);
      expect(written).toMatch(/:: state:note \{[^}]*topic: dependency[^}]*\} #note-new/);
      expect(written).toContain("summary: Define the typed contract");
    });

    it("should write nodes that share a place in the order separate ops would, in one patch", () => {
      const tree = createStateTree();

      const result = counted(tree, [
        { append: note("note-a") },
        { append: note("note-b") },
        { insert: note("note-c"), after: "note-zod-only" },
        { insert: note("note-d"), after: "note-zod-only" },
        { insert: note("note-e"), before: "task-LFE" },
        { insert: note("note-f"), before: "task-LFE" },
      ]);
      const refs = refsOf(tree.read(state));

      expect(result.status).toBe("ok");
      expect(result.patches).toBe(2);
      expect(refs.slice(refs.indexOf("note-e"), refs.indexOf("task-LFE") + 1)).toEqual(["note-e", "note-f", "task-LFE"]);
      expect(refs.slice(refs.indexOf("note-zod-only"), refs.indexOf("note-zod-only") + 3)).toEqual(["note-zod-only", "note-d", "note-c"]);
      expect(refs.slice(-2)).toEqual(["note-a", "note-b"]);
    });

    it("should name the op whose edit the combined patch refuses", () => {
      const tree = createStateTree();
      const before = tree.read(state);

      const result = counted(tree, [
        { set: "ev-contract-tests.summary", to: "Contract tests still pass" },
        { set: "task-LFE.summary", to: "Define the typed contract" },
        { replace: "note-zod-only", old: "no such text", new: "other text" },
        { set: "task-JSN.summary", to: "Generate a JSON Schema" },
      ]);

      expect(result.status).toBe("stale");
      expect(result.text.split("\n")[1]).toBe("op 3 replace note-zod-only: 'no such text' matches nothing");
      expect(tree.read(state)).toBe(before);
    });

    it("should name the op that leaves its document invalid", () => {
      const tree = createStateTree();

      const result = counted(tree, [
        { set: "ev-contract-tests.summary", to: "Contract tests still pass" },
        { set: "task-LFE.status", to: "finished" },
        { set: "task-JSN.summary", to: "Generate a JSON Schema" },
      ]);

      expect(result.status).toBe("refused");
      expect(result.text.split("\n")[1]).toMatch(/^op 2 set task-LFE\.status: /);
    });

    it("should write every op of a batch that takes a document past the size limit, warning about that document", () => {
      const tree = createStateTree();

      const result = counted(tree, [
        { set: "ev-contract-tests.summary", to: "Contract tests still pass" },
        { doc: "unresolved", append: { type: "question", ref: "q-3", attrs: { text: "Is this too long?", owner: "../../../actors.mdcx#owner", waitingSince: "2026-12-05T12:00:00Z", awaitingUser: false }, body: "y ".repeat(10_000) } },
        { set: "task-JSN.summary", to: "Generate a JSON Schema" },
      ]);
      const unresolved = tree.read(`works/${WORK}/state/unresolved.mdcx`);

      expect(result.status).toBe("ok");
      expect(unresolved).toContain("#q-3");
      expect(tree.read(state)).toContain("Generate a JSON Schema");
      expect(result.warning).toContain(`state/unresolved.mdcx is ${Buffer.byteLength(unresolved).toLocaleString("en-US")} bytes`);
    });

    it("should check a document once its last op has run, so an order that passes through an invalid node is accepted", () => {
      const tree = createStateTree();

      const task: NodeInput = {
        type: "task",
        ref: "task-NEW",
        attrs: { status: "done", summary: "Ship it", targets: [], dependsOn: [], required: false, acceptance: [], owner: { role: "Tech lead" } },
      };

      const result = counted(tree, [
        { insert: task, after: "task-JSN" },
        { set: "task-NEW.evidence", to: ["#ev-contract-tests"] },
      ]);

      expect(result.text).not.toMatch(/^op 1/m);
      expect(result.status).toBe("ok");
    });

    it("should patch and parse as often for 40 sets on a document as for one", () => {
      const tree = createStateTree();
      const sets = Array.from({ length: 40 }, (_, index) => ({ set: `note-${index + 1}.topic`, to: "dependency" }));

      counted(tree, [...sets, "warming"].map((_, index) => ({ append: note(`note-${index + 1}`) })));
      // decoded documents are cached by content, so a set of its own first warms the documents both counted calls share
      counted(tree, [{ set: "note-41.topic", to: "dependency" }], true);

      const one = counted(tree, sets.slice(0, 1), true);
      const forty = counted(tree, sets, true);

      // patching and parsing whole documents dominate the cost of a call, and their counts do not depend on how busy the machine is
      expect(one.status).toBe("dry_run");
      expect(forty).toMatchObject({ status: "dry_run", patches: one.patches, parses: one.parses });
    });
  });
});
