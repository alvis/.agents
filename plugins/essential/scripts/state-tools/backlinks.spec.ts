import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { WORK, createStateTree } from "../state-codec/test-support.ts";
import { allDocuments, citingNodes, streamScopes } from "./backlinks.ts";
import { openSession } from "./documents.ts";

const STATE = `works/${WORK}/state.mdcx`;
const EVIDENCE = { path: STATE, ref: "ev-contract-tests" };
const TASK = { path: STATE, ref: "task-LFE" };

/** a state document of one type with front matter and body */
function source(type: string, body: string, front = ""): string {
  return `---\nkind: state\ntype: ${type}\n${front}---\n${body}\n`;
}

describe("fn:citingNodes", () => {
  it("should list the nodes that cite a node directly, across documents", () => {
    const tree = createStateTree();
    const found = citingNodes(openSession(tree.root), [EVIDENCE], 1).nodes;

    expect(found.map(({ path, ref, cites, depth }) => ({ path, ref, cites, depth }))).toEqual([
      { path: STATE, ref: "task-LFE", cites: "ev-contract-tests", depth: 1 },
      { path: STATE, ref: "completion", cites: "ev-contract-tests", depth: 1 },
      { path: `works/${WORK}/state/journal.mdcx`, ref: "event-7-2", cites: "ev-contract-tests", depth: 1 },
    ]);
    expect(found.every((node) => node.type !== undefined)).toBe(true);
  });

  it("should follow citations transitively up to depth, naming a front-matter citation by its document type", () => {
    const tree = createStateTree();
    const found = citingNodes(openSession(tree.root), [EVIDENCE], 2).nodes;
    const second = found.filter((node) => node.depth === 2);

    expect(second.map((node) => node.cites)).toEqual(Array(second.length).fill("task-LFE"));
    expect(second).toContainEqual({ path: STATE, type: "stream", cites: "task-LFE", depth: 2, at: [], key: `${STATE}@` });
    expect(second).toContainEqual({ path: STATE, ref: "task-JSN", type: "task", cites: "task-LFE", depth: 2, key: `${STATE}#task-JSN` });
    expect(citingNodes(openSession(tree.root), [EVIDENCE], 1).nodes.length).toBeLessThan(found.length);
  });

  it("should stop at a cycle and never report a traced node", () => {
    const tree = createStateTree();

    tree.write(
      "works/loop/state.mdcx",
      source(
        "stream",
        ":: state:task {status: planned, dependsOn: [task-B]} #task-A\n\n:: state:task {status: planned, dependsOn: [task-A]} #task-B\n\n:: state:task {status: planned, dependsOn: [task-B]} #task-C",
      ),
    );

    const found = citingNodes(openSession(tree.root), [{ path: "works/loop/state.mdcx", ref: "task-A" }], 9).nodes;

    expect(found.map(({ ref, cites, depth }) => ({ ref, cites, depth }))).toEqual([
      { ref: "task-B", cites: "task-A", depth: 1 },
      { ref: "task-C", cites: "task-B", depth: 2 },
    ]);
  });

  it("should report a node once for each node it cites", () => {
    const tree = createStateTree();

    tree.write(
      "works/pair/state.mdcx",
      source(
        "stream",
        ":: state:task {status: planned} #task-A\n\n:: state:task {status: planned} #task-B\n\n:: state:task {status: planned, dependsOn: [task-A, task-B]} #task-C",
      ),
    );

    const found = citingNodes(
      openSession(tree.root),
      [
        { path: "works/pair/state.mdcx", ref: "task-A" },
        { path: "works/pair/state.mdcx", ref: "task-B" },
      ],
      3,
    ).nodes;

    expect(found.map(({ ref, cites }) => `${ref}>${cites}`)).toEqual(["task-C>task-A", "task-C>task-B"]);
  });

  it("should separate a ref of the same name in another stream from the traced one", () => {
    const tree = createStateTree();

    tree.write(
      "works/beta/state.mdcx",
      source(
        "stream",
        ':: state:evidence {summary: Own receipt} #ev-contract-tests\n\n:: state:task {status: planned, evidence: ["#ev-contract-tests"]} #task-own\n\n:: state:task {status: planned, evidence: ["../atlas-billing/state.mdcx#ev-contract-tests"]} #task-cross',
      ),
    );

    const found = citingNodes(openSession(tree.root), [EVIDENCE], 1).nodes;
    const beta = found.filter((node) => node.path === "works/beta/state.mdcx");

    expect(beta.map((node) => node.ref)).toEqual(["task-cross"]);

    const own = citingNodes(openSession(tree.root), [{ path: "works/beta/state.mdcx", ref: "ev-contract-tests" }], 1).nodes;

    expect(own.map((node) => node.ref)).toEqual(["task-own"]);
  });

  it("should find an inline annotation ref and a link in prose that has no ref", () => {
    const tree = createStateTree();

    tree.write(
      `works/${WORK}/state/working.mdcx`,
      source(
        "working",
        'A link before any heading: [the task](../state.mdcx#task-LFE).\n\n# Notes\n\nSee [the task](../state.mdcx#task-LFE) and :state:flag[inline]{task: "../state.mdcx#task-LFE"}#flag-1 here.\n\n## Later\n\nMore prose with [it](../state.mdcx#task-LFE).',
      ),
    );

    const found = citingNodes(openSession(tree.root), [TASK], 1, [`works/${WORK}/state/working.mdcx`]).nodes;

    expect(found.map(({ ref, type, section }) => ({ ...(ref && { ref }), type, ...(section && { section }) }))).toEqual([
      { type: "paragraph" },
      { type: "paragraph", section: "Notes" },
      { ref: "flag-1", type: "flag" },
      { type: "paragraph", section: "Later" },
    ]);
  });

  it("should skip a document that does not parse, name it, and ignore a ref no document writes", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/state/journal.mdcx`, "---\nkind: state\ntype: journal\n---\n:: state:event {oops #x ev-contract-tests\n");
    tree.write(`works/${WORK}/state/working.mdcx`, "---\nkind: state\ntype: working\n---\n:: state:event {oops #y\n");

    const session = openSession(tree.root);

    expect(citingNodes(session, [EVIDENCE], 1).unreadable).toEqual([`works/${WORK}/state/journal.mdcx`]);
    expect(citingNodes(session, [EVIDENCE], 1).nodes.map((node) => node.ref)).toEqual(["task-LFE", "completion"]);
    expect(citingNodes(session, [{ path: STATE, ref: "task-nowhere" }], 3)).toEqual({ nodes: [], unreadable: [] });
    expect(citingNodes(session, [EVIDENCE], 0)).toEqual({ nodes: [], unreadable: [] });
  });

  it("should count a bare attribute value such as a journal subject as a citation of a node in the stream's state", () => {
    const tree = createStateTree();

    tree.write(
      "works/aa/state.mdcx",
      source("stream", ":: state:task {status: planned} #task-1\n\n:: state:task {status: planned, dependsOn: [task-1]} #task-2"),
    );
    tree.write(
      "works/aa/state/journal.mdcx",
      source(
        "journal",
        ":: state:event {subject: task-1, summary: moved} #event-1-1\n\n:: state:event {subject: task-2, invalidates: [task-1]} #event-1-2\n\n:: state:event {subject: task-9} #event-1-3",
      ),
    );
    tree.write(
      "works/bb/state/journal.mdcx",
      source("journal", ":: state:event {subject: task-1} #event-9-1"),
    );

    const found = citingNodes(openSession(tree.root), [{ path: "works/aa/state.mdcx", ref: "task-1" }], 1).nodes;

    expect(found.map(({ path, ref }) => `${path}#${ref}`)).toEqual([
      "works/aa/state.mdcx#task-2",
      "works/aa/state/journal.mdcx#event-1-1",
      "works/aa/state/journal.mdcx#event-1-2",
    ]);
  });

  it("should not count a bare value in an archived or another stream's document as naming this stream", () => {
    const tree = createStateTree();

    tree.write("works/aa/state.mdcx", source("stream", ":: state:task {status: planned} #task-1"));
    tree.write("archive/aa/state/journal.mdcx", source("journal", ":: state:event {subject: task-1} #event-1-1"));

    expect(citingNodes(openSession(tree.root), [{ path: "works/aa/state.mdcx", ref: "task-1" }], 1).nodes).toEqual([]);
    expect(
      citingNodes(openSession(tree.root), [{ path: "archive/aa/state.mdcx", ref: "task-1" }], 1).nodes.map((node) => node.ref),
    ).toEqual(["event-1-1"]);
  });

  it("should give refless citations a key per node, so two paragraphs under one heading stay apart", () => {
    const tree = createStateTree();

    tree.write(
      `works/${WORK}/state/working.mdcx`,
      source("working", "# Notes\n\nSee [a](../state.mdcx#task-LFE).\n\nAnd [b](../state.mdcx#task-LFE)."),
    );

    const found = citingNodes(openSession(tree.root), [TASK], 1, [`works/${WORK}/state/working.mdcx`]).nodes;

    expect(new Set(found.map((node) => node.key)).size).toBe(2);
  });

  it("should ignore a link that leaves the state root", () => {
    const tree = createStateTree();

    tree.write(
      `works/${WORK}/state/working.mdcx`,
      source("working", "See [out](../../../../../elsewhere.mdcx#task-LFE)."),
    );

    expect(citingNodes(openSession(tree.root), [TASK], 1, [`works/${WORK}/state/working.mdcx`]).nodes).toEqual([]);
  });

  it("should read a bare value as the citing document's own node when it holds one, and as the stream's state only otherwise (R2-1)", () => {
    const tree = createStateTree();

    tree.write("works/aa/state.mdcx", source("stream", ":: state:task {status: planned} #task-1"));
    tree.write(
      "works/aa/legacy/state.mdcx",
      source("stream", ":: state:task {status: done} #task-1\n\n:: state:task {status: done, dependsOn: [task-1]} #task-2"),
    );
    tree.write("works/aa/state/journal.mdcx", source("journal", ":: state:event {subject: task-1} #event-1-1"));

    const session = openSession(tree.root);
    const keys = (path: string) => citingNodes(session, [{ path, ref: "task-1" }], 1).nodes.map((node) => node.key);

    expect(keys("works/aa/state.mdcx")).toEqual(["works/aa/state/journal.mdcx#event-1-1"]);
    expect(keys("works/aa/legacy/state.mdcx")).toEqual(["works/aa/legacy/state.mdcx#task-2"]);
  });

  it("should search only the documents it is given", () => {
    const tree = createStateTree();

    expect(citingNodes(openSession(tree.root), [EVIDENCE], 1, [STATE]).nodes.map((node) => node.ref)).toEqual([
      "task-LFE",
      "completion",
    ]);
  });
});

describe("document listing", () => {
  it("should list live and archived streams and every state document of the root", () => {
    const tree = createStateTree();

    tree.write("archive/old/state.mdcx", source("stream", ""));
    mkdirSync(join(tree.root, "works", "empty"));
    tree.write("works/legacy/state.md", "# legacy\n");

    const session = openSession(tree.root);

    expect(streamScopes(session)).toEqual(
      expect.arrayContaining([`works/${WORK}`, "works/legacy", "archive/old", "works/empty"]),
    );
    expect(streamScopes(session)).not.toContain(`archive/${WORK}`);
    expect(allDocuments(session)).toEqual(expect.arrayContaining(["overview.mdcx", STATE, "archive/old/state.mdcx"]));
    expect(allDocuments(session)).not.toContain("works/legacy/state.md");
  });
});
