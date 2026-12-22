import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { STATE_DOCUMENTS } from "../state-model.ts";
import { WORK, createStateTree, edit, example } from "../state-codec/test-support.ts";
import { describeParseFailure, openSession } from "./documents.ts";
import { BUSY_STREAM, JOURNAL, busy, lines, readTree } from "./read-test-support.ts";
import { stateRead } from "./read.ts";

import * as receipt from "../state-codec/receipt.ts";

import type { DocumentKind } from "../state-model.ts";

const failure = vi.hoisted(() => ({ when: undefined as undefined | ((query: Record<string, unknown>) => boolean) }));

vi.mock("contextual-markdown@1.1.0", async (original) => {
  const actual = await original<typeof import("contextual-markdown@1.1.0")>();

  return {
    ...actual,
    select: (document: never, query: Record<string, unknown>) => {
      if (failure.when?.(query)) {
        failure.when = undefined;
        throw new Error("library bug");
      }

      return actual.select(document, query as never);
    },
  };
});

vi.mock("../state-codec/receipt.ts", async (original) => {
  const actual = await original<typeof import("../state-codec/receipt.ts")>();

  return { ...actual, verifyReceipt: vi.fn(actual.verifyReceipt) };
});

const HEAD = `---
kind: state
type: stream
schema: essential.state/v1
workId: ${WORK}
role: root
phase: working
---
# Nested

`;

/**
 * writes one task block
 * @param ref the task ref
 * @param status the task status
 * @param deps the refs it depends on
 * @returns the block
 */
const task = (ref: string, status: string, deps: readonly string[] = []): string =>
  `:: state:task {status: ${status}, summary: ${ref} work, targets: [], dependsOn: [${deps.join(", ")}], required: true, acceptance: [], owner: {role: Engineer}} #${ref}\n\n`;

const stream = (body: string): Record<string, string> => ({ [`works/${WORK}/state.mdcx`]: HEAD + body });

describe("fn:stateRead", () => {
  describe("every kind", () => {
    const streamKinds = Object.entries(STATE_DOCUMENTS)
      .filter(([, definition]) => definition.paths.every((path) => path.startsWith("works/")))
      .map(([kind]) => kind);
    const rootKinds = Object.keys(STATE_DOCUMENTS).filter((kind) => !streamKinds.includes(kind));
    const slugs: Readonly<Record<string, string>> = {
      "record-index": "decisions",
      history: "journal",
      memory: "essential",
      "review-area": "correctness",
      retrospective: "2026-12-01-state-lease",
      backlog: "backlog-12-html-comments",
    };

    it("should reach all 28 kinds", () => {
      expect(streamKinds.length + rootKinds.length).toEqual(28);
    });

    /** kinds the example tree has no file for, written where their first path pattern puts them */
    const absent = ["environment", "traps", "memory", "plan", "plan-detail", "discovery", "design", "evidence-log"] as const;

    it.each(Object.keys(STATE_DOCUMENTS))("should read the %s example as prose", (kind) => {
      const tree = createStateTree();

      if ((absent as readonly string[]).includes(kind)) {
        const pattern = STATE_DOCUMENTS[kind as keyof typeof STATE_DOCUMENTS].paths[0] as string;

        tree.write(pattern.replace("works/*", `works/${WORK}`).replace("memories/*", "memories/essential").replace("*", "sample"), example(kind as DocumentKind));
      }

      const result = stateRead(tree.root, { stream: WORK, doc: kind, slug: slugs[kind] });

      expect(result.status).toEqual("ok");
      expect(result.text).not.toMatch(/does not parse/);
    });

    it.each(["overview", "journals", "actors", "backlogs"])("should read the %s root document with no stream", (kind) => {
      const result = stateRead(createStateTree().root, { doc: kind });

      expect(result.status).toEqual("ok");
      expect(result.text).toMatch(new RegExp(`^${kind}`));
    });

    it("should read a document by path inside the stream or from the state root", () => {
      const tree = createStateTree();

      expect(stateRead(tree.root, { stream: WORK, doc: "decisions/zod-only" }).status).toEqual("ok");
      expect(stateRead(tree.root, { doc: `works/${WORK}/goal.mdcx` }).status).toEqual("ok");
      expect(stateRead(tree.root, { stream: WORK, doc: "../../../etc/passwd" })).toEqual({
        status: "not_found",
        text: "no state document at ../../../etc/passwd",
      });
    });

    it("should say a kind that lives in a stream needs one", () => {
      expect(stateRead(createStateTree().root, { doc: "stream" })).toEqual({
        status: "not_found",
        text: "stream lives in a stream; pass stream",
      });
    });

    it("should name the stream that does not exist and the ones that do", () => {
      expect(stateRead(createStateTree().root, { stream: "ghost" })).toEqual({
        status: "not_found",
        text: `no stream 'ghost'. Streams: ${WORK}`,
      });
      expect(stateRead(join(createStateTree().root, "empty"), { stream: "ghost" }).text).toEqual("no stream 'ghost'. Streams: none");
    });

    it("should find an archived stream by its id", () => {
      const tree = createStateTree();

      tree.write(`archive/old/state.mdcx`, example("stream"));

      expect(stateRead(tree.root, { stream: "old", doc: "stream" }).status).toEqual("ok");
    });

    it("should reject an unknown document name and list the kinds", () => {
      expect(readTree({ doc: "nonsense" }).text).toMatch(/^unknown document 'nonsense'\. Kinds: overview, /);
    });

    it("should name a missing kind and a legacy root document that never stands in for it", () => {
      const tree = createStateTree();

      writeFileSync(join(tree.root, "environment.md"), "# Environment\n");

      expect(stateRead(tree.root, { doc: "environment" })).toEqual({
        status: "not_found",
        text: "no environment document; legacy environment.md is listed as legacy state and not read",
      });
      expect(stateRead(tree.root, { doc: "traps" }).text).toEqual("no traps document");
    });

    it("should list a kind with several files, and say which names exist for a bad slug", () => {
      expect(readTree({ doc: "decision" }).text).toEqual(
        [
          "decision: slug | status | title | summary",
          "json-schema | superseded | Generate JSON Schema from TypeScript | Generate JSON Schema from TypeScript",
          "zod-only | superseded | Generate JSON Schema from TypeScript | Generate JSON Schema from TypeScript",
        ].join("\n"),
      );
      expect(readTree({ doc: "decision", slug: "nope" }).text).toEqual("no decision named 'nope'. Available: json-schema, zod-only");
      expect(readTree({ doc: "design", slug: "nope" }).text).toEqual("no design named 'nope'. Available: none");
    });

    it("should list a decision that does not parse in the listing", () => {
      const result = readTree({ doc: "decision" }, { [`works/${WORK}/decisions/broken.mdcx`]: "---\nkind: state\n" });

      expect(result.text).toMatch(/^broken \| - \| - \| works\/atlas-billing\/decisions\/broken\.mdcx does not parse/m);
    });

    it("should read the current journal when rolled segments sit beside it", () => {
      const result = readTree({ doc: "journal", tail: 1 }, { [`works/${WORK}/state/2026-01-journal.mdcx`]: JOURNAL, ...busy });

      expect(result.text).toMatch(/^event-4 /m);
    });
  });

  describe("legacy and broken documents", () => {
    it("should name a legacy stream and its path and never read it", () => {
      const tree = createStateTree();

      tree.write(`works/old/state.md`, "# legacy secrets\n");

      const result = stateRead(tree.root, { stream: "old", doc: "journal" });

      expect(result).toEqual({
        status: "legacy_stream",
        text: expect.stringMatching(/^legacy Markdown stream: stream old: works\/old\/state\.md is a legacy/),
        issues: [expect.objectContaining({ code: "legacy_stream", path: "works/old/state.md" })],
      });
      expect(result.text).not.toMatch(/secrets/);
      expect(stateRead(tree.root, { stream: "old", doc: "decisions/x" }).status).toEqual("legacy_stream");
    });

    it("should cite the line of a document that does not parse", () => {
      const result = readTree({ doc: "stream" }, { [`works/${WORK}/state.mdcx`]: `${BUSY_STREAM}\n:: state:task {status: planned #task-Z\n` });

      expect(result).toEqual({
        status: "parse_error",
        text: expect.stringMatching(/^works\/atlas-billing\/state\.mdcx does not parse at line \d+: /),
      });
    });

    it("should word a failure the parser gave no line for", () => {
      expect(describeParseFailure({ path: "a.mdcx", message: "bad" })).toEqual("a.mdcx does not parse: bad");
    });

    it("should skip a stream document that does not parse when a ref is looked up elsewhere", () => {
      const result = readTree({ ref: "event-1" }, { ...busy, [`works/${WORK}/state/working.mdcx`]: "---\n" });

      expect(result.text).toMatch(/^event-1 · /);
    });
  });

  describe("selectors", () => {
    it("should render one node labelled", () => {
      expect(readTree({ ref: "task-C" }, busy).text).toEqual("task-C · Status: planned\nWire the server");
    });

    it("should render several nodes as positional rows under one header per type, with empty values as dashes", () => {
      expect(readTree({ ref: ["note-a", "note-b"], fields: ["topic", "at"] }, busy).text).toEqual(
        ["note: ref | topic | at", "note-a | decision | 2026-12-05T18:00:00Z", "note-b | risk | -"].join("\n"),
      );
    });

    it("should look a ref up in the stream's other documents when no document is named, and name the ones not found with a likely typo", () => {
      const result = readTree({ ref: ["task-A", "event-3", "task-Q"] }, busy);

      expect(lines(result)).toEqual([
        "task: ref | status | summary",
        "task-A | done | Ship the contract",
        "event: ref | at | eventType | summary",
        "event-3 | 2026-12-05T12:00:00Z | status | Began the engine",
        "not found: task-Q (did you mean task-A?)",
      ]);
    });

    it("should not look elsewhere when a document is named", () => {
      expect(readTree({ doc: "stream", ref: "event-3" }, busy)).toEqual({
        status: "not_found",
        text: expect.stringMatching(/^not found: event-3\. Refs: ev-changed, ev-legacy, task-A/),
      });
    });

    it("should read a run of siblings by span or by a ref range", () => {
      const expected = ["task: ref | status | summary", "task-C | planned | Wire the server", "task-D | blocked | Wait on review"].join("\n");

      expect(readTree({ span: { from: "task-C", to: "task-D" } }, busy).text).toEqual(expected);
      expect(readTree({ ref: { from: "task-C", to: "task-D" } }, busy).text).toEqual(expected);
    });

    it("should refuse a span the library cannot resolve", () => {
      expect(readTree({ span: { from: "task-D", to: "task-A" } }, busy).status).toEqual("refused");
    });

    it("should filter by type, with or without the prefix and as a list, and by where with lists and not", () => {
      const planned = readTree({ type: "task", where: { status: "planned" } }, busy).text;

      expect(planned).toEqual(readTree({ type: ["state:task"], where: { status: ["planned"] } }, busy).text);
      expect(lines(readTree({ type: "task", where: { status: { not: "done" } } }, busy)).slice(1).map((line) => line.split(" | ")[0])).toEqual(["task-B", "task-C", "task-D"]);
      expect(lines(readTree({ type: ["task", "note"], where: { dependsOn: { includes: "task-A" } } }, busy)).slice(1).map((line) => line.split(" | ")[0])).toEqual(["task-B", "task-D"]);
    });

    it("should refuse a malformed condition with the library's reason", () => {
      expect(readTree({ where: { status: { a: 1, b: 2 } } }, busy).status).toEqual("refused");
    });

    it("should show only the fields asked for, per type when the read returns several", () => {
      const result = readTree({ type: ["task", "note"], ref: undefined, fields: { task: ["dependsOn"], note: ["topic"] } }, busy);

      expect(lines(result)).toEqual([
        "task: ref | dependsOn",
        "task-A | -",
        "task-B | task-A",
        "task-C | task-B",
        "task-D | task-A",
        "note: ref | topic",
        "note-a | decision",
        "note-b | risk",
      ]);
      expect(readTree({ type: "note", fields: { "state:note": ["by"] } }, busy).text).toMatch(/^note: ref \| by\nnote-a \| user\nnote-b \| -/);
    });

    it("should tell a field no node carries instead of printing silent dashes", () => {
      expect(lines(readTree({ type: "note", fields: ["bogus"] }, busy)).at(-1)).toEqual(
        "unknown field: bogus (available: topic, at, by, ref, body, text, owner, acceptance)",
      );
      expect(readTree({ type: "note", fields: { note: ["bogus"] } }, busy).text).toMatch(/unknown field: bogus/);
    });

    it("should cap summaries at a word boundary on list reads but not on a ref read or with full", () => {
      const long = (text: string): string => text.split("\n").find((line) => line.startsWith("task-B")) ?? "";

      expect(long(readTree({ type: "task" }, busy).text)).toMatch(/engine and…$/);
      expect(long(readTree({ type: "task" }, busy).text).length).toBeLessThan(200);
      expect(readTree({ ref: "task-B" }, busy).text).not.toMatch(/…/);
      expect(readTree({ ref: ["task-B", "task-A"] }, busy).text).not.toMatch(/…/);
      expect(readTree({ type: "task", full: true, limit: 2 }, busy).text).not.toMatch(/…$/m);
    });

    it("should cut at the limit with no word boundary near the end", () => {
      const noSpaces = BUSY_STREAM.replace(/summary: "Build the engine[^"]*"/, `summary: ${"x".repeat(300)}`);

      expect(readTree({ type: "task", limit: 3 }, { ...busy, [`works/${WORK}/state.mdcx`]: noSpaces }).text).toMatch(/task-B \| planned \| x{169}…/);
    });

    it("should return every field with full, including body and hiding bookkeeping", () => {
      expect(readTree({ ref: "task-A", full: true }, busy).text).toEqual(
        [
          "task-A · Status: done · Targets: a.ts · Required: true · Owner: Tech lead/tech-lead · Evidence: #ev-changed",
          "Ship the contract",
          "Acceptance: Every document kind validates.",
          "Ship the contract.",
        ].join("\n"),
      );
    });

    it("should use the Acceptance line of a task body before its criterion links", () => {
      expect(readTree({ ref: "task-B", fields: ["status", "acceptance"] }, busy).text).toEqual("task-B · Status: planned\nAcceptance: reads are cheaper than Markdown.");
    });

    it("should leave an acceptance link as written when its criterion cannot be found", () => {
      const missing = BUSY_STREAM.replace("acceptance: [goal.mdcx#sc-1], owner: {role: Tech lead", "acceptance: [goal.mdcx#sc-9, nowhere.mdcx#sc-1, plain], owner: {role: Tech lead");

      expect(readTree({ ref: "task-A", fields: ["acceptance"] }, { ...busy, [`works/${WORK}/state.mdcx`]: missing }).text).toEqual("task-A\nAcceptance: goal.mdcx#sc-9; nowhere.mdcx#sc-1; plain");
    });

    it("should read a section, a list of sections, and a heading path", () => {
      expect(readTree({ section: "Evidence" }, busy).text).toMatch(/^Evidence\nevidence: ref \| summary\nev-changed/);
      expect(lines(readTree({ section: ["Evidence", "Tasks"] }, busy)).filter((line) => /^(Evidence|Tasks)$/.test(line))).toEqual(["Evidence", "Tasks"]);
      expect(readTree({ section: { path: ["Busy stream", "Tasks"] } }, busy).text).toMatch(/^Tasks\ntask: ref/);
    });

    it("should read table rows by their first cell", () => {
      const table = BUSY_STREAM.replace("## Tasks", "| Name | Role |\n| --- | --- |\n| Ada | Lead |\n| Bo | Dev |\n\n## Tasks");

      expect(readTree({ row: ["Ada", "Bo"] }, { ...busy, [`works/${WORK}/state.mdcx`]: table }).text).toEqual("Ada | Lead\nBo | Dev");
    });

    it("should window a journal by tail, since, until, and limit with a cursor", () => {
      expect(lines(readTree({ doc: "journal", tail: 2 }, busy)).slice(1).map((line) => line.split(" | ")[0])).toEqual(["event-3", "event-4"]);
      expect(lines(readTree({ doc: "journal", since: "event-2", until: "2026-12-05T12:00:00Z" }, busy)).slice(1).map((line) => line.split(" | ")[0])).toEqual(["event-2", "event-3"]);
      expect(readTree({ doc: "journal", since: "2026-12-05T13:00:00Z" }, busy).text).toEqual("event-4 · At: 2026-12-05T13:00:00Z · EventType: decision\nChose select");
      expect(readTree({ doc: "journal", limit: 1 }, busy).text).toMatch(/\n… 3 more \(cursor 1\)$/);
      expect(readTree({ doc: "journal", limit: 2, cursor: "2" }, busy).text).not.toMatch(/more/);
      expect(readTree({ doc: "journal", limit: 2, cursor: "2" }, busy).text).toMatch(/event-3[^]*event-4/);
    });

    it("should tell an empty window and keep a node with no time out of it", () => {
      expect(readTree({ doc: "journal", since: "2027-01-01" }, busy)).toEqual({
        status: "empty",
        text: expect.stringMatching(/^no match in works\/atlas-billing\/state\/journal\.mdcx in that time window\. Refs: event-1/),
      });
      expect(readTree({ since: "2020-01-01", type: "task" }, busy).status).toEqual("empty");
    });

    it("should add the neighbours an around read asks for", () => {
      const result = readTree({ ref: "task-B", around: { parent: true, children: true, cites: true, citedBy: true, journal: true } }, busy);

      expect(lines(result)).toEqual([
        "task-B · Status: planned",
        expect.stringMatching(/^Build the engine and make/),
        "cites of task-B:",
        "task: ref | status | summary",
        "task-A | done | Ship the contract",
        "criterion: ref | text",
        "sc-1 | Every document kind validates.",
        "citedBy of task-B:",
        "task-C · Status: planned",
        "Wire the server",
        "journal of task-B:",
        "event: ref | at | eventType | summary",
        "event-3 | 2026-12-05T12:00:00Z | status | Began the engine",
        "event-4 | 2026-12-05T13:00:00Z | decision | Chose select",
      ]);
    });

    it("should follow cites into the documents the links name and find the journal of the path\'s own stream", () => {
      const tree = createStateTree();
      const result = stateRead(tree.root, { doc: `works/${WORK}/state.mdcx`, ref: "task-LFE", around: { cites: true, journal: true } });

      expect(result.text).toMatch(/cites of task-LFE:\ncriterion: ref \| text\nsc-1 \|[^\n]*\nevidence: ref \| summary\nev-contract-tests/);
      expect(result.text).toMatch(/journal of task-LFE:\nevent:/);
    });
  });

  describe("empty and missing", () => {
    it("should reply to a selector that matches nothing with the valid refs and headings", () => {
      expect(readTree({ type: "question" }, busy)).toEqual({
        status: "empty",
        text: "no match in works/atlas-billing/state.mdcx. Refs: ev-changed, ev-legacy, task-A, task-B, task-C, task-D, note-a, note-b. Headings: Busy stream, Evidence, Tasks",
      });
    });

    it("should cap the refs it lists", () => {
      const many = Array.from({ length: 25 }, (_, index) => `:: state:note {topic: risk} #note-${index}\n  n.\n`).join("\n");
      const result = readTree({ type: "question" }, { [`works/${WORK}/state.mdcx`]: `${BUSY_STREAM}\n${many}` });

      expect(result.text).toMatch(/Refs: (?:[^,]+, ){20}… 13 more\. Headings/);
    });

    it("should say none when a document has no refs or headings", () => {
      expect(readTree({ type: "question" }, { [`works/${WORK}/state.mdcx`]: BUSY_STREAM.slice(0, BUSY_STREAM.indexOf("# Busy")) }).text).toMatch(/Refs: none\. Headings: none$/);
    });

    it("should suggest nothing for a ref far from every real one", () => {
      expect(readTree({ ref: "zzzzzzzz" }, busy).text).toMatch(/^not found: zzzzzzzz\. Refs:/);
    });
  });

  describe("views", () => {
    it("should list the headings as an indented tree", () => {
      expect(readTree({ view: "outline" }, busy).text).toEqual("Busy stream\n  Evidence\n  Tasks");
    });

    it("should refuse an unknown view and name the views", () => {
      expect(readTree({ view: "diff" })).toEqual({ status: "refused", text: "unsupported view 'diff'. Views: brief, runnable, outline, task" });
    });

    it("should orient with the brief: owner, next action, counts, open tasks, and the latest events", () => {
      expect(lines(readTree({ view: "brief" }, busy))).toEqual([
        "atlas-billing · working · tech-lead",
        "Next: Build the engine.",
        "Tasks: 1 done, 2 planned, 1 blocked",
        expect.stringMatching(/^task-B \(planned\) Build the engine .*…$/),
        "task-C (planned) Wire the server",
        "task-D (blocked) Wait on review",
        "Latest events:",
        "2026-12-05T11:00:00Z status Finished",
        "2026-12-05T12:00:00Z status Began the engine",
        "2026-12-05T13:00:00Z decision Chose select",
      ]);
    });

    it("should narrow the brief's tasks by where and limit, and keep the latest events", () => {
      const tree = createStateTree();

      tree.write(`works/${WORK}/state.mdcx`, BUSY_STREAM);

      expect(stateRead(tree.root, { stream: WORK, view: "brief", where: { status: "blocked" }, limit: 1 }).text).toEqual(
        [
          "atlas-billing · working · tech-lead",
          "Next: Build the engine.",
          "Tasks: 1 blocked",
          "task-D (blocked) Wait on review",
          "Latest events:",
          "2026-12-05T18:00:00Z status Started the contract",
          "2026-12-06T09:00:00Z status Finished the contract",
        ].join("\n"),
      );
    });

    it("should show dashes in a brief for a stream with no owner, action, or tasks", () => {
      const bare = BUSY_STREAM.replace("nextOwner: tech-lead\n", "").replace("nextAction: Build the engine.\n", "").split("## Evidence")[0] ?? "";

      expect(readTree({ view: "brief" }, { [`works/${WORK}/state.mdcx`]: bare }).text).toEqual("atlas-billing · working · no owner\nNext: -\nTasks: none\nLatest events:\n2026-12-05T18:00:00Z status Started the contract\n2026-12-06T09:00:00Z status Finished the contract");
    });

    it("should say when the plan changed since its approval, cannot be checked, or is approved", () => {
      const plan = { [`works/${WORK}/plan.mdcx`]: example("plan"), [`works/${WORK}/approvals.mdcx`]: example("approvals") };

      expect(lines(readTree({ view: "brief" }, plan)).find((line) => line.startsWith("Plan"))).toEqual("Plan: changed since approval approval-plan-1");
      const tree = createStateTree();

      tree.write(`works/${WORK}/plan.mdcx`, example("plan"));
      rmSync(join(tree.root, `works/${WORK}/approvals.mdcx`));

      expect(lines(stateRead(tree.root, { stream: WORK, view: "brief" })).find((line) => line.startsWith("Plan"))).toEqual("Plan: not approved");
      expect(readTree({ view: "brief" }, { [`works/${WORK}/plan.mdcx`]: "---\nkind: state\ntype: plan\n---\n" }).text).toMatch(/Plan: cannot check its approval/);
    });

    it("should list the runnable tasks with status, summary, and acceptance", () => {
      expect(readTree({ view: "runnable" }, busy).text).toMatch(/^Runnable \(1\):\ntask-B · Status: planned\n.*\nAcceptance: reads are cheaper than Markdown\.$/);
    });

    it("should project runnable tasks to the requested fields and name a field no task carries", () => {
      const fields = ["summary"];
      const projected = readTree({ view: "runnable", fields }, busy).text;

      expect(projected.split("\n").slice(1).join("\n")).toEqual(readTree({ ref: "task-B", fields }, busy).text);
      expect(projected).not.toMatch(/unknown field/);
      expect(readTree({ view: "runnable", fields: ["sumary"] }, busy).text).toMatch(/\nunknown field: sumary \(available: .*summary.*\)$/);
    });

    it("should list several runnable tasks as rows, filter them, and report none", () => {
      const open = BUSY_STREAM.replace("dependsOn: [task-B], required: true, acceptance: []", "dependsOn: [task-A], required: true, acceptance: []");
      const files = { ...busy, [`works/${WORK}/state.mdcx`]: open };

      expect(readTree({ view: "runnable" }, files).text).toMatch(/^Runnable \(2\):\ntask: ref \| status \| summary \| acceptance\ntask-B \|/);
      expect(readTree({ view: "runnable", where: { summary: "Wire the server" } }, files).text).toMatch(/^Runnable \(1\):\ntask-C/);
      expect(readTree({ view: "runnable", limit: 1 }, files).text).toMatch(/^Runnable \(1\)/);
      expect(readTree({ view: "runnable", where: { status: "done" } }, files).text).toEqual("Runnable (0):");
      expect(readTree({ view: "runnable", where: { status: "done" }, fields: ["summary"] }, files).text).toEqual(readTree({ view: "runnable", where: { status: "done" } }, files).text);
    });
  });

  describe("receipts", () => {
    it("should word a receipt that no longer matches and never print a hash", () => {
      const result = readTree({ type: "evidence", fields: ["summary", "locator"] }, busy);

      expect(result.text).toEqual(
        ["evidence: ref | summary | locator", "ev-changed (changed since recorded) | Receipt that changed | state.mdcx#note-a", "ev-legacy (unverified (legacy hash)) | Receipt held at an old hash | state.mdcx#note-a"].join("\n"),
      );
      expect(readTree({ doc: "stream", full: true }, busy).text).not.toMatch(/[0-9a-f]{64}/);
    });

    it("should say nothing about a legacy receipt unless the locator was asked for", () => {
      expect(readTree({ type: "evidence" }, busy).text).not.toMatch(/unverified/);
    });

    it("should skip a locator that cites a URL, a path outside the state root, or a file that is not state", () => {
      const urls = BUSY_STREAM.replace('{uri: "state.mdcx#note-a", hash: "mdcx-c1:sha256:' + "0".repeat(64) + '"}', '{uri: "https://example.com/x", hash: "' + "2".repeat(64) + '"}').replace('{uri: "state.mdcx#note-a", hash: "' + "1".repeat(64) + '"}', '{uri: "../../../../x.mdcx", hash: "' + "3".repeat(64) + '"}');

      expect(readTree({ type: "evidence", fields: ["summary", "locator"] }, { [`works/${WORK}/state.mdcx`]: urls }).text).not.toMatch(/\(/);
    });

    it("should word a receipt on a removed state document and stay silent on a repository file absent from the state root", () => {
      const removed = BUSY_STREAM.replace('uri: "state.mdcx#note-a", hash: "mdcx-c1:sha256:' + "0".repeat(64), 'uri: "gone.mdcx#x", hash: "mdcx-c1:sha256:' + "0".repeat(64)).replace('uri: "state.mdcx#note-a", hash: "' + "1".repeat(64), 'uri: "src/code.ts", hash: "file:sha256:' + "4".repeat(64));

      expect(readTree({ type: "evidence" }, { [`works/${WORK}/state.mdcx`]: removed }).text).toEqual("evidence: ref | summary\nev-changed (removed since recorded) | Receipt that changed\nev-legacy | Receipt held at an old hash");
    });

    it("should find a receipt inside nested values", () => {
      const tree = createStateTree();

      expect(stateRead(tree.root, { stream: WORK, doc: "approvals", type: "approval", fields: ["state", "subject"] }).text).toMatch(/\napproval-plan-1 \(removed since recorded\) \| approved \| plan\.mdcx/);
    });

    it("should word a locator without a hash only when its state document is gone or cannot be read", () => {
      const cite = (uri: string): string => BUSY_STREAM.replace("inputs: [{uri: ci/runs/1}]", `inputs: [{uri: "${uri}"}]`);

      expect(readTree({ type: "evidence" }, { [`works/${WORK}/state.mdcx`]: cite("state.mdcx") }).text).toEqual("evidence: ref | summary\nev-changed (changed since recorded) | Receipt that changed\nev-legacy | Receipt held at an old hash");
      expect(readTree({ type: "evidence" }, { [`works/${WORK}/state.mdcx`]: cite("gone.mdcx") }).text).toMatch(/\nev-changed \(changed since recorded; removed since recorded\) \|/);
      expect(readTree({ type: "evidence" }, { [`works/${WORK}/state.mdcx`]: cite("state") }).text).toMatch(/\nev-changed \(changed since recorded; cannot verify \(unreadable\)\) \|/);
    });
  });

  describe("text cleaning", () => {
    it("should shorten commit ids to seven characters, drop hashes, and shorten parent links", () => {
      const tree = createStateTree();
      const rows = stateRead(tree.root, { stream: WORK, doc: "revisions", fields: ["at", "approval"] }).text;
      const stream = readTree({ doc: "stream", full: true }, busy).text;

      expect(rows).toMatch(/#approval-plan-1/);
      expect(stream).toMatch(/writtenUnder: afc05d6(?!\d)/);
      expect(stream).not.toMatch(/afc05d67e/);
    });

    it("should strip markup and escapes from a body", () => {
      expect(readTree({ ref: "note-a" }, busy).text).toEqual("note-a · Topic: decision · By: user · At: 2026-12-05T18:00:00Z\nKeep reads narrow, see the ADR and a link.".replace("note-a · Topic: decision · By: user · At: 2026-12-05T18:00:00Z\n", "note-a\n"));
    });
  });

  describe("sparse documents", () => {
    const bare = { [`works/${WORK}/decisions/bare.mdcx`]: "---\nkind: state\ntype: decision\nschema: essential.state/v1\n---\n" };

    it("should list a decision with no status, title, or headline using dashes", () => {
      expect(readTree({ doc: "decision" }, bare).text).toMatch(/^bare \| - \| - \| -$/m);
    });

    it("should read a document with no body", () => {
      expect(readTree({ doc: "decision", slug: "bare" }, bare).text).toEqual("decision");
    });

    it("should rethrow an error that is not a bad query", () => {
      expect(() => readTree({ type: "task", where: { get summary(): string { throw new Error("boom"); } } }, busy)).toThrow("boom");
    });
  });
  describe("neighbours of an around read", () => {
    const review = `---
kind: state
type: review-area
schema: essential.state/v1
area: correctness
---
# Correctness

:: state:finding {severity: P1, status: open, summary: Cites a task, evidence: ["../state.mdcx#task-A"], locator: {uri: "../state.mdcx#task-A"}} #finding-x
`;

    it("should not call a cross-document locator removed when its target is there", () => {
      const result = readTree({ ref: "task-A", around: { citedBy: true } }, { ...busy, [`works/${WORK}/reviews/correctness.mdcx`]: review });

      expect(result.text).toMatch(/citedBy of task-A:[\s\S]*finding-x/);
      expect(result.text).not.toMatch(/removed since recorded/);
    });

    it("should say the same about a direct read of the finding", () => {
      expect(readTree({ doc: "reviews/correctness", ref: "finding-x" }, { ...busy, [`works/${WORK}/reviews/correctness.mdcx`]: review }).text).not.toMatch(/removed/);
    });
  });

  describe("the runnable view", () => {
    const body =
      task("task-GAT", "done") +
      task("task-FIN", "planned", ["task-GAT"]) +
      task("task-FIN01", "planned") +
      task("task-FIN02", "planned", ["task-FIN01"]) +
      task("task-VAL", "planned", ["task-FIN"]) +
      task("task-VAL01", "planned") +
      task("task-SOL", "working", ["task-GAT"]);

    it("should list only leaves whose own and parent's predecessors are done", () => {
      const result = readTree({ view: "runnable" }, stream(body));

      expect(result.text).toMatch(/^Runnable \(2\):/);
      expect(result.text).toMatch(/task-FIN01/);
      expect(result.text).toMatch(/task-SOL/);
      expect(result.text).not.toMatch(/task-FIN \||task-FIN\b(?!0)/);
      expect(result.text).not.toMatch(/task-FIN02|task-VAL/);
    });
  });

  describe("tables in prose", () => {
    const hash = "a".repeat(64);
    const table = `\n| File | SHA-256 |\n| --- | --- |\n| a.onnx | ${hash} |\n| b.onnx | 1234 |\n`;

    it("should render cells apart and print no hash in a whole read", () => {
      const result = readTree({ doc: "stream" }, stream(table));

      expect(lines(result)).toContain("File | SHA-256");
      expect(lines(result)).toContain("b.onnx | 1234");
      expect(result.text).not.toMatch(/[0-9a-f]{40,}/);
    });

    it("should do the same inside a section read", () => {
      const result = readTree({ doc: "stream", section: "Nested" }, stream(table));

      expect(lines(result)).toContain("File | SHA-256");
      expect(result.text).not.toMatch(/[0-9a-f]{40,}/);
    });
  });

  describe("a ref the filters leave out", () => {
    it("should say what it is instead of calling it missing", () => {
      const result = readTree({ ref: "task-A", type: "evidence" }, busy);

      expect(result.status).toEqual("empty");
      expect(result.text).toMatch(/^no match: task-A is a task, not evidence\./);
      expect(result.text).not.toMatch(/did you mean task-A/);
    });

    it("should say the filter excluded it when a where did", () => {
      expect(readTree({ ref: "task-A", where: { status: "planned" } }, busy).text).toMatch(/^no match: task-A is excluded by where\./);
    });

    it("should never suggest the ref itself", () => {
      expect(readTree({ ref: ["task-A", "task-Q"], type: "evidence" }, busy).text).toMatch(/task-A is a task, not evidence; not found: task-Q/);
    });
  });

  describe("paging arguments", () => {
    it.each([
      [{ tail: -1 }, /tail must be a non-negative integer/],
      [{ tail: 1.5 }, /tail must be a non-negative integer/],
      [{ limit: -2 }, /limit must be a non-negative integer/],
      [{ cursor: "-1" }, /cursor must be a non-negative integer/],
      [{ cursor: "abc" }, /cursor must be a non-negative integer/],
    ])("should refuse %j", (input, message) => {
      const result = readTree({ doc: "journal", type: "event", ...input }, busy);

      expect(result.status).toEqual("refused");
      expect(result.text).toMatch(message);
    });

    it("should return nothing for tail 0", () => {
      expect(readTree({ doc: "journal", type: "event", tail: 0 }, busy).status).toEqual("empty");
    });

    it("should refuse a bad limit on a view too", () => {
      expect(readTree({ view: "brief", limit: -1 }, busy).status).toEqual("refused");
    });
  });

  describe("the stream argument", () => {
    it.each(["..", "../..", "a/b", "Works", "x y", ""])("should refuse %j", (stream) => {
      const result = readTree({ stream }, busy);

      expect(result.status).toEqual("refused");
      expect(result.text).toMatch(/not a Work ID/);
    });

    it("should still accept works/<id> and archive/<id> forms", () => {
      expect(readTree({ stream: `works/${WORK}`, doc: "stream" }, busy).status).toEqual("ok");
    });
  });

  describe("a malformed query", () => {
    it("should refuse a malformed query with the library's words", () => {
      const result = readTree({ where: { status: { bogus: 1 } } }, busy);

      expect(result.status).toEqual("refused");
      expect(result.text).toMatch(/Invalid condition for attribute "status"/);
    });
  });

  describe("front-matter receipts", () => {
    it("should word a changed receipt of the charter's materialization", () => {
      const tree = createStateTree();

      tree.write(`works/${WORK}/goal.mdcx`, edit("charter", "hash: 'file:sha256:1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0'", `hash: 'file:sha256:${"0".repeat(64)}'`));
      tree.write(`works/${WORK}/artifacts/spec-sync/materializations/rev-12.json`, "{}");

      const result = stateRead(tree.root, { stream: WORK, doc: "charter" });

      expect(lines(result)[0]).toMatch(/^charter .*\(changed since recorded\)/);
    });

    it("should say nothing when no receipt differs", () => {
      expect(lines(readTree({ doc: "charter" }))[0]).not.toMatch(/\(/);
    });
  });

  describe("locator bases", () => {
    const cite = (uri: string): Record<string, string> =>
      stream(`:: state:note {topic: x} #note-a\n  n.\n\n:: state:evidence {summary: e, locator: {uri: "${uri}", hash: "mdcx-c1:sha256:${"0".repeat(64)}"}} #ev-1\n`);

    it("should resolve a works/ locator against the state root", () => {
      expect(readTree({ type: "evidence" }, cite(`works/${WORK}/state.mdcx#note-a`)).text).toMatch(/ev-1 \(changed since recorded\)/);
    });

    it("should resolve any other locator against the citing document", () => {
      expect(readTree({ type: "evidence" }, cite("state.mdcx#note-a")).text).toMatch(/ev-1 \(changed since recorded\)/);
      expect(readTree({ type: "evidence" }, cite("gone.mdcx#note-a")).text).toMatch(/ev-1 \(removed since recorded\)/);
    });
  });

  describe("time bounds", () => {
    const events = (input: Record<string, string>): readonly string[] =>
      lines(readTree({ doc: "journal", type: "event", fields: ["at"], ...input }, busy));

    it("should read a date-only until as the end of that day", () => {
      expect(events({ until: "2026-12-05" })).toHaveLength(5);
    });

    it("should read the same date for since and until as that day", () => {
      expect(events({ since: "2026-12-05", until: "2026-12-05" })).toHaveLength(5);
    });

    it("should compare across offsets", () => {
      expect(events({ since: "2026-12-05T18:00:00+08:00" })).toHaveLength(5);
      expect(events({ since: "2026-12-05T19:00:00+08:00" })).toHaveLength(4);
    });

    it("should refuse a bound that is neither a time nor a ref", () => {
      expect(readTree({ doc: "journal", type: "event", since: "garbage" }, busy)).toEqual({
        status: "refused",
        text: "since must be an ISO time or a ref, got 'garbage'",
      });
    });
  });

  describe("an around read on a path", () => {
    it("should add journal events and citers on a path read with no stream", () => {
      const result = stateRead(createStateTreeWith(busy).root, { doc: `works/${WORK}/state.mdcx`, ref: "task-B", around: { citedBy: true, journal: true } });

      expect(result.text).toMatch(/citedBy of task-B:/);
      expect(result.text).toMatch(/journal of task-B:/);
    });
  });

  describe("a kind listed in full", () => {
    it("should render each decision under its slug when full is set", () => {
      const result = readTree({ doc: "decision", full: true });

      expect(lines(result)).toContain("## zod-only");
      expect(lines(result)).toContain("## json-schema");
      expect(result.text).toMatch(/Superseded by the Zod-only decision\./);
    });

    it("should stay a listing without full", () => {
      expect(readTree({ doc: "decision" }).text).toMatch(/^decision: slug \| status/);
    });
  });

  describe("neighbours in another document", () => {
    const review = `---
kind: state
type: review-area
schema: essential.state/v1
area: correctness
---
# Correctness

:: state:finding {severity: P1, status: open, summary: A, evidence: ["#finding-b"]} #finding-a

:: state:finding {severity: P2, status: open, summary: B} #finding-b
`;

    it("should run cites against the document the ref was found in", () => {
      const result = readTree({ ref: "finding-a", around: { cites: true } }, { [`works/${WORK}/reviews/correctness.mdcx`]: review });

      expect(result.text).toMatch(/cites of finding-a:\nfinding-b/);
    });
  });

  describe("failures that are not query errors", () => {
    it("should let an error from the library through, whether the query or the time bound raised it", () => {
      failure.when = (query) => Array.isArray(query.node) && query.node.includes("state:task");
      expect(() => readTree({ type: "task" }, busy)).toThrow("library bug");

      failure.when = (query) => query.ref === "event-1";
      expect(() => readTree({ doc: "journal", type: "event", since: "event-1" }, busy)).toThrow("library bug");
    });
  });

  describe("selections that reach less than asked", () => {
    it("should show the parse failure of a decision in a full listing", () => {
      const result = readTree({ doc: "decision", full: true }, { [`works/${WORK}/decisions/broken.mdcx`]: "---\nkind: state\n" });

      expect(result.text).toMatch(/^## broken\nworks\/atlas-billing\/decisions\/broken\.mdcx does not parse/m);
    });

    it("should say a ref left out by a section is outside the selection", () => {
      expect(readTree({ ref: "task-A", section: "Evidence" }, busy).text).toMatch(/^no match: task-A is outside the selection\./);
    });

    it("should refuse a ref bound that has no time", () => {
      expect(readTree({ type: "task", since: "task-A" }, busy)).toEqual({ status: "refused", text: "ref task-A has no time" });
    });

    it("should add nothing around a node of a root document, which has no stream", () => {
      const result = stateRead(createStateTree().root, { doc: "overview", ref: "preamble-goal", around: { cites: true, journal: true, parent: true } });

      expect(result.status).toEqual("ok");
      expect(result.text).not.toMatch(/journal of|cites of/);
    });

    it("should skip nodes without a ref when an around read comes with a section", () => {
      const result = readTree({ section: "Tasks", around: { children: true } }, busy);

      expect(result.status).toEqual("ok");
    });

    it("should cite a document outside the stream without finding it", () => {
      const outside = BUSY_STREAM.replace('evidence: ["#ev-changed"]', 'evidence: ["../../actors.mdcx#owner"]');
      const result = readTree({ ref: "task-A", around: { cites: true } }, { [`works/${WORK}/state.mdcx`]: outside });

      expect(lines(result).slice(2)).toEqual(["cites of task-A:", "sc-1", "Every document kind validates."]);
    });
  });
});

describe("sparse and unusual documents", () => {
  it("should say nothing about a plan that is approved", () => {
    const plan = example("plan");
    const digest = createHash("sha256").update(plan).digest("hex");
    const approvals = example("approvals").replaceAll("1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0", digest);
    const result = readTree({ view: "brief" }, { [`works/${WORK}/plan.mdcx`]: plan, [`works/${WORK}/approvals.mdcx`]: approvals });

    expect(result.text).not.toMatch(/Plan:/);
  });

  it("should leave the events out of a brief whose journal does not parse", () => {
    const result = readTree({ view: "brief" }, { ...busy, [`works/${WORK}/state/journal.mdcx`]: "---\nkind: state\n" });

    expect(result.text).not.toMatch(/Latest events/);
  });

  it("should leave out journal events of an around read when the journal does not parse", () => {
    const result = readTree({ ref: "task-B", around: { journal: true } }, { ...busy, [`works/${WORK}/state/journal.mdcx`]: "---\nkind: state\n" });

    expect(result.text).not.toMatch(/journal of/);
  });

  it("should fall back to the link when the criterion's document does not parse", () => {
    const result = readTree({ ref: "task-A", fields: ["acceptance"] }, { ...busy, [`works/${WORK}/goal.mdcx`]: "---\nkind: state\n" });

    expect(result.text).toMatch(/goal\.mdcx#sc-1/);
  });

  it("should read an acceptance that is not a list as written", () => {
    const text = BUSY_STREAM.replace("acceptance: [goal.mdcx#sc-1], owner: {role: Tech lead", "acceptance: nothing yet, owner: {role: Tech lead");

    expect(readTree({ ref: "task-A", fields: ["acceptance"] }, { [`works/${WORK}/state.mdcx`]: text }).text).toMatch(/Acceptance: nothing yet/);
  });

  it("should use the default fields for a type a by-type fields object leaves out", () => {
    expect(readTree({ type: ["task", "note"], fields: { task: ["status"] }, limit: 7 }, busy).text).toMatch(/note: ref \| body/);
  });

  it("should treat a decision ledger that decodes as another kind as no approval", () => {
    const result = readTree({ view: "brief" }, { [`works/${WORK}/plan.mdcx`]: example("plan"), [`works/${WORK}/approvals.mdcx`]: example("journal") });

    expect(result.text).toMatch(/Plan: not approved|Plan: cannot check/);
  });

  it("should read an archived stream given as archive/<id>", () => {
    const tree = createStateTree();

    renameSync(join(tree.root, `works/${WORK}`), join(tree.root, "works/moved"));
    mkdirSync(join(tree.root, "archive"), { recursive: true });
    renameSync(join(tree.root, "works/moved"), join(tree.root, `archive/${WORK}`));

    expect(stateRead(tree.root, { stream: `archive/${WORK}`, doc: "stream" }).status).toEqual("ok");
  });

  it("should not take a path that is no state kind for a document", () => {
    const tree = createStateTree();

    tree.write("notes/plain.mdcx", "---\nkind: state\n---\n");

    expect(stateRead(tree.root, { doc: "notes/plain.mdcx" }).status).toEqual("not_found");
  });

  it("should mark a file that exists but cannot be read as unreadable", () => {
    const tree = createStateTree();
    const target = join(tree.root, `works/${WORK}/state/working.mdcx`);

    chmodSync(target, 0o000);

    try {
      expect(openSession(tree.root).bytes(`works/${WORK}/state/working.mdcx`)).toEqual(process.getuid?.() === 0 ? expect.anything() : "unreadable");
    } finally {
      chmodSync(target, 0o644);
    }
  });
});

describe("fn:openSession", () => {
  it("should read a file's bytes once per session", () => {
    const tree = createStateTree();
    const session = openSession(tree.root);
    const first = session.bytes(`works/${WORK}/state.mdcx`);

    expect(session.bytes(`works/${WORK}/state.mdcx`)).toBe(first);
  });

  it("should list a scope's folders once per session", () => {
    const tree = createStateTree();
    const session = openSession(tree.root);
    const first = session.documents(`works/${WORK}`);

    tree.write(`works/${WORK}/decisions/later.mdcx`, "");

    expect(session.documents(`works/${WORK}`)).toBe(first);
    expect(openSession(tree.root).documents(`works/${WORK}`)).toContain(`works/${WORK}/decisions/later.mdcx`);
  });
});

describe("receipt verification cache", () => {
  it("should verify one receipt once however many nodes cite it", () => {
    const zero = `mdcx-c1:sha256:${"0".repeat(64)}`;
    const cite = (ref: string): string =>
      `:: state:evidence {summary: ${ref}, locator: {uri: "state.mdcx#note-a", hash: "${zero}"}} #${ref}\n\n`;
    const body = `---\nkind: state\ntype: stream\nschema: essential.state/v1\nworkId: ${WORK}\nrole: root\nphase: working\n---\n# S\n\n:: state:note {topic: x} #note-a\n  n.\n\n${cite("ev-1")}${cite("ev-2")}${cite("ev-3")}`;

    vi.mocked(receipt.verifyReceipt).mockClear();

    const result = readTree({ type: "evidence", fields: ["summary", "locator"] }, { [`works/${WORK}/state.mdcx`]: body });

    expect(result.text.match(/changed since recorded/g)).toHaveLength(3);
    expect(receipt.verifyReceipt).toHaveBeenCalledTimes(1);
  });
});

/**
 * builds an example tree after replacing files
 * @param files replacement files by path
 * @returns the tree
 */
function createStateTreeWith(files: Readonly<Record<string, string>>): ReturnType<typeof createStateTree> {
  const tree = createStateTree();

  for (const [path, content] of Object.entries(files)) tree.write(path, content);

  return tree;
}
