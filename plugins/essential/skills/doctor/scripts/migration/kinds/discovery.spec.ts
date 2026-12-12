import { describe, expect, it } from "vitest";

import { decodeDocument, encodeDocument, entitiesOf } from "../../../../../scripts/state-codec.ts";
import { discoveryMigration } from "./discovery.ts";
import { context, fixture, legacy } from "./test-support.ts";

/**
 * converts the fixture discovery file and decodes its history document
 * @returns the conversion and the decoded history
 */
function convertDiscovery() {
  const document = fixture("works/lantern-index/state/discovery.md");
  const conversion = discoveryMigration.convert(document, context({ documents: [document] }));
  const history = conversion.history;
  const decoded = history && decodeDocument(encodeDocument("history", history.input), "history", history.path);

  return { conversion, history: decoded?.status === "decoded" ? decoded.document : undefined };
}

describe("op:discoveryMigration", () => {
  it("should keep each ledger row as an unverified observation naming what it lacks", () => {
    const { conversion, history } = convertDiscovery();

    expect(conversion.status).toBe("unconvertible");
    expect(history && entitiesOf(history, "observation")).toEqual([
      expect.objectContaining({
        ref: "obs-f1",
        body: "Notes average two hundred words",
        attributes: expect.objectContaining({
          evidence: "sampled ten notes",
          unmet: ["observedAt", "evidence"],
          origin: expect.objectContaining({ legacyId: "F1", original: { Kind: "fact", Disposition: "settled" } }),
        }),
      }),
      expect.objectContaining({ ref: "obs-f2", attributes: expect.objectContaining({ unmet: ["observedAt"] }) }),
    ]);
  });

  it("should keep a section outside the ledger as a preamble", () => {
    const { history } = convertDiscovery();

    expect(history && entitiesOf(history, "preamble")).toEqual([
      expect.objectContaining({ ref: "preamble-rejected-alternatives", body: expect.stringContaining("hosted search service") }),
    ]);
  });

  it("should account for every ledger row", () => {
    const document = fixture("works/lantern-index/state/discovery.md");

    expect(discoveryMigration.legacyFacts(document).ids).toEqual(expect.arrayContaining(["observation:F1", "observation:F2"]));
  });

  it("should account for every row of a ledger written without closing pipes", () => {
    const source = fixture("works/lantern-index/state/discovery.md").source.replace(/ \|$/gm, "");
    const document = legacy("works/lantern-index/state/discovery.md", source);

    expect(discoveryMigration.legacyFacts(document).ids).toEqual(expect.arrayContaining(["observation:F1", "observation:F2"]));
  });
});
