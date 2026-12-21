import { parse, select } from "contextual-markdown@1.1.0";
import { describe, expect, it, vi } from "vitest";

import { createStateTree, WORK } from "../state-codec/test-support.ts";
import { stateUpdate } from "./update.ts";

import type { StateTree } from "../state-codec/test-support.ts";
import type { NodeInput, UpdateDeps, UpdateOp } from "./update.ts";

/** how many times the engine called `patch` since the last reset */
const patches = vi.hoisted(() => ({ count: 0 }));

vi.mock("contextual-markdown@1.1.0", async (original) => {
  const actual = await original<typeof import("contextual-markdown@1.1.0")>();

  return {
    ...actual,
    patch: (...parameters: Parameters<typeof actual.patch>) => {
      patches.count += 1;

      return actual.patch(...parameters);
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
 * runs one call and counts its patches
 * @param tree the state tree
 * @param ops the ops
 * @param dryRun whether to only preview
 * @returns the reply and the patch count
 */
function counted(tree: StateTree, ops: readonly UpdateOp[], dryRun = false): { readonly status: string; readonly text: string; readonly warning?: string; readonly patches: number } {
  patches.count = 0;

  const result = stateUpdate(tree.root, { stream: WORK, dryRun, ops }, depsFor(tree));

  return { ...result, patches: patches.count };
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

    it("should cost 40 sets on a large stream little more than one set", () => {
      const tree = createStateTree();
      const filler = Array.from(
        { length: 150 },
        (_, index) =>
          `:: state:note {topic: evidence, at: 2026-12-05T18:00:00Z, by: user} #note-fill-${index + 1}\n  Line one of note ${index + 1}, with *emphasis* and \`code\`.\n  Line two keeps going [with a link](https://example.com/${index}).\n`,
      ).join("\n");

      tree.write(state, tree.read(state).replace(":: state:submission", `${filler}\n:: state:submission`));

      const once = (ops: readonly UpdateOp[]): number => {
        const started = performance.now();

        expect(counted(tree, ops, true).status).toBe("dry_run");

        return performance.now() - started;
      };
      // the fastest of three runs, so a worker paused by the suite's other files times its quietest run rather than its slowest
      const timed = (ops: readonly UpdateOp[]): number => Math.min(once(ops), once(ops), once(ops));
      const oneSet = [{ set: "note-fill-1.topic", to: "decision" }] as const;

      // the first call warms the parser and the patcher, which would otherwise be charged to whichever call is timed first
      once(oneSet);

      const one = timed(oneSet);
      const forty = timed(Array.from({ length: 40 }, (_, index) => ({ set: `note-fill-${index + 1}.topic`, to: "decision" })));

      // one patch and one decode per document make the call's cost independent of its op count, so twice one set leaves room for planning 40 ops and for timer noise
      expect(Buffer.byteLength(tree.read(state))).toBeGreaterThan(30_000);
      expect(forty).toBeLessThan(2 * one);
    }, 300_000);
  });
});
