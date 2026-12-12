import { describe, expect, it } from "vitest";

import { decodeDocument, encodeDocument, entitiesOf } from "../../../../../scripts/state-codec.ts";
import { streamMigration } from "./stream.ts";

import type { Residue } from "../contract.ts";
import { CONTRACT_REVISION, context, fixture, legacy, runMigration } from "./test-support.ts";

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

/** a legacy root's header fields as live roots wrote them, by key */
const HEADER: Readonly<Record<string, string>> = {
  "State role": "`root`",
  "Work ID": "`beacon-sweep`",
  Phase: "`working`",
  Updated: "`2026-03-02T09:00:00Z`",
  "Plan revision": "`1`",
  "State revision": "`4`",
  "Written under": "`5e7caba3`",
  "Sync state": "Not required; no external specification.",
  "Review state": "Not started.",
};

/**
 * writes a legacy stream root whose header lacks the named fields
 * @param omit header keys the root never states
 * @param rest Markdown after the header
 * @returns the root at `works/beacon-sweep/state.md`
 */
function rootWithout(omit: readonly string[], rest = ""): ReturnType<typeof legacy> {
  const fields = Object.entries(HEADER).filter(([key]) => !omit.includes(key));

  return legacy("works/beacon-sweep/state.md", `# Work state\n${fields.map(([key, value]) => `- ${key}: ${value}`).join("\n")}\n${rest}`);
}

/**
 * the derived-field residue of a conversion
 * @param residue the conversion's residue
 * @returns each derived field's locator and detail
 */
const derived = (residue: readonly Residue[]): Residue[] => residue.filter(({ reason }) => reason === "derived_field");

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

  it("should keep an escaped pipe inside its task cell, so it adds no dependency", () => {
    const row = "| IDX03 | ✓ | done | Rewrite the cadence (`daily\\|weekly\\|never`), keep `p|q` and x \\| y [targets: src/cadence.ts] | IDX01, IDX02 | yes | SC-1 | role: Engineer | unit run green |";
    const source = fixture("works/lantern-index/state.md").source.replace(/^(\| idx-extra .*)$/m, `${row}\n$1`);
    const run = runMigration(streamMigration, legacy("works/lantern-index/state.md", source));

    expect(run.status === "converted" && run.legacyFacts.edges.filter((edge) => edge.startsWith("depends:task:IDX03->"))).toEqual([
      "depends:task:IDX03->task:IDX01",
      "depends:task:IDX03->task:IDX02",
    ]);
    expect(run.status === "converted" && entitiesOf(run.document, "task").find(({ ref }) => ref === "task-IDX03")?.attributes).toMatchObject({
      summary: "Rewrite the cadence (daily|weekly|never), keep p|q and x | y",
    });
    expect(run).toMatchObject({ status: "converted", unexplained: [] });
  });

  it("should never read an assumption table's ids and statuses as tasks", () => {
    const extra = "\n## Context\n\nThe index serves note search.\n\n### Assumptions\n\n| ID | Assumption | Verified by | Status |\n| --- | --- | --- | --- |\n| A1 | Titles fit in memory. | IDX01 | verified |\n| A2 | Bodies stay under 1 MB. | — | disproved; corrected by IDX02 |\n";
    const run = runMigration(streamMigration, legacy("works/lantern-index/state.md", `${fixture("works/lantern-index/state.md").source}${extra}`));

    expect(run.status === "converted" && [...run.legacyFacts.ids, ...run.legacyFacts.statuses].filter((fact) => fact.startsWith("task:A"))).toEqual([]);
    expect(run).toMatchObject({ status: "converted", unexplained: [] });
  });

  it("should read a task table whose header is written with code or emphasis marks as tasks", () => {
    const extra = "\n## Side tasks\n\n| `ID` | **Status** | Task | Depends on |\n| --- | --- | --- | --- |\n| IDX07 | done | Sketch the stemmer | IDX01 |\n";
    const run = runMigration(streamMigration, legacy("works/lantern-index/state.md", `${fixture("works/lantern-index/state.md").source}${extra}`));

    expect(run.status === "converted" && run.legacyFacts).toMatchObject({
      ids: expect.arrayContaining(["task:IDX07"]),
      statuses: expect.arrayContaining(["task:IDX07=done"]),
      edges: expect.arrayContaining(["depends:task:IDX07->task:IDX01"]),
    });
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

describe("op:streamMigration root header completion", () => {
  it("should fill an unstated sync and review state with the unrecorded value, reporting each", () => {
    const run = runMigration(streamMigration, rootWithout(["Sync state", "Review state"]));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ syncState: "unrecorded", reviewState: "unrecorded" });
    expect(derived(run.residue)).toEqual([
      expect.objectContaining({ path: "works/beacon-sweep/state.md", locator: "L2-L8", field: "syncState" }),
      expect.objectContaining({ path: "works/beacon-sweep/state.md", locator: "L2-L8", field: "reviewState" }),
    ]);
  });

  it("should take an unstated role and Work ID from the root file's place, reporting each", () => {
    const run = runMigration(streamMigration, rootWithout(["State role", "Work ID"]));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ role: "root", workId: "beacon-sweep" });
    expect(derived(run.residue).map(({ field }) => field)).toEqual(["role", "workId"]);
  });

  it("should take an unstated phase from the Status section of a header split by a blank line", () => {
    const document = legacy(
      "works/beacon-sweep/state.md",
      `${rootWithout(["Phase", "Plan revision", "State revision"]).source}\n- Plan revision: 1\n- State revision: 24\n\n## Status\n\n- Phase: \`running\`\n- Current focus: verification\n`,
    );
    const run = runMigration(streamMigration, document);

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ phase: "working", origin: { original: { phase: "running" } } });
    expect(derived(run.residue)).toEqual([expect.objectContaining({ locator: "L14", field: "phase", values: ["running"] })]);
  });

  it("should stamp an unstated Written under with the contract revision the migration writes under", () => {
    const run = runMigration(streamMigration, rootWithout(["Written under"]));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ writtenUnder: CONTRACT_REVISION });
    expect(derived(run.residue)).toEqual([expect.objectContaining({ field: "writtenUnder" })]);
  });

  it.each([
    ["an actor", "`pm`", "pm"],
    ["a skill", "`coding:fix`", "coding:fix"],
    ["a lease", "`<id>` lease (pm)", "<id> lease (pm)"],
  ])("should stamp a Written under that names %s instead of a revision with the contract revision, keeping the value", (_, written, kept) => {
    const run = runMigration(streamMigration, rootWithout(["Written under"], `- Written under: ${written}\n`));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ writtenUnder: CONTRACT_REVISION, origin: { original: { writtenUnder: kept } } });
    expect(derived(run.residue)).toEqual([expect.objectContaining({ field: "writtenUnder", values: [kept] })]);
  });

  it("should read a Written under that states a positive integer as that numeric revision", () => {
    const run = runMigration(streamMigration, rootWithout(["Written under"], "- Written under: `12`\n"));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ writtenUnder: 12 });
    expect(derived(run.residue)).toEqual([]);
  });

  it("should take an unstated Updated from the latest event time of the segments a journal index links", () => {
    const root = rootWithout(["Updated"]);
    const index = legacy(
      "works/beacon-sweep/state/journal.md",
      "# Journal\n\nAppend-only history is segmented, oldest first.\n\n- [01-journal-2026-03-01.md](01-journal-2026-03-01.md) — revisions 1–3.\n- [02-journal-2026-03-02.md](02-journal-2026-03-02.md) — current append target.\n",
    );
    const older = legacy("works/beacon-sweep/state/01-journal-2026-03-01.md", "# Journal\n\n- 2026-03-01T08:00:00Z lead@pm rev:3 status task-B1: Done\n");
    const newer = legacy("works/beacon-sweep/state/02-journal-2026-03-02.md", "# Journal\n\n- 2026-03-02T09:00:00Z lead@pm rev:4 status task-B2: Done\n- 2026-03-02T10:00:00+00:00 lead@pm rev:5 evidence: task-B2 benchmark recorded\n");
    const run = runMigration(streamMigration, root, context({ documents: [root, index, older, newer] }));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ updated: "2026-03-02T10:00:00Z" });
    expect(derived(run.residue)).toEqual([
      expect.objectContaining({ field: "updated", values: ["2026-03-02T10:00:00+00:00"], detail: expect.stringContaining("works/beacon-sweep/state/02-journal-2026-03-02.md L4") }),
    ]);
  });

  it("should never take an unstated Updated from a document a journal index links outside its folder", () => {
    const root = rootWithout(["Updated"]);
    const index = legacy(
      "works/beacon-sweep/state/journal.md",
      "# Journal\n\n- [01-journal-2026-03-01.md](01-journal-2026-03-01.md) — revisions 1–3.\n- [the sibling stream's journal](../../harbor-sketch/state/journal.md)\n",
    );
    const segment = legacy("works/beacon-sweep/state/01-journal-2026-03-01.md", "# Journal\n\n- 2026-03-01T08:00:00Z lead@pm rev:3 status task-B1: Done\n");
    const sibling = legacy("works/harbor-sketch/state/journal.md", "# Journal\n\n- 2026-03-09T08:00:00Z lead@pm rev:9 status task-H1: Done\n");
    const run = runMigration(streamMigration, root, context({ documents: [root, index, segment, sibling] }));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ updated: "2026-03-01T08:00:00Z" });
  });

  it("should leave an unstated Updated absent when a journal index links a segment the scope does not hold", () => {
    const root = rootWithout(["Updated"]);
    const index = legacy(
      "works/beacon-sweep/state/journal.md",
      "# Journal\n\n- [01-journal-2026-03-01.md](01-journal-2026-03-01.md) — revisions 1–3.\n- [02-journal-2026-03-02.md](02-journal-2026-03-02.md) — current append target.\n",
    );
    const segment = legacy("works/beacon-sweep/state/01-journal-2026-03-01.md", "# Journal\n\n- 2026-03-01T08:00:00Z lead@pm rev:3 status task-B1: Done\n");
    const conversion = streamMigration.convert(root, context({ documents: [root, index, segment] }));

    expect(conversion.status).toBe("unconvertible");
    expect(conversion.history?.input.blocks).toContainEqual(
      expect.objectContaining({ type: "stream", attributes: expect.objectContaining({ unmet: ["updated"] }) }),
    );
  });

  it("should take an unstated Updated from the latest event time the stream's journal records", () => {
    const root = rootWithout(["Updated"]);
    const journal = legacy(
      "works/beacon-sweep/state/journal.md",
      "# Journal\n\n- 2026-03-02T10:00:00Z lead@pm rev:4 status task-B2: Done\n- 2026-03-01T08:00:00Z lead@pm rev:3 status task-B1: Done\n- 2026-03-03 lead closing: archived on 2026-12-31T00:00:00Z\n",
    );
    const run = runMigration(streamMigration, root, context({ documents: [root, journal] }));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ updated: "2026-03-02T10:00:00Z" });
    expect(derived(run.residue)).toEqual([expect.objectContaining({ field: "updated", values: ["2026-03-02T10:00:00Z"] })]);
  });

  it("should respell a latest event time written with a +00:00 offset as the same UTC instant, quoting the legacy spelling", () => {
    const root = rootWithout(["Updated"]);
    const journal = legacy(
      "works/beacon-sweep/state/journal.md",
      "# Journal\n\n- 2026-03-01T08:00:00Z lead@pm rev:3 status task-B1: Done\n- 2026-03-02T10:00:00.507332+00:00 lead@pm rev:4 status task-B2: Done\n",
    );
    const run = runMigration(streamMigration, root, context({ documents: [root, journal] }));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ updated: "2026-03-02T10:00:00.507332Z" });
    expect(derived(run.residue)).toEqual([expect.objectContaining({ field: "updated", values: ["2026-03-02T10:00:00.507332+00:00"] })]);
  });

  it("should leave an unstated Updated absent when the journal's latest event time carries a non-UTC offset, never falling back to an earlier one", () => {
    const root = rootWithout(["Updated"]);
    const journal = legacy(
      "works/beacon-sweep/state/journal.md",
      "# Journal\n\n- 2026-03-02T09:00:00Z lead@pm rev:3 status task-B1: Done\n- 2026-03-02T11:30:00+02:00 lead@pm rev:4 status task-B2: Done\n",
    );
    const conversion = streamMigration.convert(root, context({ documents: [root, journal] }));

    expect(conversion.status).toBe("unconvertible");
    expect(conversion.history?.input.blocks).toContainEqual(
      expect.objectContaining({ type: "stream", attributes: expect.objectContaining({ unmet: ["updated"] }) }),
    );
  });

  it("should leave an unstated Updated absent when a zoneless event time may be the latest, whatever the host's zone", () => {
    const root = rootWithout(["Updated"]);
    const journal = legacy(
      "works/beacon-sweep/state/journal.md",
      "# Journal\n\n- 2026-03-02T09:00:00Z lead@pm rev:3 status task-B1: Done\n- 2026-03-01T22:00 lead@pm rev:4 status task-B2: Done\n",
    );
    const conversion = streamMigration.convert(root, context({ documents: [root, journal] }));

    expect(conversion.status).toBe("unconvertible");
    expect(conversion.history?.input.blocks).toContainEqual(
      expect.objectContaining({ type: "stream", attributes: expect.objectContaining({ unmet: ["updated"] }) }),
    );
  });

  it.each([
    ["a bare day", "2026-03-01"],
    ["a basic offset", "2026-03-02T10:00:00+0200"],
    ["a lowercase zone designator", "2026-03-02T10:00:00z"],
  ])("should leave an unstated Updated absent when %s may be the latest event time", (_, at) => {
    const root = rootWithout(["Updated"]);
    const journal = legacy(
      "works/beacon-sweep/state/journal.md",
      `# Journal\n\n- 2026-03-02T09:00:00Z lead@pm rev:3 status task-B1: Done\n- ${at} lead@pm rev:4 status task-B2: Done\n`,
    );
    const conversion = streamMigration.convert(root, context({ documents: [root, journal] }));

    expect(conversion.status).toBe("unconvertible");
    expect(conversion.history?.input.blocks).toContainEqual(
      expect.objectContaining({ type: "stream", attributes: expect.objectContaining({ unmet: ["updated"] }) }),
    );
  });

  it("should order past a zoneless event time no zone could make the latest", () => {
    const root = rootWithout(["Updated"]);
    const journal = legacy(
      "works/beacon-sweep/state/journal.md",
      "# Journal\n\n- 2026-03-01T08:00 lead@pm rev:3 status task-B1: Done\n- 2026-03-02T10:00:00Z lead@pm rev:4 status task-B2: Done\n",
    );
    const run = runMigration(streamMigration, root, context({ documents: [root, journal] }));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ updated: "2026-03-02T10:00:00Z" });
  });

  it("should quote the phase of a completed stream with no completion section as a legacy completion", () => {
    const run = runMigration(streamMigration, legacy("archive/beacon-sweep/state.md", rootWithout([]).source.replace("`working`", "`completed`")));

    expect(run.status === "converted" && entitiesOf(run.document, "completion")).toEqual([
      expect.objectContaining({ attributes: expect.objectContaining({ state: "legacy", quote: "Phase: `completed`" }) }),
    ]);
  });

  it("should link only the criteria the legacy charter defines, keeping a cell that cites a removed one", () => {
    const goal = fixture("works/lantern-index/goal.md");
    const root = legacy(
      "works/lantern-index/state.md",
      fixture("works/lantern-index/state.md").source.replace("| SC-1, SC-2 |", "| SC-1, SC-4 |"),
    );
    const run = runMigration(streamMigration, root, context({ documents: [root, goal] }));

    expect(run.status === "converted" && entitiesOf(run.document, "task").find(({ ref }) => ref === "task-IDX02")?.attributes).toMatchObject({
      acceptance: ["goal.mdcx#sc-1"],
      origin: { original: { acceptance: "SC-1, SC-4" } },
    });
    expect(run.residue).toContainEqual(expect.objectContaining({ reason: "invalid_value", field: "acceptance", values: ["SC-4"] }));
  });
});
