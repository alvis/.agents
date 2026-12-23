import { describe, expect, it } from "vitest";

import { bootstrapDocuments } from "./state-bootstrap.ts";
import { decodeDocument, kindForPath } from "./state-codec.ts";

describe("bootstrap documents", () => {
  it.each([
    ["421", "01234567"],
    ["2026", "1e100000"],
  ])(
    "should keep work ID %s and contract hash %s strings through decoding",
    (workId, writtenUnder) => {
      const documents = bootstrapDocuments({
        workId,
        writtenUnder,
        timestamp: "2026-12-06T00:00:00Z",
      });

      expect(documents.map(({ path }) => path)).toEqual([
        "actors.mdcx",
        `works/${workId}/state/working.mdcx`,
        `works/${workId}/state/journal.mdcx`,
        `works/${workId}/state.mdcx`,
      ]);

      const decoded = documents.map(({ path, content }) => {
        const kind = kindForPath(path);
        expect(kind, path).toBeDefined();
        const result = decodeDocument(content, kind!, path);
        expect(result.status === "invalid" ? result.issues : []).toEqual([]);

        return result.status === "decoded" ? result.document : undefined;
      });

      for (const document of decoded.slice(1))
        expect(document?.attributes).toMatchObject({ workId });
      expect(decoded[3]?.attributes).toMatchObject({ writtenUnder });
      expect(decoded[2]?.blocks).toContainEqual(
        expect.objectContaining({
          type: "event",
          attributes: expect.objectContaining({ subject: workId }),
        }),
      );
    },
  );

  it("should name the repository owner as the human actor who approves", () => {
    const [actors] = bootstrapDocuments({
      workId: "421",
      writtenUnder: "01234567",
      timestamp: "2026-12-06T00:00:00Z",
    });
    const decoded = decodeDocument(actors?.content ?? "", "actors", "actors.mdcx");

    expect(decoded.status === "decoded" && decoded.document.blocks).toContainEqual(
      expect.objectContaining({
        type: "actor",
        ref: "owner",
        attributes: expect.objectContaining({ party: "human" }),
      }),
    );
  });
});
