import { describe, expect, it } from "vitest";

import {
  SUMMARY_CAP,
  bodyOf,
  cap,
  clean,
  fieldText,
  headingText,
  isEntity,
  renderEntities,
  renderOutline,
  renderRoot,
  renderSequence,
  textOf,
  valueText,
} from "./prose.ts";

import type { NodeView } from "./prose.ts";

const text = (value: string): NodeView => ({ type: "text", value });
const paragraph = (value: string): NodeView => ({ type: "paragraph", children: [text(value)] });
const entity = (type: string, ref: string, attributes?: Record<string, unknown>, children?: NodeView[]): NodeView => ({
  type,
  kind: "state",
  ref,
  attributes,
  children,
});

describe("fn:valueText", () => {
  it("should print nothing for an absent value", () => {
    expect(valueText(undefined)).toBe("");
    expect(valueText(null)).toBe("");
  });

  it("should join list items and skip empty ones", () => {
    expect(valueText(["a", "", "b"])).toBe("a, b");
  });

  it("should print a locator as uri and short revision", () => {
    expect(valueText({ uri: "../state.mdcx#ev-x", revision: "abcdef1234567890" })).toBe("#ev-x@abcdef1");
    expect(valueText({ uri: "../state.mdcx#ev-x" })).toBe("#ev-x");
    expect(valueText({ uri: "ci/runs/1", revision: "rev-12" })).toBe("ci/runs/1@rev-12");
  });

  it("should label scalars of a plain object and hide receipt keys", () => {
    expect(valueText({ role: "lead", hash: "x".repeat(64), nested: { model: "m" } })).toBe("role lead model m");
  });
});

describe("fn:fieldText", () => {
  it("should read ref, body, owner, and plain attributes", () => {
    const node = entity("task", "task-A", { owner: { role: "eng", planned: { model: "m", effort: "high" } }, status: "done" }, [
      paragraph("hello"),
    ]);

    expect(fieldText(node, "ref")).toBe("task-A");
    expect(fieldText(node, "body")).toBe("hello");
    expect(fieldText(node, "owner")).toBe("eng/m/high");
    expect(fieldText(node, "status")).toBe("done");
  });

  it("should tolerate a bare node", () => {
    const bare: NodeView = { type: "task" };

    expect(fieldText(bare, "ref")).toBe("");
    expect(fieldText(bare, "owner")).toBe("");
    expect(fieldText(bare, "body")).toBe("");
    expect(fieldText({ type: "task", attributes: { owner: "x", acceptance: "free text" } }, "owner")).toBe("");
    expect(fieldText({ type: "task", attributes: { acceptance: "free text" } }, "acceptance")).toBe("free text");
  });

  it("should resolve acceptance links, falling back to the link itself", () => {
    const node = entity("task", "task-A", { acceptance: ["#c1", "#c2"] });
    const context = { resolveText: (link: string) => (link === "#c1" ? "first criterion" : undefined) };

    expect(fieldText(node, "acceptance", context)).toBe("first criterion; #c2");
    expect(fieldText(node, "acceptance")).toBe("#c1; #c2");
    expect(fieldText(entity("task", "t", { acceptance: [1] }), "acceptance", context)).toBe("1");
  });

  it("should prefer an Acceptance line in the body", () => {
    const node = entity("task", "task-A", { acceptance: ["#c1"] }, [paragraph("Acceptance: it works")]);

    expect(fieldText(node, "acceptance")).toBe("it works");
  });
});

describe("fn:cap", () => {
  it("should cut at a word boundary and end in an ellipsis", () => {
    const long = "word ".repeat(60).trim();
    const cut = cap(long);

    expect(cut.length).toBeLessThanOrEqual(SUMMARY_CAP);
    expect(cut.endsWith("…")).toBe(true);
    expect(cap("short")).toBe("short");
  });

  it("should cut a single long word hard", () => {
    expect(cap("x".repeat(400)).length).toBeLessThanOrEqual(SUMMARY_CAP);
  });
});

describe("fn:clean", () => {
  it("should leave shorter hex words, refs, and uuid parts whole", () => {
    expect(clean("c283ae7b-1234-5678-9abc-def012345678 task-a1b2c3d4 deadbeef")).toBe("c283ae7b-1234-5678-9abc-def012345678 task-a1b2c3d4 deadbeef");
  });

  it("should drop hashes and shorten commit ids", () => {
    expect(clean(`sha256:${"a".repeat(64)} at 0123456789abcdef0123456789abcdef01234567`)).not.toContain("a".repeat(64));
    expect(clean("commit 0123456789abcdef0123456789abcdef01234567")).toBe("commit 0123456");
  });
});

describe("fn:textOf", () => {
  it("should render list items as dashes and code as its value", () => {
    const list: NodeView = {
      type: "list",
      children: [
        { type: "listItem", children: [{ type: "paragraph", children: [text("one")] }] },
        { type: "listItem", children: [{ type: "inlineCode", value: "two" }] },
      ],
    };

    expect(bodyOf({ type: "root", children: [list] })).toBe("- one\n- two");
    expect(textOf({ type: "code", children: [text("raw")] })).toBe("raw");
    expect(textOf({ type: "text" })).toBe("");
    expect(headingText({ type: "heading", children: [text("A  B")] })).toBe("A B");
  });
});

describe("fn:renderEntities", () => {
  it("should label one node and list several positionally", () => {
    const a = entity("task", "task-A", { status: "done", summary: "alpha" });
    const b = entity("task", "task-B", { status: "planned", summary: "beta" });
    const n = entity("note", "note-1", undefined, [paragraph("l1"), paragraph("l2")]);

    expect(renderEntities([a])).toBe("task-A · Status: done\nalpha");
    expect(renderEntities([a, b])).toBe("task: ref | status | summary\ntask-A | done | alpha\ntask-B | planned | beta");
    expect(renderEntities([n, n])).toContain("note-1 | l1 / l2");
  });

  it("should print a dash for an empty value and use per-type fields", () => {
    const a = entity("task", "task-A", { status: "done" });
    const b = entity("note", "note-1", undefined, [paragraph("n")]);

    expect(renderEntities([a, b], { fields: { task: ["status", "owner"] } })).toBe(
      "task: ref | status | owner\ntask-A | done | -\nnote: ref | body\nnote-1 | n",
    );
    expect(renderEntities([a, b], { fields: ["status"] })).toContain("note: ref | status");
    expect(renderEntities([a, b], { fields: { "state:task": ["status"] } })).toContain("task: ref | status\n");
  });

  it("should fall back for an unmeasured type", () => {
    const gate = entity("gate", "gate-1", { severity: "high", title: "T", name: "N", at: "now", extra: 1 });

    expect(renderEntities([gate])).toBe("gate-1 · Severity: high · At: now · Title: T");
    expect(renderEntities([entity("gate", "gate-2", { odd: 1 }, [paragraph("body text")])])).toBe("gate-2\nbody text");
  });

  it("should show every attribute on a full read and omit hidden ones", () => {
    const node = entity("task", "task-A", { status: "done", schema: "x", summary: "s" }, [paragraph("b")]);
    const full = renderEntities([node, entity("task", "task-B", { status: "x" })], { full: true });

    expect(full).toContain("task: ref | status | summary | body");
    expect(full).not.toContain("schema");
  });

  it("should cap capped fields only on list reads", () => {
    const long = "word ".repeat(80).trim();
    const node = entity("task", "task-A", { summary: long });

    expect(renderEntities([node], { capped: true })).toContain("…");
    expect(renderEntities([node])).not.toContain("…");
  });

  it("should word receipt problems and show legacy ones only with locator", () => {
    const node = entity("evidence", "ev-1", { summary: "s", locator: "x" });
    const context = { receipts: () => ["changed since recorded"], legacyReceipts: () => ["unverified (legacy hash)"] };

    expect(renderEntities([node], { context })).toContain("ev-1 (changed since recorded)");
    expect(renderEntities([node], { context })).not.toContain("legacy");
    expect(renderEntities([node], { context, fields: ["locator"] })).toContain("unverified (legacy hash)");
    expect(renderEntities([node, node], { context, fields: ["summary"] })).toContain("ev-1 (changed since recorded) | s");
    expect(renderEntities([node], { context: {}, fields: ["locator"] })).toContain("ev-1");
  });
});

describe("fn:isEntity", () => {
  it("should require kind state and a ref", () => {
    expect(isEntity(entity("task", "t"))).toBe(true);
    expect(isEntity({ type: "task", kind: "state" })).toBe(false);
    expect(isEntity({ type: "task", ref: "t" })).toBe(false);
  });
});

describe("fn:renderSequence", () => {
  it("should interleave prose, table rows, and entity runs", () => {
    const row: NodeView = {
      type: "tableRow",
      children: [
        { type: "tableCell", children: [text("a")] },
        { type: "tableCell", children: [text("b")] },
      ],
    };
    const bareRow: NodeView = { type: "tableRow" };
    const heading: NodeView = { type: "heading", depth: 2, children: [text("Title")] };

    expect(
      renderSequence([heading, row, bareRow, paragraph("prose"), entity("task", "t1", { status: "x" }), entity("task", "t2", { status: "y" })]),
    ).toBe("Title\na | b\nprose\ntask: ref | status | summary\nt1 | x | -\nt2 | y | -");
    expect(renderSequence([])).toBe("");
  });
});

describe("fn:renderRoot", () => {
  it("should print type, headline, and root fields", () => {
    expect(renderRoot("stream", { headline: "Head", phase: "working", other: 1 })).toBe("stream · Head · phase: working");
    expect(renderRoot("stream", {})).toBe("stream");
    expect(renderRoot("stream", { headline: "H", phase: "", schema: "x", custom: "c" }, { full: true })).toBe("stream · H · custom: c");
  });
});

describe("fn:renderOutline", () => {
  it("should indent by depth, defaulting to the top level", () => {
    const heading = (value: string, depth?: number): NodeView => ({ type: "heading", depth, children: [text(value)] });

    expect(renderOutline([heading("One"), heading("Two", 3)])).toBe("One\n    Two");
  });
});

describe("fn:renderEntities bare nodes", () => {
  it("should render a full read of a node with no attributes or children", () => {
    expect(renderEntities([{ type: "task", ref: "t" }], { full: true })).toBe("t");
  });
});
