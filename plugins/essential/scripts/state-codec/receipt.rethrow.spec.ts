import { describe, expect, it, vi } from "vitest";

import { verifyReceipt } from "./receipt.ts";

// a parser failure that is not a ParseError is a defect, never a verdict, so
// the verifier must let it escape instead of reporting "cannot verify"
vi.mock("contextual-markdown@1.1.0", async (importOriginal) => ({
  ...(await importOriginal<typeof import("contextual-markdown@1.1.0")>()),
  parse: () => {
    throw new TypeError("parser defect");
  },
}));

describe("fn:verifyReceipt", () => {
  it("should rethrow a parser failure that is not a parse error", () => {
    const content = new TextEncoder().encode(":: state:note #n-1\n\nBody.\n");

    expect(() =>
      verifyReceipt({ uri: "state.mdcx#n-1", hash: `mdcx-c1:sha256:${"ab".repeat(32)}` }, content),
    ).toThrow(new TypeError("parser defect"));
  });
});
