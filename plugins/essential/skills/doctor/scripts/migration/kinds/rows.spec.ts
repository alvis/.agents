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

  if (history?.status === "invalid") throw new Error(JSON.stringify(history.issues));

  return { run: runMigration(migration, document, scope), conversion, history: history?.document };
}

/** the typed nodes of a converted live document */
const liveNodes = (run: ReturnType<typeof convert>["run"]) => (run.status === "converted" ? run.document.blocks.filter((block) => "type" in block) : []);

/** the prose a converted live document is written with; decoding escapes Markdown punctuation */
const liveProse = (run: ReturnType<typeof convert>["run"]) =>
  run.status === "converted" ? (run.input.blocks as readonly object[]).flatMap((block) => ("prose" in block ? [block.prose] : [])) : [];

/** the bodies a converted live document is written with, by ref; decoding escapes Markdown punctuation */
const liveBodies = (run: ReturnType<typeof convert>["run"]) =>
  run.status === "converted"
    ? Object.fromEntries((run.input.blocks as readonly { ref?: string; body?: string }[]).flatMap((block) => (block.ref ? [[block.ref, block.body]] : [])))
    : {};

/**
 * the bodies a history document is written with, by ref
 * @param conversion the raw conversion
 * @returns each typed node's body
 */
const historyBodies = (conversion: ReturnType<typeof convert>["conversion"]) =>
  Object.fromEntries(((conversion.history?.input.blocks ?? []) as readonly { ref?: string; body?: string }[]).flatMap((block) => (block.ref ? [[block.ref, block.body]] : [])));

describe("op:rowExtractors", () => {
  it("should keep a legacy trap with no verification as an unverified trap in history and no row as live prose", () => {
    const { run, history } = convert(
      "traps",
      "traps.md",
      "# Traps\n\n- Lamps flicker at dusk → the timer drifts → reset the timer weekly.\n- Keys stick: oil them → dust in the lock\n",
    );

    expect(liveNodes(run)).toEqual([]);
    expect(liveProse(run)).toEqual(["# Traps"]);
    expect(history && entitiesOf(history, "trap")).toEqual([
      expect.objectContaining({
        ref: "trap-lamps-flicker-at-dusk",
        attributes: expect.objectContaining({
          symptom: "Lamps flicker at dusk",
          cause: "the timer drifts",
          action: "reset the timer weekly.",
          verification: "unverified",
          unmet: ["verifiedAt", "evidence"],
          origin: { line: 3 },
        }),
      }),
      expect.objectContaining({
        ref: "trap-keys-stick-oil-them",
        attributes: expect.objectContaining({ symptom: "Keys stick: oil them", cause: "dust in the lock", unmet: ["action", "verifiedAt", "evidence"] }),
      }),
    ]);
  });

  it("should keep environment bullets as unverified claims observed at midnight UTC of the day the title gives, nested bullets as the body", () => {
    const { run, conversion, history } = convert(
      "environment",
      "environment.md",
      "# Environment (measured 2026-01-10)\n\n- Runtime: Node 24, run with `--test`.\n- Repos:\n  - lantern: jj;\n  - harbor.\n",
    );

    expect(liveNodes(run)).toEqual([]);
    // the leading `Key: value` bullets are claims, never header fields kept under their old names
    expect(run.status === "converted" && (run.document.attributes as { origin?: { original?: unknown } }).origin?.original).toBeUndefined();
    expect(history && entitiesOf(history, "claim")).toEqual([
      expect.objectContaining({
        ref: "env-runtime-node-24-run-with-test",
        attributes: expect.objectContaining({
          statement: "Runtime: Node 24, run with `--test`.",
          observedAt: "2026-01-10T00:00:00Z",
          unmet: ["evidence"],
          origin: { line: 3, original: { observedAt: "2026-01-10" } },
        }),
      }),
      expect.objectContaining({ ref: "env-repos", attributes: expect.objectContaining({ statement: "Repos:" }) }),
    ]);
    expect(historyBodies(conversion)["env-repos"]).toBe("- lantern: jj;\n- harbor.");
  });

  it("should place questions dated by an instant or a day live, the day at midnight UTC, and one with a word for its waiting time unverified in history", () => {
    const { run, history } = convert(
      "unresolved",
      "works/lantern-index/state/unresolved.md",
      [
        "# Unresolved questions (user)",
        "",
        "| ID | Question | Options | Waiting since |",
        "| --- | --- | --- | --- |",
        "| Q1 | Index titles first? | Yes (Recommended) · no | 2026-01-10T09:00:00Z |",
        '| Q2 (IDX) | Which shelf? — ANSWERED 2026-01-11: "the east shelf" | — | resolved |',
        "| Q3 | Label the drawers? | — | 2026-01-12 |",
        "| Q4 | Dust the lamps? | — | 2026-02-30 |",
        "",
      ].join("\n"),
    );

    expect(liveNodes(run)).toEqual([
      expect.objectContaining({
        type: "question",
        ref: "q-1",
        attributes: expect.objectContaining({
          text: "Index titles first?",
          owner: "../../../actors.mdcx#owner",
          waitingSince: "2026-01-10T09:00:00Z",
          awaitingUser: true,
          origin: { line: 5, original: { options: "Yes (Recommended) · no" } },
        }),
      }),
      expect.objectContaining({
        type: "question",
        ref: "q-3",
        attributes: expect.objectContaining({ waitingSince: "2026-01-12T00:00:00Z", awaitingUser: true, origin: { line: 7, original: { waitingSince: "2026-01-12" } } }),
      }),
    ]);
    expect(liveProse(run)).toEqual(["# Unresolved questions (user)"]);
    expect(history && entitiesOf(history, "question")).toEqual([
      expect.objectContaining({
        ref: "q-2",
        attributes: expect.objectContaining({
          text: "Which shelf?",
          owner: "../../../../actors.mdcx#owner",
          answer: '"the east shelf"',
          resolvedAt: "2026-01-11T00:00:00Z",
          awaitingUser: false,
          unmet: ["waitingSince"],
          origin: { line: 6, legacyId: "Q2 (IDX)", original: { waitingSince: "resolved", resolvedAt: "2026-01-11" } },
        }),
      }),
      // a day the calendar lacks is no instant, so the schema refuses it as written
      expect.objectContaining({ ref: "q-4", attributes: expect.objectContaining({ waitingSince: "2026-02-30", unmet: ["waitingSince"] }) }),
    ]);
  });

  it("should read a waiting day set in backticks as that day at midnight UTC, keeping the day without them", () => {
    const { run } = convert("unresolved", "works/lantern-index/state/unresolved.md", "# Unresolved (user)\n\n| ID | Question | Waiting since |\n| --- | --- | --- |\n| Q1 | Sweep? | `2026-01-13` |\n");

    expect(liveNodes(run)).toEqual([
      expect.objectContaining({ ref: "q-1", attributes: expect.objectContaining({ waitingSince: "2026-01-13T00:00:00Z", origin: { line: 5, original: { waitingSince: "2026-01-13" } } }) }),
    ]);
  });

  it("should place a question of a table without `(user)` live, owned by the unrecorded actor and not awaiting the user", () => {
    const { run, history } = convert(
      "unresolved",
      "works/lantern-index/state/unresolved.md",
      "# Unresolved\n\n| ID | Question | Waiting since |\n| --- | --- | --- |\n| Q1 | Which shelf? | 2026-01-10T09:00:00Z |\n",
    );

    expect(liveNodes(run)).toEqual([
      expect.objectContaining({
        type: "question",
        ref: "q-1",
        attributes: expect.objectContaining({ owner: "../../../actors.mdcx#unrecorded", awaitingUser: false, waitingSince: "2026-01-10T09:00:00Z" }),
      }),
    ]);
    expect(history).toBeUndefined();
  });

  it("should place a revision table row with an instant live, linking a legacy approval of its approval words", () => {
    const { run, conversion, history } = convert(
      "revisions",
      "works/lantern-index/state/revisions.md",
      [
        "# Revisions",
        "",
        "| Revision | Kind | Approved | Approver | What changed | Why |",
        "| --- | --- | --- | --- | --- | --- |",
        "| Plan 1 · Charter 2 | first approval | 2026-01-10T09:00:00Z | owner in review | Initial plan | first review |",
        "| Plan 2 | amendment | 2026-01-11 | owner | Added IDX02 | — |",
        "",
      ].join("\n"),
    );

    expect(liveNodes(run)).toEqual([
      expect.objectContaining({
        type: "revision",
        ref: "plan-1",
        attributes: expect.objectContaining({
          at: "2026-01-10T09:00:00Z",
          what: "Initial plan",
          why: "first review",
          approval: "../approvals.mdcx#approval-revision-plan-1",
          origin: { line: 5, original: { Kind: "first approval", revision: "Plan 1 · Charter 2" } },
        }),
      }),
    ]);
    expect(history && entitiesOf(history, "revision")).toEqual([
      expect.objectContaining({
        ref: "plan-2",
        attributes: expect.objectContaining({
          at: "2026-01-11T00:00:00Z",
          approval: "../../approvals.mdcx#approval-revision-plan-2",
          unmet: ["why"],
          origin: expect.objectContaining({ original: expect.objectContaining({ at: "2026-01-11" }) }),
        }),
      }),
    ]);
    expect(conversion.approvals).toEqual([
      expect.objectContaining({ ref: "approval-revision-plan-1", attributes: expect.objectContaining({ state: "legacy", quote: "Approver: owner in review", recordedAt: "2026-01-10T09:00:00Z" }) }),
      expect.objectContaining({ ref: "approval-revision-plan-2", attributes: expect.not.objectContaining({ recordedAt: expect.anything() }) }),
    ]);
  });

  it("should type revision sections and revision bullets, keeping each section verbatim as the body", () => {
    const { run, conversion, history } = convert(
      "revisions",
      "works/lantern-index/state/revisions.md",
      [
        "# Plan revisions",
        "",
        "- 2026-01-13T08:00:00Z revision 4 (plan) / charter 2: shelves split; approver: owner",
        "",
        "## Revision 3 — 2026-01-12",
        "",
        "- **Approver**: the owner, in review",
        "- **Trigger**: a shelf audit",
        "- **What changed**:",
        "  - IDX03 added.",
        "",
      ].join("\n"),
    );

    expect(liveNodes(run)).toEqual([
      expect.objectContaining({
        type: "revision",
        ref: "plan-3",
        attributes: expect.objectContaining({ at: "2026-01-12T00:00:00Z", what: "IDX03 added.", why: "a shelf audit", origin: expect.objectContaining({ original: { at: "2026-01-12" } }) }),
      }),
    ]);
    expect(liveBodies(run)["plan-3"]).toBe("- **Approver**: the owner, in review\n- **Trigger**: a shelf audit\n- **What changed**:\n  - IDX03 added.");
    expect(liveProse(run)).toEqual(["# Plan revisions"]);
    expect(history && entitiesOf(history, "revision")).toEqual([
      expect.objectContaining({
        ref: "plan-4",
        attributes: expect.objectContaining({ at: "2026-01-13T08:00:00Z", unmet: ["why"] }),
      }),
    ]);
    expect(history && entitiesOf(history, "raw")).toEqual([]);
  });

  it("should type a leading `Plan revision <n> / charter revision <n>: …` bullet as a revision, never as a header field", () => {
    const { run, history } = convert(
      "revisions",
      "works/lantern-index/state/revisions.md",
      "# Revisions\n\n- Work ID: `lantern-index`\n- Plan revision 2 / charter revision 2: explicit user approval replaces the shelf list with paged views.\n",
    );

    expect(run).toMatchObject({ status: "converted", unexplained: [] });
    expect(run.status === "converted" && run.input.attributes).toMatchObject({ workId: "lantern-index", origin: expect.not.objectContaining({ original: expect.anything() }) });
    expect(history && entitiesOf(history, "revision")).toEqual([
      expect.objectContaining({
        ref: "plan-2",
        attributes: expect.objectContaining({ what: "Plan revision 2 / charter revision 2: explicit user approval replaces the shelf list with paged views." }),
      }),
    ]);
  });

  it("should keep a leading key with no revision number as a header field of a revisions file", () => {
    const { run } = convert("revisions", "works/lantern-index/state/revisions.md", "# Revisions\n\n- Plan revision: `2`\n");

    expect(run.status === "converted" && run.input.attributes).toMatchObject({ origin: { original: { "Plan revision": "2" } } });
  });

  it("should keep a live row typed in history, its links from the history path, when the root refuses", () => {
    const { run, history } = convert(
      "unresolved",
      "works/lantern-index/state/unresolved.md",
      "# Unresolved (user)\n\n- Work ID: `Not A Slug`\n\n| ID | Question | Waiting since |\n| --- | --- | --- |\n| Q1 | Shelve? | 2026-01-10T09:00:00Z |\n",
    );

    expect(run.status).toBe("unconvertible");
    expect(history && entitiesOf(history, "question")).toEqual([
      expect.objectContaining({ ref: "q-1", attributes: expect.objectContaining({ owner: "../../../../actors.mdcx#owner", origin: { line: 7 } }) }),
    ]);
  });
});

describe("row parity", () => {
  const cases = [
    { kind: "traps", path: "traps.md", source: "# Traps\n\n- Lamps flicker at dusk → the timer drifts → reset the timer weekly.\n", ref: "trap-lamps-flicker-at-dusk", fact: "trap:lamps flicker at dusk" },
    { kind: "environment", path: "environment.md", source: "# Environment\n\n- Runtime: Node 24, run with\n  `--test`.\n", ref: "env-runtime-node-24-run-with-test", fact: "claim:runtime: node 24, run with `--test`." },
    {
      kind: "unresolved",
      path: "works/lantern-index/state/unresolved.md",
      source: "# Unresolved (user)\n\n| ID | Question | Waiting since |\n| --- | --- | --- |\n| Q4 | Which shelf? | 2026-01-10 |\n",
      ref: "q-4",
      fact: "question:4",
    },
    {
      kind: "revisions",
      path: "works/lantern-index/state/revisions.md",
      source: "# Plan revisions\n\n## Revision 3 — 2026-01-12\n\n- **Trigger**: a shelf audit\n- **What changed**: revision 1 retired.\n",
      ref: "plan-3",
      fact: "revision:3",
    },
  ];

  it.each(cases)("should account for every $kind row the converter places", ({ kind, path, source }) => {
    expect(convert(kind, path, source).run).toMatchObject({ status: "converted", unexplained: [] });
  });

  it.each(cases)("should report a $kind row the converter drops while keeping its residue", ({ kind, path, source, ref, fact }) => {
    const migration = genericMigrations[kind] as KindMigration;
    const document = legacy(path, source);
    const scope = context({ documents: [document] });
    const without = <Block,>(blocks: readonly Block[]): Block[] => blocks.filter((block) => !(typeof block === "object" && block !== null && "ref" in block && block.ref === ref));
    const faulty: KindMigration = {
      ...migration,
      convert: (input, given) => {
        const conversion = migration.convert(input, given);
        const history = conversion.history && { ...conversion.history, input: { ...conversion.history.input, blocks: without(conversion.history.input.blocks) } };

        return conversion.status === "converted"
          ? { ...conversion, input: { ...conversion.input, blocks: without(conversion.input.blocks) }, ...(history && { history }) }
          : conversion;
      },
    };

    expect(runMigration(faulty, document, scope)).toMatchObject({ status: "converted", unexplained: [`ids ${fact}`] });
  });
});
