import { describe, expect, it } from "vitest";

import {
  decodeDocument,
  encodeDocument,
  entitiesOf,
} from "../../../../../scripts/state-codec.ts";

import { appendSweepEvent, journalMigration, sweepEvidence } from "./journal.ts";
import { context, legacy, runMigration } from "./test-support.ts";

import type { DocumentInput } from "../../../../../scripts/state-codec.ts";
import type { EvidenceOutput } from "../contract.ts";

const DIGEST = "a".repeat(64);
const SWEEP = {
  at: "2026-12-06T10:00:00Z",
  summary: "Migrated legacy Markdown state to MDCX",
  backupDir: "/backups/states/example/20261206T100000Z-aaaaaaaaaaaa/",
  planDigest: DIGEST,
};

const event = (ref: string): DocumentInput<"journal">["blocks"][number] => ({
  type: "event",
  ref,
  attributes: {
    at: "2026-12-01T09:00:00Z",
    actor: "lead",
    capability: "pm",
    eventType: "status",
    subject: "sample-stream",
    summary: "Started",
  },
});

const journal = (
  ...blocks: DocumentInput<"journal">["blocks"]
): DocumentInput<"journal"> => ({
  attributes: { schema: "essential.state/v1", workId: "sample-stream" },
  blocks,
});

describe("fn:appendSweepEvent", () => {
  it("should append a schema-valid sweep event linking the stream root's evidence for the run", () => {
    const source = encodeDocument("journal", appendSweepEvent(journal(), SWEEP));
    const decoded = decodeDocument(source, "journal", "journal.mdcx");

    expect(decoded.status).toBe("decoded");
    expect(
      decoded.status === "decoded" && entitiesOf(decoded.document, "event"),
    ).toEqual([
      expect.objectContaining({
        ref: "event-1-1",
        attributes: expect.objectContaining({
          at: SWEEP.at,
          eventType: "sweep",
          subject: "sample-stream",
          evidence: [`../state.mdcx#${sweepEvidence(SWEEP).ref}`],
        }),
      }),
    ]);
  });

  it("should bind the sweep's evidence node to the plan and backup by the plan digest", () => {
    expect(sweepEvidence(SWEEP)).toEqual({
      type: "evidence",
      ref: "ev-sweep-aaaaaaaaaaaa",
      attributes: expect.objectContaining({
        locator: { uri: "/backups/states/example/20261206T100000Z-aaaaaaaaaaaa/plan.json", hash: DIGEST },
      }),
    });
  });

  it("should number the event after the highest state revision already booked", () => {
    const result = appendSweepEvent(
      journal(
        event("event-3-1"),
        { prose: "Note." },
        event("event-3-2"),
        event("event-1-5"),
      ),
      SWEEP,
    );

    expect(result.blocks).toHaveLength(5);
    expect(result.blocks.at(-1)).toEqual(
      expect.objectContaining({ ref: "event-3-3" }),
    );
  });
});

const JOURNAL_PATH = "works/sample-stream/state/journal.md";
const LEGACY = [
  "# Journal",
  "",
  "- 2026-11-02T09:00:00Z lead@pm rev:1 status task-ABC: Started [evidence: run 12 green]",
  "- 2026-11-02T09:30:00Z Lead@orchestration rev:1 status task-ABC: Reviewed",
  "- 2026-11-02T10:15Z lead planning: picked option two",
  "- notes without a stamp",
  "- 2026-11-02T11:00Z — handed over to review",
  "",
].join("\n");

/**
 * converts the synthetic journal and decodes its history document
 * @returns the run and the decoded history document
 */
function convertJournal() {
  const document = legacy(JOURNAL_PATH, LEGACY);
  const scope = context({ documents: [document] });
  const conversion = journalMigration.convert(document, scope);
  const run = runMigration(journalMigration, document, scope);
  const history = conversion.history;
  const decoded =
    history &&
    decodeDocument(encodeDocument("history", history.input), "history", history.path);

  return { conversion, run, history, decoded };
}

describe("op:journalMigration", () => {
  it("should link a grammar event's evidence to a node it hands to the stream root", () => {
    const { conversion, run } = convertJournal();

    expect(run.status === "converted" && entitiesOf(run.document, "event")[0]).toMatchObject({
      attributes: { subject: "task-ABC", evidence: ["../state.mdcx#ev-journal-3"] },
    });
    expect(conversion.rootEvidence).toEqual([
      expect.objectContaining({
        ref: "ev-journal-3",
        attributes: expect.objectContaining({ summary: "run 12 green" }),
      }),
    ]);
  });

  it("should keep an event with a refused capability as an unverified history node", () => {
    const { conversion, decoded } = convertJournal();

    expect(decoded?.status).toBe("decoded");
    expect(conversion.residue).toContainEqual(
      expect.objectContaining({
        locator: "L4",
        placement: expect.objectContaining({ form: "unverified", path: "works/sample-stream/legacy/state/journal.mdcx" }),
      }),
    );
    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "event")).toContainEqual(
      expect.objectContaining({
        attributes: expect.objectContaining({ unmet: ["capability"], capability: "orchestration" }),
      }),
    );
  });

  it("should keep a pre-grammar line as an unverified event, its minute-precision time as written", () => {
    const { decoded } = convertJournal();

    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "event")).toContainEqual(
      expect.objectContaining({
        ref: "event-line-5",
        attributes: expect.objectContaining({
          at: "2026-11-02T10:15Z",
          actor: "lead",
          subject: "planning",
          summary: "picked option two",
          unmet: ["at", "capability", "eventType"],
        }),
      }),
    );
  });

  it("should keep an off-grammar line as a raw node with the time it stated and no seconds invented", () => {
    const { decoded } = convertJournal();
    // the codec escapes Markdown punctuation in a body; the unescaped text is the legacy line
    const raws = (decoded?.status === "decoded" ? entitiesOf(decoded.document, "raw") : []).map(
      (block) => ({ ...block, body: block.body.replace(/\\(.)/g, "$1") }),
    );

    expect(raws).toEqual([
      expect.objectContaining({ ref: "raw-6", attributes: expect.not.objectContaining({ at: expect.anything() }) }),
      expect.objectContaining({
        ref: "raw-7",
        attributes: expect.objectContaining({
          reason: "off-grammar",
          intended: "event",
          at: "2026-11-02T11:00:00Z",
          atPrecision: "minute",
        }),
        body: "- 2026-11-02T11:00Z — handed over to review",
      }),
    ]);
  });

  it("should account for every legacy fact", () => {
    const { run } = convertJournal();

    expect(run.status === "converted" && run.unexplained).toEqual([]);
  });

  it("should take a line-end evidence trailer off before splitting the subject, so its evidence becomes a stream-root evidence node", () => {
    const document = legacy(JOURNAL_PATH, "# Journal\n\n- 2026-11-30T16:05:00Z lead@pm rev:2 approval: the owner approved revision 7 [evidence: session 41; note 7]\n");
    const scope = context({ documents: [document] });
    const conversion = journalMigration.convert(document, scope);
    const run = runMigration(journalMigration, document, scope);

    expect(conversion.rootEvidence).toEqual([
      expect.objectContaining({ ref: "ev-journal-3", attributes: expect.objectContaining({ summary: "session 41; note 7" }) }),
    ]);
    expect(run).toMatchObject({ status: "converted", unexplained: [] });
  });

  it.each([
    ["drops the stream-root evidence nodes", (evidence: readonly EvidenceOutput[]) => evidence.filter(() => false)],
    ["writes another summary on a stream-root evidence node", (evidence: readonly EvidenceOutput[]) => evidence.map((node) => ({ ...node, attributes: { ...node.attributes, summary: "another run" } }))],
  ])("should report the event's evidence when the converter %s, whatever its residue says", (_, sabotage) => {
    const document = legacy(JOURNAL_PATH, LEGACY);
    const faulty: typeof journalMigration = {
      ...journalMigration,
      convert: (input, given) => {
        const conversion = journalMigration.convert(input, given);

        return conversion.status === "converted" ? { ...conversion, rootEvidence: sabotage(conversion.rootEvidence ?? []) } : conversion;
      },
    };

    const run = runMigration(faulty, document, context({ documents: [document] }));

    expect(run.status === "converted" && run.unexplained).toEqual(["evidence event:2026-11-02T09:00:00Z|status|task-ABC~run 12 green"]);
  });

  it.each<[string, (block: { attributes: Record<string, unknown> }) => readonly unknown[]]>([
    ["writes a wrong subject on", (block) => [{ ...block, attributes: { ...block.attributes, subject: "another-subject" } }]],
    ["drops, keeping its residue,", () => []],
  ])("should report the event when the converter %s an unverified history event", (_, sabotage) => {
    const document = legacy(JOURNAL_PATH, LEGACY);
    const scope = context({ documents: [document] });
    const faulty: typeof journalMigration = {
      ...journalMigration,
      convert: (input, given) => {
        const conversion = journalMigration.convert(input, given);
        const history = conversion.history!;
        const blocks = history.input.blocks.flatMap<unknown>((block) =>
          "type" in block && block.type === "event" && block.ref === "event-1-4" ? sabotage(block as never) : [block],
        );

        return { ...conversion, history: { ...history, input: { ...history.input, blocks } as unknown as typeof history.input } };
      },
    };

    const run = runMigration(faulty, document, scope);

    expect(run.status === "converted" && run.unexplained).toEqual([expect.stringMatching(/^ids event:[^|]+\|status\|/)]);
  });
});
