import { describe, expect, it } from "vitest";

import { stateBoard } from "./board.ts";
import { renderPage } from "../page.ts";

import type { Stream, Task } from "./model.ts";
import type { Tree } from "./read.ts";
import type { Block, PageData, Section } from "../types.ts";

/** one finished task, as a decoded task block maps onto the board. */
const DONE: Task = {
  id: "AAA01",
  status: "done",
  task: "Write the reader",
  targets: ["read.ts"],
  owner: "Generalist engineer (ada)",
  depends: [],
  required: true,
  acceptance: ["goal.mdcx#sc-1"],
  evidence: ["read.spec.ts, 24 cases"],
  unblock: "",
};

/** the stream every case below starts from. */
const STREAM: Stream = {
  id: "alpha",
  claimed: "",
  phase: "working",
  updated: "2026-08-29T09:00:00Z",
  owner: "Ada",
  next: "finish the reader",
  blockedOn: "",
  tasks: [DONE],
};

/**
 * builds a board out of the streams a case cares about
 * @param streams the streams on the board
 * @param excluded the streams it set aside
 * @param project the project the tree was read from
 * @returns the page data
 */
function board(
  streams: Partial<Stream>[] = [{}],
  excluded: Tree["excluded"] = [],
  project = "sample",
): PageData {
  return stateBoard(
    {
      project,
      streams: streams.map((stream) => ({ ...STREAM, ...stream })),
      excluded,
      flagged: [],
      legacy: [],
      leases: [],
      leaseProblems: [],
    },
    "2026-08-29 12:00Z",
  );
}

/**
 * finds one section of a board
 * @param data the page data
 * @param id the section's id
 * @returns the section
 */
function sectionOf(data: PageData, id: string): Section {
  return data.sections.find((section) => section.id === id)!;
}

/**
 * finds the blocks of one type in a section
 * @param data the page data
 * @param id the section's id
 * @param type the block type
 * @returns every matching block
 */
function blocksOf(data: PageData, id: string, type: string): Block[] {
  return sectionOf(data, id).blocks.filter((block) => block.type === type);
}

describe("fn:stateBoard", () => {
  it("should render as an ordinary board, knowing nothing about where it came from", () => {
    const html = renderPage(board(), { css: "", boot: "", runtime: "" });

    expect(html).toMatch(/^<!doctype html>/u);
    expect(html).toContain('data-kind="project-state"');
  });

  it("should tell two boards apart by the projects they were read from", () => {
    // the id is what the runtime saves a reader's notes under, so one id for
    // every tree this mode is pointed at is one set of notes for all of them:
    // the annotations written against one project's blockers would come back
    // on another's. It is also what a run lists a board by, so two of them
    // under one id is a run refused for a duplicate no author ever wrote
    expect(board([{}], [], "alpha").id).toBe("project-state-alpha");
    expect(board([{}], [], "beta").id).toBe("project-state-beta");
  });

  it("should leave lease problems to the status board", () => {
    const data = stateBoard(
      {
        project: "sample",
        streams: [STREAM],
        excluded: [],
        flagged: [],
        legacy: [],
        leases: [],
        leaseProblems: [{ id: "alpha", reason: "unreadable" }],
      },
      "2026-08-29 12:00Z",
    );

    expect(blocksOf(data, "reading", "callout")).toEqual([]);
  });

  it("should still name itself where the tree names no project", () => {
    // a tree directly beneath the filesystem root has no directory to be
    // named after, and there is only ever one of those to collide with
    expect(board([{}], [], "").id).toBe("project-state");
  });

  it("should ask nothing, so its drawer offers no reply to send", () => {
    expect(board().reply).toBeUndefined();
  });

  it("should put what is stuck first, with the action that would unstick it", () => {
    const stuck: Task = {
      ...DONE,
      id: "BBB01",
      status: "blocked",
      task: "Ship it",
      unblock: "get the signing key",
    };
    const data = board([{ tasks: [DONE, stuck] }]);

    expect(data.sections[0]!.id).toBe("blocked");
    expect(data.sections[0]!.title).toBe("1 task cannot move");
    expect(JSON.stringify(blocksOf(data, "blocked", "table"))).toContain(
      "get the signing key",
    );
  });

  it("should say plainly that nothing is stuck rather than drawing an empty table", () => {
    const data = board();

    expect(data.sections[0]!.title).toBe("Nothing is blocked");
    expect(blocksOf(data, "blocked", "table")).toStrictEqual([]);
    expect(blocksOf(data, "blocked", "callout")[0]).toMatchObject({
      tone: "good",
    });
  });

  it("should draw one group per stream, holding only what it still owes", () => {
    const open: Task = { ...DONE, id: "AAA02", status: "working" };
    const drawn = JSON.stringify(
      blocksOf(board([{ tasks: [DONE, open] }]), "owed", "ledger"),
    );

    expect(drawn).toContain("AAA02");
    expect(drawn).not.toContain("AAA01");
  });

  it("should count every task in a group's bar, not only the ones it draws", () => {
    // the rows and the ratio disagree on purpose: a stream of ninety done rows
    // and one working row would hide the working row, and the reader still has
    // to be able to see that the ninety exist
    const open: Task = { ...DONE, id: "AAA02", status: "working" };
    const [ledger] = blocksOf(board([{ tasks: [DONE, open] }]), "owed", "ledger");

    expect(ledger).toMatchObject({
      groups: [{ label: "alpha", progress: { done: 1, of: 2 } }],
    });
  });

  it("should carry every field a task records into the row it opens", () => {
    // the whole point of the block: a card showed the id, the summary and the
    // status, and a reader who wanted the acceptance criterion or the blocking
    // dependency had to leave the board and go and read the state file
    const stuck: Task = {
      ...DONE,
      id: "AAA02",
      status: "blocked",
      depends: ["AAA01"],
      acceptance: ["goal.mdcx#sc-2"],
      evidence: ["tried twice"],
      unblock: "get the signing key",
    };
    const drawn = JSON.stringify(
      blocksOf(board([{ tasks: [stuck] }]), "owed", "ledger"),
    );

    for (const carried of [
      "AAA01",
      "read.ts",
      "goal.mdcx#sc-2",
      "tried twice",
      "get the signing key",
    ])
      expect(drawn, carried).toContain(carried);
  });

  it("should say a finished stream is finished rather than drawing an empty group", () => {
    expect(JSON.stringify(blocksOf(board(), "owed", "ledger"))).toContain(
      "every recorded task is done",
    );
  });

  it("should tell a stream with nothing left from one that records no tasks", () => {
    // the two look identical from outside — no rows — and mean opposite things
    const emptyOf = (tasks: Task[]): unknown =>
      (blocksOf(board([{ tasks }]), "owed", "ledger")[0] as { groups: { empty: string }[] })
        .groups[0]!.empty;

    expect(emptyOf([])).not.toBe(emptyOf([DONE]));
  });

  it("should measure only the streams that have something to measure", () => {
    // a meter drawn out of an empty table reads as no progress rather than as
    // no record, and the meter block refuses a total of zero anyway
    const data = board([{ id: "alpha" }, { id: "beta", tasks: [] }]);
    const [meters] = blocksOf(data, "progress", "readiness");

    expect(meters).toMatchObject({
      items: [{ label: "alpha", value: 1, of: 1, note: "working" }],
    });
  });

  it("should not draw a stream whose table it could not read as finished", () => {
    // `every` is true over nothing, so a stream with no readable tasks used to
    // sit on the rail as finished work while the same board tagged it working
    const data = board([
      { id: "unmeasured", tasks: [] },
      { id: "finished", tasks: [DONE] },
    ]);
    const [rail] = blocksOf(data, "recent", "timeline");

    expect(
      (rail as { items: { state: string }[] }).items.map(({ state }) => state),
    ).toStrictEqual(["pending", "done"]);
  });

  it("should order the rail by when each stream was last written to", () => {
    const data = board([
      { id: "older", updated: "2026-08-01T00:00:00Z" },
      { id: "newer", updated: "2026-08-28T00:00:00Z" },
    ]);
    const [rail] = blocksOf(data, "recent", "timeline");

    expect(JSON.stringify(rail)).toContain("newer");
    expect((rail as { items: { when: string }[] }).items[0]!.when).toBe(
      "2026-08-28T00:00:00Z",
    );
  });

  it("should name a file that records a work id other than its own", () => {
    const said = JSON.stringify(
      blocksOf(
        board([{ id: "alpha", claimed: "beta" }]),
        "reading",
        "callout",
      ),
    );

    expect(said).toContain("alpha records beta");
  });

  it("should say nothing about work ids where every file agrees", () => {
    expect(
      JSON.stringify(blocksOf(board(), "reading", "callout")),
    ).not.toContain("work id that is not its own");
  });

  it("should list every stream it set aside, one row each with the reason it gave", () => {
    const [, excluded] = blocksOf(
      board([{}], [{ id: "long-done", reason: "completed and stale", issues: [] }]),
      "reading",
      "table",
    );

    expect(excluded).toMatchObject({
      rows: [{ cells: [{ text: [{ kind: "code", text: "long-done" }] }, { text: "completed and stale" }] }],
    });
  });

  it("should list a legacy stream as set aside without calling it a gap in the record", () => {
    const legacy = {
      id: "old",
      reason: "legacy Markdown stream, handled by hand",
      issues: [{ code: "legacy_stream" as const, path: "works/old/state.md", message: "legacy" }],
    };
    const data = board([{}], [legacy, { id: "long-done", reason: "completed and stale", issues: [] }]);
    const [, excluded] = blocksOf(data, "reading", "table");

    expect(blocksOf(data, "reading", "callout")).toMatchObject([{ tone: "neutral", lead: "2 excluded" }]);
    expect(
      (excluded as { rows: { cells: { verdict?: string }[] }[] }).rows.map(({ cells }) => cells[1]!.verdict),
    ).toStrictEqual([undefined, undefined]);
  });

  it("should draw a next action as an opening rather than as a fixed count", () => {
    // the two places a next action is drawn cut it in opposite directions and
    // neither could be read: the owner chip took 80 characters, so three of
    // seven chips stopped inside a word, and the rail took all of it, so its
    // longest entry ran to 1,307 characters beside a median of 110
    const next = `Human review and merge draft PR #94. ${"Then more prose. ".repeat(40)}`;
    const data = board([{ next }]);
    const said = JSON.stringify([
      ...blocksOf(data, "progress", "owners"),
      ...blocksOf(data, "recent", "timeline"),
    ]);

    expect(said).toContain("Human review and merge draft PR #94.");
    expect(said).not.toContain("Then more prose.");
    expect(said).toContain("…");
  });

  it("should draw a state file's markup as meaning, not as punctuation", () => {
    // there is no markup pass-through anywhere in this format, so a paragraph
    // handed over verbatim arrived as literal asterisks and backticks: the
    // board drew "**Batch 2 is delivered.**" exactly as the file writes it
    const data = board([{ next: "Mark `completed` once **merged**." }]);
    const said = JSON.stringify([
      ...blocksOf(data, "progress", "owners"),
      ...blocksOf(data, "recent", "timeline"),
    ]);

    expect(said).not.toContain("**");
    expect(said).not.toContain("`");
    expect(said).toContain('{"kind":"code","text":"completed"}');
    expect(said).toContain('{"kind":"mark","text":"merged"}');
  });

  it("should count the whole tree in the masthead", () => {
    const open: Task = { ...DONE, id: "AAA02", status: "working" };
    const stuck: Task = { ...DONE, id: "AAA03", status: "blocked", unblock: "ask Ada" };

    expect(board([{ tasks: [DONE, open, stuck] }]).masthead.meta).toStrictEqual([
      { label: "Live streams", value: "1" },
      { label: "Open tasks", value: "2" },
      { label: "Blocked", value: "1" },
      { label: "Read at", value: "2026-08-29 12:00Z" },
    ]);
  });

  it("should keep retired tasks out of open work while showing completed and retired progress separately", () => {
    const superseded: Task = { ...DONE, id: "AAA02", status: "superseded" };
    const cancelled: Task = { ...DONE, id: "AAA03", status: "cancelled" };
    const open: Task = { ...DONE, id: "AAA04", status: "planned" };
    const data = board([{ tasks: [DONE, superseded, cancelled, open] }]);
    const meta = data.masthead.meta;
    const [ledger] = blocksOf(data, "owed", "ledger");
    const readiness = blocksOf(data, "progress", "readiness");

    expect(meta).toContainEqual({ label: "Open tasks", value: "1" });
    expect(JSON.stringify(ledger)).toContain("AAA04");
    expect(JSON.stringify(ledger)).not.toContain("AAA02");
    expect(JSON.stringify(ledger)).not.toContain("AAA03");
    expect(JSON.stringify(readiness)).toContain('"value":1');
    expect(JSON.stringify(readiness)).toContain('"of":2');
  });

  it.each(["superseded", "cancelled"] as const)("should finish a stream with a done task and a %s task", (status) => {
    const retired: Task = { ...DONE, id: "AAA02", status };
    const data = board([{ tasks: [DONE, retired] }]);
    const [readiness] = blocksOf(data, "progress", "readiness");
    const [rail] = blocksOf(data, "recent", "timeline");

    expect(data.masthead.meta).toContainEqual({ label: "Open tasks", value: "0" });
    expect(readiness).toMatchObject({ items: [{ value: 1, of: 1 }] });
    expect(rail).toMatchObject({ items: [{ state: "done" }] });
  });

  it("should render an entirely retired stream without a zero-total meter or completed claim", () => {
    const superseded: Task = { ...DONE, id: "AAA02", status: "superseded" };
    const cancelled: Task = { ...DONE, id: "AAA03", status: "cancelled" };
    const data = board([{ tasks: [superseded, cancelled] }]);
    const readiness = blocksOf(data, "progress", "readiness");
    const [rail] = blocksOf(data, "recent", "timeline");
    const [ledger] = blocksOf(data, "owed", "ledger");

    expect(data.masthead.meta).toContainEqual({ label: "Open tasks", value: "0" });
    expect(readiness).toStrictEqual([]);
    expect(blocksOf(data, "progress", "callout").length).toBeGreaterThan(0);
    expect(rail).toMatchObject({ items: [{ state: "pending" }] });
    expect(ledger).toMatchObject({ groups: [{ label: "alpha" }] });
    expect((ledger as { groups: { progress?: unknown }[] }).groups[0]).not.toHaveProperty("progress");
    expect(JSON.stringify(ledger)).not.toContain("every recorded task is done");
    expect(() => renderPage(data, { css: "", boot: "", runtime: "" })).not.toThrow();
  });
});
