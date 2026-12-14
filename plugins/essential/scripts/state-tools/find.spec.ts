import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { WORK, createStateTree } from "../state-codec/test-support.ts";
import { stateFind } from "./find.ts";

import type { StateFindInput, StateFindOptions } from "./find.ts";
import type { QmdOutcome, QmdRequest } from "./qmd.ts";

const STATE = `works/${WORK}/state.mdcx`;

/** a state document of one type with front matter and body */
function source(type: string, body: string, front = ""): string {
  return `---\nkind: state\ntype: ${type}\n${front}---\n${body}\n`;
}

/** the example graph plus a second live stream, an archived one, a legacy one, and a stream with long text */
function world() {
  const tree = createStateTree();

  tree.write(
    "works/beta/state.mdcx",
    source(
      "stream",
      [
        ":: state:task {status: planned, summary: Lease renewal worker, evidence: [\"../atlas-billing/state.mdcx#ev-contract-tests\"]} #task-LEASE",
        "  Renew the lease before the heartbeat interval ends.",
        ":: state:task {status: blocked, summary: Other thing, dependsOn: [task-LEASE]} #task-OTHER",
        "  Waits for the heartbeat.",
      ].join("\n\n"),
      "phase: working\n",
    ),
  );
  tree.write("archive/old/state.mdcx", source("stream", ":: state:task {status: done, summary: Old heartbeat task} #task-OLD", "phase: completed\n"));
  tree.write("works/legacy/state.md", "# a legacy stream\n");

  return tree;
}

/** runs a find and returns the lines of its text */
function lines(root: string, input: StateFindInput, options?: StateFindOptions): string[] {
  return stateFind(root, input, options).text.split("\n");
}

describe("stateFind text", () => {
  it("finds a term in a body and in an attribute, showing the matching text", () => {
    const { root } = createStateTree();
    const found = lines(root, { stream: WORK, text: "Zod is the only" });

    expect(found[0]).toBe("3 hits");
    expect(found).toContain("stream · task-JSN (superseded) reason: Zod is the only schema");
    expect(found).toContain("stream · note-zod-only Zod is the only schema.");
  });

  it("matches any of several terms, a term's whitespace loosely, and case by default", () => {
    const { root } = createStateTree();
    const found = lines(root, { stream: WORK, text: ["started   the CONTRACT", "Superseded by"] });

    expect(found).toContain("journal · event-7-1 Started the contract");
    expect(found.some((line) => line.startsWith("decision/zod-only"))).toBe(true);
  });

  it("reads terms as regular expressions on request and refuses one that does not compile", () => {
    const { root } = createStateTree();

    expect(lines(root, { stream: WORK, text: "Finished\\s+the\\s+(contract|plan)", regex: true })).toContain(
      "journal · event-7-2 Finished the contract",
    );
    expect(stateFind(root, { stream: WORK, text: "(", regex: true })).toMatchObject({ status: "refused", text: expect.stringContaining("invalid regex") });
  });

  it("matches letter case only on request, and says how much it searched when nothing matches", () => {
    const { root } = createStateTree();

    expect(stateFind(root, { stream: WORK, text: "FINISHED THE CONTRACT" }).status).toBe("ok");

    const none = stateFind(root, { stream: WORK, text: "FINISHED THE CONTRACT", caseSensitive: true });

    expect(none.status).toBe("empty");
    expect(none.text).toMatch(/^0 hits\nsearched \d+ documents$/);
  });

  it("matches a document's front matter and prose under a heading that no node owns", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/state/working.mdcx`, source("working", "# Top\n\n## Plan\n\nA loose zebra paragraph.\n\n## Other\n\nzebra again", "headline: A zebra headline\n"));

    const found = lines(tree.root, { stream: WORK, text: "zebra", kinds: ["working"] });

    expect(found).toEqual([
      "3 hits",
      "working · A zebra headline",
      "working · Plan A loose zebra paragraph.",
      "working · Other zebra again",
    ]);
  });

  it("cuts a long match to a window and marks each cut side", () => {
    const tree = createStateTree();
    const filler = "word ".repeat(80);

    tree.write(
      "works/long/state.mdcx",
      source(
        "stream",
        [
          `:: state:note {topic: a} #note-start\n  needle ${filler}`,
          `:: state:note {topic: b} #note-middle\n  ${filler}needle ${filler}`,
          `:: state:note {topic: c} #note-end\n  ${filler}needle`,
        ].join("\n\n"),
      ),
    );

    const [, start, middle, end] = lines(tree.root, { stream: "long", text: "needle" });

    expect(start).toMatch(/^stream · note-start needle word.*…$/);
    expect(middle).toMatch(/^stream · note-middle …word.*needle word.*…$/);
    expect(end).toMatch(/^stream · note-end …\S+ .*needle$/);
  });
});

describe("stateFind scope", () => {
  it("searches every live stream and names the stream, leaving archived ones out unless asked", () => {
    const { root } = world();
    const live = lines(root, { in: "*", text: "heartbeat" });

    expect(live.filter((line) => line.startsWith("beta:")).length).toBe(2);
    expect(live.some((line) => line.startsWith("old:"))).toBe(false);
    expect(lines(root, { in: "*", text: "heartbeat", archived: true })).toContain("old:stream · task-OLD (done) Old heartbeat task");
  });

  it("searches one stream by Work ID or by path without naming it in each line", () => {
    const { root } = world();

    expect(lines(root, { in: "beta", text: "heartbeat" })[1]).toMatch(/^stream · task-LEASE/);
    expect(lines(root, { in: "works/beta", text: "heartbeat" })[0]).toBe("2 hits");
    expect(lines(root, { in: "old", text: "heartbeat" })[0]).toBe("1 hits");
  });

  it("searches the root documents", () => {
    const { root } = world();
    const found = lines(root, { in: "root", text: "lease" });

    expect(found.some((line) => line.startsWith("overview ·"))).toBe(true);
    expect(found.some((line) => line.includes("beta"))).toBe(false);
  });

  it("names the streams that exist when one does not, and asks for a stream when none is named", () => {
    const { root } = world();

    expect(stateFind(root, { in: "nope", text: "x" })).toMatchObject({
      status: "not_found",
      text: expect.stringContaining("Streams: "),
    });
    expect(stateFind(createStateTreeWithoutStreams(), { in: "nope", text: "x" }).text).toContain("Streams: none");
    expect(stateFind(root, { text: "x" })).toMatchObject({ status: "refused", text: expect.stringContaining("name the stream") });
  });

  it.each(["..", "../..", "works/../..", "Atlas"])("refuses the stream argument %s rather than leaving the state root", (stream) => {
    const { root } = world();

    expect(stateFind(root, { in: stream, text: "lease" })).toEqual({
      status: "refused",
      text: `stream '${stream}' is not a Work ID (lowercase words joined by hyphens)`,
    });
    expect(stateFind(root, { stream, in: "stream", text: "lease" }).status).toBe("refused");
  });

  it("names a legacy stream and its path without reading it, and notes one among several", () => {
    const { root } = world();
    const alone = stateFind(root, { stream: "legacy", text: "legacy" });

    expect(alone.status).toBe("legacy_stream");
    expect(alone.text).toContain("legacy Markdown stream:");
    expect(alone.text).toContain("works/legacy/state.md");
    expect(alone.issues?.[0]?.code).toBe("legacy_stream");

    const several = stateFind(root, { in: "*", text: "heartbeat" });

    expect(several.status).toBe("ok");
    expect(several.text).toContain("legacy Markdown stream:");
  });

  it("notes a document that does not parse and goes on with the rest", () => {
    const { root, write } = world();

    write("works/beta/state/journal.mdcx", "---\nkind: state\ntype: journal\n---\n:: state:event {oops #x\n");

    const found = lines(root, { in: "beta", text: "heartbeat" });

    expect(found.some((line) => line.startsWith("works/beta/state/journal.mdcx does not parse"))).toBe(true);
    expect(found[0]).toBe("2 hits");
  });
});

describe("stateFind filters", () => {
  it("keeps the kinds asked for and refuses one that does not exist", () => {
    const { root } = createStateTree();
    const found = lines(root, { stream: WORK, text: "contract", kinds: ["journal"] });

    expect(found.slice(1).every((line) => line.startsWith("journal ·"))).toBe(true);
    expect(stateFind(root, { stream: WORK, text: "x", kinds: ["nonsense"] })).toMatchObject({
      status: "refused",
      text: expect.stringContaining("unknown kind 'nonsense'. Kinds: "),
    });
  });

  it("filters nodes by type and attribute, with a list meaning any of", () => {
    const { root } = createStateTree();

    expect(lines(root, { stream: WORK, type: "task", where: { status: "done" } })).toEqual([
      "1 hits",
      "stream · task-LFE (done) Define the contract",
    ]);
    expect(lines(root, { stream: WORK, type: ["state:task"], where: { status: ["done", "superseded"] } })[0]).toBe("2 hits");
    expect(lines(root, { stream: WORK, where: { status: { not: "done" } }, type: "task" })[0]).toBe("1 hits");
    expect(lines(root, { stream: WORK, text: "contract", type: "task" }).slice(1).every((line) => line.includes("task-"))).toBe(true);
  });

  it("keeps the streams in a phase, or not in it, and notes a stream whose state does not parse", () => {
    const { root, write } = world();

    expect(lines(root, { in: "*", archived: true, phase: "completed", kinds: ["stream"] }).filter((line) => line.includes("stream ·"))).toHaveLength(2);
    expect(lines(root, { in: "*", phase: { not: "completed" }, text: "heartbeat" }).every((line) => !line.startsWith(`${WORK}:`))).toBe(true);

    write("works/beta/state.mdcx", "---\nkind: state\ntype: stream\nphase: working\n---\n:: state:task {oops #x\n");

    const found = stateFind(root, { in: "*", phase: "working" });

    expect(found.text).toContain("works/beta/state.mdcx does not parse");
    expect(found.status).toBe("empty");
  });

  it("lists documents when nothing is searched for", () => {
    const { root } = createStateTree();

    expect(lines(root, { stream: WORK, kinds: ["decision"] })).toEqual([
      "2 hits",
      "decision/json-schema · (superseded) Generate JSON Schema from TypeScript",
      "decision/zod-only · (superseded) Generate JSON Schema from TypeScript",
    ]);
    expect(lines(root, { stream: WORK, kinds: ["stream"] })[1]).toBe("stream · Typed state contract");
  });
});

describe("stateFind presentation", () => {
  it("shows the neighbours of a hit, indented, without running past the document", () => {
    const { root } = createStateTree();
    const found = lines(root, { stream: WORK, text: "Generate JSON Schema", kinds: ["stream"], context: 1 });

    expect(found).toContain("stream · task-JSN (superseded) Generate JSON Schema");
    expect(found[found.indexOf("stream · task-JSN (superseded) Generate JSON Schema") - 1]).toMatch(/^ {2}task-LFE/);
    expect(found[found.indexOf("stream · task-JSN (superseded) Generate JSON Schema") + 1]).toMatch(/^ {2}note-zod-only/);
    expect(lines(root, { stream: WORK, type: "evidence", context: 99 })[0]).toBe("1 hits");
  });

  it("replies with the count only", () => {
    const { root } = createStateTree();

    expect(stateFind(root, { stream: WORK, text: "contract", count: true })).toEqual({ status: "ok", text: "12 hits" });
    expect(stateFind(root, { stream: WORK, text: "qqq", count: true })).toEqual({ status: "empty", text: "0 hits" });
  });

  it("pages with limit and cursor and refuses a cursor or limit that is not a whole number", () => {
    const { root } = createStateTree();
    const first = lines(root, { stream: WORK, text: "contract", limit: 2 });
    const second = lines(root, { stream: WORK, text: "contract", limit: 2, cursor: "2" });

    expect(first).toHaveLength(4);
    expect(first.at(-1)).toBe("… 10 more (cursor 2)");
    expect(second[1]).not.toBe(first[1]);
    expect(lines(root, { stream: WORK, text: "contract", limit: 100 })).toHaveLength(13);
    expect(stateFind(root, { stream: WORK, text: "x", cursor: "two" })).toMatchObject({ status: "refused" });
    expect(stateFind(root, { stream: WORK, text: "x", limit: 0 }).status).toBe("refused");
    expect(stateFind(root, { stream: WORK, text: "x", context: -1 }).status).toBe("refused");
  });
});

describe("stateFind back links", () => {
  it("lists the nodes that cite a ref", () => {
    const { root } = createStateTree();
    const found = lines(root, { stream: WORK, refersTo: "ev-contract-tests" });

    expect(found[0]).toBe("3 hits citing ev-contract-tests");
    expect(found).toContain("stream · task-LFE (done) cites ev-contract-tests: Define the contract");
    expect(found).toContain("journal · event-7-2 (undefined) cites ev-contract-tests: Finished the contract".replace(" (undefined)", ""));
  });

  it("follows citations to the depth asked and names the hop", () => {
    const { root } = createStateTree();
    const found = lines(root, { stream: WORK, refersTo: "ev-contract-tests", depth: 2 });

    expect(found[0]).toBe("9 hits citing ev-contract-tests (depth 2)");
    expect(found).toContain("stream · front matter cites task-LFE (hop 2)");
    expect(found).toContain("stream · task-JSN (superseded) cites task-LFE (hop 2): Generate JSON Schema");
  });

  it("follows a link into another stream, naming the stream in each line", () => {
    const { root } = world();
    const found = lines(root, { in: "*", refersTo: "ev-contract-tests", depth: 2 });

    expect(found).toContain("beta:stream · task-LEASE (planned) cites ev-contract-tests: Lease renewal worker");
    expect(found).toContain("beta:stream · task-OTHER (blocked) cites task-LEASE (hop 2): Other thing");
  });

  it("traces several refs, and narrows by text, type, and kind", () => {
    const { root } = createStateTree();

    expect(lines(root, { stream: WORK, refersTo: ["ev-contract-tests", "task-LFE"] })[0]).toBe("9 hits citing ev-contract-tests, task-LFE");
    expect(lines(root, { stream: WORK, refersTo: "ev-contract-tests", text: "Finished" })).toEqual([
      "1 hits citing ev-contract-tests",
      "journal · event-7-2 cites ev-contract-tests: Finished the contract",
    ]);
    expect(lines(root, { stream: WORK, refersTo: "ev-contract-tests", type: "task" })[0]).toBe("1 hits citing ev-contract-tests");
    expect(lines(root, { stream: WORK, refersTo: "ev-contract-tests", kinds: ["journal"] })[0]).toBe("1 hits citing ev-contract-tests");
  });

  it("names the heading a citation sits under when no node owns it", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/state/working.mdcx`, source("working", "A link: [t](../state.mdcx#task-LFE).\n\n## Notes\n\nSee [t](../state.mdcx#task-LFE).\n\nNo link here."));

    const found = lines(tree.root, { stream: WORK, refersTo: "task-LFE", kinds: ["working"] });

    expect(found).toEqual(["2 hits citing task-LFE", "working · before the first heading cites task-LFE: A link: t.", "working · Notes cites task-LFE: See t."]);
  });

  it("says which ref does not exist, with the nearest real one, and reports no citations as none", () => {
    const { root } = createStateTree();

    expect(stateFind(root, { stream: WORK, refersTo: "ev-contract-tezts" })).toMatchObject({
      status: "not_found",
      text: "no node 'ev-contract-tezts' (did you mean ev-contract-tests?) in the searched scope",
    });
    expect(stateFind(root, { stream: WORK, refersTo: ["nothing-like-it", "task-LFE"] }).text).toBe(
      "no node 'nothing-like-it' in the searched scope",
    );
    expect(stateFind(root, { stream: WORK, refersTo: "note-zod-only" })).toMatchObject({ status: "empty" });
    expect(stateFind(root, { stream: WORK, refersTo: "task-LFE", count: true }).text).toBe("7 hits citing task-LFE");
  });

  it("refuses a depth that is not a whole number of hops, or that has nothing to trace", () => {
    const { root } = createStateTree();

    expect(stateFind(root, { stream: WORK, refersTo: "task-LFE", depth: 0 }).status).toBe("refused");
    expect(stateFind(root, { stream: WORK, refersTo: "task-LFE", depth: 1.5 }).status).toBe("refused");
    expect(stateFind(root, { stream: WORK, text: "x", depth: 2 })).toMatchObject({ status: "refused", text: "depth needs refersTo" });
  });

  it("skips a document that does not parse while looking for the cited node", () => {
    const { root, write } = createStateTree();

    write(`works/${WORK}/state/journal.mdcx`, "---\nkind: state\ntype: journal\n---\n:: state:event {oops #x\n");

    expect(lines(root, { stream: WORK, refersTo: "ev-contract-tests" })[0]).toBe("2 hits citing ev-contract-tests");
  });

  it("still suggests the nearest ref when a document that does not parse is among those searched", () => {
    const { root, write } = createStateTree();

    write(`works/${WORK}/state/journal.mdcx`, "---\nkind: state\ntype: journal\n---\n:: state:event {oops #x\n");

    expect(stateFind(root, { stream: WORK, refersTo: "ev-contract-tezts" }).text).toBe(
      "no node 'ev-contract-tezts' (did you mean ev-contract-tests?) in the searched scope",
    );
  });
});

describe("stateFind by meaning", () => {
  /** a runner that records what it was asked and answers with hits in the example stream */
  function runner(hits: QmdOutcome, asked: QmdRequest[] = []) {
    return { qmd: (request: QmdRequest): QmdOutcome => (asked.push(request), hits) };
  }

  it("maps a qmd hit's line back to the node holding it, once, and counts the hits outside the search", () => {
    const tree = createStateTree();
    const asked: QmdRequest[] = [];
    const lineOf = (needle: string): number => tree.read(STATE).split("\n").findIndex((line) => line.includes(needle)) + 1;
    const outcome: QmdOutcome = {
      status: "ok",
      hits: [
        { file: `${tree.root}/${STATE}`, line: lineOf("#task-JSN") },
        { file: `${tree.root}/${STATE}`, line: lineOf("#task-LFE") },
        { file: `${tree.root}/${STATE}`, line: 2 },
        { file: `${tree.root}/${STATE}` },
        { file: `${tree.root}/works/${WORK}/decisions/zod-only.mdcx`, line: 1 },
        { file: `${tree.root}/overview.mdcx`, line: 3 },
        { file: "/etc/hosts", line: 1 },
      ],
    };
    const found = lines(tree.root, { stream: WORK, text: ["Define the contract", "plan"], semantic: true, limit: 4 }, runner(outcome, asked));

    expect(asked).toEqual([{ terms: ["Define the contract", "plan"], limit: 8 }]);
    expect(found).toContain("by meaning:");
    expect(found).toContain("stream · task-JSN (superseded) Generate JSON Schema");
    // a hit on front matter, and a hit with no line, both stand for the document, once
    expect(found.filter((line) => line === "stream · Typed state contract")).toHaveLength(1);
    expect(found.filter((line) => line.includes("task-LFE (done)") && !line.startsWith("by")).length).toBe(1);
    expect(found.some((line) => line.startsWith("decision/zod-only · "))).toBe(true);
    expect(found.at(-1)).toBe("2 qmd hits fall outside this search");
  });

  it("lists no more than the page size by meaning", () => {
    const tree = createStateTree();
    const hits = [3, 4, 5].map((line) => ({ file: `${tree.root}/${STATE}`, line }));
    const found = lines(tree.root, { stream: WORK, text: "zzz", semantic: true, limit: 1 }, runner({ status: "ok", hits }));

    expect(found.slice(found.indexOf("by meaning:") + 1)).toHaveLength(1);
  });

  it("says so in words when qmd cannot answer or is not wired, and still serves text matches", () => {
    const { root } = createStateTree();
    const unavailable = lines(root, { stream: WORK, text: "contract", semantic: true }, runner({ status: "unavailable", reason: "qmd is not installed" }));

    expect(unavailable[0]).toBe("12 text hits");
    expect(unavailable.at(-1)).toBe("semantic search unavailable (qmd is not installed); showing text matches only");
    expect(lines(root, { stream: WORK, text: "contract", semantic: true }).at(-1)).toContain("no qmd runner is configured");
  });

  it("says when qmd matches nothing, and when a hit maps to a document that does not parse", () => {
    const { root, write } = createStateTree();

    expect(lines(root, { stream: WORK, text: "qqq", semantic: true }, runner({ status: "ok", hits: [] }))).toContain("no matches by meaning");

    write(`works/${WORK}/state/journal.mdcx`, "---\nkind: state\ntype: journal\n---\n:: state:event {oops #x\n");

    const found = lines(root, { stream: WORK, text: "qqq", semantic: true }, runner({ status: "ok", hits: [{ file: `${root}/works/${WORK}/state/journal.mdcx`, line: 5 }] }));

    expect(found).toContain("1 qmd hits fall outside this search");
  });

  it("refuses to search by meaning without text, or to trace with it", () => {
    const { root } = createStateTree();

    expect(stateFind(root, { stream: WORK, semantic: true })).toEqual({ status: "unsupported", text: "unsupported: semantic search needs text" });
    expect(stateFind(root, { stream: WORK, text: "x", refersTo: "task-LFE", semantic: true }).status).toBe("unsupported");
  });
});

describe("stateFind review round 1", () => {
  /** two streams: aa holds task-1 and a journal, bb cites it from state and journal; a root document links to it */
  function twoStreams() {
    const tree = createStateTree();

    tree.write("works/aa/state.mdcx", source("stream", ":: state:task {status: planned, summary: First} #task-1\n\n:: state:task {status: planned, summary: Second, dependsOn: [task-1]} #task-2"));
    tree.write("works/aa/state/journal.mdcx", source("journal", ":: state:event {subject: task-1, summary: Moved task one} #event-1-1\n\n:: state:event {subject: task-9, invalidates: [task-1], summary: Reset} #event-1-2"));
    tree.write("works/bb/state.mdcx", source("stream", ':: state:task {status: planned, summary: Waits, evidence: ["../aa/state.mdcx#task-1"]} #task-3'));
    tree.write("works/bb/state/journal.mdcx", source("journal", ":: state:event {subject: task-1, summary: Not ours} #event-2-1"));
    tree.write("overview.mdcx", source("overview", "# Streams\n\nSee [first](works/aa/state.mdcx#task-1)."));

    return tree;
  }

  it("counts a journal's subject and invalidates as citations of a node in the stream's state (F1)", () => {
    const { root } = twoStreams();

    expect(lines(root, { stream: "aa", refersTo: "task-1", kinds: ["journal"] })).toEqual([
      "2 hits citing task-1, 2 more citers outside this stream",
      "journal · event-1-1 cites task-1: Moved task one",
      "journal · event-1-2 cites task-1: Reset",
    ]);
  });

  it("finds citers in other streams and root documents, and says how many lie outside the scope (F2)", () => {
    const { root } = twoStreams();

    expect(lines(root, { stream: "aa", refersTo: "task-1" })[0]).toBe("3 hits citing task-1, 2 more citers outside this stream");
    expect(lines(root, { stream: "aa", refersTo: "task-1", kinds: ["stream"] })[0]).toBe("1 hits citing task-1, 2 more citers outside this stream");
    // a chain that leaves the stream and comes back is still walked
    expect(lines(root, { stream: "aa", refersTo: "task-1", depth: 3 })[0]).toMatch(/^\d+ hits citing task-1 \(depth 3\), 2 more citers outside this stream$/);

    const everywhere = lines(root, { in: "*", refersTo: "task-1" });

    expect(everywhere[0]).toBe("5 hits citing task-1");
    expect(everywhere).toContain("bb:stream · task-3 (planned) cites task-1: Waits");
    expect(everywhere.some((line) => line.startsWith("overview · "))).toBe(true);
    expect(everywhere.some((line) => line.startsWith("bb:journal"))).toBe(false);
  });

  it("does not count the citers left outside when the trace is narrowed by text (F2)", () => {
    const { root } = twoStreams();

    expect(lines(root, { stream: "aa", refersTo: "task-1", text: "Moved" })).toEqual([
      "1 hits citing task-1",
      "journal · event-1-1 cites task-1: Moved task one",
    ]);
  });

  it("names a document that does not parse and may cite the ref, in the scope or outside it (F3)", () => {
    const { root, write } = twoStreams();

    write("works/bb/state/journal.mdcx", "---\nkind: state\ntype: journal\n---\n:: state:event {oops #x task-1\n");
    write("works/aa/state/journal.mdcx", "---\nkind: state\ntype: journal\n---\n:: state:event {oops #y task-1\n");

    const found = lines(root, { stream: "aa", refersTo: "task-1" });

    expect(found.filter((line) => line.includes("does not parse"))).toEqual([
      expect.stringContaining("works/aa/state/journal.mdcx does not parse"),
      expect.stringContaining("works/bb/state/journal.mdcx does not parse"),
    ]);
    expect(found.filter((line) => line.includes("citations in it are not listed"))).toHaveLength(1);
  });

  it("cuts a hit line to the prototype's width and a list line to its own (F4)", () => {
    const tree = createStateTree();
    const long = "word ".repeat(60).trim();

    tree.write("works/aa/state.mdcx", source("stream", `:: state:task {status: planned, summary: "${long} needle ${long}"} #task-1`));

    const hit = lines(tree.root, { stream: "aa", text: "needle" })[1] as string;
    const list = lines(tree.root, { stream: "aa", kinds: ["stream"], type: "task" })[1] as string;

    expect(hit.split(" · ")[1]?.length).toBeLessThanOrEqual("task-1 (planned) ".length + 110);
    expect(list.split(" · ")[1]?.length).toBeLessThanOrEqual("task-1 (planned) ".length + 100);
  });

  it("still cuts a line when the pattern matches the markup that cleaning removes", () => {
    const tree = createStateTree();
    const long = "word ".repeat(40).trim();

    tree.write("works/aa/state.mdcx", source("stream", `:: state:task {status: planned, summary: "${long} **bold** ${long}"} #task-1`));

    const found = lines(tree.root, { stream: "aa", text: "\\*\\*bold", regex: true });

    expect(found[0]).toBe("1 hits");
    expect((found[1] as string).split(" · ")[1]?.length).toBeLessThanOrEqual("task-1 (planned) ".length + 110);
  });

  it("narrows a trace by the citing node, not by any refless prose beside it (F5)", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/state/working.mdcx`, source("working", "# Notes\n\nSee [b](../state.mdcx#task-LFE).\n\nA banana here."));

    expect(lines(tree.root, { stream: WORK, refersTo: "task-LFE", text: "banana", kinds: ["working"] })).toEqual(["0 hits citing task-LFE", "searched 1 documents"]);
    expect(lines(tree.root, { stream: WORK, refersTo: "task-LFE", text: "See", kinds: ["working"] })[0]).toBe("1 hits citing task-LFE");
  });

  it("reports a find that only qmd answered as ok, with its text hits counted apart (F6)", () => {
    const tree = createStateTree();
    const hits = [{ file: `${tree.root}/${STATE}`, line: 2 }];
    const found = stateFind(tree.root, { stream: WORK, text: "zzzqqq", semantic: true }, { qmd: () => ({ status: "ok", hits }) });

    expect(found.status).toBe("ok");
    expect(found.text.split("\n")[0]).toBe("0 text hits");
    expect(stateFind(tree.root, { stream: WORK, text: "zzzqqq", semantic: true }, { qmd: () => ({ status: "ok", hits: [] }) }).status).toBe("empty");
  });

  it("shows the sentence a refless citer wrote and the heading above a meaning hit on prose (F7)", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/state/working.mdcx`, source("working", "Intro [t](../state.mdcx#task-LFE) text.\n\n# Notes\n\nSome prose about leases."));

    const found = lines(tree.root, { stream: WORK, refersTo: "task-LFE", kinds: ["working"] });

    expect(found[1]).toBe("working · before the first heading cites task-LFE: Intro t text.");

    const lineOf = tree.read(`works/${WORK}/state/working.mdcx`).split("\n").findIndex((line) => line.includes("leases")) + 1;
    const meaning = lines(tree.root, { stream: WORK, text: "lease", semantic: true, kinds: ["working"] }, { qmd: () => ({ status: "ok", hits: [{ file: `${tree.root}/works/${WORK}/state/working.mdcx`, line: lineOf }] }) });

    expect(meaning).toContain("working · Notes Some prose about leases.");
    expect(meaning.some((line) => /line \d+/.test(line))).toBe(false);
  });

  it("does not ask qmd for a count, and tells a cursor past the last hit (F9)", () => {
    const { root } = createStateTree();
    const asked: QmdRequest[] = [];
    const runner = { qmd: (request: QmdRequest): QmdOutcome => (asked.push(request), { status: "ok", hits: [] }) };

    expect(stateFind(root, { stream: WORK, text: "contract", semantic: true, count: true }, runner).text).toBe("12 text hits");
    expect(asked).toEqual([]);
    expect(stateFind(root, { stream: WORK, text: "Zod is the only", cursor: "99" })).toEqual({ status: "refused", text: "cursor 99 is past the last hit (3)" });
  });

  it("refuses phase and archived for the root documents, which are not streams (F9)", () => {
    const { root } = createStateTree();

    expect(stateFind(root, { in: "root", phase: "working" }).status).toBe("refused");
    expect(stateFind(root, { in: "root", archived: true }).status).toBe("refused");
    expect(stateFind(root, { in: "root" }).status).not.toBe("refused");
  });
  it("names a document and its front matter for a meaning hit on a document with no headline (R2-2)", () => {
    const tree = createStateTree();

    tree.write("works/aa/state.mdcx", source("stream", ":: state:task {status: planned} #task-1"));

    const hit = { file: `${tree.root}/works/aa/state.mdcx`, line: 2 };

    expect(lines(tree.root, { stream: "aa", text: "zzz", semantic: true }, { qmd: () => ({ status: "ok", hits: [hit] }) })).toContain("stream · front matter");
  });

  it("leaves the root documents out of a trace over every stream when a phase is given (R2-3)", () => {
    const tree = createStateTree();

    tree.write("works/aa/state.mdcx", source("stream", ":: state:task {status: planned} #task-1", "phase: working\n"));
    tree.write("overview.mdcx", source("overview", "# Streams\n\nSee [first](works/aa/state.mdcx#task-1)."));

    expect(lines(tree.root, { in: "*", refersTo: "task-1" })[0]).toBe("1 hits citing task-1");
    expect(lines(tree.root, { in: "*", refersTo: "task-1", phase: "working" })).toEqual(["0 hits citing task-1, 1 more citers outside this scope", "searched 1 documents"]);
  });
});

/** an empty state root, for the reply that names no streams */
function createStateTreeWithoutStreams(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "state-empty-")));

  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  return root;
}
