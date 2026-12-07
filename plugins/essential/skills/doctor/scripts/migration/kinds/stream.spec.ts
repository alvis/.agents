import { describe, expect, it } from "vitest";

import { decodeDocument, encodeDocument, entitiesOf } from "../../../../../scripts/state-codec.ts";
import { streamMigration } from "./stream.ts";
import { context, fixture, legacy, runMigration } from "./test-support.ts";

/**
 * converts one fixture stream file and decodes its history document
 * @param path fixture path of the stream file
 * @returns the conversion and the decoded history, when the converter wrote one
 */
function convertStream(path: string) {
  const document = fixture(path);
  const conversion = streamMigration.convert(document, context({ documents: [document] }));
  const history = conversion.history;
  const decoded = history && decodeDocument(encodeDocument("history", history.input), "history", history.path);

  return { conversion, history: decoded?.status === "decoded" ? decoded.document : undefined };
}

describe("op:streamMigration", () => {
  it("should convert a stream root with its tasks and their evidence", () => {
    const document = fixture("works/lantern-index/state.md");
    const run = runMigration(streamMigration, document);

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      workId: "lantern-index",
      phase: "working",
      writtenUnder: "0a1b2c3d",
      stateRevision: 3,
    });
    expect(run.status === "converted" && entitiesOf(run.document, "task")).toEqual([
      expect.objectContaining({
        ref: "task-IDX01",
        attributes: expect.objectContaining({ status: "done", evidence: ["#ev-task-idx01"] }),
      }),
      expect.objectContaining({
        ref: "task-IDX02",
        attributes: expect.objectContaining({ status: "working", dependsOn: ["task-IDX01"] }),
      }),
    ]);
    expect(run.status === "converted" && run.unexplained).toEqual([]);
  });

  it("should report a task status the converter writes over", () => {
    const document = fixture("works/lantern-index/state.md");
    const faulty: typeof streamMigration = {
      ...streamMigration,
      convert: (input, given) => {
        const conversion = streamMigration.convert(input, given);

        if (conversion.status !== "converted") return conversion;

        const blocks = conversion.input.blocks.map((block) =>
          "type" in block && block.type === "task" && block.ref === "task-IDX01" ? { ...block, attributes: { ...block.attributes, status: "working" } } : block,
        );

        return { ...conversion, input: { ...conversion.input, blocks } as typeof conversion.input };
      },
    };

    expect(runMigration(faulty, document)).toMatchObject({ status: "converted", unexplained: ["statuses task:IDX01=done"] });
  });

  it("should account for the status of a row in a second task table it keeps in history", () => {
    const source = `${fixture("works/lantern-index/state.md").source}\n## Side tasks\n\n| ID | Status | Task | Depends on |\n| --- | --- | --- | --- |\n| T1 | done | Sketch the stemmer | IDX01 |\n`;
    const run = runMigration(streamMigration, legacy("works/lantern-index/state.md", source));

    expect(run.status === "converted" && run.legacyFacts.statuses).toContain("task:T1=done");
    expect(run).toMatchObject({ status: "converted", unexplained: [] });
  });

  it("should keep a task row that repeats an earlier row's id raw, accounting for its status", () => {
    const source = fixture("works/lantern-index/state.md").source;
    const row = source.split("\n").find((line) => line.startsWith("| IDX02 |"))!;
    const document = legacy("works/lantern-index/state.md", source.replace(row, `${row}\n${row.replace("Build the inverted index", "Build it again")}`));
    const run = runMigration(streamMigration, document);
    const history = streamMigration.convert(document, context({ documents: [document] })).history;

    expect(run).toMatchObject({ status: "converted", unexplained: [] });
    expect(run.status === "converted" && run.document.blocks.filter((block) => "type" in block && block.ref === "task-IDX02")).toHaveLength(1);
    const decoded = history && decodeDocument(encodeDocument("history", history.input), "history", history.path);

    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "raw")).toContainEqual(
      expect.objectContaining({ attributes: expect.objectContaining({ reason: "off-grammar" }), body: expect.stringContaining("Build it again") }),
    );
  });

  it.each([
    ["a second task table", `\n## Side tasks\n\n| ID | Status | Task | Depends on |\n| --- | --- | --- | --- |\n| IDX02 | done | Build it again | IDX01 |\n`, "IDX02", "Build it again"],
    ["an id off the task-id grammar", `\n## Side tasks\n\n| ID | Status | Task | Depends on |\n| --- | --- | --- | --- |\n| T1 | done | Sketch the stemmer | IDX01 |\n| T1 | done | Sketch it again | IDX01 |\n`, undefined, "Sketch it again"],
  ])("should keep a task row that repeats an id of %s raw", (_, extra, liveId, repeated) => {
    const document = legacy("works/lantern-index/state.md", `${fixture("works/lantern-index/state.md").source}${extra}`);
    const run = runMigration(streamMigration, document);
    const history = streamMigration.convert(document, context({ documents: [document] })).history;
    const decoded = history && decodeDocument(encodeDocument("history", history.input), "history", history.path);

    expect(run).toMatchObject({ status: "converted", unexplained: [] });
    if (liveId) expect(run.status === "converted" && run.document.blocks.filter((block) => "type" in block && block.ref === `task-${liveId}`)).toHaveLength(1);
    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "raw")).toContainEqual(
      expect.objectContaining({ attributes: expect.objectContaining({ reason: "off-grammar" }), body: expect.stringContaining(repeated) }),
    );
  });

  it("should never take a placeholder repeated in the id column for a repeated task", () => {
    const extra = "\n## Side tasks\n\n| ID | Status | Task | Depends on |\n| --- | --- | --- | --- |\n| — | done | Sweep the shelves | — |\n| — | done | Dust the lamps | — |\n";
    const document = legacy("works/lantern-index/state.md", `${fixture("works/lantern-index/state.md").source}${extra}`);
    const history = streamMigration.convert(document, context({ documents: [document] })).history;
    const decoded = history && decodeDocument(encodeDocument("history", history.input), "history", history.path);

    expect(runMigration(streamMigration, document)).toMatchObject({ status: "converted", unexplained: [] });
    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "raw").filter((node) => node.attributes.reason === "off-grammar" && /Sweep|Dust/.test(node.body ?? ""))).toEqual([]);
  });

  it("should map a stage word the board settled onto its phase and keep the word", () => {
    const source = fixture("works/lantern-index/state.md").source.replace("- Phase: `working`", "- Phase: `executing`");
    const run = runMigration(streamMigration, legacy("works/lantern-index/state.md", source));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      phase: "working",
      origin: { original: { phase: "executing" } },
    });
  });

  it("should keep a header field the stream has no property for in the root origin under its old name", () => {
    const source = fixture("works/lantern-index/state.md").source.replace("- State revision: `3`", "- State revision: `3`\n- Reviewer: the night shift");
    const run = runMigration(streamMigration, legacy("works/lantern-index/state.md", source));

    expect(run.status === "converted" && run.document.attributes.origin).toMatchObject({ original: { Reviewer: "the night shift" } });
  });

  it("should keep a valid task row whose id is off the grammar typed in history, its id in the origin", () => {
    const { history } = convertStream("works/lantern-index/state.md");

    expect(history && entitiesOf(history, "task")).toEqual([
      expect.objectContaining({
        ref: "task-idx-extra",
        attributes: expect.objectContaining({ status: "planned", origin: expect.objectContaining({ legacyId: "idx-extra" }) }),
      }),
    ]);
  });

  it("should keep navigation and the recomputed status section as raw recomputed fields", () => {
    const { history } = convertStream("works/lantern-index/state.md");

    expect(history && entitiesOf(history, "raw").filter(({ attributes }) => attributes.reason === "recomputed-field")).toHaveLength(2);
  });

  it("should keep a stream root whose phase the schema refuses as an unverified stream", () => {
    const { conversion, history } = convertStream("works/harbor-sketch/state.md");

    expect(conversion.status).toBe("unconvertible");
    expect(history && entitiesOf(history, "stream")).toEqual([
      expect.objectContaining({
        ref: "stream-harbor-sketch",
        attributes: expect.objectContaining({ phase: "parked", unmet: ["phase"] }),
      }),
    ]);
  });

  it("should archive a parked stream migrating into the archive, quoting its phase as a legacy completion", () => {
    const source = fixture("works/harbor-sketch/state.md").source;
    const run = runMigration(streamMigration, legacy("archive/harbor-sketch/state.md", source));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ phase: "archived", origin: { original: { phase: "parked" } } });
    expect(run.status === "converted" && entitiesOf(run.document, "completion")).toEqual([
      expect.objectContaining({ attributes: expect.objectContaining({ state: "legacy", quote: expect.stringContaining("parked") }) }),
    ]);
  });

  it("should keep a valid task of a refused stream typed in history beside its evidence", () => {
    const { history } = convertStream("works/harbor-sketch/state.md");

    expect(history && entitiesOf(history, "task")).toEqual([
      expect.objectContaining({ ref: "task-HRB", attributes: expect.objectContaining({ status: "done", evidence: ["#ev-task-hrb"] }) }),
    ]);
    expect(history && entitiesOf(history, "evidence")).toEqual([
      expect.objectContaining({ ref: "ev-task-hrb", attributes: expect.objectContaining({ summary: "outline reviewed" }) }),
    ]);
  });

  it("should keep a pull-request monitor row as an unverified check, its summary as the unmet conclusion", () => {
    const { conversion, history } = convertStream("works/lantern-index/state/pr-monitor.md");

    expect(conversion.status).toBe("unconvertible");
    expect(history && entitiesOf(history, "pr-check")).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          pullRequest: 12,
          conclusion: "green (4/4)",
          unmet: ["check", "conclusion", "url", "observedAt"],
          origin: expect.objectContaining({ original: { Head: "1a2b3c4", Next: "wait for review" } }),
        }),
      }),
    ]);
  });

  it("should title a notes file's history with its heading and keep its free prose as preambles", () => {
    const document = legacy(
      "works/lantern-index/state/watch.md",
      "# Watch log\n\nChecked the lantern feed twice.\n\n## Findings\n\n- The feed lags at dusk.\n",
    );
    const conversion = streamMigration.convert(document, context({ documents: [document] }));
    const decoded = conversion.history && decodeDocument(encodeDocument("history", conversion.history.input), "history", conversion.history.path);

    expect(decoded?.status === "decoded" && decoded.document.blocks[0]).toEqual({ prose: "# Watch log" });
    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "preamble")).toEqual([
      expect.objectContaining({ ref: "preamble-notice", body: expect.stringContaining("Checked the lantern feed twice") }),
      expect.objectContaining({ ref: "preamble-findings", body: expect.stringContaining("The feed lags at dusk") }),
    ]);
    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "raw")).toEqual([]);
  });

  it("should keep a sync receipt row as an unverified sync run lacking its transition", () => {
    const { history } = convertStream("works/lantern-index/state/sync.md");

    expect(history && entitiesOf(history, "sync-run")).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({
          at: "2026-01-14T09:00:00Z",
          item: "#12",
          system: "tracker",
          outcome: "skipped: tracked natively",
          unmet: ["from", "to"],
        }),
      }),
    ]);
  });
});
