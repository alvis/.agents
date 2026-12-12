import { describe, expect, it } from "vitest";

import { toLegacyDocument } from "../legacy-markdown.ts";
import { classify, registry } from "./index.ts";

const text = (path: string, source: string) =>
  toLegacyDocument(path, new TextEncoder().encode(source));

const appleDouble = (path: string) =>
  toLegacyDocument(
    path,
    new Uint8Array([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x4d, 0x61, 0x63]),
  );

describe("fn:classify", () => {
  it("should target the kind bound to the .mdcx successor of a legacy state path", () => {
    expect(classify(text("works/sample-work/goal.md", "# Goal\n"))).toEqual({
      status: "supported",
      kind: "charter",
      target: "works/sample-work/goal.mdcx",
    });
    expect(classify(text("overview.md", "# Overview\n"))).toEqual({
      status: "supported",
      kind: "overview",
      target: "overview.mdcx",
    });
  });

  it("should map an archived stream document to the same kind as its live twin", () => {
    expect(classify(text("archive/old-work/state/journal.md", "# Journal\n"))).toEqual({
      status: "supported",
      kind: "journal",
      target: "archive/old-work/state/journal.mdcx",
    });
  });

  it("should take the stream root by location even without a State role", () => {
    expect(classify(text("works/sample-work/state.md", "# State\n"))).toMatchObject({
      status: "supported",
      kind: "stream",
    });
  });

  it("should accept a state/ child that declares a State role as a stream document", () => {
    const child = text(
      "works/sample-work/state/abc.md",
      "# Child\n\n- State role: `child`\n- Parent task: `ABC`\n",
    );

    expect(classify(child)).toEqual({
      status: "supported",
      kind: "stream",
      target: "works/sample-work/state/abc.mdcx",
    });
  });

  it("should report a state/ file without a State role as an unsupported document", () => {
    const notes = text("works/sample-work/state/notes.md", "# Notes\n\n- Checked: yes\n");

    expect(classify(notes)).toEqual({
      status: "unsupported",
      residue: {
        path: "works/sample-work/state/notes.md",
        locator: "L1-L3",
        reason: "unsupported_document",
        detail: expect.any(String),
      },
    });
  });

  it("should not let a State role mentioned after the leading metadata rescue an ad hoc file", () => {
    const notes = text(
      "works/sample-work/state/notes.md",
      "# Notes\n\n## Log\n\n- State role: child\n",
    );

    expect(classify(notes)).toMatchObject({ status: "unsupported" });
  });

  it("should report AppleDouble bytes under a state document's name as unsupported", () => {
    expect(classify(appleDouble("works/sample-work/state.md"))).toEqual({
      status: "unsupported",
      residue: {
        path: "works/sample-work/state.md",
        locator: "L1-L1",
        reason: "unsupported_document",
        detail: expect.any(String),
      },
    });
    expect(classify(appleDouble("overview.md"))).toMatchObject({
      status: "unsupported",
    });
  });

  it("should report non-UTF-8 bytes at a state path as unsupported", () => {
    const binary = toLegacyDocument("works/sample-work/plan.md", new Uint8Array([0xff, 0xfe, 0x00]));

    expect(classify(binary)).toMatchObject({
      status: "unsupported",
      residue: { reason: "unsupported_document" },
    });
  });

  it("should report a Markdown file where no kind lives as unsupported", () => {
    expect(classify(text("works/sample-work/notes.md", "# Notes\n"))).toMatchObject({
      status: "unsupported",
      residue: { path: "works/sample-work/notes.md", reason: "unsupported_document" },
    });
  });

  it("should report a non-Markdown file at a state location as unsupported", () => {
    expect(classify(text("works/sample-work/state.txt", "plain\n"))).toMatchObject({
      status: "unsupported",
    });
  });
});

describe("constant:registry", () => {
  it("should key each migration by the kind it converts", () => {
    for (const [kind, migration] of Object.entries(registry)) {
      expect(migration?.kind).toBe(kind);
    }
  });
});
