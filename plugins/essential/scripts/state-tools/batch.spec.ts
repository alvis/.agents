import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as library from "contextual-markdown@1.1.0";

import { WORK, createStateTree } from "../state-codec/test-support.ts";
import { MAX_ITEMS, REPLY_BUDGET, runBatch } from "./batch.ts";
import { openSession } from "./documents.ts";
import { findBatch, stateFind } from "./find.ts";
import { BUSY_STREAM, JOURNAL } from "./read-test-support.ts";
import { readBatch, stateRead } from "./read.ts";

import type { StateFindInput } from "./find.ts";
import type { StateReadInput } from "./read.ts";

vi.mock("contextual-markdown@1.1.0", async (original) => {
  const actual = await original<typeof import("contextual-markdown@1.1.0")>();

  return { ...actual, parse: vi.fn(actual.parse) };
});

/** a tree whose stream has the busy tasks and the journal */
function tree() {
  const state = createStateTree();

  state.write(`works/${WORK}/state.mdcx`, BUSY_STREAM);
  state.write(`works/${WORK}/state/journal.mdcx`, JOURNAL);

  return state;
}

/** reads with the stream as the default */
function read(input: StateReadInput, root = tree().root) {
  return stateRead(root, { stream: WORK, ...input });
}

describe("stateRead items", () => {
  it("replies to a call without items exactly as before, with no results", () => {
    const single = read({ ref: "task-A" });

    expect(single.status).toBe("ok");
    expect(single).not.toHaveProperty("results");
    expect(single.text).not.toMatch(/^## /m);
  });

  it("answers one section per item, headed by the 1-based index, in input order", () => {
    const { root } = tree();
    const first = stateRead(root, { stream: WORK, ref: "task-A" });
    const second = stateRead(root, { stream: WORK, ref: "task-C" });
    const batch = read({ items: [{ ref: "task-A" }, { ref: "task-C" }] }, root);

    expect(batch.text).toBe(`## 1\n${first.text}\n## 2\n${second.text}`);
    expect(batch.status).toBe("ok");
    expect(batch.results).toEqual([
      { label: "1", status: "ok" },
      { label: "2", status: "ok" },
    ]);
  });

  it("names a section by its label and shows a status only when it is not ok", () => {
    const batch = read({ items: [{ label: "first", ref: "task-A" }, { label: "gone", ref: "task-ZZZ" }] });

    expect(batch.text).toMatch(/^## first\n/);
    expect(batch.text).toMatch(/\n## gone · not_found\n/);
    expect(batch.results).toEqual([
      { label: "first", status: "ok" },
      { label: "gone", status: "not_found" },
    ]);
  });

  it("gives a one-item call no header, but still the results", () => {
    const { root } = tree();
    const single = stateRead(root, { stream: WORK, ref: "task-A" });
    const batch = read({ items: [{ ref: "task-A" }] }, root);

    expect(batch.text).toBe(single.text);
    expect(batch.results).toEqual([{ label: "1", status: "ok" }]);
  });

  it("lets the top-level fields default every item and an item override any of them", () => {
    const { root } = tree();
    const expected = stateRead(root, { stream: WORK, type: "task", fields: ["summary"], limit: 1 });
    const other = stateRead(root, { stream: WORK, type: "note", fields: ["summary"], limit: 1 });
    const batch = read({ type: "task", fields: ["summary"], limit: 1, items: [{}, { type: "note" }] }, root);

    expect(batch.text).toBe(`## 1\n${expected.text}\n## 2\n${other.text}`);
  });

  it("lets an item name another stream than the default", () => {
    const batch = read({ items: [{ ref: "task-A" }, { stream: "nowhere", ref: "task-A" }] });

    expect(batch.results).toEqual([
      { label: "1", status: "ok" },
      { label: "2", status: "not_found" },
    ]);
    expect(batch.text).toContain("no stream 'nowhere'");
  });

  it("never fails an item because another failed, and ranks the overall status by severity", () => {
    const batch = read({ items: [{ ref: "task-A" }, { ref: "task-ZZZ" }, { view: "diff" }, { ref: "task-C" }] });

    expect(batch.results?.map(({ status }) => status)).toEqual(["ok", "not_found", "refused", "ok"]);
    expect(batch.status).toBe("refused");
  });

  it("is ok only when every item is ok, and otherwise the most severe status", () => {
    expect(read({ items: [{ ref: "task-A" }, { ref: "task-ZZZ" }] }).status).toBe("not_found");
    expect(read({ items: [{ ref: "task-A" }, { type: "evidence", where: { summary: "nothing like this" } }] }).status).toBe("empty");
  });

  it("runs a search item with the default stream, headed by its own status", () => {
    const { root } = tree();
    const found = stateFind(root, { stream: WORK, text: "engine" });
    const batch = read({ items: [{ ref: "task-A" }, { label: "hits", find: { text: "engine" } }, { find: { text: "zzzqqq" } }] }, root);

    expect(batch.text).toContain(`## hits\n${found.text}`);
    expect(batch.results).toEqual([
      { label: "1", status: "ok" },
      { label: "hits", status: "ok" },
      { label: "3", status: "empty" },
    ]);
    expect(batch.text).toMatch(/## 3 · empty\n/);
  });

  it("lets a search item name its own stream and reports a semantic search without text as unsupported", () => {
    const batch = read({ items: [{ find: { stream: "nowhere", text: "x" } }, { find: { semantic: true } }] });

    expect(batch.results?.[0]?.status).toBe("not_found");
    expect(batch.results?.[1]?.status).toBe("unsupported");
    expect(batch.status).toBe("unsupported");
  });

  it("passes the qmd runner to a search item", () => {
    const qmd = vi.fn(() => ({ status: "ok" as const, hits: [] }));

    read({ items: [{ find: { text: "engine", semantic: true } }] }, tree().root);
    stateRead(tree().root, { stream: WORK, items: [{ find: { text: "engine", semantic: true } }] }, { qmd });

    expect(qmd).toHaveBeenCalled();
  });

  it("parses each document once for the whole batch, searches included", () => {
    const { root } = tree();

    vi.mocked(library.parse).mockClear();
    read({ items: [{ ref: "task-A" }] }, root);

    const once = vi.mocked(library.parse).mock.calls.length;

    vi.mocked(library.parse).mockClear();
    read({ items: [{ ref: "task-A" }, { ref: "task-B" }, { ref: "task-C" }, { doc: "journal", limit: 2 }] }, root);

    const parsedForJournal = vi.mocked(library.parse).mock.calls.length;

    vi.mocked(library.parse).mockClear();
    stateRead(root, { stream: WORK, ref: "task-A" });
    stateRead(root, { stream: WORK, ref: "task-B" });

    expect(once).toBeGreaterThan(0);
    expect(vi.mocked(library.parse).mock.calls.length).toBe(once * 2);
    expect(parsedForJournal).toBeLessThanOrEqual(once + 1);
  });

  it("serves a caller's session, the entry a draft overlay uses", () => {
    const { root } = tree();
    const session = openSession(root);
    const batch = readBatch(session, { stream: WORK, items: [{ ref: "task-A" }] });

    expect(batch.status).toBe("ok");
    expect(readBatch(session, { stream: WORK, ref: "task-A" }).text).toBe(batch.text);
  });

  it("carries the issues of a legacy stream item", () => {
    const state = tree();

    state.write("works/old/state.md", "# a legacy stream\n");

    const batch = stateRead(state.root, { stream: WORK, items: [{ ref: "task-A" }, { stream: "old", ref: "x" }] });

    expect(batch.status).toBe("legacy_stream");
    expect(batch.issues).toHaveLength(1);
  });
});

describe("a malformed read batch", () => {
  it.each([
    ["more than the cap of items", { items: Array.from({ length: MAX_ITEMS + 1 }, () => ({ ref: "task-A" })) }, /at most 20 items/],
    ["no items", { items: [] }, /at least one item/],
    ["an unknown top-level field", { items: [{ ref: "task-A" }], bogus: 1 }, /unknown field 'bogus'/],
    ["a top-level stream that is not a Work ID", { stream: "../x", items: [{ ref: "task-A" }] }, /Work ID/],
    ["an item that is not an object", { items: ["task-A"] }, /item 1 is neither a read nor a search/],
    ["a null item", { items: [null] }, /item 1 is neither a read nor a search/],
    ["an item that is a search with read fields", { items: [{ find: { text: "x" }, ref: "task-A" }] }, /item 1 is neither a read nor a search/],
    ["a search whose find is not an object", { items: [{ find: "x" }] }, /item 1 is neither a read nor a search/],
  ])("refuses the whole batch for %s", (_name, input, message) => {
    const result = stateRead(tree().root, { stream: WORK, ...(input as object) } as StateReadInput);

    expect(result.status).toBe("refused");
    expect(result.text).toMatch(message);
    expect(result).not.toHaveProperty("results");
  });

  it("refuses a top-level stream that does not exist as not found", () => {
    const result = stateRead(tree().root, { stream: "nowhere", items: [{ ref: "task-A" }] });

    expect(result.status).toBe("not_found");
    expect(result.text).toContain("no stream 'nowhere'");
  });

  it("takes the stream of each item when the call names none, and tells a root with no streams", () => {
    const { root } = tree();
    const bare = realpathSync(mkdtempSync(join(tmpdir(), "state-bare-")));

    onTestFinished(() => rmSync(bare, { recursive: true, force: true }));

    expect(stateRead(root, { items: [{ stream: WORK, ref: "task-A" }] }).status).toBe("ok");
    expect(stateRead(bare, { stream: "nowhere", items: [{ ref: "task-A" }] }).text).toBe("no stream 'nowhere'. Streams: none");
  });

  it("accepts exactly the cap of items", () => {
    const result = read({ items: Array.from({ length: MAX_ITEMS }, () => ({ ref: "task-A" })) });

    expect(result.results).toHaveLength(MAX_ITEMS);
  });

  it("fails only an item that carries an unknown field", () => {
    const result = read({ items: [{ ref: "task-A" }, { bogus: 1 } as StateReadInput, { find: { text: "x", bogus: 1 } as StateFindInput }] });

    expect(result.results?.map(({ status }) => status)).toEqual(["ok", "refused", "refused"]);
    expect(result.text).toContain("unknown field 'bogus'");
  });
});

describe("the reply budget", () => {
  it("keeps the first item whole and answers later items past the budget with where to continue", () => {
    const big = { type: ["task", "note", "evidence"], full: true };
    const { root } = tree();
    const one = stateRead(root, { stream: WORK, ...big }).text.length;
    const count = Math.floor(REPLY_BUDGET / one) + 2;
    const batch = read({ items: Array.from({ length: Math.min(count, MAX_ITEMS) }, () => big) }, root);
    const dropped = batch.results?.filter(({ status }) => status === "truncated") ?? [];

    expect(batch.text.length).toBeLessThanOrEqual(REPLY_BUDGET);
    expect(dropped.length).toBeGreaterThan(0);
    expect(batch.results?.[0]?.status).toBe("ok");
    expect(batch.status).toBe("truncated");
    const first = batch.results!.length - dropped.length + 1;
    const last = batch.results!.length;

    expect(batch.text.match(/ · truncated/g)).toHaveLength(1);
    expect(batch.text.endsWith(first === last ? `## ${last} · truncated\ncontinue with item ${last}` : `## ${first}..${last} · truncated\ncontinue with items ${first}..${last}`)).toBe(true);
  });
});

describe("runBatch", () => {
  it("keeps the first item even when it alone passes the budget", () => {
    const huge = "x".repeat(REPLY_BUDGET + 1);
    const ran: number[] = [];
    const batch = runBatch(["a", "b"], (index) => {
      ran.push(index);

      return { status: "ok", text: huge };
    });

    expect(ran).toEqual([0]);
    expect(batch.results).toEqual([
      { label: "a", status: "ok" },
      { label: "b", status: "truncated" },
    ]);
    expect(batch.text.endsWith("## 2 · truncated\ncontinue with item 2")).toBe(true);
  });

  it("names a lone dropped item as one item", () => {
    const body = "y".repeat(REPLY_BUDGET - 10);
    const batch = runBatch(["a", "b"], () => ({ status: "ok", text: body }));

    expect(batch.text.endsWith("continue with item 2")).toBe(true);
  });

  it("answers a dropped run with one notice, counted inside the budget, and keeps a result per item", () => {
    const body = "z".repeat(3_000);
    const labels = Array.from({ length: MAX_ITEMS }, (_, index) => `n${index}`);
    const batch = runBatch(labels, () => ({ status: "ok", text: body }));
    const kept = batch.results.filter(({ status }) => status === "ok").length;

    expect(batch.text.length).toBeLessThanOrEqual(REPLY_BUDGET);
    expect(batch.text.match(/ · truncated/g)).toHaveLength(1);
    expect(batch.results).toHaveLength(MAX_ITEMS);
    expect(batch.text.endsWith(`## ${kept + 1}..${MAX_ITEMS} · truncated\ncontinue with items ${kept + 1}..${MAX_ITEMS}`)).toBe(true);
  });

  it("drops an item that would fit only without the notice, at the exact budget", () => {
    const section = (label: string, text: string): number => `## ${label}\n${text}`.length;
    const first = "a".repeat(REPLY_BUDGET - 200);
    // the second would fit whole, but not together with the notice that the third's absence needs
    const second = "b".repeat(REPLY_BUDGET - section("1", first) - 1 - section("2", "") - 1);
    const batch = runBatch(["1", "2", "3"], (index) => ({ status: "ok", text: [first, second, "c"][index] as string }));

    expect(batch.text.length).toBeLessThanOrEqual(REPLY_BUDGET);
    expect(batch.results.map(({ status }) => status)).toEqual(["ok", "truncated", "truncated"]);
  });

  it("calls discard for the item it ran and dropped, and names labels in the notice when told the noun", () => {
    const discarded: number[] = [];
    const big = "a".repeat(REPLY_BUDGET - 300);
    const batch = runBatch(["x", "y", "z"], () => ({ status: "ok", text: big }), { noun: "ref", discard: (index) => discarded.push(index) });

    expect(discarded).toEqual([1]);
    expect(batch.text.endsWith("## 2..3 · truncated\ncontinue with ref y, z")).toBe(true);
    expect(runBatch(["x", "y"], () => ({ status: "ok", text: big }), { noun: "ref" }).text.endsWith("## 2 · truncated\ncontinue with ref y")).toBe(true);
  });

  it("passes the issues of an item on", () => {
    const issue = { code: "legacy", message: "m" } as never;
    const batch = runBatch(["a", "b"], (index) => ({ status: index === 0 ? "legacy_stream" : "ok", text: "t", issues: index === 0 ? [issue] : undefined }));

    expect(batch.issues).toEqual([issue]);
    expect(batch.status).toBe("legacy_stream");
  });
});

describe("stateFind searches", () => {
  it("answers each search under its label and defaults the top-level fields", () => {
    const { root } = tree();
    const first = stateFind(root, { stream: WORK, text: "engine" });
    const batch = stateFind(root, { stream: WORK, searches: [{ text: "engine" }, { label: "none", text: "zzzqqq" }] });

    expect(batch.text).toBe(`## 1\n${first.text}\n## none · empty\n${stateFind(root, { stream: WORK, text: "zzzqqq" }).text}`);
    expect(batch.status).toBe("empty");
    expect(batch.results).toEqual([
      { label: "1", status: "ok" },
      { label: "none", status: "empty" },
    ]);
  });

  it("lets a search override the default, the stream included, and fails alone", () => {
    const { root } = tree();
    const batch = stateFind(root, { stream: WORK, text: "engine", searches: [{}, { stream: "nowhere" }, { text: "task" }] });

    expect(batch.results?.map(({ status }) => status)).toEqual(["ok", "not_found", "ok"]);
    expect(batch.status).toBe("not_found");
  });

  it("gives a one-search call no header", () => {
    const { root } = tree();
    const batch = stateFind(root, { stream: WORK, searches: [{ text: "engine" }] });

    expect(batch.text).toBe(stateFind(root, { stream: WORK, text: "engine" }).text);
    expect(batch.results).toEqual([{ label: "1", status: "ok" }]);
  });

  it("leaves a call without searches as before", () => {
    expect(stateFind(tree().root, { stream: WORK, text: "engine" })).not.toHaveProperty("results");
  });

  it.each([
    ["more than the cap", { searches: Array.from({ length: MAX_ITEMS + 1 }, () => ({ text: "x" })) }, /at most 20 items/],
    ["no searches", { searches: [] }, /at least one item/],
    ["an unknown top-level field", { searches: [{ text: "x" }], bogus: 1 }, /unknown field 'bogus'/],
    ["a bad top-level stream", { stream: "../x", searches: [{ text: "x" }] }, /Work ID/],
    ["a search that is not an object", { searches: ["x"] }, /item 1 is not a search/],
  ])("refuses the whole batch for %s", (_name, input, message) => {
    const result = stateFind(tree().root, { stream: WORK, ...(input as object) } as StateFindInput);

    expect(result.status).toBe("refused");
    expect(result.text).toMatch(message);
  });

  it("refuses a top-level stream that does not exist as not found and a search with an unknown field alone", () => {
    const { root } = tree();

    expect(stateFind(root, { stream: "nowhere", searches: [{ text: "x" }] }).status).toBe("not_found");
    expect(stateFind(root, { stream: WORK, searches: [{ text: "engine" }, { bogus: 1 } as StateFindInput] }).results?.map(({ status }) => status)).toEqual(["ok", "refused"]);
  });

  it("serves a caller's session and the qmd runner", () => {
    const { root } = tree();
    const qmd = vi.fn(() => ({ status: "ok" as const, hits: [] }));
    const batch = findBatch(openSession(root), { stream: WORK, searches: [{ text: "engine", semantic: true }] }, { qmd });

    expect(batch.status).toBe("ok");
    expect(qmd).toHaveBeenCalled();
  });

  it("truncates past the budget like a read batch", () => {
    const { root } = tree();
    const batch = stateFind(root, { stream: WORK, text: "a", limit: 60, searches: Array.from({ length: MAX_ITEMS }, () => ({})) });

    expect(batch.text.length).toBeLessThanOrEqual(REPLY_BUDGET);
    expect(batch.results?.some(({ status }) => status === "truncated")).toBe(true);
  });
});
