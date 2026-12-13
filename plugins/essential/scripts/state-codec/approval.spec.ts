import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { approvalOf, approvalsPath } from "./approval.ts";
import { decodeDocument, encodeDocument } from "./document.ts";
import { loadStateGraph } from "./graph.ts";
import { createStateTree, example, WORK } from "./test-support.ts";

import type { ApprovalStatus } from "./approval.ts";
import type { DecodedDocument, DocumentInput, EntityBlockInput } from "./document.ts";
import type { DocumentKind } from "../state-model.ts";
import type { StateTree } from "./test-support.ts";

const work = `works/${WORK}`;
const plan = `${work}/plan.mdcx`;
const charter = `${work}/goal.mdcx`;
const ledger = `${work}/approvals.mdcx`;
/** the legacy charter the approvals example's legacy node and the charter example's root origin name */
const LEGACY = {
  uri: "goal.md",
  hash: "5596c495b00170965ba914e63ae221fd1099704c9d0539f00263dfe2cdd64585",
};

type ApprovalInput = EntityBlockInput<"approvals", "approval">;

/**
 * hashes text as an approval subject records it
 * @param text file content
 * @returns sha256 hex
 */
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * re-encodes a kind's example through the codec after one change
 * @param kind document kind
 * @param change maps the decoded example to the document to encode
 * @returns the MDCX source
 */
function rewritten<Kind extends DocumentKind>(
  kind: Kind,
  change: (document: DecodedDocument<Kind>) => DocumentInput<Kind>,
): string {
  const decoded = decodeDocument(example(kind), kind, "");

  if (decoded.status !== "decoded") throw new Error(`${kind} example must decode`);

  return encodeDocument(kind, change(decoded.document));
}

/**
 * writes the approvals example with every plan node bound to the given hash, plus extra nodes
 * @param tree target state tree
 * @param planHash the hash every example plan node names
 * @param extra nodes appended after the example's
 */
function writeLedger(tree: StateTree, planHash: string, extra: readonly ApprovalInput[] = []): void {
  tree.write(
    ledger,
    rewritten("approvals", ({ attributes, blocks }) => ({
      attributes,
      blocks: [
        ...blocks.map((block) =>
          "type" in block &&
          block.type === "approval" &&
          block.attributes.subject.uri === "plan.mdcx"
            ? {
                ...block,
                attributes: {
                  ...block.attributes,
                  subject: { uri: "plan.mdcx", hash: planHash },
                },
              }
            : block,
        ),
        ...extra,
      ],
    })),
  );
}

/**
 * loads a document with its stream's approvals and derives its status
 * @param tree state tree
 * @param path the document
 * @returns its approval status
 */
function statusOf(tree: StateTree, path: string): ApprovalStatus {
  const graph = loadStateGraph(tree.root, path);

  expect(graph.issues).toEqual([]);

  return approvalOf(graph, path);
}

/**
 * a migrated charter whose root origin names the legacy file by the given uri
 * @param uri the origin source's uri as written, relative to the charter's directory
 * @returns the charter source
 */
const migratedCharter = (uri: string = LEGACY.uri): string =>
  rewritten("charter", ({ attributes, blocks }) => ({
    attributes: { ...attributes, origin: { source: { uri, hash: LEGACY.hash }, migratedAt: "2026-12-04T09:00:00Z" } },
    blocks,
  }));

/**
 * writes an approvals document holding only the given nodes
 * @param tree target state tree
 * @param nodes the approval nodes
 */
function writeOnly(tree: StateTree, nodes: readonly ApprovalInput[]): void {
  tree.write(ledger, rewritten("approvals", ({ attributes }) => ({ attributes, blocks: [...nodes] })));
}

describe("fn:approvalsPath", () => {
  it("should name the approvals document of the stream a path sits in", () => {
    expect(approvalsPath(`${work}/state/journal.mdcx`)).toBe(ledger);
    expect(approvalsPath(`archive/${WORK}/plan.mdcx`)).toBe(`archive/${WORK}/approvals.mdcx`);
  });

  it("should name none outside a stream", () => {
    expect(approvalsPath("overview.mdcx")).toBeUndefined();
  });
});

describe("fn:approvalOf", () => {
  it("should approve a file whose current checksum an approved node names", () => {
    const tree = createStateTree();
    tree.write(plan, example("plan"));
    writeLedger(tree, sha256(example("plan")));

    expect(statusOf(tree, plan)).toMatchObject({
      approved: true,
      lapsed: false,
      decision: { ref: "approval-plan-1" },
    });
  });

  it("should approve a file whose current checksum an approved node names as a tagged whole-file hash", () => {
    const tree = createStateTree();
    tree.write(plan, example("plan"));
    writeLedger(tree, `file:sha256:${sha256(example("plan"))}`);

    expect(statusOf(tree, plan)).toMatchObject({ approved: true, decision: { ref: "approval-plan-1" } });
  });

  it("should match a legacy node to a migrated source whichever of them is tagged", () => {
    const tree = createStateTree();
    tree.write(charter, migratedCharter());
    writeOnly(tree, [
      {
        type: "approval",
        ref: "approval-charter-1",
        attributes: {
          state: "legacy",
          subject: { uri: LEGACY.uri, hash: `file:sha256:${LEGACY.hash}` },
          approver: "../../actors.mdcx#unrecorded",
          quote: "Approved, go ahead",
          origin: { line: 5 },
        },
        body: "",
      },
    ]);

    expect(statusOf(tree, charter)).toMatchObject({ approved: true, decision: { ref: "approval-charter-1" } });
  });

  it("should not match a migrated source whose hash is no whole-file hash", () => {
    const tree = createStateTree();
    tree.write(
      charter,
      rewritten("charter", ({ attributes, blocks }) => ({
        attributes: {
          ...attributes,
          origin: { source: { uri: LEGACY.uri, hash: `mdcx-c1:sha256:${LEGACY.hash}` }, migratedAt: "2026-12-04T09:00:00Z" },
        },
        blocks,
      })),
    );
    writeOnly(tree, [
      {
        type: "approval",
        ref: "approval-charter-1",
        attributes: {
          state: "legacy",
          subject: { uri: LEGACY.uri },
          approver: "../../actors.mdcx#unrecorded",
          quote: "Approved, go ahead",
          origin: { line: 5 },
        },
        body: "",
      },
    ]);

    expect(statusOf(tree, charter)).toEqual({ approved: false, lapsed: false });
  });

  it("should lapse an approval once the file is edited", () => {
    const tree = createStateTree();
    const edited = rewritten("plan", (input) => ({
      ...input,
      blocks: [...input.blocks, { prose: "One more line." }],
    }));
    tree.write(plan, edited);
    writeLedger(tree, sha256(example("plan")));

    expect(statusOf(tree, plan)).toEqual({ approved: false, lapsed: false });
  });

  it("should let a newer node at the same checksum withdraw the approval", () => {
    const tree = createStateTree();
    const hash = sha256(example("plan"));
    tree.write(plan, example("plan"));
    writeLedger(tree, hash, [
      {
        type: "approval",
        ref: "approval-plan-1-withdrawn",
        attributes: {
          state: "withdrawn",
          subject: { uri: "plan.mdcx", hash },
          by: "../../actors.mdcx#owner",
          at: "2026-12-06T08:00:00Z",
          reason: "The scope changed",
        },
      },
    ]);

    expect(statusOf(tree, plan)).toMatchObject({
      approved: false,
      decision: { ref: "approval-plan-1-withdrawn" },
    });
  });

  it("should approve a migrated file through the legacy node naming its origin source, whatever its checksum", () => {
    const tree = createStateTree();
    tree.write(charter, migratedCharter());
    writeLedger(tree, sha256(example("plan")));

    expect(statusOf(tree, charter)).toMatchObject({
      approved: true,
      lapsed: false,
      decision: { ref: "approval-charter-1" },
    });
  });

  it("should match a migrated source by the path it resolves to, not the uri as written", () => {
    const tree = createStateTree();
    tree.write(charter, migratedCharter(`../${WORK}/goal.md`));
    writeLedger(tree, sha256(example("plan")));

    expect(statusOf(tree, charter)).toMatchObject({ approved: true, decision: { ref: "approval-charter-1" } });
  });

  it("should not match a migrated source that resolves to another file", () => {
    const tree = createStateTree();
    tree.write(charter, migratedCharter("state/goal.md"));
    writeLedger(tree, sha256(example("plan")));

    expect(statusOf(tree, charter)).toEqual({ approved: false, lapsed: false });
  });

  it("should count a migrated source only for a legacy node", () => {
    const tree = createStateTree();
    tree.write(charter, migratedCharter());
    writeOnly(tree, [
      {
        type: "approval",
        ref: "approval-charter-1",
        attributes: {
          state: "approved",
          subject: LEGACY,
          approver: "../../actors.mdcx#owner",
          decidedAt: "2026-12-04T08:10:00Z",
          scope: "The legacy charter",
          exceptions: [],
        },
      },
    ]);

    expect(statusOf(tree, charter)).toEqual({ approved: false, lapsed: false });
  });

  it("should lapse a legacy approval once a newer node names the migrated file", () => {
    const tree = createStateTree();
    tree.write(charter, migratedCharter());
    writeLedger(tree, sha256(example("plan")), [
      {
        type: "approval",
        ref: "approval-charter-2-request",
        attributes: {
          state: "requested",
          subject: { uri: "goal.mdcx", hash: LEGACY.hash },
          approver: "../../actors.mdcx#owner",
          requestedBy: "../../actors.mdcx#tech-lead",
          requestedAt: "2026-12-06T08:00:00Z",
          scope: "The revised goal",
        },
      },
    ]);

    expect(statusOf(tree, charter)).toMatchObject({
      approved: false,
      lapsed: true,
      decision: { ref: "approval-charter-1" },
    });
  });

  it("should treat a file of a stream without approvals as unapproved", () => {
    const tree = createStateTree();
    tree.write(plan, example("plan"));
    rmSync(join(tree.root, ledger));

    const graph = loadStateGraph(tree.root, plan);

    expect(approvalOf(graph, plan)).toEqual({ approved: false, lapsed: false });
  });

  it("should refuse a document the graph never decoded", () => {
    const tree = createStateTree();

    expect(() => approvalOf(loadStateGraph(tree.root, ledger), plan)).toThrow(plan);
  });
});
