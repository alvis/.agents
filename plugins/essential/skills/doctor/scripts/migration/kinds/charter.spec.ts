import { describe, expect, it } from "vitest";

import { decodeDocument, encodeDocument, entitiesOf } from "../../../../../scripts/state-codec.ts";
import { charterMigration } from "./charter.ts";
import { context, fixture, legacy, runMigration } from "./test-support.ts";

/** the synthetic accepted charter, as text to vary */
const LANTERN = fixture("works/lantern-index/goal.md").source;

/** a coordinator charter whose anchors section names its lanes instead of a workspace; `LANES` is replaced per case */
const COORDINATOR = LANTERN.replace(
  "- kind: `jj` · locator: `/work/lantern` · revision semantics: change id",
  "This coordinator owns no workspace; each lane declares its own.\n\nLANES",
);

/**
 * converts inline charter text at the lantern-index location
 * @param source legacy charter Markdown
 * @returns the migration run
 */
function charterOf(source: string) {
  const document = legacy("works/lantern-index/goal.md", source);

  return runMigration(charterMigration, document, context({ documents: [document] }));
}

/**
 * converts one fixture charter and decodes its history document
 * @param path fixture path of the charter
 * @returns the conversion, the run, and the decoded history
 */
function convertCharter(path: string) {
  const document = fixture(path);
  const scope = context({ documents: [document] });
  const conversion = charterMigration.convert(document, scope);
  const history = conversion.history;
  const decoded = history && decodeDocument(encodeDocument("history", history.input), "history", history.path);

  return { conversion, run: runMigration(charterMigration, document, scope), decoded };
}

describe("op:charterMigration", () => {
  it("should convert criteria, scope, and the anchor of an accepted charter", () => {
    const { run } = convertCharter("works/lantern-index/goal.md");

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      workId: "lantern-index",
      revision: 1,
      specification: { sourceKind: "none", verificationStatus: "not-applicable" },
      anchors: [{ kind: "jj", locator: "/work/lantern", revisionSemantics: "change id" }],
    });
    expect(run.status === "converted" && entitiesOf(run.document, "criterion").map(({ ref }) => ref)).toEqual([
      "sc-1",
      "sc-2",
    ]);
    expect(run.status === "converted" && entitiesOf(run.document, "scope").map(({ attributes }) => attributes.disposition)).toEqual([
      "in",
      "out",
    ]);
  });

  it("should turn the approval words into a legacy approval linked to the unrecorded actor", () => {
    const { conversion } = convertCharter("works/lantern-index/goal.md");

    expect(conversion.approvals).toEqual([
      expect.objectContaining({
        ref: "approval-charter-1",
        attributes: expect.objectContaining({
          state: "legacy",
          approver: "../../actors.mdcx#unrecorded",
          recordedAt: "2026-01-10T09:30:00Z",
          origin: expect.objectContaining({ original: { approver: "the owner" } }),
        }),
      }),
    ]);
    expect(conversion.actors).toEqual([expect.objectContaining({ ref: "unrecorded", attributes: expect.objectContaining({ party: "unknown" }) })]);
  });

  it("should keep a navigation header as a raw recomputed field", () => {
    const { decoded } = convertCharter("works/lantern-index/goal.md");

    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "raw")).toEqual([
      expect.objectContaining({ attributes: expect.objectContaining({ reason: "recomputed-field", fields: { Plan: "[plan.md](plan.md)" } }) }),
    ]);
  });

  it("should keep a charter whose provenance kind the schema refuses as an unverified charter, its provenance as text", () => {
    const { conversion, decoded } = convertCharter("works/harbor-sketch/goal.md");

    expect(conversion.status).toBe("unconvertible");
    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "charter")).toEqual([
      expect.objectContaining({
        ref: "charter-harbor-sketch",
        attributes: expect.objectContaining({
          unmet: ["specification"],
          specification: expect.stringContaining("Source kind"),
          anchors: [{ kind: "git", locator: "/work/harbor", revisionSemantics: "commit id" }],
        }),
      }),
    ]);
    expect(conversion.approvals).toBeUndefined();
  });

  it("should keep the criteria and prose of a refused charter typed in history", () => {
    const { decoded } = convertCharter("works/harbor-sketch/goal.md");

    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "criterion")).toEqual([
      expect.objectContaining({ ref: "sc-1", attributes: expect.objectContaining({ expectedEvidence: "Review of the sketch" }) }),
    ]);
    expect(decoded?.status === "decoded" && entitiesOf(decoded.document, "preamble").map(({ ref }) => ref)).toEqual(["preamble-goal"]);
  });

  it("should give a lane charter its coordinator's provenance and keep the lane's words", () => {
    const { run } = convertCharter("works/lantern-lane/goal.md");

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      specification: { sourceKind: "none", verificationStatus: "not-applicable" },
      origin: { original: { specification: expect.stringContaining("inherited from works/lantern-index/goal.md") } },
    });
  });

  it("should keep a header field the charter has no property for in the root origin under its old name", () => {
    const run = charterOf(LANTERN.replace("- Plan: [plan.md](plan.md)", "- Sponsor: the lantern guild"));

    expect(run.status === "converted" && run.document.attributes.origin).toMatchObject({ original: { Sponsor: "the lantern guild" } });
  });

  it.each([
    ["a date-only verification of an inline source at midnight UTC", "inline", "verified", "2026-01-09", { sourceKind: "inline", verificationStatus: "verified", verifiedAt: "2026-01-09T00:00:00Z" }, { verifiedAt: "2026-01-09" }],
    ["a read external source as verified against its first link", "external", "read", "2026-01-09T10:00:00Z against main", { sourceKind: "external", verificationStatus: "verified", canonical: "https://tracker.example/issues/7" }, { verificationStatus: "read", canonical: "https://tracker.example/issues/7, https://tracker.example/issues/8" }],
    ["a conversation source as pending", "conversation", "pending", "pending", { sourceKind: "pending", verificationStatus: "pending" }, { sourceKind: "conversation" }],
    ["a local source as a repository source", "local", "verified", "2026-01-09T10:00:00Z", { sourceKind: "repo", verificationStatus: "verified" }, { sourceKind: "local" }],
    ["a pending notion source as pending, its link kept", "notion", "pending", "pending", { sourceKind: "pending", verificationStatus: "pending" }, { sourceKind: "notion", canonical: "https://tracker.example/issues/7, https://tracker.example/issues/8" }],
    ["a confirmed absent source as not applicable", "none", "confirmed", "2026-01-09, round-2 reply", { sourceKind: "none", verificationStatus: "not-applicable" }, { verificationStatus: "confirmed", verifiedAt: "2026-01-09, round-2 reply" }],
  ])("should map %s and keep the old values", (_, kind, status, at, specification, original) => {
    const run = charterOf(
      LANTERN.replace("- Source kind: `none`", `- Source kind: \`${kind}\``)
        .replace("- Canonical specification: none", "- Canonical specification: https://tracker.example/issues/7, https://tracker.example/issues/8")
        .replace("- Accepted revision/base: none", "- Accepted revision/base: `main`")
        .replace("- Last verification status: `not-applicable`", `- Last verification status: \`${status}\``)
        .replace("- Last verified at: none", `- Last verified at: ${at}`),
    );

    expect(run.status === "converted" && run.document.attributes).toMatchObject({ specification, origin: { original } });
  });

  it("should store a date-only verification at midnight UTC only for a verified source, never for a stale one", () => {
    const run = charterOf(
      LANTERN.replace("- Source kind: `none`", "- Source kind: `inline`")
        .replace("- Canonical specification: none", "- Canonical specification: the brief above")
        .replace("- Accepted revision/base: none", "- Accepted revision/base: `main`")
        .replace("- Last verification status: `not-applicable`", "- Last verification status: `stale`")
        .replace("- Last verified at: none", "- Last verified at: 2026-01-09"),
    );

    expect(run.status).toBe("unconvertible");
    expect(JSON.stringify(run)).not.toContain("2026-01-09T00:00:00Z");
  });

  it("should read a labelled anchor bullet and keep its label in the root origin", () => {
    const run = charterOf(
      LANTERN.replace(
        "- kind: `jj` · locator: `/work/lantern` · revision semantics: change id",
        "- **lantern (in use):** kind `jj`, locator `/work/lantern`, base `main`. Revision semantics: change id.",
      ),
    );

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      anchors: [{ kind: "jj", locator: "/work/lantern", revisionSemantics: "change id" }],
      origin: { original: { anchor1: expect.stringContaining("lantern (in use)") } },
    });
  });

  it("should name the lane streams of a coordinator whose anchors section links lane charters", () => {
    const run = charterOf(COORDINATOR.replace("LANES", "- Lanes: [lane](../lantern-lane/goal.md) and [sketch](../harbor-sketch/goal.md)."));

    expect(run.status === "converted" && run.document.attributes).toMatchObject({
      lanes: ["lantern-lane", "harbor-sketch"],
      origin: { original: { anchors: expect.stringContaining("Lanes:") } },
    });
    expect(run.status === "converted" && run.document.attributes).not.toHaveProperty("anchors");
  });

  it("should refuse a lane id that names no stream of the state root", () => {
    const conversion = charterMigration.convert(
      legacy("works/lantern-index/goal.md", COORDINATOR.replace("LANES", "- Lanes: [ghost](../ghost-lane/goal.md).")),
      context({ scope: "works/lantern-index" }),
    );

    expect(conversion.status).toBe("unconvertible");
    expect(conversion.residue).toEqual(expect.arrayContaining([expect.objectContaining({ detail: expect.stringContaining("ghost-lane") })]));
  });

  it("should account for every success criterion", () => {
    const { run } = convertCharter("works/lantern-index/goal.md");

    expect(run.status === "converted" && run.unexplained).toEqual([]);
  });
});
