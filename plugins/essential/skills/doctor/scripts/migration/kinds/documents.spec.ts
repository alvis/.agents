import { describe, expect, it } from "vitest";

import { decodeDocument, encodeDocument, entitiesOf } from "../../../../../scripts/state-codec.ts";
import { genericMigrations } from "./documents.ts";
import { context, legacy, runMigration } from "./test-support.ts";

import type { KindMigration } from "../contract.ts";

/**
 * converts inline legacy text through the generic migration of its kind
 * @param kind document kind
 * @param path state-root-relative legacy path
 * @param source legacy Markdown
 * @returns the run, the raw conversion, and its decoded history
 */
function convert(kind: string, path: string, source: string) {
  const migration = genericMigrations[kind] as KindMigration;
  const document = legacy(path, source);
  const scope = context({ documents: [document] });
  const conversion = migration.convert(document, scope);
  const history = conversion.history && decodeDocument(encodeDocument("history", conversion.history.input), "history", conversion.history.path);

  return { run: runMigration(migration, document, scope), conversion, history: history?.status === "decoded" ? history.document : undefined };
}

/**
 * rewrites the first prose block a pattern matches
 * @param blocks a converter's blocks
 * @param pattern what to replace
 * @param replacement its replacement
 * @returns the blocks with that prose rewritten
 */
function rewriteProse(blocks: readonly unknown[], pattern: RegExp, replacement: string): unknown[] {
  return blocks.map((block) => {
    const prose = (block as { prose?: unknown }).prose;

    return typeof prose === "string" && pattern.test(prose) ? { prose: prose.replace(pattern, replacement) } : block;
  });
}

describe("op:genericMigrations", () => {
  it("should map a working file's focus and handback and keep its other fields under their old names", () => {
    const { run, history } = convert(
      "working",
      "works/lantern-index/state/working.md",
      "# Current focus\n\n- Work ID: `lantern-index`\n- Updated: `2026-01-14T08:00:00Z`\n- Working now: Index the titles.\n- Handback point: Titles indexed.\n\n## Fast paths\n\n- Charter: [goal.md](../goal.md)\n",
    );

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      workId: "lantern-index",
      focus: "Index the titles.",
      handback: "Titles indexed.",
      origin: { original: { Updated: "2026-01-14T08:00:00Z" } },
    });
    expect(run.status === "converted" && run.document.blocks).toEqual([{ prose: expect.stringMatching(/^# Current focus\n\n## Fast paths/) }]);
    expect(history).toBeUndefined();
  });

  it("should turn a plan's approval into a legacy approval and keep the plan's sections as prose", () => {
    const { run, conversion } = convert(
      "plan",
      "works/lantern-index/plan.md",
      "# Plan\n\n- Work ID: `lantern-index`\n- Plan revision: `2`\n- Approved: `2026-01-11T10:00:00Z` by the owner\n- Charter: [goal.md](goal.md) · Tasks: [state.md](state.md)\n\n## Direction\n\n1. Titles first.\n",
    );

    expect(conversion.approvals).toEqual([
      expect.objectContaining({
        ref: "approval-plan-2",
        attributes: expect.objectContaining({ state: "legacy", subject: expect.objectContaining({ uri: "plan.md" }), recordedAt: "2026-01-11T10:00:00Z" }),
      }),
    ]);
    expect(run).toMatchObject({ status: "converted", document: { attributes: { origin: { original: { "Plan revision": "2" } } } } });
    expect(run.status === "converted" && run.document.blocks.at(-1)).toEqual({ prose: expect.stringContaining("Titles first") });
  });

  it("should keep the navigation fields of a header as raw recomputed fields", () => {
    const { history } = convert(
      "plan",
      "works/lantern-index/plan.md",
      "# Plan\n\n- Work ID: `lantern-index`\n- Charter: [goal.md](goal.md) · Tasks: [state.md](state.md)\n",
    );

    expect(history && entitiesOf(history, "raw")).toEqual([expect.objectContaining({ attributes: expect.objectContaining({ reason: "recomputed-field" }) })]);
  });

  it("should convert a decision whose header the schema accepts, its title as the headline", () => {
    const { run } = convert(
      "decision",
      "works/lantern-index/decisions/title-first.md",
      "# Index titles first\n\n- Status: `accepted`\n- Owner: Tech lead\n- Created: 2026-01-12T09:00:00Z\n- Source: owner review\n- affects: IDX02\n\n## Decision\n\nTitles before bodies.\n",
    );

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      headline: "Index titles first",
      status: "accepted",
      provenance: ["owner review"],
      affects: ["IDX02"],
    });
  });

  it("should keep a record header the schema refuses as an unverified record and its prose as preambles", () => {
    const { conversion, history } = convert(
      "decision",
      "works/lantern-index/decisions/title-first.md",
      "# Index titles first\n\n- Status: `accepted`\n- Owner: Tech lead\n- Created: 2026-01-12\n\n## Decision\n\nTitles before bodies.\n",
    );

    expect(conversion.status).toBe("unconvertible");
    expect(history?.blocks[0]).toEqual({ prose: "# Index titles first" });
    expect(history && entitiesOf(history, "decision")).toEqual([
      expect.objectContaining({ ref: "decision-title-first", attributes: expect.objectContaining({ unmet: ["created", "provenance"] }) }),
    ]);
    expect(history && entitiesOf(history, "preamble").map(({ ref }) => ref)).toEqual(["preamble-decision"]);
  });

  it("should name a record's missing status and every other unmet property when its header is missing", () => {
    const { history } = convert("decision", "works/lantern-index/decisions/board.md", "# Board answers\n\n| ID | Answer |\n| --- | --- |\n| D1 | Yes |\n");

    expect(history && entitiesOf(history, "decision")).toEqual([
      expect.objectContaining({ attributes: expect.objectContaining({ unmet: ["status", "owner", "created", "provenance"] }) }),
    ]);
  });

  it("should read the overview's state systems from their section", () => {
    const { run } = convert(
      "overview",
      "overview.md",
      "# State overview\n\n- Updated: `2026-01-14T08:00:00Z`\n\n## State systems\n\n- Version-controlled documentation: configured\n- Local operational state: configured\n- External specification authority: none\n",
    );

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      updated: "2026-01-14T08:00:00Z",
      stateSystems: { documentation: "configured", operational: "configured", externalSpecification: "none" },
    });
  });

  it.each<[string, string, string, (input: { attributes: Record<string, unknown>; blocks: readonly unknown[] }) => object, readonly string[]]>([
    [
      "decision",
      "works/lantern-index/decisions/title-first.md",
      "# Index titles first\n\n- Status: `accepted`\n- Owner: Tech lead\n- Created: 2026-01-12T09:00:00Z\n- Source: owner review\n\n## Decision\n\nTitles first.\n",
      (input) => ({ ...input, attributes: { ...input.attributes, status: "rejected" } }),
      ["statuses record:title-first=accepted"],
    ],
    [
      "overview",
      "overview.md",
      "# Overview\n\n- Updated: 2026-01-14T08:00:00Z\n\n## State systems\n\n- Version-controlled documentation: configured\n- Local operational state: configured\n- External specification authority: none\n\n## Streams\n\n| Work ID | Phase | Next |\n| --- | --- | --- |\n| `lantern-index` | `working` | Index titles. |\n| `harbor-sketch` | `parked` | Wait. |\n",
      (input) => ({ ...input, blocks: rewriteProse(input.blocks, /^\| `harbor-sketch`.*\n?/m, "") }),
      ["ids overview-row:harbor-sketch", "statuses overview-row:harbor-sketch=parked"],
    ],
    [
      "record-index",
      "works/lantern-index/decisions.md",
      "# Decisions\n\n- Last reconciled: 2026-01-14T08:00:00Z\n\n| Path | Status | Summary |\n| --- | --- | --- |\n| [title-first](decisions/title-first.md) | `accepted` | Titles first. |\n",
      (input) => ({ ...input, blocks: rewriteProse(input.blocks, /`accepted`/, "`superseded`") }),
      ["statuses record:title-first=accepted"],
    ],
    [
      "plan",
      "works/lantern-index/plan.md",
      "# Plan\n\n- Work ID: `lantern-index`\n\n## Tasks\n\n| ID | Status | Summary |\n| --- | --- | --- |\n| IDX01 | `done` | Titles. |\n| IDX02 | `todo` | Bodies. |\n",
      (input) => ({ ...input, blocks: rewriteProse(input.blocks, /^\| IDX02 .*\n?/m, "") }),
      ["ids task:IDX02", "statuses task:IDX02=todo"],
    ],
    [
      "backlogs",
      "backlogs.md",
      "# Backlogs\n\n| ID | Status | Summary |\n| --- | --- | --- |\n| [backlog-1](backlogs/backlog-1.md) | `open` | Later. |\n",
      (input) => ({ ...input, blocks: rewriteProse(input.blocks, /`open`/, "`closed`") }),
      ["statuses backlog:1=open"],
    ],
  ])("should report what the converter of a %s loses from its legacy header or table", (kind, path, source, sabotage, expected) => {
    const migration = genericMigrations[kind] as KindMigration;
    const document = legacy(path, source);
    const faulty: KindMigration = {
      ...migration,
      convert: (input, given) => {
        const conversion = migration.convert(input, given);

        return conversion.status === "converted" ? { ...conversion, input: sabotage(conversion.input as never) as typeof conversion.input } : conversion;
      },
    };

    expect(runMigration(migration, document)).toMatchObject({ status: "converted", unexplained: [] });
    expect(runMigration(faulty, document)).toMatchObject({ status: "converted", unexplained: expected });
  });

  it("should map a retrospective's front matter", () => {
    const { run } = convert(
      "retrospective",
      "journals/essential/2026-01-14-lantern-index.md",
      "---\nwork-id: lantern-index\ndomain: essential\nstarted: 2026-01-10\ncompleted: 2026-01-14T08:00:00Z\nsummary: Indexed the lantern notes.\n---\n\n# Lantern index\n\nTitles first paid off.\n",
    );

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      workId: "lantern-index",
      domain: "essential",
      completed: "2026-01-14T08:00:00Z",
    });
  });
});
