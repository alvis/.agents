import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { fileDigestOf, fileHash, receiptHash, verifyReceipt } from "./receipt.ts";
import { edit, example } from "./test-support.ts";

import type { ReceiptVerdict } from "./receipt.ts";

/** the stream example's evidence node, which every node-receipt case cites */
const NODE = "state.mdcx#ev-contract-tests";
const BODY = "The contract suite run that closed the contract task.";
const PREAMBLE = "Layer 1 of the typed state dashboard.";
const stream = Buffer.from(example("stream"));
/** a legacy untagged sha256, as migrated files and older writers recorded */
const LEGACY = "5596c495b00170965ba914e63ae221fd1099704c9d0539f00263dfe2cdd64585";
/** a digest no content here hashes to */
const OTHER = "ab".repeat(32);

const UNCHANGED: ReceiptVerdict = { status: "unchanged", wording: "unchanged" };
const CHANGED: ReceiptVerdict = { status: "changed", wording: "changed since recorded" };
const REMOVED: ReceiptVerdict = { status: "removed", wording: "removed since recorded" };
const PRESENT: ReceiptVerdict = { status: "present", wording: "present" };
const LEGACY_VERDICT: ReceiptVerdict = { status: "legacy", wording: "unverified (legacy hash)" };

/**
 * builds an unverifiable verdict
 * @param reason the parenthesized reason
 * @returns the verdict
 */
const unverifiable = (reason: string): ReceiptVerdict => ({
  status: "unverifiable",
  wording: `cannot verify (${reason})`,
});

/**
 * the stream example with one exact substring replaced, as bytes
 * @param from substring the example must contain
 * @param to replacement
 * @returns the edited bytes
 */
const edited = (from: string, to: string): Uint8Array => Buffer.from(edit("stream", from, to));

/**
 * records a receipt the way a write would, failing loudly when the uri cites nothing hashable
 * @param uri the locator's uri
 * @param content the cited file when the receipt is recorded
 * @returns the locator with its receipt hash
 */
const record = (uri: string, content: Uint8Array): { uri: string; hash: string } => {
  const result = receiptHash(uri, content);

  if (result.status !== "hashed") throw new Error(`${uri} is ${result.status}`);

  return { uri, hash: result.hash };
};

/** the stream example with another namespace's node reusing the evidence ref */
const ambiguous = Buffer.from(`${example("stream")}\n:: other:note #ev-contract-tests\n  Another node.\n`);

describe("fn:receiptHash", () => {
  it("should hash a cited node as its tagged canonical content", () => {
    expect(receiptHash(NODE, stream)).toEqual({
      status: "hashed",
      hash: expect.stringMatching(/^mdcx-c1:sha256:[0-9a-f]{64}$/),
    });
  });

  it("should leave a node's hash unchanged when another node or its position changes", () => {
    const elsewhere = edited(PREAMBLE, `${PREAMBLE.slice(0, -1)}, now longer.\n\n  And moved down.`);

    expect(receiptHash(NODE, elsewhere)).toEqual(receiptHash(NODE, stream));
  });

  it("should change a node's hash when the node's own content changes", () => {
    expect(receiptHash(NODE, edited(BODY, "A different run."))).not.toEqual(receiptHash(NODE, stream));
  });

  it("should hash a whole file's bytes when the uri names no node", () => {
    const digest = createHash("sha256").update(stream).digest("hex");

    expect(receiptHash("state.mdcx", stream)).toEqual({ status: "hashed", hash: `file:sha256:${digest}` });
  });

  it("should hash bytes that are not UTF-8 as they are", () => {
    const bytes = Uint8Array.of(0xff, 0xfe, 0x00, 0x80);
    const digest = createHash("sha256").update(bytes).digest("hex");

    expect(receiptHash("artifacts/blob.bin", bytes)).toEqual({ status: "hashed", hash: `file:sha256:${digest}` });
  });

  it("should treat a fragment on a file that is not MDCX as a whole-file reference", () => {
    const source = Buffer.from("export const answer = 42;\n");
    const digest = createHash("sha256").update(source).digest("hex");

    expect(receiptHash("src/answer.ts#L1", source)).toEqual({ status: "hashed", hash: `file:sha256:${digest}` });
  });

  it("should refuse a cited node the file does not hold", () => {
    expect(receiptHash("state.mdcx#ev-missing", stream)).toEqual({ status: "missing" });
  });

  it("should refuse a ref several nodes carry, never throwing", () => {
    expect(receiptHash(NODE, ambiguous)).toEqual({ status: "ambiguous" });
  });

  it("should refuse a node in a document that does not parse or is not UTF-8", () => {
    const broken = Buffer.from(`${example("stream")}\n:: state:evidence {summary: [} #ev-broken\n  Broken.\n`);

    expect([receiptHash(NODE, broken), receiptHash(NODE, Uint8Array.of(0xff, 0xfe))]).toEqual([
      { status: "unparsable" },
      { status: "unparsable" },
    ]);
  });
});

describe("fn:verifyReceipt", () => {
  it("should report a node receipt unchanged when only an unrelated node changed", () => {
    expect(verifyReceipt(record(NODE, stream), edited(PREAMBLE, "Rewritten preamble."))).toEqual(UNCHANGED);
  });

  it("should report a node receipt changed when the cited node changed", () => {
    expect(verifyReceipt(record(NODE, stream), edited(BODY, "A different run."))).toEqual(CHANGED);
  });

  it("should report a whole-file receipt unchanged for the same bytes and changed for any edit", () => {
    const locator = record("state.mdcx", stream);

    expect([verifyReceipt(locator, stream), verifyReceipt(locator, edited(PREAMBLE, "Rewritten."))]).toEqual([
      UNCHANGED,
      CHANGED,
    ]);
  });

  it("should report a receipt removed when its node or its file is gone", () => {
    const locator = record(NODE, stream);
    const without = Buffer.from(
      example("stream").replace(/^:: state:evidence .*#ev-contract-tests\n {2}.*\n/m, ""),
    );

    expect([verifyReceipt(locator, without), verifyReceipt(locator, undefined)]).toEqual([REMOVED, REMOVED]);
  });

  it("should report a URI-only locator present or removed", () => {
    expect([
      verifyReceipt({ uri: NODE }, stream),
      verifyReceipt({ uri: "state.mdcx#ev-missing" }, stream),
      verifyReceipt({ uri: "ci/runs/4821" }, undefined),
    ]).toEqual([PRESENT, REMOVED, REMOVED]);
  });

  it("should report an untagged hash on a present target as a legacy hash, never as a mismatch", () => {
    expect([
      verifyReceipt({ uri: NODE, hash: LEGACY }, edited(BODY, "A different run.")),
      verifyReceipt({ uri: "state.mdcx", hash: LEGACY }, stream),
    ]).toEqual([LEGACY_VERDICT, LEGACY_VERDICT]);
  });

  it("should report a removal before a legacy hash", () => {
    expect([
      verifyReceipt({ uri: NODE, hash: LEGACY }, undefined),
      verifyReceipt({ uri: "state.mdcx#ev-missing", hash: LEGACY }, stream),
    ]).toEqual([REMOVED, REMOVED]);
  });

  it("should report a target the caller could not read as unverifiable", () => {
    expect(verifyReceipt(record(NODE, stream), "unreadable")).toEqual(unverifiable("unreadable"));
  });

  it("should report a hash under an unknown tag as unverifiable, naming the tag and never the digest", () => {
    expect(verifyReceipt({ uri: NODE, hash: `mdcx-c0:sha256:${OTHER}` }, stream)).toEqual(
      unverifiable("unknown hash tag mdcx-c0:sha256"),
    );
  });

  it("should report a known tag recorded for the other kind of citation in words of its own", () => {
    expect([
      verifyReceipt({ uri: NODE, hash: `file:sha256:${OTHER}` }, stream),
      verifyReceipt({ uri: "state.mdcx", hash: `mdcx-c1:sha256:${OTHER}` }, stream),
    ]).toEqual([
      unverifiable("hash recorded for a whole file, not this node"),
      unverifiable("hash recorded for a node, not this whole file"),
    ]);
  });

  it("should report a known tag with a digest of the wrong length as unverifiable, not changed", () => {
    expect([
      verifyReceipt({ uri: NODE, hash: "mdcx-c1:sha256:ab" }, stream),
      verifyReceipt({ uri: "state.mdcx", hash: `file:sha256:${OTHER}0` }, stream),
    ]).toEqual([unverifiable("malformed hash"), unverifiable("malformed hash")]);
  });

  it("should report a node receipt unverifiable when the cited document no longer parses", () => {
    const broken = Buffer.from(`${example("stream")}\n:: state:evidence {summary: [} #ev-broken\n  Broken.\n`);

    expect([verifyReceipt(record(NODE, stream), broken), verifyReceipt({ uri: NODE }, broken)]).toEqual([
      unverifiable("cited document does not parse"),
      unverifiable("cited document does not parse"),
    ]);
  });

  it("should report an ambiguous ref unchanged when any node carrying it still matches", () => {
    expect(verifyReceipt(record(NODE, stream), ambiguous)).toEqual(UNCHANGED);
  });

  it("should report an ambiguous ref unverifiable when no node carrying it matches", () => {
    const changed = Buffer.from(
      `${edit("stream", BODY, "A different run.")}\n:: other:note #ev-contract-tests\n  Another node.\n`,
    );

    expect([verifyReceipt(record(NODE, stream), changed), verifyReceipt({ uri: NODE }, ambiguous)]).toEqual([
      unverifiable("ambiguous ref"),
      PRESENT,
    ]);
  });
});

describe("fn:fileHash", () => {
  it("should tag a sha256 digest as a whole-file receipt hash", () => {
    expect(fileHash(OTHER)).toBe(`file:sha256:${OTHER}`);
  });
});

describe("fn:fileDigestOf", () => {
  it("should read the digest of a tagged or legacy whole-file hash, and none of a node hash or no hash", () => {
    expect([
      fileDigestOf(`file:sha256:${OTHER}`),
      fileDigestOf(LEGACY),
      fileDigestOf(`mdcx-c1:sha256:${OTHER}`),
      fileDigestOf(undefined),
    ]).toEqual([OTHER, LEGACY, undefined, undefined]);
  });
});
