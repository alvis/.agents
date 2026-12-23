import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { parse, patch, select } from "contextual-markdown@1.1.0";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { createStateTree, edit, example, WORK } from "../state-codec/test-support.ts";
import { receiptHash } from "../state-codec/receipt.ts";
import { stateWriter } from "../state-transaction.ts";
import { stateRead } from "./read.ts";
import { replaceFile } from "./replace-file.ts";
import { stageUpdate, stateUpdate } from "./update.ts";

import type { StagedRemoval, StagedWrite, StateWriter, WriteResult } from "../state-transaction.ts";
import type { StateTree } from "../state-codec/test-support.ts";
import type { CitedNode, CitingNode, LeaseGrant, NodeInput, UpdateDeps, UpdateOp } from "./update.ts";

vi.mock("contextual-markdown@1.1.0", async (original) => {
  const actual = await original<typeof import("contextual-markdown@1.1.0")>();

  return { ...actual, parse: vi.fn(actual.parse), patch: vi.fn(actual.patch) } satisfies Partial<typeof import("contextual-markdown@1.1.0")>;
});

vi.mock("./replace-file.ts", async (original) => {
  const actual = await original<typeof import("./replace-file.ts")>();

  return { ...actual, replaceFile: vi.fn(actual.replaceFile) } satisfies Partial<typeof import("./replace-file.ts")>;
});

const work = `works/${WORK}`;
const state = `${work}/state.mdcx`;
const journal = `${work}/state/journal.mdcx`;
const unresolved = `${work}/state/unresolved.mdcx`;

/** a question whose body takes the unresolved list past the size limit */
const bigQuestion: NodeInput = {
  type: "question",
  ref: "q-3",
  attrs: { text: "Is this too long?", owner: "../../../actors.mdcx#owner", waitingSince: "2026-12-05T12:00:00Z", awaitingUser: false },
  body: "y ".repeat(10_000),
};

/**
 * reads the size a reply's warning gives for one document
 * @param warning the reply's warning
 * @param path the document as the reply names it
 * @returns the number the warning gives before `unit`, or undefined when no warning names the document
 */
function warned(warning: string | undefined, path: string, unit = "bytes"): number | undefined {
  const match = new RegExp(`(?:^| \\| )${path.replaceAll(".", String.raw`\.`)} is ([\\d,]+) ${unit}`).exec(warning ?? "");

  return match === null ? undefined : Number((match[1] as string).replaceAll(",", ""));
}

/**
 * a held lease grant
 * @param remainingMs how long the lease has left
 * @returns the grant
 */
function held(remainingMs = 1_800_000): LeaseGrant {
  return { status: "held", token: "token", remainingMs };
}

/** the injected dependencies, with a writer applying operations straight to the tree */
function depsFor(
  tree: StateTree,
  overrides: Partial<UpdateDeps> & {
    readonly fail?: (operation: StagedWrite | StagedRemoval) => WriteResult | undefined;
    readonly citers?: readonly CitingNode[];
    readonly unreadable?: readonly string[];
  } = {},
): UpdateDeps & { readonly asked: (readonly CitedNode[])[]; readonly writes: string[] } {
  const asked: (readonly CitedNode[])[] = [];
  const writes: string[] = [];
  const writer: StateWriter = (operation) => {
    writes.push(operation.path);
    const failure = overrides.fail?.(operation);

    if (failure) return failure;

    if ("remove" in operation) rmSync(join(tree.root, operation.path), { force: true });
    else tree.write(operation.path, operation.content);

    return { status: "written" };
  };

  return {
    caller: { role: "main" },
    lease: { status: () => held(), renew: () => held() },
    citing: (_session, refs) => {
      asked.push(refs);

      return { nodes: overrides.citers ?? [], unreadable: overrides.unreadable ?? [] };
    },
    writer: () => writer,
    now: () => new Date("2026-12-13T10:00:00Z"),
    ...overrides,
    asked,
    writes,
  };
}

/**
 * reads one node's attributes
 * @param source the document
 * @param ref the node
 * @returns its attributes
 */
function attributesOf(source: string, ref: string): Readonly<Record<string, unknown>> {
  return ((select(parse(source), { ref })[0]?.node as { readonly attributes?: Readonly<Record<string, unknown>> } | undefined)?.attributes) ?? {};
}

/**
 * a state tree whose task-JSN waits on a vendor
 * @returns the tree
 */
function blockedTree(): StateTree {
  const tree = createStateTree();

  tree.write(state, tree.read(state).replace(/status: superseded, (summary: Generate JSON Schema, .*?), reason: .*?\]\} #task-JSN/, "status: blocked, unblock: The vendor answers, $1} #task-JSN"));

  return tree;
}

/**
 * writes evidence nodes into the registry as a stream written before evidence segments holds them, since new evidence
 * now goes to a segment
 * @param tree the state tree
 * @param refs the refs of the nodes
 */
function legacyEvidence(tree: StateTree, ...refs: readonly string[]): void {
  const nodes = refs.map((ref) => `:: state:evidence {summary: ${ref}, locator: {uri: "https://ci.example.com/runs/9"}, inputs: [{uri: "https://ci.example.com/runs/9"}]} #${ref}\n\n`).join("");

  tree.write(state, tree.read(state).replace(":: state:evidence {summary: Contract tests pass", `${nodes}:: state:evidence {summary: Contract tests pass`));
}

describe("fn:stageUpdate", () => {
  it("should stage, writing nothing, exactly the documents and digests the same write then commits", () => {
    const tree = createStateTree();
    const ops: UpdateOp[] = [
      { set: "note-zod-only.topic", to: "dependency" },
      { doc: "journal", append: { type: "event", ref: "event-8-1", attrs: { at: "2026-12-13T10:00:00Z", actor: "main-agent", capability: "essential:state-stream", eventType: "status", subject: WORK, summary: "Staged" } } },
    ];
    const before = { state: tree.read(state), journal: tree.read(journal) };
    const deps = depsFor(tree);

    const staged = stageUpdate(tree.root, { stream: WORK, ops }, deps);

    expect(staged.status).toBe("staged");
    expect(deps.writes).toEqual([]);
    expect({ state: tree.read(state), journal: tree.read(journal) }).toEqual(before);

    const committed = stateUpdate(tree.root, { stream: WORK, ops }, depsFor(tree));
    const documents = staged.status === "staged" ? staged.documents : new Map<string, string>();
    const expected = staged.status === "staged" ? staged.expected : new Map<string, string>();

    expect(committed.status).toBe("ok");
    expect([...documents.keys()].sort()).toEqual([journal, state].sort());
    for (const [path, source] of documents) expect(source).toBe(tree.read(path));
    expect(expected.get(state)).toBe(createHash("sha256").update(before.state).digest("hex"));
  });

  it("should return the engine's refusal of an op it cannot apply", () => {
    const tree = createStateTree();

    expect(stageUpdate(tree.root, { stream: WORK, ops: [{ set: "no-such-node.topic", to: "dependency" }] }, depsFor(tree)).status).not.toBe("staged");
  });
});

describe("fn:stateUpdate", () => {
  describe("set", () => {
    it("should set one attribute and leave every other byte as written", () => {
      const tree = createStateTree();
      const before = tree.read(state);
      const deps = depsFor(tree);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "note-zod-only.topic", to: "dependency" }] }, deps);

      expect(result.status).toBe("ok");
      expect(result.text.split("\n")[0]).toMatch(/^ok · atlas-billing state r8 · state\.mdcx [\d,]+ bytes$/);
      expect(result.text).toContain("note-zod-only.topic → dependency");
      expect(tree.read(state)).toBe(
        before
          .replace("{topic: decision, at: 2026-12-05T18:00:00Z", "{topic: dependency, at: 2026-12-05T18:00:00Z")
          .replace("stateRevision: 7", "stateRevision: 8")
          .replace("updated: 2026-12-05T23:50:47Z", "updated: 2026-12-13T10:00:00Z"),
      );
    });

    it("should set a front-matter attribute through @", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "@nextAction", to: "Open the pull request." }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain("nextAction: Open the pull request.");
    });

    it("should apply when expect matches the current value", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-JSN.summary", to: "Generate a JSON Schema", expect: "Generate JSON Schema" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain("summary: Generate a JSON Schema");
    });

    it("should refuse a stale expect with the current value and the event that changed it, writing nothing", () => {
      const tree = createStateTree();
      const before = tree.read(state);
      const deps = depsFor(tree);

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-LFE.status", to: "done", expect: "working" }] },
        deps,
      );

      expect(result.status).toBe("stale");
      expect(result.text).toBe(
        [
          "stale · nothing written",
          "op 1 set task-LFE.status: is done, expected working",
          "  (changed by event-7-2 at 2026-12-06 09:00)",
          "task-LFE · done · Define the contract",
        ].join("\n"),
      );
      expect(tree.read(state)).toBe(before);
      expect(deps.writes).toEqual([]);
    });

    it("should find the changing event past a journal segment that does not parse", () => {
      const tree = createStateTree();

      tree.write(`${work}/state/001-journal.mdcx`, ":: state:event {at: \n");

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "task-LFE.status", to: "done", expect: "working" }] }, depsFor(tree));

      expect(result.status).toBe("stale");
      expect(result.text).toContain("  (changed by event-7-2 at 2026-12-06 09:00)");
    });

    it("should word a stale expect on an absent attribute without an event", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "note-zod-only.owner", to: "lead", expect: "lead" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("stale");
      expect(result.text).toContain("op 1 set note-zod-only.owner: is absent, expected lead");
    });

    it("should refuse a set path without an attribute", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "task-LFE", to: "done" }] }, depsFor(tree));

      expect(result).toMatchObject({ status: "refused" });
      expect(result.text).toContain("op 1 set task-LFE: name an attribute as <ref>.<attribute>");
    });

    it("should refuse an agent-written hash and name the op", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            {
              set: "ev-contract-tests.locator",
              to: { uri: "ci/runs/4822", hash: "file:sha256:" + "a".repeat(64) },
            },
          ],
        },
        depsFor(tree),
      );

      expect(result.status).toBe("refused");
      expect(result.text).toContain("op 1 set ev-contract-tests.locator: evidence is written as a uri alone; the tools fill in any hash");
    });
  });

  describe("receipt hashes", () => {
    it("should fill in a tagged whole-file hash for a locator citing a state file", () => {
      const tree = createStateTree();

      stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "ev-contract-tests.locator", to: { uri: "decisions.mdcx" } }] },
        depsFor(tree),
      );

      expect(tree.read(state)).toMatch(/locator: \{ hash: file:sha256:[a-f0-9]{64}, uri: decisions\.mdcx \}/);
    });

    it("should leave a locator outside the state root as a uri alone", () => {
      const tree = createStateTree();

      stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "ev-contract-tests.locator", to: { uri: "https://example.com/run/1" } }] },
        depsFor(tree),
      );

      expect(tree.read(state)).toContain("locator: { uri: https://example.com/run/1 }");
    });

    it("should leave a locator citing a missing node as a uri alone", () => {
      const tree = createStateTree();

      stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "ev-contract-tests.locator", to: { uri: "state.mdcx#task-NONE" } }] },
        depsFor(tree),
      );

      expect(tree.read(state)).toContain("locator: { uri: state.mdcx#task-NONE }");
    });
  });

  describe("replace", () => {
    it("should replace the one occurrence in the node's text", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ replace: "task-LFE.body", old: "Define the contract.", new: "Define the typed contract." }] },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(result.text).toContain("task-LFE text edited");
      expect(tree.read(state)).toContain("  Define the typed contract.\n");
    });

    it("should refuse text that matches nothing as stale with the current text", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ replace: "task-LFE", old: "Draft the contract", new: "x" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("stale");
      expect(result.text).toBe(
        [
          "stale · nothing written",
          "op 1 replace task-LFE: 'Draft the contract' matches nothing",
          "  (changed by event-7-2 at 2026-12-06 09:00)",
          "task-LFE · done · Define the contract",
          "Define the contract.",
        ].join("\n"),
      );
    });

    it("should refuse text that matches twice", () => {
      const tree = createStateTree();

      tree.write(state, tree.read(state).replace("  Define the contract.\n", "  Define the contract. Define the contract.\n"));

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ replace: "task-LFE", old: "Define the contract", new: "x" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("refused");
      expect(result.text).toContain("op 1 replace task-LFE: 'Define the contract' matches more than once; quote more of the text");
    });
  });

  describe("insert, append and remove", () => {
    const note = { type: "note", ref: "note-json", attrs: { topic: "decision", at: "2026-12-13T09:00:00Z", by: "user" }, body: "JSON Schema stays out." };

    it("should insert a node after a ref", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ insert: note, after: "note-zod-only" }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(result.text).toContain("+note-json");
      expect(tree.read(state)).toContain(
        "Zod is the only schema.\n\n:: state:note { at: 2026-12-13T09:00:00Z, by: user, topic: decision } #note-json\n  JSON Schema stays out.\n",
      );
    });

    it("should insert a node before a ref", () => {
      const tree = createStateTree();

      stateUpdate(tree.root, { stream: WORK, ops: [{ insert: note, before: "note-zod-only" }] }, depsFor(tree));

      expect(tree.read(state).indexOf("#note-json")).toBeLessThan(tree.read(state).indexOf("#note-zod-only"));
    });

    it("should refuse an insert that names no place", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ insert: note }] }, depsFor(tree));

      expect(result.text).toContain("op 1 insert note-json: name before or after");
    });

    it("should refuse an insert whose ref is taken", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ insert: { ...note, ref: "note-zod-only" }, after: "task-JSN" }] }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: "refused · nothing written\nop 1 insert note-zod-only: note-zod-only already exists" });
    });

    it("should refuse a node the library cannot write, naming the op and the document", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ insert: { ...note, ref: "Bad Ref" }, after: "task-JSN" }] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toMatch(/^refused · nothing written\nop 1 insert Bad Ref: .+ \(works\/atlas-billing\/state\.mdcx\)$/);
    });

    it("should append a node at the end of the document", () => {
      const tree = createStateTree();

      stateUpdate(tree.root, { stream: WORK, ops: [{ append: note }] }, depsFor(tree));

      expect(tree.read(state).trimEnd().endsWith("JSON Schema stays out.")).toBe(true);
    });

    it("should append a node at the end of a section", () => {
      const tree = createStateTree();

      stateUpdate(tree.root, { stream: WORK, ops: [{ append: { ...note, ref: "note-more" }, section: "Evidence" }] }, depsFor(tree));

      const source = tree.read(state);

      expect(source.indexOf("#note-more")).toBeGreaterThan(source.indexOf("#ev-contract-tests"));
      expect(source.indexOf("#note-more")).toBeLessThan(source.indexOf("## Tasks"));
    });

    it("should refuse an append to a section that does not exist, naming the headings", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ append: note, section: "Notes" }] }, depsFor(tree));

      expect(result.status).toBe("not_found");
      expect(result.text).toContain("op 1 append note-json: no section 'Notes'. Headings: Typed state contract, Evidence, Tasks");
    });

    it("should name the node shape when an attribute takes a name the node itself carries", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ doc: "journal", append: { type: "event", ref: "event-8-1", attrs: { kind: "note", summary: "Probe" }, body: "Probe" } }] },
        depsFor(tree),
      );

      expect(result.status).toBe("refused");
      expect(result.text.split("\n")[1]).toMatch(/^op 1 append event-8-1: kind names the node, not an attribute; send \{type: "event", ref: "event-8-1", attrs: \{…\}, body: "…"\} with state:event attributes: [a-zA-Z, ]*\beventType\b/);
    });

    it("should remove a node and ask for the nodes citing it", () => {
      const tree = createStateTree();
      const citer: CitingNode = { path: state, ref: "task-JSN", type: "state:task", cites: "task-LFE", depth: 1, key: `${state}#task-JSN` };
      const deps = depsFor(tree, { citers: [citer] });

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ remove: "note-zod-only" }] }, deps);

      expect(result.status).toBe("ok");
      expect(result.text).toContain("-note-zod-only");
      expect(result.text).toContain("cited by: state.mdcx#task-JSN (cites task-LFE)");
      expect(deps.asked).toEqual([[{ path: state, ref: "note-zod-only" }]]);
      expect(tree.read(state)).not.toContain("#note-zod-only");
    });

    it("should trace the citers of a status change, leaving journal events out of the listing", () => {
      const tree = createStateTree();
      const citers: CitingNode[] = [
        { path: state, ref: "ev-contract-tests", type: "state:evidence", cites: "task-LFE", depth: 1, key: `${state}#ev-contract-tests` },
        { path: journal, ref: "event-7-2", type: "state:event", cites: "task-LFE", depth: 1, key: `${journal}#event-7-2` },
      ];
      const deps = depsFor(tree, { citers });

      const result = stateUpdate(tree.root, { stream: WORK, dryRun: true, ops: [{ set: "task-LFE.status", to: "working" }] }, deps);

      expect(result.status).toBe("dry_run");
      expect(deps.asked).toEqual([[{ path: state, ref: "task-LFE" }]]);
      expect(result.text.split("\n").filter((line) => line.startsWith("cited by"))).toEqual(["cited by: state.mdcx#ev-contract-tests (cites task-LFE)"]);
    });

    it("should count the citers past three, naming the first three", () => {
      const tree = createStateTree();
      const citers = ["task-A", "task-B", "task-C", "task-D"].map((ref): CitingNode => ({ path: state, ref, type: "state:task", cites: "note-zod-only", depth: 1, key: `${state}#${ref}` }));

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ remove: "note-zod-only" }] }, depsFor(tree, { citers }));

      expect(result.text.split("\n").filter((line) => line.startsWith("cited by"))).toEqual(["cited by: 4 (state.mdcx#task-A, state.mdcx#task-B, state.mdcx#task-C, …)"]);
    });

    it("should name a citing node by its ref, else its heading, else its document, saying how many links away it is", () => {
      const tree = createStateTree();
      const citers: CitingNode[] = [
        { path: state, ref: "task-JSN", cites: "task-LFE", depth: 2, key: `${state}#task-JSN` },
        { path: state, section: "Tasks", cites: "task-LFE", depth: 1, at: ["children", 3], key: `${state}@children.3` },
        { path: `${work}/goal.mdcx`, cites: "task-LFE", depth: 1, key: `${work}/goal.mdcx@children.0` },
      ];

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "task-LFE.summary", to: "Define it" }] }, depsFor(tree, { citers }));

      expect(result.text.split("\n").filter((line) => line.startsWith("cited by"))).toEqual([
        "cited by: state.mdcx#task-JSN (cites task-LFE, 2 links away)",
        "cited by: state.mdcx § Tasks (cites task-LFE)",
        "cited by: goal.mdcx (cites task-LFE)",
      ]);
    });

    it("should let a failing trace throw rather than reply", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, {
        citing: () => {
          throw new Error("trace failed");
        },
      });

      expect(() => stateUpdate(tree.root, { stream: WORK, ops: [{ remove: "note-zod-only" }] }, deps)).toThrow("trace failed");
      expect(deps.writes).toEqual([]);
    });
  });

  describe("refusals", () => {
    it("should refuse a ref that does not exist and suggest the near one", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "task-LFX.status", to: "done" }] }, depsFor(tree));

      expect(result.status).toBe("not_found");
      expect(result.text).toBe("refused · nothing written\nop 1: task-LFX not found (did you mean task-LFE?)");
    });

    it("should refuse a missing ref without a suggestion when none is near", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ remove: "nothing-like-it" }] }, depsFor(tree));

      expect(result.text).toBe("refused · nothing written\nop 1: nothing-like-it not found");
    });

    it("should refuse an op the state model rejects and name it, writing nothing", () => {
      const tree = createStateTree();
      const before = tree.read(state);

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { set: "note-zod-only.topic", to: "dependency" },
            { set: "task-LFE.required", to: "yes" },
          ],
        },
        depsFor(tree),
      );

      expect(result.status).toBe("refused");
      expect(result.text).toMatch(/^refused · nothing written\nop 2 set task-LFE\.required: /);
      expect(tree.read(state)).toBe(before);
    });

    it("should refuse an op that breaks a cross-document invariant and name it", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "task-JSN.replacedBy", to: ["task-GON"] }] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toContain("op 1 set task-JSN.replacedBy: is replaced by missing task-GON");
    });

    it("should name the documents a removal leaves citing nothing", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ remove: "task-LFE" }] }, depsFor(tree));

      expect(result.text).toBe(
        [
          "refused · nothing written",
          "reviews/correctness.mdcx: works/atlas-billing/state.mdcx#task-LFE does not exist",
          "state/working.mdcx: works/atlas-billing/state.mdcx#task-LFE does not exist",
        ].join("\n"),
      );
    });

    it("should state an issue an op raises twice once", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ remove: "ev-contract-tests" }] }, depsFor(tree));

      expect(result.text).toBe(
        [
          "refused · nothing written",
          "op 1 remove ev-contract-tests: works/atlas-billing/state.mdcx#ev-contract-tests does not exist",
          "state/journal.mdcx#event-7-2: works/atlas-billing/state.mdcx#ev-contract-tests does not exist",
        ].join("\n"),
      );
    });

    it.each([
      ["plan", "plan changes only through essential:plan and state_stream approve-plan"],
      ["charter", "charter changes only through essential:plan and state_stream approve-plan"],
      ["history", "history is read-only"],
    ])("should refuse a write to %s, naming the route that owns it", (doc, route) => {
      const tree = createStateTree();

      tree.write(`${work}/plan.mdcx`, example("plan"));

      const result = stateUpdate(tree.root, { stream: WORK, doc, ops: [{ remove: "x" }] }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: `refused · ${route}` });
    });

    it("should refuse an op naming a refused document", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ doc: "charter", remove: "sc-1" }] }, depsFor(tree));

      expect(result.text).toBe("refused · charter changes only through essential:plan and state_stream approve-plan");
    });

    it("should refuse writes to a document that does not parse, citing its line", () => {
      const tree = createStateTree();

      tree.write(state, `${tree.read(state)}\n:: state:task {status: \n`);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ remove: "note-zod-only" }] }, depsFor(tree));

      expect(result.status).toBe("parse_error");
      expect(result.text).toMatch(/^works\/atlas-billing\/state\.mdcx does not parse at line \d+: .+; writes to it refused$/);
    });

    it("should refuse a path into another stream that is still legacy Markdown", () => {
      const tree = createStateTree();

      tree.write("works/old-stream/state.md", "# Old stream\n");

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ doc: "../old-stream/state", remove: "task-JSN" }] }, depsFor(tree));

      expect(result).toEqual({ status: "legacy_stream", text: expect.stringMatching(/^legacy Markdown stream: .*works\/old-stream\/state\.md/) });
    });

    it("should refuse an update without a stream", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { ops: [{ remove: "x" }] }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: "refused · pass stream: writes hold that stream's lease" });
    });

    it("should name the streams when the stream does not exist", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: "nope", ops: [{ remove: "x" }] }, depsFor(tree));

      expect(result).toEqual({ status: "not_found", text: "no stream 'nope'. Streams: atlas-billing" });
    });

    it("should refuse an empty op list", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [] }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: "refused · no ops" });
    });

    it("should refuse an unknown op", () => {
      const tree = createStateTree();

      const op: object = { frobnicate: "x" };

      const result = stateUpdate(tree.root, { stream: WORK, ops: [op as UpdateOp] }, depsFor(tree));

      expect(result.text).toBe("refused · nothing written\nop 1: unsupported op; ops: set, replace, insert, append, remove, create, finish, start, record. See essential:references/state-tools.md");
    });

    it("should name a document that does not exist", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, doc: "discovery", ops: [{ remove: "x" }] }, depsFor(tree));

      expect(result.status).toBe("not_found");
      expect(result.text).toBe('no discovery document; start it with {create: "discovery", attrs: {…}, nodes: […]}');
    });

    it("should refuse a kind with several documents when no slug picks one", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, doc: "decision", ops: [{ remove: "x" }] }, depsFor(tree));

      expect(result.status).toBe("not_found");
      expect(result.text).toBe("decision names several documents; pass slug: json-schema, zod-only");
    });

    it("should refuse a legacy Markdown stream", () => {
      const tree = createStateTree();

      tree.write("works/old-stream/state.md", "# Old\n");

      const result = stateUpdate(tree.root, { stream: "old-stream", ops: [{ remove: "x" }] }, depsFor(tree));

      expect(result.status).toBe("legacy_stream");
      expect(result.text).toMatch(/^legacy Markdown stream: /);
    });

    it("should write a document past the size limit and warn with its path and size", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ doc: "unresolved", append: bigQuestion }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(tree.read(unresolved)).toContain("#q-3");
      expect(warned(result.warning, "state/unresolved.mdcx")).toBe(Buffer.byteLength(tree.read(unresolved)));
    });

    it.each([
      ["a review area", "reviews/correctness", "reviews/correctness.mdcx", "finding-unbound-locator", "Locators now require a revision or hash."],
      ["the discovery ledger", "discovery", "state/discovery.mdcx", "obs-template-literal-holes", "Template literal number holes accept -1 and 01."],
    ])("should advise %s past the size limit differently from an ordinary document", (_, doc, path, ref, body) => {
      const tree = createStateTree();
      // what a warning says once its path and size are dropped
      const advice = (warning: string | undefined): string => (warning ?? "").replace(/^\S+ is [\d,]+ bytes/, "");
      const ordinary = stateUpdate(tree.root, { stream: WORK, ops: [{ doc: "unresolved", append: bigQuestion }] }, depsFor(tree));

      if (!existsSync(join(tree.root, work, path))) tree.write(`${work}/${path}`, example("discovery"));

      const result = stateUpdate(tree.root, { stream: WORK, doc, ops: [{ replace: ref, old: body, new: "x".repeat(17_000) }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(warned(result.warning, path)).toBe(Buffer.byteLength(tree.read(`${work}/${path}`)));
      expect(advice(result.warning)).not.toBe(advice(ordinary.warning));
    });

    it.each<[string, number, string, UpdateOp]>([
      ["the task registry", 70_000, state, { replace: "task-LFE", old: "Define the contract.", new: "x".repeat(70_000) }],
      ["working memory", 17_000, `${work}/state/working.mdcx`, { doc: "working", set: "@focus", to: "y".repeat(17_000) }],
      ["a root index", 70_000, "journals.mdcx", { doc: "journals.mdcx", replace: "journal-2026-12-01-state-lease", old: "One writer per stream.", new: "x".repeat(70_000) }],
    ])("should write %s of over %d bytes, past the size limit it is exempt from, without a warning", (_, size, path, op) => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [op] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(Buffer.byteLength(tree.read(path))).toBeGreaterThan(size);
      expect(result.text.split("\n")[0]).toMatch(/\.mdcx [\d,]+ bytes$/);
      expect(result.warning).toBeUndefined();
    });

    it("should warn by bytes about an agent memory within its line limit but past the size limit", () => {
      const tree = createStateTree();
      const path = "memories/tech-lead/MEMORY.mdcx";

      tree.write(path, example("memory"));

      const append = { type: "fact", ref: "fact-n1", attrs: { evidence: "x", lastVerified: "2026-12-13", appliesTo: "x" }, body: "y".repeat(17_000) };
      const result = stateUpdate(tree.root, { stream: WORK, doc: "memory", agent: "tech-lead", ops: [{ append }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(tree.read(path).split("\n").length).toBeLessThan(150);
      expect(warned(result.warning, path)).toBe(Buffer.byteLength(tree.read(path)));
    });

    it("should warn once, by lines, about an agent memory past both its line and size limits", () => {
      const tree = createStateTree();
      const path = "memories/tech-lead/MEMORY.mdcx";

      const fact = (index: number): string => `:: state:fact {evidence: x, lastVerified: 2026-12-13, appliesTo: x} #fact-n${index}\n  ${"y".repeat(400)}\n`;
      const facts = Array.from({ length: 44 }, (_, index) => fact(index));

      tree.write(path, [example("memory").replace(/\n$/, ""), ...facts].join("\n"));

      const append = { type: "fact", ref: "fact-n44", attrs: { evidence: "x", lastVerified: "2026-12-13", appliesTo: "x" }, body: "Fact." };
      const result = stateUpdate(tree.root, { stream: WORK, doc: "memory", agent: "tech-lead", ops: [{ append }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(Buffer.byteLength(tree.read(path))).toBeGreaterThan(16_384);
      expect(warned(result.warning, path, "lines")).toBe(tree.read(path).replace(/\n$/, "").split("\n").length);
      expect(warned(result.warning, path)).toBeUndefined();
    });
  });

  describe("ledgers", () => {
    const approvals = `${work}/approvals.mdcx`;

    /**
     * an approval request naming a subject
     * @param uri the subject's uri, relative to approvals.mdcx
     * @param state the node's state
     * @returns the node
     */
    const request = (uri: string, state = "requested"): NodeInput => ({
      type: "approval",
      ref: "approval-new-1",
      attrs: {
        state,
        subject: { uri },
        approver: "../../actors.mdcx#owner",
        requestedBy: "../../actors.mdcx#tech-lead",
        requestedAt: "2026-12-13T09:00:00Z",
        scope: "The whole file",
      },
    });
    const reviewer: NodeInput = { type: "actor", ref: "reviewer", attrs: { party: "agent", capability: "coding:code-quality-critic", role: "Reviewer" }, body: "Reviews changed code." };

    it("should append an approval of a file that is neither a plan nor a charter", () => {
      const tree = createStateTree();
      const before = tree.read(approvals);

      const result = stateUpdate(tree.root, { stream: WORK, doc: "approvals", ops: [{ append: request("decisions/zod-only.mdcx") }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(tree.read(approvals).startsWith(before.replace(/\n$/, ""))).toBe(true);
      expect(attributesOf(tree.read(approvals), "approval-new-1")).toMatchObject({ state: "requested", subject: { uri: "decisions/zod-only.mdcx", hash: expect.stringMatching(/^file:sha256:[0-9a-f]{64}$/) } });
    });

    it("should append an actor and stamp the actors' update time", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, doc: "actors", ops: [{ append: reviewer }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(tree.read("actors.mdcx")).toContain("#reviewer");
      expect(tree.read("actors.mdcx")).toContain("updated: 2026-12-13T10:00:00Z");
    });

    it.each<[string, string, UpdateOp]>([
      ["approvals", "set", { set: "approval-plan-1.scope", to: "Less" }],
      ["approvals", "set", { set: "@workId", to: "other" }],
      ["approvals", "replace", { replace: "approval-plan-1", old: "Plan revision 1", new: "Plan revision 2" }],
      ["approvals", "remove", { remove: "approval-plan-1-request" }],
      ["approvals", "insert", { insert: { type: "approval", ref: "approval-new-1", attrs: {} }, before: "approval-plan-1" }],
      ["approvals", "append", { append: { type: "approval", ref: "approval-new-1", attrs: {} }, section: "Approvals" }],
      ["actors", "set", { set: "owner.name", to: "Someone else" }],
    ])("should refuse a %s op that %ss what is recorded", (doc, _, op) => {
      const tree = createStateTree();
      const before = tree.read(doc === "actors" ? "actors.mdcx" : approvals);

      const result = stateUpdate(tree.root, { stream: WORK, doc, ops: [op] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toMatch(new RegExp(`^refused · nothing written\nop 1 .*: ${doc} only grows: append a new node at its end; an existing node, its body, and the front matter never change$`));
      expect(tree.read(doc === "actors" ? "actors.mdcx" : approvals)).toBe(before);
    });

    it.each([
      ["the stream's plan", "plan.mdcx"],
      ["the stream's charter", "goal.mdcx"],
      ["the charter through a dot segment", "./state/../goal.mdcx#sc-1"],
      ["another stream's plan", "../other-work/plan.mdcx"],
      ["another stream's charter, from the state root", "works/other-work/goal.mdcx"],
      ["an archived stream's charter", "../../archive/old-work/goal.mdcx"],
    ])("should refuse an approval of %s", (_, uri) => {
      const tree = createStateTree();
      const before = tree.read(approvals);

      const result = stateUpdate(tree.root, { stream: WORK, doc: "approvals", ops: [{ append: request(uri, "approved") }] }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: "refused · nothing written\nop 1 append approval-new-1: plan and charter approvals change only through state_stream approve-plan" });
      expect(tree.read(approvals)).toBe(before);
    });

    it.each([
      ["requested", request("plan.mdcx")],
      ["rejected", { type: "approval", ref: "approval-new-1", attrs: { state: "rejected", subject: { uri: "plan.mdcx" }, approver: "../../actors.mdcx#owner", decidedAt: "2026-12-13T09:00:00Z", reason: "Not this plan" } }],
      ["withdrawn", { type: "approval", ref: "approval-new-1", attrs: { state: "withdrawn", subject: { uri: "plan.mdcx" }, by: "../../actors.mdcx#owner", at: "2026-12-13T09:00:00Z", reason: "Approved too early" } }],
    ] as const)("should append a %s node for the stream's plan, so the user can retract an approval", (state, node) => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, doc: "approvals", ops: [{ append: node as NodeInput }] }, depsFor(tree));

      expect([result.status, attributesOf(tree.read(approvals), "approval-new-1").state]).toEqual(["ok", state]);
    });

    it("should refuse a legacy approval, which would approve whatever a migrated document's origin names", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, doc: "approvals", ops: [{ append: request("goal.md", "legacy") }] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toBe(
        "refused · nothing written\nop 1 append approval-new-1: a legacy approval records a migration, which the tools never run; append a requested, approved, rejected, or withdrawn node",
      );
    });
  });

  describe("lifecycle", () => {
    it.each([
      ["phase", { set: "@phase", to: "working" }],
      ["completion", { set: "completion.completedAt", to: "2026-12-14T00:00:00Z" }],
      ["completion", { replace: "completion", old: "a", new: "b" }],
      ["submission", { remove: "submission" }],
      ["completion", { append: { type: "completion", ref: "completion-2", attrs: {} } }],
      ["submission", { insert: { type: "state:submission", ref: "submission-2", attrs: {} }, after: "submission" }],
      ["parking", { append: { type: "parking", ref: "parking", attrs: {} } }],
    ] as const)("should refuse a generic op on the stream's %s", (touched, op) => {
      const tree = createStateTree();
      const before = tree.read(state);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [op as UpdateOp] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toMatch(new RegExp(`^refused · nothing written\nop 1 .*: a stream's ${touched} moves only through state_stream submit, complete, reopen, park, or unpark, or the first start of a planned stream$`));
      expect(tree.read(state)).toBe(before);
    });

    it("should still set the stream's other front matter", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "@nextOwner", to: "generalist-engineer" }] }, depsFor(tree));

      expect(result.status).toBe("ok");
    });
  });

  describe("approval summaries", () => {
    it.each([
      ["append", { doc: "journal", append: { type: "event", ref: "event-8-1", attrs: { at: "2026-12-14T00:00:00Z", actor: "main-agent", eventType: "revision", subject: WORK, summary: "Approved plan aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa (approval 0000000000000000)" } } }],
      ["set", { doc: "journal", set: "event-7-1.summary", to: "Approved plan aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa (approval 0000000000000000)" }],
      ["append with a zero-width space", { doc: "journal", append: { type: "event", ref: "event-8-1", attrs: { at: "2026-12-14T00:00:00Z", actor: "main-agent", eventType: "revision", subject: WORK, summary: "Appro\u200Bved plan aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa (approval 0000000000000000)" } } }],
    ] as const)("should refuse a journal %s carrying an approved-plan summary", (_, op) => {
      const tree = createStateTree();
      const before = tree.read(journal);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [op as UpdateOp] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toMatch(/: an approved-plan summary is journaled only by state_stream approve-plan$/);
      expect(tree.read(journal)).toBe(before);
    });
  });

  it("should journal a summary that only begins with the words approved plan", () => {
    const tree = createStateTree();

    const result = stateUpdate(tree.root, { stream: WORK, ops: [{ doc: "journal", set: "event-7-1.summary", to: "Approved plan reviewed; next: build" }] }, depsFor(tree));

    expect(result.status).toBe("ok");
  });

  describe("callers", () => {
    it("should refuse a call without a caller before touching disk", () => {
      const tree = createStateTree();
      const { caller: _, ...deps } = depsFor(tree);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "note-zod-only.topic", to: "dependency" }] }, deps as Partial<UpdateDeps> as UpdateDeps);

      expect(result).toEqual({ status: "refused", text: "refused · nothing written: no caller names who sends this write" });
    });

    it.each<[string, Partial<Parameters<typeof stateUpdate>[1]>, string]>([
      ["the stream", { ops: [{ set: "note-zod-only.topic", to: "dependency" }] }, "stream"],
      ["a finish", { ops: [{ finish: "task-JSN", evidence: [], summary: "Finished" }] }, "stream"],
      ["the approvals", { doc: "approvals", ops: [{ append: { type: "approval", ref: "approval-new-1", attrs: {} } }] }, "approvals"],
      ["the actors by path", { ops: [{ doc: "../../actors.mdcx", remove: "owner" }] }, "actors"],
      ["a new decision", { ops: [{ create: "decision", slug: "new", attrs: {} }] }, "decision"],
    ])("should refuse a subagent's write to %s", (_, call, kind) => {
      const tree = createStateTree();
      const before = tree.read(state);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [], ...call }, depsFor(tree, { caller: { role: "subagent", agent: "tech-lead" } }));

      expect(result).toEqual({ status: "refused", text: `refused · only the main agent writes ${kind}; return the result to the main agent` });
      expect(tree.read(state)).toBe(before);
    });
  });

  describe("agent memory without a stream", () => {
    const memory = "memories/tech-lead/MEMORY.mdcx";
    const fact: NodeInput = { type: "fact", ref: "fact-n1", attrs: { evidence: "x", lastVerified: "2026-12-13", appliesTo: "x" }, body: "Fact." };
    const subagent = { role: "subagent", agent: "tech-lead" } as const;

    /**
     * the dependencies of a memory call, whose lease and writer must never be asked
     * @param tree the state tree
     * @param overrides replaced collaborators
     * @returns the dependencies
     */
    const unleased = (tree: StateTree, overrides: Partial<UpdateDeps> = {}): ReturnType<typeof depsFor> => {
      const never = (): never => {
        throw new Error("a memory call asked for a lease");
      };

      return depsFor(tree, { lease: { status: never, renew: never }, ...overrides });
    };

    it("should let a subagent append to its own memory without a lease, leaving the stream as it was", () => {
      const tree = createStateTree();
      const before = tree.read(state);

      tree.write(memory, example("memory"));

      const deps = unleased(tree, { caller: subagent });
      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ append: fact }] }, deps);

      expect(result.status).toBe("ok");
      expect(result.text.split("\n")[0]).toMatch(/^ok · memories\/tech-lead\/MEMORY\.mdcx [\d,]+ of 16,384 bytes$/);
      expect(result.text).toContain("verified · memories/tech-lead/MEMORY.mdcx");
      expect(tree.read(memory)).toContain("#fact-n1");
      expect(tree.read(state)).toBe(before);
      expect(deps.writes).toEqual([]);
    });

    it("should create the memory and its folder when absent", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ create: "memory", attrs: {}, body: "# Tech lead memory", nodes: [fact] }] }, unleased(tree, { caller: subagent }));

      expect(result.status).toBe("ok");
      expect(tree.read(memory)).toMatch(/^---\n\{ kind: state, type: memory, agent: tech-lead, schema: essential\.state\/v1 \}\n---\n/);
      expect(tree.read(memory)).toContain("#fact-n1");
    });

    it("should write nothing and create no folder under a dry run", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { agent: "tech-lead", dryRun: true, ops: [{ create: "memory", attrs: {}, nodes: [fact] }] }, unleased(tree));

      expect(result.status).toBe("dry_run");
      expect(existsSync(join(tree.root, "memories/tech-lead"))).toBe(false);
    });

    it("should write past the line limit with a warning", () => {
      const tree = createStateTree();
      const line = (index: number): string => `:: state:fact {evidence: x, lastVerified: 2026-12-13, appliesTo: x} #fact-n${index}\n  Fact.\n`;

      // the 18-line example plus 44 three-line facts sits at the limit, so one more fact crosses it
      tree.write(memory, [example("memory").replace(/\n$/, ""), ...Array.from({ length: 44 }, (_, index) => line(index))].join("\n"));

      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ append: { ...fact, ref: "fact-n44" } }] }, unleased(tree));

      expect(result.status).toBe("ok");
      expect(tree.read(memory)).toContain("#fact-n44");
      expect(warned(result.warning, memory, "lines")).toBe(tree.read(memory).replace(/\n$/, "").split("\n").length);
    });

    it("should read the memory after the ops when no read names a document", () => {
      const tree = createStateTree();

      tree.write(memory, example("memory"));

      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ append: fact }], read: [{ ref: "fact-n1" }] }, unleased(tree));

      expect(result.status).toBe("ok");
      expect(result.text).toMatch(/## read 1\n[\s\S]*fact-n1[\s\S]*Fact\./);
    });

    it("should refuse as stale a memory that moved after the call read it", () => {
      const tree = createStateTree();

      tree.write(memory, example("memory"));

      const moved = example("memory").replace("2026-12-05, appliesTo", "2026-12-06, appliesTo");
      // the trace runs after the call read the memory and before it writes, as another session's write would land
      const deps = unleased(tree, {
        citing: () => {
          tree.write(memory, moved);

          return { nodes: [], unreadable: [] };
        },
      });
      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ set: "fact-versioned-imports.appliesTo", to: "Everything" }] }, deps);

      expect(result).toEqual({ status: "stale", text: "stale · nothing written\nmemories/tech-lead/MEMORY.mdcx changed since this call read it; read it again, then resend" });
      expect(tree.read(memory)).toBe(moved);
      expect(readdirSync(join(tree.root, "memories/tech-lead"))).toEqual(["MEMORY.mdcx"]);
    });

    it.each([
      ["the agent's folder", "memories/tech-lead"],
      ["the memories folder", "memories"],
      ["the memory file", "memories/tech-lead/MEMORY.mdcx"],
    ])("should refuse a memory reached through a symbolic link at %s", (_, link) => {
      const tree = createStateTree();
      const outside = mkdtempSync(join(tmpdir(), "memory-outside-"));
      const target = link.endsWith(".mdcx") ? join(outside, "MEMORY.mdcx") : outside;

      onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
      mkdirSync(join(outside, "tech-lead"), { recursive: true });

      for (const file of [join(outside, "MEMORY.mdcx"), join(outside, "tech-lead/MEMORY.mdcx")]) writeFileSync(file, example("memory"));

      mkdirSync(join(tree.root, link, ".."), { recursive: true });
      symlinkSync(target, join(tree.root, link));

      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ append: fact }] }, unleased(tree));

      expect(result).toEqual({ status: "refused", text: `refused · nothing written: ${link} is a symbolic link; a memory is written only inside the state root` });
      expect(readFileSync(join(outside, "MEMORY.mdcx"), "utf8")).toBe(example("memory"));
      expect(readFileSync(join(outside, "tech-lead/MEMORY.mdcx"), "utf8")).toBe(example("memory"));
    });

    it("should refuse a memory whose folder became a symbolic link after the call read it", () => {
      const tree = createStateTree();
      const outside = mkdtempSync(join(tmpdir(), "memory-outside-"));
      const folder = join(tree.root, "memories/tech-lead");

      onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
      tree.write(memory, example("memory"));
      writeFileSync(join(outside, "MEMORY.mdcx"), example("memory"));

      // the trace runs after the call read the memory and before it writes, as a swap racing the call would land
      const deps = unleased(tree, {
        caller: subagent,
        citing: () => {
          rmSync(folder, { recursive: true });
          symlinkSync(outside, folder);

          return { nodes: [], unreadable: [] };
        },
      });
      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ set: "fact-versioned-imports.appliesTo", to: "Everything" }] }, deps);

      expect(result).toEqual({ status: "refused", text: "refused · nothing written: memories/tech-lead is a symbolic link; a memory is written only inside the state root" });
      expect(readdirSync(outside)).toEqual(["MEMORY.mdcx"]);
      expect(readFileSync(join(outside, "MEMORY.mdcx"), "utf8")).toBe(example("memory"));
    });

    it.each([
      ["slug", { agent: "tech-lead", ops: [{ slug: "reviewer", append: fact }] }],
      ["memory path", { agent: "tech-lead", ops: [{ doc: "memories/reviewer/MEMORY.mdcx", append: fact }] }],
    ])("should refuse a memory whose %s names another agent than the call names", (source, input) => {
      const tree = createStateTree();

      tree.write(memory, example("memory"));

      const result = stateUpdate(tree.root, input, unleased(tree));

      expect(result).toEqual({ status: "refused", text: `refused · ${source} names agent reviewer but the call names agent tech-lead` });
      expect(tree.read(memory)).toBe(example("memory"));
    });

    it("should refuse a memory whose folder became a symbolic link as the replace began", () => {
      const tree = createStateTree();
      const outside = mkdtempSync(join(tmpdir(), "memory-outside-"));
      const folder = join(tree.root, "memories/tech-lead");
      const replace = vi.mocked(replaceFile).getMockImplementation() as typeof replaceFile;

      onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
      tree.write(memory, example("memory"));
      writeFileSync(join(outside, "MEMORY.mdcx"), example("memory"));

      // after every check outside the replace, so only its last look before the rename stands between the write and the link
      vi.mocked(replaceFile).mockImplementationOnce((...call) => {
        rmSync(folder, { recursive: true });
        symlinkSync(outside, folder);

        return replace(...call);
      });

      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ append: fact }] }, unleased(tree, { caller: subagent }));

      expect(result).toEqual({ status: "refused", text: "refused · nothing written: memories/tech-lead is a symbolic link; a memory is written only inside the state root" });
      expect(readdirSync(outside)).toEqual(["MEMORY.mdcx"]);
      expect(readFileSync(join(outside, "MEMORY.mdcx"), "utf8")).toBe(example("memory"));
    });

    it("should report where a memory landed when its folder became a symbolic link after the last look", () => {
      const tree = createStateTree();
      const outside = mkdtempSync(join(tmpdir(), "memory-outside-"));
      const folder = join(tree.root, "memories/tech-lead");
      const moved = join(outside, "tech-lead");
      const replace = vi.mocked(replaceFile).getMockImplementation() as typeof replaceFile;

      onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
      tree.write(memory, example("memory"));

      // the folder, temporary file included, moves outside the root and a link takes its place, so the rename follows it
      vi.mocked(replaceFile).mockImplementationOnce((target, text, options) =>
        replace(target, text, {
          ...options,
          unchanged: () => {
            const same = options?.unchanged?.() ?? true;

            renameSync(folder, moved);
            symlinkSync(moved, folder);

            return same;
          },
        }),
      );

      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ append: fact }] }, unleased(tree, { caller: subagent }));

      expect(result).toEqual({
        status: "write_failed",
        text: `write failed · the memory landed at ${realpathSync(join(moved, "MEMORY.mdcx"))}, not memories/tech-lead/MEMORY.mdcx under the state root; remove it there and resend`,
      });
    });

    it.each(["../tech-lead", "Tech-Lead", "tech-lead/..", ""])("should refuse the agent %j before touching disk", (agent) => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { agent, ops: [{ append: fact }] }, unleased(tree));

      expect(result).toEqual({ status: "refused", text: `refused · agent '${agent}' is not a slug (lowercase words joined by hyphens)` });
      expect(existsSync(join(tree.root, "memories"))).toBe(false);
    });

    it.each<[string, Parameters<typeof stateUpdate>[1]]>([
      ["another agent's memory", { agent: "reviewer", ops: [{ append: fact }] }],
      ["its own memory under a stream", { stream: WORK, doc: "memory", agent: "tech-lead", ops: [{ append: fact }] }],
    ])("should refuse a subagent's write to %s", (_, input) => {
      const tree = createStateTree();

      tree.write(memory, example("memory"));

      const result = stateUpdate(tree.root, input, unleased(tree, { caller: subagent }));

      expect(result).toEqual({ status: "refused", text: "refused · only the main agent writes memory; return the result to the main agent" });
      expect(tree.read(memory)).toBe(example("memory"));
    });

    it("should refuse a subagent's memory call that also writes the stream, naming the stream", () => {
      const tree = createStateTree();

      tree.write(memory, example("memory"));

      const result = stateUpdate(tree.root, { agent: "tech-lead", ops: [{ append: fact }, { doc: "stream", set: "note-zod-only.topic", to: "dependency" }] }, unleased(tree, { caller: subagent }));

      expect(result).toEqual({ status: "refused", text: "refused · only the main agent writes stream; return the result to the main agent" });
    });

    it.each<[string, Parameters<typeof stateUpdate>[1]]>([
      ["without a stream", { agent: "tech-lead", ops: [{ append: fact }, { doc: "stream", set: "note-zod-only.topic", to: "dependency" }] }],
      ["under a stream", { stream: WORK, agent: "tech-lead", ops: [{ doc: "memory", append: fact }, { set: "note-zod-only.topic", to: "dependency" }] }],
    ])("should refuse a call %s that writes memory beside another document", (_, input) => {
      const tree = createStateTree();
      const before = tree.read(state);

      tree.write(memory, example("memory"));

      const result = stateUpdate(tree.root, input, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: "refused · write memory in its own call" });
      expect(tree.read(memory)).toBe(example("memory"));
      expect(tree.read(state)).toBe(before);
    });
  });

  describe("guards", () => {
    it.each(["workId", "kind", "type", "schema", "stateRevision", "planRevision", "updated", "writtenUnder", "segments", "agent"])(
      "should refuse setting the engine-owned front-matter key %s",
      (key) => {
        const tree = createStateTree();

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: `@${key}`, to: "other" }] }, depsFor(tree));

        expect(result).toEqual({
          status: "refused",
          text: `refused · nothing written\nop 1 set @${key}: ${key} is written by the tools, never set by an op`,
        });
      },
    );

    it("should refuse setting a derived roll-up count", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, doc: "review", ops: [{ set: "correctness.open", to: 0 }] }, depsFor(tree));

      expect(result.text).toBe("refused · nothing written\nop 1 set correctness.open: open is written by the tools, never set by an op");
    });

    it.each(["..", "../..", "works/../..", "Atlas"])("should refuse the stream argument %s without touching disk", (stream) => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream, ops: [{ remove: "task-JSN" }] }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: `refused · stream '${stream}' is not a Work ID (lowercase words joined by hyphens)` });
    });

    it("should name an unknown document rather than a prototype key", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, doc: "toString", ops: [{ remove: "task-JSN" }] }, depsFor(tree));

      expect(result.status).toBe("not_found");
      expect(result.text).toMatch(/^unknown document 'toString'/);
    });

    it("should refuse an archived stream before reading any document", () => {
      const tree = createStateTree();

      tree.write("archive/old-work/state.mdcx", tree.read(state));

      const result = stateUpdate(tree.root, { stream: "archive/old-work", ops: [{ remove: "task-JSN" }] }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: "refused · old-work is archived; archived streams are read-only" });
    });

    it("should let expect null match an absent attribute", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "@blockedOn", to: "The vendor answers", expect: null }] }, depsFor(tree));

      expect(result.status, result.text).toBe("ok");
      expect(tree.read(state)).toMatch(/^blockedOn: The vendor answers$/m);
    });

    it.each([
      ["alone", [{ set: "task-JSN.status", to: "cancelled" }]],
      ["before an op that clears it as read", [{ set: "task-JSN.status", to: "cancelled" }, { set: "task-JSN.unblock", to: null, expect: "The vendor answers" }]],
      ["after an op that clears it", [{ set: "task-JSN.unblock", to: null }, { set: "task-JSN.status", to: "cancelled" }]],
    ] as const)("should clear a task's unblock condition with the status that ends it, %s", (_, ops) => {
      const tree = blockedTree();

      expect(attributesOf(tree.read(state), "task-JSN").unblock).toBe("The vendor answers");

      const result = stateUpdate(tree.root, { stream: WORK, ops }, depsFor(tree));

      expect(result.status, result.text).toBe("ok");
      expect(result.text.match(/task-JSN\.unblock → absent/g)).toHaveLength(1);
      expect(attributesOf(tree.read(state), "task-JSN")).toMatchObject({ status: "cancelled" });
      expect(attributesOf(tree.read(state), "task-JSN")).not.toHaveProperty("unblock");
    });

    it("should clear the unblock condition of a child document's task with the status that ends it", () => {
      const tree = createStateTree();
      const child = `works/${WORK}/state/task-LFE.mdcx`;

      tree.write(
        child,
        [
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
          "# Parser tasks",
          "",
          ":: state:task {status: blocked, unblock: The vendor answers, summary: Follow up, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Tech lead}} #task-LFE01",
          "",
        ].join("\n"),
      );

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ doc: "state/task-LFE", set: "task-LFE01.status", to: "planned" }] }, depsFor(tree));

      expect(result.status, result.text).toBe("ok");
      expect(attributesOf(tree.read(child), "task-LFE01")).toMatchObject({ status: "planned" });
      expect(attributesOf(tree.read(child), "task-LFE01")).not.toHaveProperty("unblock");
    });

    it.each([
      ["a stale op", { set: "task-LFE.summary", to: "New", expect: "Not what it says" }, "stale"],
      ["an invalid op", { set: "task-LFE.status", to: "nonsense" }, "refused"],
    ] as const)("should name %s after a status that ends a block, not the status", (_, op, status) => {
      const tree = blockedTree();
      const before = tree.read(state);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "task-JSN.status", to: "cancelled" }, op] }, depsFor(tree));

      expect(result.status).toBe(status);
      expect(result.text).toContain(`op 2 set ${op.set}`);
      expect(result.text).not.toContain("op 1");
      expect(tree.read(state)).toBe(before);
    });

    it.each([
      ["after", [{ set: "task-JSN.status", to: "cancelled" }, { set: "task-JSN.unblock", to: "The vendor confirms" }]],
      ["before", [{ set: "task-JSN.unblock", to: "The vendor confirms" }, { set: "task-JSN.status", to: "cancelled" }]],
    ] as const)("should refuse an unblock condition set %s the status that ends the block, dropping nothing", (_, ops) => {
      const tree = blockedTree();
      const before = tree.read(state);

      const result = stateUpdate(tree.root, { stream: WORK, ops }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toContain("unblock");
      expect(tree.read(state)).toBe(before);
    });

    it("should refuse more than 100 ops before parsing anything", () => {
      const tree = createStateTree();
      const ops = Array.from({ length: 101 }, () => ({ remove: "task-JSN" }));

      const result = stateUpdate(tree.root, { stream: WORK, ops }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: "refused · 101 ops; a call carries at most 100" });
    });

    it("should refuse a call whose input exceeds 256 KiB before parsing anything", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "@nextAction", to: "x".repeat(262_144) }] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toMatch(/^refused · the ops are [\d,]+ bytes; a call carries at most 262,144$/);
    });

    it("should accept a write that does not grow a document already over the limit, and say it is over", () => {
      const tree = createStateTree();

      tree.write(unresolved, `${tree.read(unresolved)}\n  ${"y".repeat(20_000)}\n`);

      const result = stateUpdate(tree.root, { stream: WORK, doc: "unresolved", ops: [{ set: "q-1.text", to: "Are HTML comments prose?" }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(result.text.split("\n")[0]).toMatch(/· state\/unresolved\.mdcx [\d,]+ of 16,384 bytes, [\d,]+ over$/);
      expect(warned(result.warning, "state/unresolved.mdcx")).toBe(Buffer.byteLength(tree.read(unresolved)));
    });
  });

  describe("bodies, hashes and the trace", () => {
    const note = { type: "note", ref: "note-json", attrs: { topic: "decision", at: "2026-12-13T09:00:00Z", by: "user" } };

    it("should write a body as Markdown, so the trace sees its links", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ append: { ...note, body: "See [the contract](state.mdcx#task-LFE), *as agreed*." } }] },
        depsFor(tree),
      );
      const written = tree.read(state);
      const links = select(parse(written), { node: "common:paragraph" }).flatMap((match) => match.references);

      expect(result.status).toBe("ok");
      expect(written).toContain("See [the contract](state.mdcx#task-LFE), *as agreed*.");
      expect(links).toContainEqual(expect.objectContaining({ ref: "task-LFE", document: "state.mdcx", via: "link" }));
    });

    it.each([
      [":: state:task {status: open} #task-EVL\n  Injected."],
      ["Text with :state:mark[x]{a: 1} inline."],
      ["---\nkind: state\n---\nBody."],
      ["Line\n;; #note-probe\nafter"],
      [":: state:note {at: \n  broken"],
    ])("should refuse a body that adds MDCX structure: %s", (body) => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ append: { ...note, body } }] }, depsFor(tree));

      expect(result).toEqual({
        status: "refused",
        text: "refused · nothing written\nop 1 append note-json: body is Markdown; MDCX annotations, custom blocks and front matter are refused; put such text in a code block",
      });
    });

    it("should write MDCX markers a body puts in a code block as text", () => {
      const tree = createStateTree();
      const body = "Log:\n\n```\n;; #note-probe\n:: state:note {at: \n```";

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ append: { ...note, body } }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain(";; #note-probe");
    });

    it("should leave out the hash of a link that escapes the state root, and say why", () => {
      const tree = createStateTree();

      symlinkSync("/etc/hosts", join(tree.root, work, "evil-link"));

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "ev-contract-tests.locator", to: { uri: "evil-link" } }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(result.text).toContain("ev-contract-tests.locator evil-link left without a hash: not a regular file inside the state root");
      expect(tree.read(state)).toMatch(/locator: \{ ?uri: evil-link ?\}/);
    });

    it("should name the documents the trace could not read", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, { unreadable: [`${work}/state/broken.mdcx`] });

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "task-LFE.summary", to: "Define it" }] }, deps);

      expect(result.text).toContain("citing trace could not read: state/broken.mdcx");
    });
  });

  describe("edges", () => {
    it("should say there are no streams when the root holds none", () => {
      const tree = createStateTree();

      rmSync(join(tree.root, "works"), { recursive: true, force: true });

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ remove: "task-JSN" }] }, depsFor(tree));

      expect(result).toEqual({ status: "not_found", text: `no stream '${WORK}'. Streams: none` });
    });

    it("should refuse expect null on an attribute that holds a value", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "note-zod-only.topic", to: "risk", expect: null }] }, depsFor(tree));

      expect(result.status).toBe("stale");
      expect(result.text).toContain("op 1 set note-zod-only.topic: is decision, expected null");
    });

    it("should refuse a stale front-matter expect without naming a node", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "@nextAction", to: "Ship", expect: "Wait" }] }, depsFor(tree));

      expect(result.status).toBe("stale");
      expect(result.text.split("\n").slice(0, 2)).toEqual(["stale · nothing written", expect.stringMatching(/^op 1 set @nextAction: is .+, expected Wait$/)]);
    });

    it("should validate an inserted node that has no attributes", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ append: { type: "note", ref: "note-bare", body: "Bare." } }] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toMatch(/^refused · nothing written\nop 1 append note-bare: /);
    });

    it("should skip the hash of a node a later op removed", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { doc: "evidence-log", append: { type: "evidence", ref: "ev-brief", attrs: { summary: "Brief", locator: { uri: "../state.mdcx#task-LFE" }, inputs: [{ uri: "../state.mdcx" }] } } },
            { doc: "state/001-evidence.mdcx", remove: "ev-brief" },
          ],
        },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(tree.read(`${work}/state/001-evidence.mdcx`)).not.toContain("#ev-brief");
    });

    it("should leave the roll-up alone when the stream has no review.mdcx", () => {
      const tree = createStateTree();

      rmSync(join(tree.root, work, "review.mdcx"));

      const result = stateUpdate(
        tree.root,
        { stream: WORK, doc: "review-area", slug: "correctness", ops: [{ set: "finding-cross-entity.status", to: "deferred" }] },
        depsFor(tree),
      );

      expect(result.status, result.text).toBe("ok");
      expect(result.text).not.toContain("review.mdcx rebuilt");
    });

    it("should name an added node that breaks a cross-document invariant", () => {
      const tree = createStateTree();
      const task = { status: "superseded", summary: "Old", targets: [], dependsOn: [], required: false, acceptance: [], owner: { role: "Tech lead" }, reason: "Gone", replacedBy: ["task-GON"] };

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ insert: { type: "task", ref: "task-OLD", attrs: task }, after: "task-JSN" }] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text).toContain("op 1 add task-OLD: is replaced by missing task-GON");
    });

    it("should leave every byte outside the splice of a real-sized document as written", () => {
      const tree = createStateTree();
      const filler = Array.from(
        { length: 300 },
        (_, index) =>
          `:: state:note {topic: evidence, at: 2026-12-05T18:00:00Z, by: user} #note-fill-${index + 1}\n  Line one of note ${index + 1}, with *emphasis* and \`code\`.\n  Line two keeps going [with a link](https://example.com/${index}).\n\n  - a list item\n  - another item\n`,
      ).join("\n");
      const large = tree.read(state).replace(":: state:submission", `${filler}\n:: state:submission`);

      tree.write(state, large);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "note-zod-only.topic", to: "risk" }] }, depsFor(tree));

      expect(Buffer.byteLength(large)).toBeGreaterThan(70_000);
      expect(result.status).toBe("ok");
      expect(tree.read(state)).toBe(
        large
          .replace("{topic: decision, at: 2026-12-05T18:00:00Z, by: user} #note-zod-only", "{topic: risk, at: 2026-12-05T18:00:00Z, by: user} #note-zod-only")
          .replace("stateRevision: 7", "stateRevision: 8")
          .replace("updated: 2026-12-05T23:50:47Z", "updated: 2026-12-13T10:00:00Z"),
      );
    });
  });

  describe("atomicity and the lease", () => {
    const twoDocuments = [
      { set: "note-zod-only.topic", to: "dependency" },
      { doc: "journal", append: { type: "event", ref: "event-8-1", attrs: { at: "2026-12-13T10:00:00Z", actor: "tech-lead", capability: "essential:takeover", eventType: "decision", subject: "note-zod-only", summary: "Recast as a dependency" } } },
    ] as const;

    it("should preview a dry run without writing or taking the lease", () => {
      const tree = createStateTree();
      const before = [tree.read(state), tree.read(journal)];
      let leased = false;
      const deps = depsFor(tree, {
        lease: {
          status: () => {
            leased = true;

            return held();
          },
          renew: () => held(),
        },
      });

      const result = stateUpdate(tree.root, { stream: WORK, dryRun: true, ops: twoDocuments }, deps);

      expect(result.status).toBe("dry_run");
      expect(result.text.split("\n")[0]).toMatch(/^dry run · would write · atlas-billing state r8 · state\.mdcx [\d,]+ bytes$/);
      expect(result.text).toContain("journal +event-8-1");
      expect(result.text).not.toContain("verified");
      expect([tree.read(state), tree.read(journal)]).toEqual(before);
      expect(deps.writes).toEqual([]);
      expect(leased).toBe(false);
    });

    it("should roll back the first document when the second write fails", () => {
      const tree = createStateTree();
      const before = [tree.read(state), tree.read(journal)];
      const deps = depsFor(tree, {
        fail: (operation) => (operation.path === state && !("restore" in operation) ? { status: "failed", detail: "EIO: rename failed" } : undefined),
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result).toEqual({ status: "write_failed", text: "write failed · nothing written: EIO: rename failed" });
      expect([tree.read(state), tree.read(journal)]).toEqual(before);
    });

    it("should restore, and not call stale, a document a failed write left partly written", () => {
      const tree = createStateTree();
      const before = [tree.read(state), tree.read(journal)];
      const deps = depsFor(tree, {
        fail: (operation) => {
          if (operation.path !== state || "remove" in operation || "restore" in operation) return undefined;

          tree.write(state, operation.content.slice(0, 200));

          return { status: "failed", detail: "EIO: copy failed midway" };
        },
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result).toEqual({ status: "write_failed", text: "write failed · nothing written: EIO: copy failed midway" });
      expect([tree.read(state), tree.read(journal)]).toEqual(before);
    });

    it("should name the documents a failed rollback could not restore, and label the reads as partly written state", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, {
        fail: (operation) => (operation.path === state || "restore" in operation ? { status: "failed", detail: "EIO" } : undefined),
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments, read: [{ ref: "task-LFE" }] }, deps);

      expect(result.status).toBe("write_failed");
      expect(result.text.split("\n")[0]).toBe(`write failed: EIO; restoring ${journal}: EIO; not restored: state/journal.mdcx`);
      expect(result.text).toContain("\n## read 1 (partly written state)\n");
    });

    it("should write nothing and reply lease_lost when the stream's lease is gone", () => {
      const tree = createStateTree();
      const status = vi.fn((_workId: string): LeaseGrant => ({ status: "lost", detail: "expired at 16:57" }));
      const deps = depsFor(tree, { lease: { status, renew: status } });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result).toEqual({ status: "lease_lost", text: "lease_lost · nothing written: expired at 16:57. Run state_stream lease ensure, then resend" });
      expect(status.mock.calls).toEqual([[WORK]]);
      expect(deps.writes).toEqual([]);
    });

    it("should refuse, writing nothing, when the stream changes between the check and the write", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, {
        lease: {
          status: () => {
            tree.write(journal, `${tree.read(journal)}\n:: state:event {at: \n`);

            return held();
          },
          renew: () => held(),
        },
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "note-zod-only.topic", to: "dependency" }] }, deps);

      expect(result.status).toBe("refused");
      expect(result.text).toMatch(/^refused · nothing written\nstate\/journal\.mdcx: /);
      expect(deps.writes).toEqual([]);
    });

    it("should renew a lease that would expire within the commit margin", () => {
      const tree = createStateTree();
      let renewed = false;
      const deps = depsFor(tree, {
        lease: {
          status: () => held(10_000),
          renew: () => {
            renewed = true;

            return held();
          },
        },
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result.status).toBe("ok");
      expect(renewed).toBe(true);
    });

    it("should write nothing when renewal leaves less than the commit margin", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, { lease: { status: () => held(10_000), renew: () => held(20_000) } });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result).toEqual({
        status: "lease_lost",
        text: "lease_lost · nothing written: the lease has 20 s left after renewal; a commit needs 60 s. Run state_stream lease ensure, then resend",
      });
      expect(deps.writes).toEqual([]);
    });

    it("should write nothing when renewal finds the lease gone", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, { lease: { status: () => held(10_000), renew: () => ({ status: "lost", detail: "taken over" }) } });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result.text).toBe("lease_lost · nothing written: taken over. Run state_stream lease ensure, then resend");
      expect(deps.writes).toEqual([]);
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY])("should write nothing when the lease reports %s ms left", (remainingMs) => {
      const tree = createStateTree();
      let renewed = false;
      const deps = depsFor(tree, {
        lease: {
          status: () => held(remainingMs),
          renew: () => {
            renewed = true;

            return held();
          },
        },
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result).toEqual({
        status: "lease_lost",
        text: `lease_lost · nothing written: the lease reports ${remainingMs} ms left, which is not a time. Run state_stream lease ensure, then resend`,
      });
      expect(renewed).toBe(false);
      expect(deps.writes).toEqual([]);
    });

    it("should write nothing when renewal reports a remaining time that is not a number", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, { lease: { status: () => held(10_000), renew: () => held(Number.NaN) } });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result.status).toBe("lease_lost");
      expect(deps.writes).toEqual([]);
    });

    it("should refuse as stale, writing nothing, when a document changed on disk after the call read it", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, {
        lease: {
          status: () => {
            tree.write(state, tree.read(state).replace("Define the contract.", "Define the contract now."));

            return held();
          },
          renew: () => held(),
        },
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "note-zod-only.topic", to: "dependency" }] }, deps);

      expect(result).toEqual({ status: "stale", text: "stale · nothing written\nstate.mdcx changed since this call read it; read it again, then resend" });
      expect(deps.writes).toEqual([]);
    });

    it("should check a document another session added before this call took the lease", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, {
        lease: {
          status: () => {
            tree.write(`${work}/decisions/half-written.mdcx`, "not a document");

            return { ...held(), isTaken: true };
          },
          renew: () => held(),
        },
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments }, deps);

      expect(result).toEqual({ status: "refused", text: expect.stringContaining("decisions/half-written.mdcx") });
      expect(deps.writes).toEqual([]);
    });

    it("should refuse as stale when another stream's session changed a shared root document", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, {
        lease: {
          status: () => {
            tree.write("journals.mdcx", tree.read("journals.mdcx").replace("One writer per stream.", "One writer per stream, always."));

            return held();
          },
          renew: () => held(),
        },
      });

      const result = stateUpdate(
        tree.root,
        { stream: WORK, doc: "journals.mdcx", ops: [{ replace: "journal-2026-12-01-state-lease", old: "One writer", new: "A single writer" }] },
        deps,
      );

      expect(result.status).toBe("stale");
      expect(result.text).toContain("journals.mdcx changed since this call read it");
    });

    describe("through the lease-verified writer", () => {
      const acquire = (tree: StateTree): string => {
        const completed = spawnSync(
          "/bin/bash",
          [resolve(import.meta.dirname, "../state-lease"), "acquire", "--work-dir", join(tree.root, work), "--capability", "pm", "--session", "s1"],
          { encoding: "utf8" },
        );

        expect(completed.status, completed.stderr).toBe(0);

        return (JSON.parse(completed.stdout) as { readonly token: string }).token;
      };
      const edited = { stream: WORK, doc: "journals.mdcx", ops: [{ replace: "journal-2026-12-01-state-lease", old: "One writer", new: "A single writer" }] };

      /**
       * the real writer, with a hook run before each write
       * @param tree the state root
       * @param before runs ahead of each write
       * @returns the dependencies
       */
      const realDeps = (tree: StateTree, before: (operation: StagedWrite | StagedRemoval) => void = () => undefined): UpdateDeps => {
        const token = acquire(tree);
        const grant = (): LeaseGrant => ({ status: "held", token, remainingMs: 1_800_000 });

        return {
          ...depsFor(tree),
          lease: { status: grant, renew: grant },
          writer: (workDirectory, held) => {
            const write = stateWriter(workDirectory, held);

            return (operation) => {
              before(operation);

              return write(operation);
            };
          },
        };
      };

      it("should append an actor and an approval under the lease", () => {
        const tree = createStateTree();
        const reviewer: NodeInput = { type: "actor", ref: "reviewer", attrs: { party: "agent", capability: "coding:code-quality-critic", role: "Reviewer" } };
        const request: NodeInput = {
          type: "approval",
          ref: "approval-new-1",
          attrs: { state: "requested", subject: { uri: "decisions/zod-only.mdcx" }, approver: "../../actors.mdcx#owner", requestedBy: "../../actors.mdcx#reviewer", requestedAt: "2026-12-13T09:00:00Z", scope: "The decision" },
        };

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ doc: "actors", append: reviewer }, { doc: "approvals", append: request }] }, realDeps(tree));

        expect(result.status, result.text).toBe("ok");
        expect(tree.read("actors.mdcx")).toContain("#reviewer");
        expect(tree.read(`${work}/approvals.mdcx`)).toContain("#approval-new-1");
      });

      it("should commit a shared root document whose bytes are as the call read them", () => {
        const tree = createStateTree();

        const result = stateUpdate(tree.root, edited, realDeps(tree));

        expect(result.status).toBe("ok");
        expect(tree.read("journals.mdcx")).toContain("A single writer per stream.");
        expect(tree.read(state)).toContain("stateRevision: 8");
      });

      it("should refuse as stale when another stream writes a shared root document between the check and the write", () => {
        const tree = createStateTree();
        const before = tree.read(state);
        const concurrent = tree.read("journals.mdcx").replace("One writer per stream.", "One writer per stream, always.");
        const deps = realDeps(tree, (operation) => {
          if (operation.path === "journals.mdcx" && !("restore" in operation)) tree.write("journals.mdcx", concurrent);
        });

        const result = stateUpdate(tree.root, edited, deps);

        expect(result).toEqual({ status: "stale", text: "stale · nothing written\njournals.mdcx changed since this call read it; read it again, then resend" });
        expect(tree.read("journals.mdcx")).toBe(concurrent);
        expect(tree.read(state)).toBe(before);
      });
    });

    it("should reply lease_lost when the lease is lost mid-write, and label the reads as partly written state", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, {
        fail: (operation) => (operation.path === state ? { status: "lease_lost", detail: "token mismatch" } : undefined),
      });

      const result = stateUpdate(tree.root, { stream: WORK, ops: twoDocuments, read: [{ ref: "task-LFE" }] }, deps);

      expect(result.status).toBe("lease_lost");
      expect(result.text.split("\n")[0]).toBe("lease_lost · incomplete write: wrote state/journal.mdcx before the lease was taken: token mismatch. Run state_stream check, then resend");
      expect(result.text).toContain("\n## read 1 (partly written state)\n");
    });

    it("should reply lease_lost with nothing written when the first write loses the lease", () => {
      const tree = createStateTree();
      const deps = depsFor(tree, { fail: () => ({ status: "lease_lost", detail: "expired" }) });

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "note-zod-only.topic", to: "dependency" }] }, deps);

      expect(result.text).toBe("lease_lost · nothing written: expired. Run state_stream lease ensure, then resend");
    });

    it("should default to the lease-verified writer for the held token", () => {
      const tree = createStateTree();
      const { writer: _writer, now: _now, ...deps } = depsFor(tree);

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "note-zod-only.topic", to: "dependency" }] }, deps);

      // no lease file exists in the fixture, so the writer refuses the token before writing
      expect(result).toEqual({ status: "lease_lost", text: expect.stringMatching(/^lease_lost · nothing written: /) });
    });
  });

  describe("derived documents", () => {
    /**
     * pads a journal source to just under the limit, so the next event is the one that does not fit
     * @param source the journal
     * @param run distinguishes the padding events of two journals
     * @returns the padded source
     */
    const padded = (source: string, run: number): string => {
      let result = source;

      for (let index = 1; Buffer.byteLength(result) < 16_384 - 100; index++) {
        result += `\n:: state:event {at: 2026-12-06T10:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-LFE, summary: Padding} #event-${run}-${index}\n`;
      }

      return result;
    };
    const event = (ref: string): { readonly type: string; readonly ref: string; readonly attrs: Readonly<Record<string, string>> } => ({
      type: "event",
      ref,
      attrs: { at: "2026-12-13T10:00:00Z", actor: "tech-lead", capability: "essential:takeover", eventType: "status", subject: "task-LFE", summary: "Rolled" },
    });

    it("should bump the stream revision when only a child document changes", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);

      const result = stateUpdate(tree.root, { stream: WORK, doc: "journal", ops: [{ append: event("event-8-1") }] }, deps);

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain("stateRevision: 8");
      expect(deps.writes).toEqual([journal, state]);
    });

    it("should accept a call that leaves an over-limit stream document to the engine's own writes", () => {
      const tree = createStateTree();

      tree.write(state, tree.read(state).replace("stateRevision: 7", "stateRevision: 99").replace("Define the contract.", `Define the contract. ${"y".repeat(20_000)}`));

      const result = stateUpdate(tree.root, { stream: WORK, doc: "journal", ops: [{ append: event("event-8-1") }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain("stateRevision: 100");
    });

    it("should hash a cited node as the call leaves it, whatever the op order", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { set: "ev-contract-tests.locator", to: { uri: "state.mdcx#task-LFE" } },
            { set: "task-LFE.summary", to: "Define the typed contract" },
          ],
        },
        depsFor(tree),
      );
      const recorded = /locator: \{ hash: (mdcx-c1:sha256:[a-f0-9]{64}), uri: state\.mdcx#task-LFE \}/.exec(tree.read(state))?.[1];
      const current = receiptHash(`${state}#task-LFE`, new TextEncoder().encode(tree.read(state)));

      expect(result.status).toBe("ok");
      expect(current).toEqual({ status: "hashed", hash: recorded });
    });

    it("should hash a chain of citations so each hash matches the node it cites", () => {
      const tree = createStateTree();

      legacyEvidence(tree, "ev-new");

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { set: "ev-contract-tests.locator", to: { uri: "state.mdcx#ev-new" } },
            { set: "ev-new.locator", to: { uri: "goal.mdcx" } },
            { set: "ev-new.inputs", to: [{ uri: "state.mdcx#task-LFE" }] },
          ],
        },
        depsFor(tree),
      );
      const written = tree.read(state);
      const locator = attributesOf(written, "ev-contract-tests").locator as { readonly hash?: string };

      expect(result.status).toBe("ok");
      expect(receiptHash(`${state}#ev-new`, new TextEncoder().encode(written))).toEqual({ status: "hashed", hash: locator.hash });
    });

    it("should leave out a whole-file hash of the document holding it, saying why once in a fill of two levels", () => {
      const tree = createStateTree();

      legacyEvidence(tree, "ev-new");

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { set: "ev-contract-tests.locator", to: { uri: "state.mdcx#ev-new" } },
            { set: "ev-new.locator", to: { uri: "state.mdcx" } },
            { set: "ev-new.inputs", to: [{ uri: "state.mdcx#task-LFE" }] },
          ],
        },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(result.text.split("\n").filter((line) => line === "ev-new.locator state.mdcx left without a hash: a document cannot hash itself")).toHaveLength(1);
      expect(attributesOf(tree.read(state), "ev-new").locator).toEqual({ uri: "state.mdcx" });
    });

    it("should leave out hashes that cite each other, naming only the cycle's members, and hash a locator that cites one from outside", () => {
      const tree = createStateTree();

      legacyEvidence(tree, "ev-a", "ev-b", "ev-tail");

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { set: "ev-a.locator", to: { uri: "state.mdcx#ev-b" } },
            { set: "ev-b.locator", to: { uri: "state.mdcx#ev-a" } },
            { set: "ev-tail.locator", to: { uri: "state.mdcx#ev-a" } },
          ],
        },
        depsFor(tree),
      );
      const written = tree.read(state);
      const tail = attributesOf(written, "ev-tail").locator as { readonly hash?: string };
      const lines = result.text.split("\n").filter((line) => line.includes("without a hash"));

      expect(result.status).toBe("ok");
      expect(receiptHash(`${state}#ev-a`, new TextEncoder().encode(written))).toEqual({ status: "hashed", hash: tail.hash });
      expect([attributesOf(written, "ev-a").locator, attributesOf(written, "ev-b").locator]).toEqual([{ uri: "state.mdcx#ev-b" }, { uri: "state.mdcx#ev-a" }]);
      expect(lines).toEqual([
        "ev-a.locator state.mdcx#ev-b left without a hash: what it cites cites it back",
        "ev-b.locator state.mdcx#ev-a left without a hash: what it cites cites it back",
      ]);
    });

    it("should fill the hashes of 40 locators in one more patch and one more parse, two that cite each other among them", () => {
      const tree = createStateTree();
      const refs = Array.from({ length: 40 }, (_, index) => `ev-g${index + 1}`);
      const evidence = refs.map((ref) => `:: state:evidence {summary: Generated ${ref}, locator: {uri: ci/runs/${ref}.json}, inputs: [{uri: ci/runs/0}]} #${ref}\n`).join("\n");
      const counted = (ops: readonly UpdateOp[]): { readonly status: string; readonly patches: number; readonly parses: number } => {
        const patched = vi.mocked(patch).mock.calls.length;
        const parsed = vi.mocked(parse).mock.calls.length;
        const { status } = stateUpdate(tree.root, { stream: WORK, dryRun: true, ops }, depsFor(tree));

        return { status, patches: vi.mocked(patch).mock.calls.length - patched, parses: vi.mocked(parse).mock.calls.length - parsed };
      };

      tree.write(state, tree.read(state).replace(":: state:submission", `${evidence}\n:: state:submission`));
      // the first call parses the stream's other documents, which later calls find decoded
      counted([{ set: "ev-g1.summary", to: "First" }]);

      const plain = counted(refs.map((ref) => ({ set: `${ref}.summary`, to: "G" })));
      const located = counted(refs.map((ref, index) => ({ set: `${ref}.locator`, to: { uri: index < 2 ? `state.mdcx#ev-g${2 - index}` : "state.mdcx#task-LFE" } })));

      expect(plain.status).toBe("dry_run");
      expect(located).toEqual({ status: "dry_run", patches: plain.patches + 1, parses: plain.parses + 1 });
    });

    it("should stamp the update time of every changed document whose root carries one", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, doc: "overview", ops: [{ set: "stream-atlas-billing.nextAction", to: "Ship the fixtures" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(tree.read("overview.mdcx")).toBe(
        edit("overview", "nextAction: Write the per-kind fixtures", "nextAction: Ship the fixtures").replace("updated: 2026-12-05T23:50:47Z", "updated: 2026-12-13T10:00:00Z"),
      );
    });

    it("should write a journal call whose events overflow one segment, warning with the segment's size", () => {
      const tree = createStateTree();
      // ten 2,400-byte summaries come to more than the 16,384 bytes one segment holds
      const ops = Array.from({ length: 10 }, (_, index) => {
        const added = event(`event-91-${index + 1}`);

        return { append: { ...added, attrs: { ...added.attrs, summary: "y".repeat(2_400) } } };
      });

      const result = stateUpdate(tree.root, { stream: WORK, doc: "journal", ops }, depsFor(tree));
      const segment = `${work}/state/001-journal.mdcx`;

      expect(result.status).toBe("ok");
      expect(tree.read(segment)).toContain("#event-91-10");
      expect(Buffer.byteLength(tree.read(segment))).toBeGreaterThan(16_384);
      expect(warned(result.warning, "state/001-journal.mdcx")).toBe(Buffer.byteLength(tree.read(segment)));
    });

    it("should keep a journal's new events in place when the call also edits an event, advising differently from a full segment", () => {
      const tree = createStateTree();
      // ten 2,400-byte summaries come to more than the 16,384 bytes one segment holds
      const appends = Array.from({ length: 10 }, (_, index) => {
        const added = event(`event-91-${index + 1}`);

        return { append: { ...added, attrs: { ...added.attrs, summary: "y".repeat(2_400) } } };
      });
      // what a warning says once its path and size are dropped
      const advice = (warning: string | undefined): string => (warning ?? "").replace(/^\S+ is [\d,]+ bytes/, "");
      const fresh = createStateTree();
      const rolled = stateUpdate(fresh.root, { stream: WORK, doc: "journal", dryRun: true, ops: appends }, depsFor(fresh));

      const result = stateUpdate(tree.root, { stream: WORK, doc: "journal", ops: [{ set: "event-7-1.summary", to: "Started the typed contract" }, ...appends] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(tree.read(journal)).toContain("Started the typed contract");
      expect(tree.read(journal)).toContain("#event-91-10");
      expect(warned(result.warning, "state/journal.mdcx")).toBe(Buffer.byteLength(tree.read(journal)));
      expect(advice(result.warning)).not.toBe(advice(rolled.warning));
    });

    it("should advise an edit to a journal already past the limit differently from new events kept beside an edit", () => {
      const tree = createStateTree();
      const appends = Array.from({ length: 10 }, (_, index) => {
        const added = event(`event-91-${index + 1}`);

        return { append: { ...added, attrs: { ...added.attrs, summary: "y".repeat(2_400) } } };
      });
      const advice = (warning: string | undefined): string => (warning ?? "").replace(/^\S+ is [\d,]+ bytes/, "");
      const mixed = stateUpdate(tree.root, { stream: WORK, doc: "journal", dryRun: true, ops: [{ set: "event-7-1.summary", to: "Started the typed contract" }, ...appends] }, depsFor(tree));

      // padding to just under the limit, then a 1,000-byte body on an existing event, leaves the journal over it
      tree.write(journal, padded(tree.read(journal), 9).replace("summary: Started the contract} #event-7-1\n", `summary: Started the contract} #event-7-1\n  ${"y".repeat(1_000)}\n`));

      const result = stateUpdate(tree.root, { stream: WORK, doc: "journal", ops: [{ set: "event-7-1.summary", to: "Started the typed contract" }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(warned(result.warning, "state/journal.mdcx")).toBe(Buffer.byteLength(tree.read(journal)));
      expect(advice(result.warning)).not.toBe(advice(mixed.warning));
    });

    it("should give two journals rolled in one call different segments", () => {
      const tree = createStateTree();
      const segment = edit("journal", "# Journal", "# Journal 1").replace(/\n:: state:event[\s\S]*$/, "\n");

      tree.write(journal, padded(edit("journal", "workId: atlas-billing", "workId: atlas-billing\nsegments: [001-journal.mdcx]"), 9));
      tree.write(`${work}/state/001-journal.mdcx`, padded(segment, 11));

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ doc: "journal", append: event("event-10-1") }, { doc: "state/journal.mdcx", append: event("event-10-2") }] },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(tree.read(`${work}/state/002-journal.mdcx`)).toContain("#event-10-1");
      expect(tree.read(`${work}/state/003-journal.mdcx`)).toContain("#event-10-2");
      expect(tree.read(journal)).toMatch(/^segments: \[ ?001-journal\.mdcx, 002-journal\.mdcx, 003-journal\.mdcx ?\]$/m);
    });

    it("should rebuild the review roll-up after a finding changes", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          doc: "reviews/correctness",
          ops: [{ set: "finding-cross-entity.status", to: "deferred" }],
        },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(result.text).toContain("review.mdcx rebuilt");
      expect(tree.read(`${work}/review.mdcx`)).toBe(
        edit("review", "open: 1, fixed: 1, acknowledged: 1, deferred: 0", "open: 0, fixed: 1, acknowledged: 1, deferred: 1").replace(
          "updated: 2026-12-06T08:00:00Z",
          "updated: 2026-12-13T10:00:00Z",
        ),
      );
    });

    it("should leave the roll-up alone when its counts still agree", () => {
      const tree = createStateTree();
      const before = tree.read(`${work}/review.mdcx`);

      stateUpdate(
        tree.root,
        { stream: WORK, doc: "reviews/correctness", ops: [{ replace: "finding-unbound-locator", old: "require", new: "need" }] },
        depsFor(tree),
      );

      expect(tree.read(`${work}/review.mdcx`)).toBe(before);
    });

    it("should roll a full journal into a new segment and link it from the index", () => {
      const tree = createStateTree();

      tree.write(journal, padded(tree.read(journal), 9));

      const result = stateUpdate(tree.root, { stream: WORK, doc: "journal", ops: [{ append: event("event-10-1") }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(result.text).toContain("journal rolled into state/001-journal.mdcx");
      expect(result.text.split("\n")[0]).toMatch(/ · state\/001-journal\.mdcx [\d,]+ of 16,384 bytes$/);
      expect(tree.read(journal)).toMatch(/^segments: \[ ?001-journal\.mdcx ?\]$/m);
      expect(tree.read(journal)).not.toContain("#event-10-1");
      expect(tree.read(`${work}/state/001-journal.mdcx`)).toContain("#event-10-1");
    });

    it("should append to the newest segment of a segmented journal", () => {
      const tree = createStateTree();
      const segment = edit("journal", "# Journal", "# Journal 2").replace(/\n:: state:event[\s\S]*$/, "\n");

      tree.write(journal, edit("journal", "workId: atlas-billing", "workId: atlas-billing\nsegments: [002-journal.mdcx]"));
      tree.write(`${work}/state/002-journal.mdcx`, segment);

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          doc: "journal",
          ops: [{ append: { type: "event", ref: "event-10-1", attrs: { at: "2026-12-13T10:00:00Z", actor: "tech-lead", capability: "essential:takeover", eventType: "status", subject: "task-LFE", summary: "Into the segment" } } }],
        },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(tree.read(`${work}/state/002-journal.mdcx`)).toContain("#event-10-1");
      expect(readdirSync(join(tree.root, work, "state")).filter((name) => name.endsWith("-journal.mdcx"))).toEqual(["002-journal.mdcx"]);
    });

    it("should roll a full segment into the next numbered one", () => {
      const tree = createStateTree();
      const segment = padded(edit("journal", "# Journal", "# Journal 2").replace(/\n:: state:event[\s\S]*$/, "\n"), 9);

      tree.write(journal, edit("journal", "workId: atlas-billing", "workId: atlas-billing\nsegments: [002-journal.mdcx]"));
      tree.write(`${work}/state/002-journal.mdcx`, segment);

      const result = stateUpdate(tree.root, { stream: WORK, doc: "journal", ops: [{ append: event("event-10-1") }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(result.text).toContain("journal rolled into state/003-journal.mdcx");
      expect(tree.read(journal)).toMatch(/^segments: \[ ?002-journal\.mdcx, 003-journal\.mdcx ?\]$/m);
      expect(tree.read(`${work}/state/002-journal.mdcx`)).toBe(segment);
      expect(tree.read(`${work}/state/003-journal.mdcx`)).toContain("#event-10-1");
    });
  });

  describe("create", () => {
    const record = {
      headline: "Pin Zod 4",
      owner: "Tech lead",
      created: "2026-12-13T10:00:00Z",
      provenance: ["Coordinator directive 2026-12-13"],
      status: "applied",
    };
    const created = `${work}/changes/zod-v4.mdcx`;
    const row: UpdateOp = { create: "record-index", slug: "changes", attrs: { records: "changes", lastReconciled: "2026-12-13T10:00:00Z" }, body: "# Changes", nodes: [{ type: "record-row", ref: "zod-v4", attrs: { path: "changes/zod-v4.mdcx" } }] };

    it("should create a document of a kind that has many files, index it, and bump the revision once", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ create: "change", slug: "zod-v4", attrs: record, body: "# Pin Zod 4\n\nThe contract pins Zod 4." }, row] },
        deps,
      );
      const written = tree.read(created);

      expect(result.status).toBe("ok");
      expect(result.text.split("\n")[1]).toBe("+changes/zod-v4.mdcx · +changes.mdcx");
      expect(written).toMatch(/^---\n\{ kind: state, type: change, /);
      expect(written).toContain("schema: essential.state/v1");
      expect(written).toContain("headline: Pin Zod 4");
      expect(written).toContain("# Pin Zod 4\n");
      expect(written).toContain("The contract pins Zod 4.");
      expect(deps.writes).toContain(created);
      expect(tree.read(state)).toContain("stateRevision: 8");
    });

    it("should let later ops of the call edit the document it creates", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { create: "change", slug: "zod-v4", attrs: record, body: "# Pin Zod 4" },
            { doc: "change", slug: "zod-v4", set: "@headline", to: "Pin Zod 4.1" },
            { doc: "changes/zod-v4.mdcx", set: "@status", to: "pending" },
            row,
          ],
        },
        depsFor(tree),
      );
      const written = tree.read(created);

      expect(result.status).toBe("ok");
      expect(written).toContain("headline: Pin Zod 4.1");
      expect(written).toContain("status: pending");
    });

    it("should create a document with state nodes, filling the hash of a locator they write", () => {
      const tree = createStateTree();
      const area = `${work}/reviews/security.mdcx`;
      const finding: NodeInput = {
        type: "finding",
        ref: "finding-lease",
        attrs: { severity: "P2", status: "open", summary: "The lease is unchecked", evidence: [{ summary: "Task", locator: { uri: "../state.mdcx#task-LFE" }, inputs: [{ uri: "../goal.mdcx" }] }] },
        body: "The commit trusts the lease.",
      };

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            {
              create: "review-area",
              slug: "security",
              attrs: {
                area: "security",
                reviewedAt: "2026-12-13T10:00:00Z",
                reviewedRevision: 7,
                reviewedTasks: ["../state.mdcx#task-LFE"],
                taskDefinitionHash: "1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0",
                reviewer: { identity: "coding:review-code", authority: "Delegated security review" },
              },
              body: "# Security",
              nodes: [finding],
            },
          ],
        },
        depsFor(tree),
      );
      const written = tree.read(area);
      const locator = (attributesOf(written, "finding-lease").evidence as readonly { readonly locator: { readonly hash?: string } }[])[0]?.locator;

      expect(result.status).toBe("ok");
      expect(written).toMatch(/:: state:finding \{[^\n]*\} #finding-lease\n(?: {2}:: common:\n)? {2}The commit trusts the lease\./);
      expect(receiptHash(`${state}#task-LFE`, new TextEncoder().encode(tree.read(state)))).toEqual({ status: "hashed", hash: locator?.hash });
    });

    it("should refuse a create that gives one ref twice", () => {
      const tree = createStateTree();
      const finding: NodeInput = { type: "finding", ref: "finding-a", attrs: { severity: "P2", status: "open", summary: "A" } };

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "review-area", slug: "security", attrs: {}, nodes: [finding, finding] }] }, depsFor(tree));

      expect(result.text.split("\n")[1]).toBe("op 1 create review-area security: finding-a is given twice");
    });

    describe("a single-file document", () => {
      const discovery = `${work}/state/discovery.mdcx`;
      const observation: NodeInput = { type: "observation", ref: "obs-e1", attrs: { observedAt: "2026-12-13T09:00:00Z" }, body: "The ledger starts here." };

      // each row lists the files the fixture links the document from, which go with it so its absence breaks no link
      it.each([
        ["discovery", "state/discovery.mdcx", {}, { nodes: [observation] }, []],
        ["plan-detail", "state/plan.mdcx", {}, { nodes: [{ type: "task-detail", ref: "task-LFE" }] }, []],
        ["working", "state/working.mdcx", { focus: "Discovery", handback: "Resume the ledger" }, {}, []],
        ["revisions", "state/revisions.mdcx", {}, { body: "# Revisions" }, []],
        ["approvals", "approvals.mdcx", {}, { body: "# Approvals" }, ["state/revisions.mdcx", "proposals/zod-only.mdcx", "changes/vendored-zod.mdcx"]],
      ] as const)("should start an absent %s at its declared path, readable back, under one revision and journaling nothing", (kind, file, attrs, content, linking) => {
        const tree = createStateTree();
        const events = tree.read(journal);

        for (const absent of [file, ...linking]) rmSync(join(tree.root, work, absent), { force: true });

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: kind, attrs, ...(content as { readonly body?: string; readonly nodes?: readonly NodeInput[] }) }] }, depsFor(tree));
        const written = tree.read(`${work}/${file}`);

        expect(result.status).toBe("ok");
        expect(result.text.split("\n")[1]).toBe(`+${file}`);
        expect(written.startsWith(`---\n{ kind: state, type: ${kind}, `)).toBe(true);
        expect(written).toContain("schema: essential.state/v1");
        expect(written).toContain("workId: atlas-billing");
        expect(tree.read(state)).toContain("stateRevision: 8");
        expect(tree.read(journal)).toBe(events);
        expect(stateRead(tree.root, { stream: WORK, doc: kind }).status).toBe("ok");
      });

      it("should write under the stream's lease, and nothing once it is lost", () => {
        const tree = createStateTree();
        const asked: string[] = [];
        const deps = depsFor(tree, {
          lease: {
            status: (workId) => {
              asked.push(workId);

              return { status: "lost", detail: "another session holds it" };
            },
            renew: () => held(),
          },
        });

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "discovery", attrs: {}, nodes: [observation] }] }, deps);

        expect(result.status).toBe("lease_lost");
        expect(asked).toEqual([WORK]);
        expect(existsSync(join(tree.root, discovery))).toBe(false);
      });

      it("should let later ops of the call append to the document it starts, by its kind or its path", () => {
        const tree = createStateTree();
        const second: NodeInput = { type: "observation", ref: "obs-e2", attrs: { observedAt: "2026-12-13T09:30:00Z" }, body: "A second finding." };
        const third: NodeInput = { type: "observation", ref: "obs-e3", attrs: { observedAt: "2026-12-13T09:45:00Z" }, body: "A third finding." };

        const result = stateUpdate(
          tree.root,
          { stream: WORK, ops: [{ create: "discovery", attrs: {}, body: "# Discovery" }, { doc: "discovery", append: second }, { doc: "state/discovery", append: third }] },
          depsFor(tree),
        );

        expect(result.status).toBe("ok");
        expect(tree.read(discovery)).toMatch(/# Discovery[\s\S]*#obs-e2[\s\S]*#obs-e3/);
      });

      it("should refuse to start a document that takes nodes with neither nodes nor a body, which no later append could grow", () => {
        const tree = createStateTree();

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "discovery", attrs: {} }] }, depsFor(tree));

        expect(result.status).toBe("refused");
        expect(result.text.split("\n")[1]).toBe("op 1 create discovery: discovery starts with its first nodes or a title body; a document holding neither takes no appended node");
        expect(existsSync(join(tree.root, discovery))).toBe(false);
      });

      it.each([
        ["its kind", { doc: "discovery" }, '{create: "discovery", attrs: {…}, nodes: […]}'],
        ["its path in the stream", { doc: "state/discovery" }, '{create: "discovery", attrs: {…}, nodes: […]}'],
        ["its path in the state root", { doc: `${work}/state/discovery` }, '{create: "discovery", attrs: {…}, nodes: […]}'],
        ["its kind and slug", { doc: "record-index", slug: "changes" }, '{create: "record-index", slug: "changes", attrs: {…}, nodes: […]}'],
      ])("should name the create that starts it when an op addresses it absent by %s", (_, target, hint) => {
        const tree = createStateTree();

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ ...target, append: observation }] }, depsFor(tree));

        expect(result.status).toBe("not_found");
        expect(result.text.endsWith(`; start it with ${hint}`)).toBe(true);
      });

      it("should name a create without nodes for an absent document that holds none", () => {
        const tree = createStateTree();

        rmSync(join(tree.root, work, "state/working.mdcx"));

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ doc: "working", set: "@focus", to: "Discovery" }] }, depsFor(tree));

        expect(result.status).toBe("not_found");
        expect(result.text.endsWith('; start it with {create: "working", attrs: {…}}')).toBe(true);
      });

      it.each([
        ["a document the tools open themselves", "state/journal.mdcx", { doc: "journal" }],
        ["a lifecycle-owned document", "goal.mdcx", { doc: "goal" }],
        ["a file of a kind that has many", undefined, { doc: "change", slug: "nope" }],
        ["a path that names no single-file kind", undefined, { doc: "state/nonsense" }],
      ])("should name no create for an absent %s", (_, removed, target) => {
        const tree = createStateTree();

        if (removed !== undefined) rmSync(join(tree.root, work, removed));

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ ...target, set: "@headline", to: "x" }] }, depsFor(tree));

        expect(result.status).toBe("not_found");
        expect(result.text).not.toContain("start it with");
      });

      it("should refuse to start an approvals ledger with a node an append to it refuses", () => {
        const tree = createStateTree();
        const ledger = join(tree.root, work, "approvals.mdcx");
        const approval: NodeInput = {
          type: "approval",
          ref: "approval-first",
          attrs: { state: "approved", subject: { uri: "plan.mdcx" }, approver: "../../actors.mdcx#owner", decidedAt: "2026-12-13T10:00:00Z" },
        };

        rmSync(ledger);

        const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "approvals", attrs: {}, nodes: [approval] }] }, depsFor(tree));

        expect(result.status).toBe("refused");
        expect(result.text.split("\n")[1]).toBe("op 1 create approvals: plan and charter approvals change only through state_stream approve-plan");
        expect(existsSync(ledger)).toBe(false);
      });
    });

    it.each([
      ["op 1 create change vendored-zod: changes/vendored-zod.mdcx already exists; edit it with doc: change, slug: vendored-zod", { create: "change", slug: "vendored-zod", attrs: record }],
      [
        "op 1 create decision zod-v4: decisions are written by decide, which records their event and runs the sweep an acceptance calls for; use {decide: <slug>, headline, decision, rationale, provenance}",
        { create: "decision", slug: "zod-v4", attrs: { ...record, status: "accepted" } },
      ],
      ["op 1 create change Zod V4: slug 'Zod V4' is not lowercase words joined by hyphens", { create: "change", slug: "Zod V4", attrs: record }],
      ["op 1 create change ../goal: slug '../goal' is not lowercase words joined by hyphens", { create: "change", slug: "../goal", attrs: record }],
      ["op 1 create change: name the new file with slug", { create: "change", attrs: record }],
      ["op 1 create unresolved more: unresolved has one file, state/unresolved.mdcx; create it without slug", { create: "unresolved", slug: "more", attrs: {} }],
      ["op 1 create unresolved: state/unresolved.mdcx already exists; edit it with doc: unresolved", { create: "unresolved", attrs: {} }],
      ["op 1 create record-index: record-index is one of proposals, changes, decisions, design; name it with slug", { create: "record-index", attrs: {} }],
      ["op 1 create environment: environment lives outside this stream's folder; create writes only under works/atlas-billing/", { create: "environment", attrs: {} }],
      ["op 1 create journal 009-journal: journal segments are opened by the tools when a journal fills", { create: "journal", slug: "009-journal", attrs: {} }],
      ["op 1 create nonsense x: unknown kind 'nonsense'", { create: "nonsense", slug: "x", attrs: {} }],
      ["op 1 create evidence-log 001-evidence: evidence segments and their index are opened by the tools when evidence is recorded", { create: "evidence-log", slug: "001-evidence", attrs: {} }],
      ["op 1 create memory someone-else: memory files live outside this stream's folder; create writes only under works/atlas-billing/", { create: "memory", slug: "someone-else", attrs: {} }],
    ] as const)("should refuse with %s", (line, op) => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [op as UpdateOp] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text.split("\n")[1]?.startsWith(line)).toBe(true);
    });

    it("should refuse a create that sets a key only the tools write", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "change", slug: "zod-v4", attrs: { ...record, workId: "other" } }] }, depsFor(tree));

      expect(result.text.split("\n")[1]).toBe("op 1 create change zod-v4: workId is written by the tools, never set by an op");
    });

    it("should name the node shape when a created node's attribute takes a name the node itself carries", () => {
      const tree = createStateTree();
      const finding: NodeInput = { type: "finding", ref: "finding-a", attrs: { ref: "x", severity: "P2", status: "open", summary: "A" } };

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "review-area", slug: "security", attrs: {}, nodes: [finding] }] }, depsFor(tree));

      expect(result.text.split("\n")[1]).toMatch(/^op 1 create review-area security: ref names the node, not an attribute; send \{type: "finding", ref: "finding-a", attrs: \{…\}, body: "…"\}/);
    });

    it("should refuse a create under a registry with no stateRevision rather than write one that is not a number", () => {
      const tree = createStateTree();

      tree.write(state, tree.read(state).replace(/^stateRevision: \d+\n/m, ""));

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "stream", slug: "ui", attrs: { role: "child", parentTask: "task-LFE" } }] }, depsFor(tree));

      expect(result.text.split("\n")[1]).toBe("op 1 create stream ui: state.mdcx has no stateRevision for the new document to be written under");
    });

    it.each([
      ["a parent task", "task-NOPE", [], "parentTask task-NOPE is not a task in state.mdcx; a child stream document refines a registry task"],
      ["a task", "task-LFE", [{ type: "task", ref: "task-NEW", attrs: {} }], "task-NEW is not a task in state.mdcx; a child stream document cannot introduce a task absent from the root registry"],
    ] as const)("should refuse a child stream document naming %s the registry lacks", (_, parentTask, nodes, reason) => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "stream", slug: "ui", attrs: { role: "child", parentTask }, nodes: nodes as readonly NodeInput[] }] }, depsFor(tree));

      expect(result.text.split("\n")[1]).toBe(`op 1 create stream ui: ${reason}`);
    });

    it("should create a child stream document, writing its identity, revision and time itself", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "stream", slug: "ui", attrs: { role: "child", parentTask: "task-LFE" } }] }, depsFor(tree));
      const written = tree.read(`${work}/state/ui.mdcx`);

      expect(result.status).toBe("ok");
      expect(written).toContain("workId: atlas-billing");
      expect(written).toContain("stateRevision: 8");
      expect(written).toContain("updated: 2026-12-13T10:00:00Z");
    });

    it("should refuse to create a document that has its own route", () => {
      const tree = createStateTree();

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "charter", slug: "x", attrs: {} }] }, depsFor(tree));

      expect(result).toEqual({ status: "refused", text: "refused · charter changes only through essential:plan and state_stream approve-plan" });
    });

    it("should refuse front matter its kind does not accept, naming the op", () => {
      const tree = createStateTree();
      const { headline: _headline, ...headless } = record;

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ create: "change", slug: "zod-v4", attrs: headless }, row] }, depsFor(tree));

      expect(result.status).toBe("refused");
      expect(result.text.split("\n")[1]).toMatch(/^op 1 create change zod-v4: .*headline/);
    });
  });

  describe("reads after the write", () => {
    const after = (text: string, header: string): string => text.slice(text.indexOf(`\n${header}\n`) + header.length + 2);

    it("should read the written state in the same call", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-LFE.summary", to: "Define the typed contract" }], read: [{ ref: "task-LFE" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(after(result.text, "## read 1")).toContain("task-LFE · Status: done\nDefine the typed contract");
    });

    it("should read the previewed state under a dry run, saying so", () => {
      const tree = createStateTree();
      const before = tree.read(state);

      const result = stateUpdate(
        tree.root,
        { stream: WORK, dryRun: true, ops: [{ set: "task-LFE.summary", to: "Define the typed contract" }], read: [{ ref: "task-LFE" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("dry_run");
      expect(after(result.text, "## read 1 (dry run)")).toContain("task-LFE · Status: done\nDefine the typed contract");
      expect(tree.read(state)).toBe(before);
    });

    it("should read a document the call creates", () => {
      const tree = createStateTree();
      const attrs = { headline: "Pin Zod 4", owner: "Tech lead", created: "2026-12-13T10:00:00Z", provenance: ["Directive"], status: "applied" };

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          dryRun: true,
          ops: [
            { create: "change", slug: "zod-v4", attrs, body: "# Pin Zod 4\n\nZod 4 it is." },
          ],
          read: [{ doc: "change", slug: "zod-v4" }],
        },
        depsFor(tree),
      );

      expect(result.status).toBe("dry_run");
      expect(after(result.text, "## read 1 (dry run)")).toContain("Zod 4 it is.");
      expect(existsSync(join(tree.root, work, "changes/zod-v4.mdcx"))).toBe(false);
    });

    it("should read the unchanged state after a refused write, saying so", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-LFE.status", to: "planned", expect: "blocked" }], read: [{ ref: "task-LFE", label: "task" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("stale");
      expect(after(result.text, "## task (unwritten state)")).toContain("task-LFE · Status: done\nDefine the contract");
    });

    it("should read the unchanged state after a write another writer beat", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);
      let raced = false;

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [{ set: "task-LFE.summary", to: "Define the typed contract" }],
          read: [{ ref: "task-LFE" }],
        },
        {
          ...deps,
          lease: {
            status: () => {
              if (!raced) tree.write(state, tree.read(state).replace("summary: Define the contract", "summary: Raced"));
              raced = true;

              return held();
            },
            renew: () => held(),
          },
        },
      );

      expect(result.status).toBe("stale");
      expect(after(result.text, "## read 1 (unwritten state)")).toContain("task-LFE · Status: done\nRaced");
    });

    it("should read from disk after an unverified write, saying so", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-LFE.summary", to: "Define the typed contract" }], read: [{ ref: "task-LFE" }] },
        {
          ...deps,
          writer: () => (operation) => {
            if (!("remove" in operation)) tree.write(operation.path, operation.content.replace("Define the typed contract", "Tampered"));

            return { status: "written" };
          },
        },
      );

      expect(result.status).toBe("unverified");
      expect(after(result.text, "## read 1 (on disk, unverified)")).toContain("task-LFE · Status: done\nTampered");
      expect(after(result.text, "## read 1 (on disk, unverified)")).not.toContain("Define the typed contract");
      expect(result.text).not.toContain("## state.mdcx (on disk)");
    });

    it("should render what disk holds for a touched node that a read names in another document", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-LFE.summary", to: "Define the typed contract" }], read: [{ doc: "journal", ref: "task-LFE" }] },
        {
          ...deps,
          writer: () => (operation) => {
            if (!("remove" in operation)) tree.write(operation.path, operation.content.replace("Define the typed contract", "Tampered"));

            return { status: "written" };
          },
        },
      );

      expect(result.status).toBe("unverified");
      expect(result.text).toContain("\n## state.mdcx (on disk)\ntask-LFE · Status: done\nTampered");
    });

    it("should keep the write when a read fails, and number each read", () => {
      const tree = createStateTree();

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-LFE.summary", to: "Define the typed contract" }], read: [{ ref: "task-NOPE" }, { ref: "note-zod-only" }] },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(result.text).toMatch(/\n## read 1 · not_found\nnot found: task-NOPE/);
      expect(result.text).toMatch(/\n## read 2\n/);
      expect(tree.read(state)).toContain("summary: Define the typed contract");
    });
  });

  describe("verification", () => {
    it("should re-read what it wrote and say so, rendering no node the change line already states", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { set: "task-LFE.summary", to: "Define the typed contract" },
            { doc: "journal", append: { type: "event", ref: "event-10-1", attrs: { at: "2026-12-13T10:00:00Z", actor: "tech-lead", capability: "essential:takeover", eventType: "status", subject: "task-LFE", summary: "Renamed" } } },
          ],
        },
        deps,
      );
      const lines = result.text.split("\n");
      const verified = lines.findIndex((line) => line.startsWith("verified · "));

      expect(result.status).toBe("ok");
      expect(deps.writes).toEqual([journal, state]);
      // the test writer marks no checkpoint, so the reply claims none
      expect(lines[verified]).toBe("verified · state.mdcx, state/journal.mdcx");
      expect(lines.slice(verified + 1)).toEqual([]);
    });

    it("should say the checkpoint is marked when the writer reports marking it", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-LFE.summary", to: "Define the typed contract" }] },
        {
          ...deps,
          writer: () => (operation) => {
            if (!("remove" in operation)) tree.write(operation.path, operation.content);

            return { status: "written", marked: true };
          },
        },
      );

      expect(result.text).toMatch(/^verified · state\.mdcx · checkpoint marked pending$/m);
    });

    it("should compare the bytes on disk, not their decoding", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);
      const replacement = Buffer.from("\uFFFD");

      const result = stateUpdate(
        tree.root,
        { stream: WORK, ops: [{ set: "task-LFE.summary", to: "Define the \uFFFD contract" }] },
        {
          ...deps,
          writer: () => (operation) => {
            if ("remove" in operation) return { status: "written" };

            const bytes = Buffer.from(operation.content);
            const at = bytes.indexOf(replacement);

            writeFileSync(join(tree.root, operation.path), at < 0 ? bytes : Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff]), bytes.subarray(at + replacement.length)]));

            return { status: "written" };
          },
        },
      );

      expect(result.status).toBe("unverified");
    });

    it("should reply unchanged to a call that changes nothing, without the lease, writing nothing and keeping the revision", () => {
      const tree = createStateTree();
      const before = tree.read(state);
      const lost: LeaseGrant = { status: "lost", detail: "expired" };
      const deps = depsFor(tree, { lease: { status: () => lost, renew: () => lost } });

      const result = stateUpdate(tree.root, { stream: WORK, ops: [{ set: "task-LFE.status", to: "done" }] }, deps);

      expect(result.status).toBe("ok");
      expect(result.text.split("\n")[0]).toMatch(/^ok · atlas-billing state r7 · /);
      expect(result.text).toMatch(/^unchanged · nothing written$/m);
      expect(result.text).not.toMatch(/^verified/m);
      expect(tree.read(state)).toBe(before);
      expect(deps.writes).toEqual([]);
    });

    it("should name each file whose bytes on disk differ from what it wrote, rendering what disk holds for the nodes it touched", () => {
      const tree = createStateTree();
      const deps = depsFor(tree);

      const result = stateUpdate(
        tree.root,
        {
          stream: WORK,
          ops: [
            { set: "task-LFE.summary", to: "Define the typed contract" },
            { doc: "journal", append: { type: "event", ref: "event-8-1", attrs: { at: "2026-12-13T10:00:00Z", actor: "main-agent", capability: "essential:state-stream", eventType: "status", subject: WORK, summary: "Define the typed contract" } } },
          ],
        },
        {
          ...deps,
          writer: () => (operation) => {
            if (!("remove" in operation)) tree.write(operation.path, operation.content.replace("Define the typed contract", "Tampered"));

            return { status: "written" };
          },
        },
      );

      expect(result.status).toBe("unverified");
      expect(result.text).toMatch(/^unverified · state\.mdcx on disk does not match what this call wrote; read it before writing again\nunverified · state\/journal\.mdcx on disk does not match what this call wrote; read it before writing again$/m);
      expect(result.text).toContain("\n## state.mdcx (on disk)\ntask-LFE · Status: done\nTampered");
      expect(result.text).not.toMatch(/^verified/m);
    });
  });

  describe("stale stream rows", () => {
    const row = `stream-${WORK}`;
    // an edit to the landed entry writes the overview without touching its stream row
    const touch: UpdateOp = { replace: "landed-state-lease", old: "The work-stream lease.", new: "The one-writer lease." };

    /**
     * the overview example with its stream row last progressed on a date
     * @param date the row's lastProgress
     * @returns the overview source
     */
    function progressed(date: string): string {
      return edit("overview", "{phase: working, headline: Typed state contract", `{phase: working, lastProgress: ${date}, headline: Typed state contract`);
    }

    it("should name a row with no progress for more than three days on an overview write, changing nothing", () => {
      const tree = createStateTree();

      tree.write("overview.mdcx", progressed("2026-12-09"));

      const result = stateUpdate(tree.root, { stream: WORK, doc: "overview", ops: [touch] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(result.stale).toEqual([WORK]);
      expect(result.warning).toBeUndefined();
      expect(attributesOf(tree.read("overview.mdcx"), row)).toMatchObject({ phase: "working", lastProgress: "2026-12-09" });
    });

    it.each([
      ["three days old", progressed("2026-12-10")],
      ["undated", example("overview")],
    ])("should name no row when the only one is %s", (_name, overview) => {
      const tree = createStateTree();

      tree.write("overview.mdcx", overview);

      const result = stateUpdate(tree.root, { stream: WORK, doc: "overview", ops: [touch] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(result.stale).toBeUndefined();
    });

    it("should name stale rows only on a write to the overview", () => {
      const tree = createStateTree();

      tree.write("overview.mdcx", progressed("2026-12-09"));

      const result = stateUpdate(tree.root, { stream: WORK, doc: "working", ops: [{ set: "@focus", to: "Next fixture" }] }, depsFor(tree));

      expect(result.status).toBe("ok");
      expect(result.stale).toBeUndefined();
    });

    it("should name stale rows and say how they shrink an overview past four times its soft limit", () => {
      const tree = createStateTree();

      tree.write("overview.mdcx", progressed("2026-12-09"));

      const result = stateUpdate(
        tree.root,
        { stream: WORK, doc: "overview", ops: [{ replace: row, old: "Layer 1 of the typed state dashboard.", new: "x".repeat(70_000) }] },
        depsFor(tree),
      );

      expect(result.status).toBe("ok");
      expect(result.stale).toEqual([WORK]);
      expect(warned(result.warning, "overview.mdcx")).toBe(Buffer.byteLength(tree.read("overview.mdcx")));
      expect(result.warning).toContain("check stale streams for forgotten updates");
    });
  });
});
