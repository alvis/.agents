import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  checkDocument,
  checkInvariants,
  decodeDocument,
  encodeDocument,
  isFilesystemMetadata,
  kindForPath,
  legacyStatePaths,
  legacyStreamIssue,
  loadStateGraph,
  scopeFiles,
  StateValidationFailure,
} from "./state-codec.ts";
import {
  APPLE_DOUBLE,
  createStateTree,
  edit,
  example,
  parkedStream,
  WORK,
} from "./state-codec/test-support.ts";

import { decodeAnyDocument } from "./state-codec/document.ts";
import { linksOf } from "./state-codec/links.ts";
import { ApprovalLink, DocumentLink, TaskLink } from "./state-model/scalars.ts";
import { z } from "zod@4.6.7";

import type { DocumentKind } from "./state-model.ts";
import type { StateIssue } from "./state-codec.ts";

const work = `works/${WORK}`;

/** every kind at one location it may occupy */
const LOCATIONS: readonly (readonly [DocumentKind, string])[] = [
  ["overview", "overview.mdcx"],
  ["journals", "journals.mdcx"],
  ["retrospective", "journals/essential/2026-12-01-state-lease.mdcx"],
  ["environment", "environment.mdcx"],
  ["traps", "traps.mdcx"],
  ["backlogs", "backlogs.mdcx"],
  ["backlog", "backlogs/backlog-12-html-comments.mdcx"],
  ["memory", "memories/tech-lead/MEMORY.mdcx"],
  ["charter", `${work}/goal.mdcx`],
  ["stream", `${work}/state.mdcx`],
  ["plan", `${work}/plan.mdcx`],
  ["working", `${work}/state/working.mdcx`],
  ["plan-detail", `${work}/state/plan.mdcx`],
  ["discovery", `${work}/state/discovery.mdcx`],
  ["journal", `${work}/state/journal.mdcx`],
  ["evidence-log", `${work}/state/evidence.mdcx`],
  ["evidence-log", `${work}/state/001-evidence.mdcx`],
  ["revisions", `${work}/state/revisions.mdcx`],
  ["unresolved", `${work}/state/unresolved.mdcx`],
  ["proposal", `${work}/proposals/zod-only.mdcx`],
  ["change", `${work}/changes/vendored-zod.mdcx`],
  ["decision", `${work}/decisions/zod-only.mdcx`],
  ["design", `${work}/design/codec.mdcx`],
  ["record-index", `${work}/decisions.mdcx`],
  ["review", `${work}/review.mdcx`],
  ["review-area", `${work}/reviews/correctness.mdcx`],
  ["actors", "actors.mdcx"],
  ["approvals", `${work}/approvals.mdcx`],
  ["history", `${work}/legacy/journal.mdcx`],
  ["history", `${work}/legacy/state/journal.mdcx`],
  ["history", "legacy/backlogs/backlog-12.mdcx"],
];

/** an issue of one code located at a path and optionally a ref, with any message */
const issue = (
  code: StateIssue["code"],
  path: string,
  ref?: string,
): StateIssue =>
  expect.objectContaining({
    code,
    path,
    ...(ref ? { ref } : {}),
    message: expect.any(String),
  });

describe("fn:decodeAnyDocument", () => {
  const path = "works/atlas-billing/state.mdcx";

  it("should reuse the result of an unchanged document", () => {
    expect(decodeAnyDocument(example("stream"), "stream", path)).toBe(decodeAnyDocument(example("stream"), "stream", path));
  });

  it("should decode again once the source, the path, or the kind differs", () => {
    const first = decodeAnyDocument(example("stream"), "stream", path);

    expect(decodeAnyDocument(`${example("stream")}\n`, "stream", path)).not.toBe(first);
    expect(decodeAnyDocument(example("stream"), "stream", `archive/${path.slice("works/".length)}`)).toMatchObject({ document: { path: "archive/atlas-billing/state.mdcx" } });
    expect(decodeAnyDocument(example("stream"), "journal", path).status).toBe("invalid");
  });

  it("should let go of the results used longest ago, and keep one still in use", () => {
    const used = decodeAnyDocument(example("stream"), "stream", path);
    const unused = decodeAnyDocument(example("plan"), "plan", "works/atlas-billing/plan.mdcx");

    // more source than a stream holds, read between two uses of the same document
    for (let index = 0; index < 50; index++) {
      decodeAnyDocument(`${index}${"x".repeat(100_000)}`, "plan", "works/atlas-billing/plan.mdcx");

      expect(decodeAnyDocument(example("stream"), "stream", path)).toBe(used);
    }

    expect(decodeAnyDocument(example("plan"), "plan", "works/atlas-billing/plan.mdcx")).not.toBe(unused);
  });
});

describe("fn:isFilesystemMetadata", () => {
  it.each([
    ["a bare sidecar name", "._state.mdcx"],
    ["a sidecar of a stream document", `${work}/._goal.mdcx`],
    ["a sidecar of a folder", `${work}/._legacy`],
    ["a file under a sidecar-named folder", `${work}/._legacy/journal.mdcx`],
  ])("should flag %s", (_, path) => {
    expect(isFilesystemMetadata(path)).toBe(true);
  });

  it.each([
    ["a state document", `${work}/goal.mdcx`],
    ["a state-write staging folder", `${work}/.state-write.abc123`],
    ["a name with an inner `._`", `${work}/decisions/0001-a._b.mdcx`],
  ])("should pass %s", (_, path) => {
    expect(isFilesystemMetadata(path)).toBe(false);
  });
});

describe("fn:legacyStreamIssue", () => {
  it("should name the stream and the legacy path when the path sits in a stream", () => {
    expect(legacyStreamIssue("works/atlas/state.md")).toEqual({
      code: "legacy_stream",
      path: "works/atlas/state.md",
      message: expect.stringContaining("stream atlas: works/atlas/state.md"),
    });
  });

  it("should name only the path outside every stream", () => {
    expect(legacyStreamIssue("overview.md").message).toMatch(/^overview\.md is a legacy/);
  });
});

describe("fn:kindForPath", () => {
  it.each([
    [
      "a named stream file over the child wildcard",
      `${work}/state/working.mdcx`,
      "working",
    ],
    [
      "a journal segment over the child wildcard",
      `${work}/state/0002-journal.mdcx`,
      "journal",
    ],
    [
      "a child stream under the wildcard",
      `${work}/state/task-ABC.mdcx`,
      "stream",
    ],
    ["a root stream", `${work}/state.mdcx`, "stream"],
    ["a record index over a record", `${work}/design.mdcx`, "record-index"],
    ["a design record", `${work}/design/codec.mdcx`, "design"],
    ["an archived root stream", `archive/${WORK}/state.mdcx`, "stream"],
    ["an archived review area", `archive/${WORK}/reviews/a.mdcx`, "review-area"],
    ["a history document directly under legacy/", `${work}/legacy/journal.mdcx`, "history"],
    ["a history document folders deep under legacy/", `${work}/legacy/state/a/journal.mdcx`, "history"],
    ["a state-root history document", "legacy/traps.mdcx", "history"],
    ["an archived stream's history document", `archive/${WORK}/legacy/state/journal.mdcx`, "history"],
  ])("should bind %s", (_, path, kind) => {
    expect(kindForPath(path)).toBe(kind);
  });

  it.each([
    ["an unknown file", `${work}/notes.mdcx`],
    ["a legacy Markdown root", `${work}/state.md`],
    ["a nested child", `${work}/state/a/b.mdcx`],
    ["a state-root document under archive", "archive/overview.mdcx"],
    ["a history path climbing out of legacy/", `${work}/legacy/../../goal.mdcx`],
    ["a history path climbing back into its stream", `${work}/legacy/../journal.mdcx`],
    ["a stream wildcard standing for ..", "works/../goal.mdcx"],
    ["an AppleDouble sidecar of a decision record", `${work}/decisions/._0001-codec.mdcx`],
    ["an AppleDouble sidecar of a journal segment", `${work}/state/._journal.mdcx`],
  ])("should bind nothing for %s", (_, path) => {
    expect(kindForPath(path)).toBeUndefined();
  });
});

describe("fn:decodeDocument", () => {
  it.each(LOCATIONS)(
    "should decode the %s example and re-encode it to an equal document",
    (kind, path) => {
      const decoded = decodeDocument(example(kind), kind, path);

      if (decoded.status !== "decoded") throw new Error("example refused");

      const encoded = encodeDocument(kind, decoded.document);

      expect(decodeDocument(encoded, kind, path)).toEqual(decoded);
    },
  );

  it("should keep prose and entity order in blocks", () => {
    const decoded = decodeDocument(
      example("charter"),
      "charter",
      `${work}/goal.mdcx`,
    );

    expect(decoded).toEqual({
      status: "decoded",
      document: expect.objectContaining({
        kind: "charter",
        blocks: [
          { prose: "# Typed state contract" },
          expect.objectContaining({ type: "preamble", ref: "preamble-goal" }),
          { prose: "## Success criteria" },
          expect.objectContaining({
            type: "criterion",
            ref: "sc-1",
            attributes: { expectedEvidence: "One fixture per kind validates" },
            body: "Every document kind validates.",
          }),
          { prose: "## Scope" },
          expect.objectContaining({ type: "scope", ref: "scope-contract" }),
          expect.objectContaining({ type: "scope", ref: "scope-runtime" }),
        ],
      }),
    });
  });

  it("should refuse unparsable source with parse_error", () => {
    const path = `${work}/state/unresolved.mdcx`;
    const source = edit("unresolved", "#q-2", "#q-1");

    expect(decodeDocument(source, "unresolved", path)).toEqual({
      status: "invalid",
      issues: [issue("parse_error", path)],
    });
  });

  it("should refuse an invalid entity attribute with schema_violation on its ref", () => {
    const path = `${work}/state/unresolved.mdcx`;
    const source = edit("unresolved", "awaitingUser: true", "awaitingUser: 3");

    expect(decodeDocument(source, "unresolved", path)).toEqual({
      status: "invalid",
      issues: [issue("schema_violation", path, "q-1")],
    });
  });

  it("should refuse a document whose type differs from its location's kind", () => {
    const path = `${work}/state.mdcx`;

    expect(decodeDocument(example("unresolved"), "stream", path)).toEqual({
      status: "invalid",
      issues: [issue("schema_violation", path)],
    });
  });
});

describe("fn:encodeDocument", () => {
  it("should refuse input the kind's schema rejects", () => {
    const encode = (): string =>
      encodeDocument("unresolved", {
        attributes: { schema: "essential.state/v1", workId: "Not A Slug" },
        blocks: [],
      });

    expect(encode).toThrow(StateValidationFailure);
    expect(encode).toThrow(
      expect.objectContaining({ issues: [issue("schema_violation", "")] }),
    );
  });
});

describe("fn:loadStateGraph", () => {
  it("should walk every linked document once from the overview", () => {
    const tree = createStateTree();

    const graph = loadStateGraph(tree.root, "overview.mdcx");

    expect(graph.issues).toEqual([]);
    expect([...graph.documents.keys()].sort()).toEqual(
      [
        "overview.mdcx",
        "journals.mdcx",
        "journals/essential/2026-12-01-state-lease.mdcx",
        `${work}/state.mdcx`,
        `${work}/goal.mdcx`,
        `${work}/decisions/zod-only.mdcx`,
        `${work}/state/unresolved.mdcx`,
        `${work}/approvals.mdcx`,
        "actors.mdcx",
      ].sort(),
    );
  });

  it("should resolve a bare #ref link to a node of the linking document", () => {
    const tree = createStateTree();

    const graph = loadStateGraph(tree.root, `${work}/state.mdcx`);

    expect(graph.issues).toEqual([]);
    expect(graph.links).toContainEqual({
      from: `${work}/state.mdcx`,
      ref: "task-LFE",
      target: `${work}/state.mdcx`,
      targetRef: "ev-contract-tests",
      node: "evidence",
    });
  });

  it("should refuse a bare #ref link whose node the document lacks", () => {
    const tree = createStateTree();
    tree.write(
      `${work}/state.mdcx`,
      edit("stream", 'evidence: ["#ev-contract-tests"]}', 'evidence: ["#ev-missing"]}'),
    );

    expect(loadStateGraph(tree.root, `${work}/state.mdcx`).issues).toEqual([
      issue("graph_violation", `${work}/state.mdcx`, "task-LFE"),
    ]);
  });

  it("should refuse a typed link that reaches a node of another type", () => {
    const tree = createStateTree();
    tree.write(
      `${work}/state/unresolved.mdcx`,
      edit("unresolved", "owner: ../../../actors.mdcx#owner", "owner: ../../../actors.mdcx#preamble-purpose"),
    );

    expect(loadStateGraph(tree.root, `${work}/state/unresolved.mdcx`).issues).toEqual([
      expect.objectContaining({
        code: "graph_violation",
        path: `${work}/state/unresolved.mdcx`,
        ref: "q-1",
        message: "actors.mdcx#preamble-purpose is a preamble, not the actor its link names",
      }),
    ]);
  });

  it("should follow approval and actor links from a revision through approvals.mdcx to actors.mdcx", () => {
    const tree = createStateTree();

    const graph = loadStateGraph(tree.root, `${work}/state/revisions.mdcx`);

    expect(graph.issues).toEqual([]);
    expect([...graph.documents.keys()].sort()).toEqual(
      ["actors.mdcx", `${work}/approvals.mdcx`, `${work}/state/revisions.mdcx`].sort(),
    );
  });

  it("should validate a history document and the actors its directions name", () => {
    const tree = createStateTree();

    const graph = loadStateGraph(tree.root, `${work}/legacy/journal.mdcx`);

    expect(graph.issues).toEqual([]);
    expect(graph.documents.get(`${work}/legacy/journal.mdcx`)?.kind).toBe("history");
  });

  it("should read staged content in place of the file on disk", () => {
    const tree = createStateTree();
    const staged = new Map([
      [`${work}/state/unresolved.mdcx`, edit("unresolved", "#q-1", "#q-7")],
    ]);

    const graph = loadStateGraph(tree.root, "overview.mdcx", { staged });

    expect(graph.issues).toEqual([
      issue(
        "graph_violation",
        "overview.mdcx",
        "awaiting-atlas-billing",
      ),
    ]);
  });

  it("should terminate on a link cycle", () => {
    const tree = createStateTree();
    tree.write(
      `${work}/decisions/zod-only.mdcx`,
      edit(
        "decision",
        "supersededBy: zod-only.mdcx",
        "supersededBy: json-schema.mdcx",
      ),
    );
    tree.write(
      `${work}/decisions/json-schema.mdcx`,
      edit(
        "decision",
        "supersededBy: zod-only.mdcx",
        "supersededBy: zod-only.mdcx",
      ),
    );

    const graph = loadStateGraph(
      tree.root,
      `${work}/decisions/json-schema.mdcx`,
    );

    expect(graph.issues).toEqual([]);
    expect([...graph.documents.keys()].sort()).toEqual(
      [
        `${work}/decisions/json-schema.mdcx`,
        `${work}/decisions/zod-only.mdcx`,
        `${work}/approvals.mdcx`,
        "actors.mdcx",
      ].sort(),
    );
  });

  it.each([
    ["a link leaving the state root", "../../../outside.mdcx"],
    ["a link into another work", "../other-work/decisions/zod-only.mdcx"],
    [
      "a link into an archived work",
      "../../archive/other-work/decisions/zod-only.mdcx",
    ],
    ["a link to a missing file", "decisions/missing.mdcx"],
    ["a link to a location that holds no kind", "notes.mdcx"],
  ])("should refuse %s on the linking entity", (_, link) => {
    const tree = createStateTree();
    tree.write("works/other-work/decisions/zod-only.mdcx", example("decision"));
    tree.write(
      "archive/other-work/decisions/zod-only.mdcx",
      example("decision"),
    );
    tree.write(
      `${work}/state.mdcx`,
      edit("stream", "decision: decisions/zod-only.mdcx", `decision: ${link}`),
    );

    const graph = loadStateGraph(tree.root, `${work}/state.mdcx`);

    expect(graph.issues).toEqual([
      issue("graph_violation", `${work}/state.mdcx`, "completion"),
    ]);
  });

  it("should refuse a link naming a ref its target lacks", () => {
    const tree = createStateTree();
    tree.write(
      `${work}/state.mdcx`,
      edit("stream", "goal.mdcx#sc-1", "goal.mdcx#sc-9"),
    );

    const graph = loadStateGraph(tree.root, `${work}/state.mdcx`);

    expect(graph.issues).toEqual([
      issue("graph_violation", `${work}/state.mdcx`, "task-LFE"),
    ]);
  });

  it("should refuse a path through a symbolic link", () => {
    const tree = createStateTree();
    rmSync(join(tree.root, work, "state"), { recursive: true });
    mkdirSync(join(tree.root, "elsewhere"));
    tree.write("elsewhere/unresolved.mdcx", example("unresolved"));
    symlinkSync(join(tree.root, "elsewhere"), join(tree.root, work, "state"));

    const graph = loadStateGraph(tree.root, "overview.mdcx");

    expect(graph.issues).toEqual([
      issue(
        "graph_violation",
        "overview.mdcx",
        "awaiting-atlas-billing",
      ),
    ]);
  });

  it("should report a linked document's own decode issues at its path", () => {
    const tree = createStateTree();
    tree.write(
      `${work}/goal.mdcx`,
      edit("charter", "#sc-1", "#scope-contract"),
    );

    const graph = loadStateGraph(tree.root, `${work}/state.mdcx`);

    expect(graph.issues).toEqual([issue("parse_error", `${work}/goal.mdcx`)]);
  });

  it("should report a legacy entry as a legacy stream", () => {
    const tree = createStateTree();

    const graph = loadStateGraph(tree.root, `${work}/state.md`);

    expect(graph.issues).toEqual([
      issue("legacy_stream", `${work}/state.md`),
    ]);
  });

  it("should report a stream holding only state.md as legacy where a link reaches it", () => {
    const tree = createStateTree();
    rmSync(join(tree.root, work, "state.mdcx"));
    tree.write(`${work}/state.md`, "# Legacy\n");

    const graph = loadStateGraph(tree.root, "overview.mdcx");

    expect(graph.issues).toEqual([
      issue("legacy_stream", `${work}/state.md`),
    ]);
  });

  it("should refuse a missing target on every document linking to it", () => {
    const tree = createStateTree();
    rmSync(join(tree.root, work, "state.mdcx"));

    const graph = loadStateGraph(tree.root, [
      `${work}/state/working.mdcx`,
      `${work}/reviews/correctness.mdcx`,
    ]);

    expect(graph.issues).toEqual([
      issue("graph_violation", `${work}/state/working.mdcx`),
      issue("graph_violation", `${work}/reviews/correctness.mdcx`),
    ]);
  });

  it("should read a document whose legacy sibling sits beside it, without refusing it", () => {
    const tree = createStateTree();
    tree.write(`${work}/goal.md`, "# Legacy\n");

    const graph = loadStateGraph(tree.root, `${work}/state.mdcx`);

    expect(graph.issues).toEqual([]);
  });

  it("should refuse an entry outside the state root", () => {
    const tree = createStateTree();

    const graph = loadStateGraph(tree.root, "../overview.mdcx");

    expect(graph.issues).toEqual([
      issue("graph_violation", "../overview.mdcx"),
    ]);
  });
});

describe("fn:checkInvariants", () => {
  /** the invariant issues of the example graph after one document is replaced */
  const invariantsWith = (
    path: string,
    source: string,
    entries: readonly string[] = [path],
  ): StateIssue[] => {
    const tree = createStateTree();
    tree.write(path, source);

    const graph = loadStateGraph(tree.root, entries);

    expect(graph.issues).toEqual([]);

    return checkInvariants(graph);
  };

  it("should accept the example graph", () => {
    const tree = createStateTree();

    const graph = loadStateGraph(tree.root, [
      "overview.mdcx",
      "backlogs.mdcx",
      `${work}/review.mdcx`,
      `${work}/decisions.mdcx`,
      `${work}/state/working.mdcx`,
      `${work}/changes/vendored-zod.mdcx`,
      `${work}/approvals.mdcx`,
      `${work}/legacy/journal.mdcx`,
    ]);

    expect([...graph.issues, ...checkInvariants(graph)]).toEqual([]);
  });

  it("should refuse a link to an unknown actor from a node without an origin", () => {
    expect(
      invariantsWith(
        `${work}/approvals.mdcx`,
        edit(
          "approvals",
          "approver: ../../actors.mdcx#owner, decidedAt",
          "approver: ../../actors.mdcx#unrecorded, decidedAt",
        ),
      ),
    ).toEqual([issue("invariant_violation", `${work}/approvals.mdcx`, "approval-plan-1")]);
  });

  describe("origin-gated nodes", () => {
    const hash = "5596c495b00170965ba914e63ae221fd1099704c9d0539f00263dfe2cdd64585";
    const ownOrigin = `origin: {source: {uri: goal.md, hash: ${hash}}, migratedAt: 2026-12-04T09:00:00Z, line: 5}`;

    it("should refuse a legacy approval, and its link to the unknown actor, once neither reaches a source", () => {
      expect(
        invariantsWith(`${work}/approvals.mdcx`, edit("approvals", ownOrigin, "origin: {line: 5}")),
      ).toEqual([
        issue("invariant_violation", `${work}/approvals.mdcx`, "approval-charter-1"),
        issue("invariant_violation", `${work}/approvals.mdcx`, "approval-charter-1"),
      ]);
    });

    it("should accept a legacy approval whose only source is its root's", () => {
      const source = edit("approvals", ownOrigin, "origin: {line: 5}").replace(
        "workId: atlas-billing\n---",
        `workId: atlas-billing\norigin: {source: {uri: goal.md, hash: ${hash}}, migratedAt: 2026-12-04T09:00:00Z}\n---`,
      );

      expect(invariantsWith(`${work}/approvals.mdcx`, source)).toEqual([]);
    });
  });

  it("should refuse a node origin naming its own source under a root origin that names one", () => {
    const hash = "5596c495b00170965ba914e63ae221fd1099704c9d0539f00263dfe2cdd64585";

    expect(
      invariantsWith(
        `${work}/approvals.mdcx`,
        edit(
          "approvals",
          "workId: atlas-billing\n---",
          `workId: atlas-billing\norigin: {source: {uri: approvals.md, hash: ${hash}}, migratedAt: 2026-12-04T09:00:00Z}\n---`,
        ),
      ),
    ).toEqual([issue("invariant_violation", `${work}/approvals.mdcx`, "approval-charter-1")]);
  });

  it.each([
    [
      "a missing dependency",
      "dependsOn: [], required: true",
      "dependsOn: [task-ZZZ], required: true",
      "task-LFE",
    ],
    [
      "a missing replacement",
      "replacedBy: [task-LFE]",
      "replacedBy: [task-ZZZ]",
      "task-JSN",
    ],
    [
      "a dependency cycle",
      "dependsOn: [], required: true",
      "dependsOn: [task-LFE], required: true",
      "task-LFE",
    ],
  ])("should refuse %s", (_, from, to, ref) => {
    expect(
      invariantsWith(`${work}/state.mdcx`, edit("stream", from, to)),
    ).toEqual([issue("invariant_violation", `${work}/state.mdcx`, ref)]);
  });

  it("should refuse a current task the registry does not hold", () => {
    expect(
      invariantsWith(
        `${work}/state.mdcx`,
        edit("stream", "currentTask: task-LFE", "currentTask: task-ZZZ"),
      ),
    ).toEqual([issue("invariant_violation", `${work}/state.mdcx`)]);
  });

  it("should refuse a completed stream without a completion block", () => {
    const source = example("stream").replace(
      /\n:: state:completion .*\n?$/,
      "\n",
    );

    expect(invariantsWith(`${work}/state.mdcx`, source)).toEqual([
      issue("invariant_violation", `${work}/state.mdcx`),
    ]);
  });

  it("should accept a child dependency the root registry holds", () => {
    const child = [
      "---",
      "kind: state",
      "type: stream",
      "schema: essential.state/v1",
      `workId: ${WORK}`,
      "role: child",
      "parentTask: task-DSC",
      "stateRevision: 1",
      "updated: 2026-12-06T09:00:00Z",
      "---",
      "# Discovery tasks",
      "",
      ":: state:task {status: planned, summary: Capture, targets: [], dependsOn: [task-LFE], required: true, acceptance: [], owner: {role: Tech lead}} #task-DSC01",
      "",
    ].join("\n");

    expect(
      invariantsWith(`${work}/state/task-DSC.mdcx`, child, [
        `${work}/state.mdcx`,
        `${work}/state/task-DSC.mdcx`,
      ]),
    ).toEqual([]);
  });

  it("should refuse review counts that disagree with the area's findings", () => {
    expect(
      invariantsWith(
        `${work}/review.mdcx`,
        edit(
          "review",
          "open: 1, fixed: 1, acknowledged: 1, deferred: 0, skipped: 0, closed: 2, outstanding: 1",
          "open: 2, fixed: 1, acknowledged: 1, deferred: 0, skipped: 0, closed: 2, outstanding: 2",
        ),
      ),
    ).toEqual([
      issue("invariant_violation", `${work}/review.mdcx`, "correctness"),
    ]);
  });

  it("should refuse an archived stream without a completion block", () => {
    const source = example("stream")
      .replace(/^phase: completed$/m, "phase: archived")
      .replace(/\n:: state:completion .*\n?$/, "\n");

    expect(invariantsWith(`${work}/state.mdcx`, source)).toEqual([
      issue("invariant_violation", `${work}/state.mdcx`),
    ]);
  });

  it("should accept a parked stream whose parking node links an approval", () => {
    expect(invariantsWith(`${work}/state.mdcx`, parkedStream(example("stream")))).toEqual([]);
  });

  it("should refuse a parked stream without a parking node", () => {
    expect(invariantsWith(`${work}/state.mdcx`, parkedStream(example("stream"), ""))).toEqual([
      issue("invariant_violation", `${work}/state.mdcx`),
    ]);
  });

  it("should refuse a parking node on a stream that is not parked", () => {
    const source = parkedStream(example("stream")).replace(/^phase: parked$/m, "phase: working");

    expect(invariantsWith(`${work}/state.mdcx`, source)).toEqual([
      issue("invariant_violation", `${work}/state.mdcx`, "parking"),
    ]);
  });

  it("should refuse an area summary linking a document of another kind", () => {
    expect(
      invariantsWith(
        `${work}/review.mdcx`,
        edit("review", "reviews/correctness.mdcx", "decisions/zod-only.mdcx"),
      ),
    ).toEqual([
      issue("invariant_violation", `${work}/review.mdcx`, "correctness"),
    ]);
  });

  it("should refuse an index row linking another kind of record", () => {
    expect(
      invariantsWith(
        `${work}/decisions.mdcx`,
        edit(
          "record-index",
          "decisions/json-schema.mdcx",
          "proposals/zod-only.mdcx",
        ),
      ),
    ).toEqual([
      issue("invariant_violation", `${work}/decisions.mdcx`, "json-schema"),
    ]);
  });
});

describe("fn:checkDocument", () => {
  /** a child stream document holding one task that depends on `dependency` */
  const child = (dependency: string): string =>
    [
      "---",
      "kind: state",
      "type: stream",
      "schema: essential.state/v1",
      `workId: ${WORK}`,
      "role: child",
      "parentTask: task-LFE",
      "stateRevision: 1",
      "updated: 2026-12-06T09:00:00Z",
      "---",
      "# Contract tasks",
      "",
      `:: state:task {status: planned, summary: Follow up, targets: [], dependsOn: [${dependency}], required: true, acceptance: [], owner: {role: Tech lead}} #task-LFE01`,
      "",
    ].join("\n");

  it("should accept valid content for its location", () => {
    const tree = createStateTree();

    expect(
      checkDocument(`${work}/state.mdcx`, example("stream"), {
        stateRoot: tree.root,
      }),
    ).toEqual({ status: "valid", issues: [] });
  });

  it("should refuse a legacy state target with legacy_stream", () => {
    const tree = createStateTree();

    expect(
      checkDocument(`${work}/state.md`, "# Legacy\n", { stateRoot: tree.root }),
    ).toEqual({
      status: "legacy_stream",
      issues: [issue("legacy_stream", `${work}/state.md`)],
    });
  });

  it("should refuse a target inside a stream that holds only state.md", () => {
    const tree = createStateTree();
    rmSync(join(tree.root, work, "state.mdcx"));
    tree.write(`${work}/state.md`, "# Legacy\n");

    expect(
      checkDocument(`${work}/state.mdcx`, example("stream"), {
        stateRoot: tree.root,
      }),
    ).toEqual({
      status: "legacy_stream",
      issues: [issue("legacy_stream", `${work}/state.md`)],
    });
  });

  it("should accept a root document beside its legacy Markdown counterpart", () => {
    const tree = createStateTree();
    tree.write("overview.md", "# Legacy\n");

    expect(
      checkDocument("overview.mdcx", example("overview"), { stateRoot: tree.root }).status,
    ).toBe("valid");
  });

  it("should refuse a location that holds no kind", () => {
    const tree = createStateTree();

    expect(
      checkDocument(`${work}/notes.mdcx`, example("stream"), {
        stateRoot: tree.root,
      }),
    ).toEqual({
      status: "invalid",
      issues: [issue("graph_violation", `${work}/notes.mdcx`)],
    });
  });

  it.each([
    ["a dependency cycle", "dependsOn: [], required: true", "dependsOn: [task-LFE], required: true"],
    ["a dangling current task", "currentTask: task-LFE", "currentTask: task-ZZZ"],
    ["a missing replacement", "replacedBy: [task-LFE]", "replacedBy: [task-ZZZ]"],
  ])("should refuse a root with %s", (_, from, to) => {
    const tree = createStateTree();

    expect(
      checkDocument(`${work}/state.mdcx`, edit("stream", from, to), {
        stateRoot: tree.root,
      }),
    ).toEqual({
      status: "invalid",
      issues: [issue("invariant_violation", `${work}/state.mdcx`)],
    });
  });

  it("should check a child's dependencies against the root registry on disk", () => {
    const tree = createStateTree();
    const path = `${work}/state/task-LFE.mdcx`;

    expect(
      checkDocument(path, child("task-JSN"), { stateRoot: tree.root }),
    ).toEqual({ status: "valid", issues: [] });
    expect(
      checkDocument(path, child("task-NEW"), { stateRoot: tree.root }),
    ).toEqual({
      status: "invalid",
      issues: [issue("invariant_violation", path, "task-LFE01")],
    });
  });

  it("should check a child against a supplied registry in place of the one on disk", () => {
    const tree = createStateTree();
    const registry = edit(
      "stream",
      ":: state:task {status: superseded",
      ":: state:task {status: planned, summary: Extra, targets: [], dependsOn: [], required: false, acceptance: [], owner: {role: Tech lead}} #task-NEW\n\n:: state:task {status: superseded",
    );

    expect(
      checkDocument(`${work}/state/task-LFE.mdcx`, child("task-NEW"), {
        stateRoot: tree.root,
        registry,
      }),
    ).toEqual({ status: "valid", issues: [] });
  });
});

describe("cmd:state-codec check", () => {
  it.each([
    ["a valid document", "state.mdcx", example("stream"), 0, "valid"],
    ["an invalid document", "state.mdcx", "not mdcx", 1, "invalid"],
    ["a legacy target", "state.md", "# Legacy\n", 6, "legacy_stream"],
  ])("should exit with the verdict's code for %s", (_, file, content, exitCode, status) => {
    const tree = createStateTree();
    const completed = spawnSync(
      resolve(import.meta.dirname, "state-codec.ts"),
      ["check", `${work}/${file}`, "--state-root", tree.root],
      { input: content, encoding: "utf8" },
    );

    expect({
      exitCode: completed.status,
      status: (JSON.parse(completed.stdout) as { status: string }).status,
    }).toEqual({ exitCode, status });
  });
});

describe("fn:scopeFiles", () => {
  it("should enumerate a stream's unlinked documents and skip its native artifacts", () => {
    const tree = createStateTree();
    tree.write(`${work}/lease.json`, "{}");
    tree.write(`${work}/artifacts/report.md`, "report");
    tree.write(`${work}/state/checkpoints/1.json`, "{}");
    tree.write(`${work}/notes.txt`, "stray");
    tree.write(`${work}/state/plan.md`, "legacy");

    const files = scopeFiles(tree.root, work);

    expect(files.entries).toContain(`${work}/review.mdcx`);
    expect(files.entries).toContain(`${work}/state/working.mdcx`);
    expect(files.entries).toContain(`${work}/state/plan.md`);
    expect(files.entries).not.toContain("overview.mdcx");
    expect(files.unrecognized).toEqual([`${work}/notes.txt`]);
  });

  it("should enumerate the state-root documents outside every stream", () => {
    const tree = createStateTree();
    tree.write("traps.md", "legacy");
    tree.write("memories/critic/MEMORY.mdcx", example("memory"));

    const { entries } = scopeFiles(tree.root, "");

    expect(entries).toContain("traps.md");
    expect(entries).toContain("memories/critic/MEMORY.mdcx");
    expect(entries.some((path) => path.startsWith("works/"))).toBe(false);
  });

  it("should skip AppleDouble sidecars of files and folders in a stream and at the state root", () => {
    const tree = createStateTree();
    tree.write(`${work}/._goal.mdcx`, APPLE_DOUBLE);
    tree.write(`${work}/._state.md`, APPLE_DOUBLE);
    tree.write(`${work}/._state`, APPLE_DOUBLE);
    tree.write(`${work}/state/._working.mdcx`, APPLE_DOUBLE);
    tree.write("._overview.mdcx", APPLE_DOUBLE);
    tree.write("._works", APPLE_DOUBLE);

    const stream = scopeFiles(tree.root, work);
    const global = scopeFiles(tree.root, "");

    expect([...stream.entries, ...stream.unrecognized].filter(isFilesystemMetadata)).toEqual([]);
    expect([...global.entries, ...global.unrecognized].filter(isFilesystemMetadata)).toEqual([]);
    expect(stream.unrecognized).toEqual([]);
    expect(legacyStatePaths(tree.root, work)).toEqual([]);
  });

  it("should skip every file under a folder named as a sidecar", () => {
    const tree = createStateTree();
    tree.write(`${work}/._state/journal.md`, "not state");

    const { entries, unrecognized } = scopeFiles(tree.root, work);

    expect([...entries, ...unrecognized].filter(isFilesystemMetadata)).toEqual([]);
  });

  it("should treat a Markdown file beside its migrated successor as legacy", () => {
    const tree = createStateTree();
    tree.write(`${work}/state.md`, "left behind");

    expect(legacyStatePaths(tree.root, work)).toEqual([`${work}/state.md`]);
  });

  it("should never treat Markdown under legacy/ as legacy state, since no legacy document lived where history does", () => {
    const tree = createStateTree();
    tree.write(`${work}/legacy/journal.md`, "kept verbatim");

    expect(legacyStatePaths(tree.root, work)).toEqual([]);
  });
});

describe("fn:linksOf", () => {
  const link = "decisions/zod-only.mdcx";

  it.each([
    ["a default", z.object({ at: DocumentLink.default(DocumentLink.parse(link)) }), { at: link }],
    ["a readonly", z.object({ at: DocumentLink.readonly() }), { at: link }],
    ["a record", z.record(z.string(), DocumentLink), { first: link }],
    ["a tuple", z.tuple([z.string(), DocumentLink]), ["label", link]],
    [
      "an intersection",
      z.intersection(z.object({ at: DocumentLink }), z.object({ label: z.string() })),
      { at: link, label: "x" },
    ],
    ["a described clone", z.object({ at: DocumentLink.describe("target") }), { at: link }],
    ["a lazy", z.lazy(() => z.array(TaskLink)), ["state.mdcx#task-LFE"]],
  ])("should find a link inside %s", (_, schema, value) => {
    expect(linksOf(schema, value).map((found) => found.link)).toEqual([
      Array.isArray(value) ? value.at(-1) : link,
    ]);
  });

  it("should name the node type a typed link must reach, and none for a document link", () => {
    const schema = z.object({ task: TaskLink, approval: ApprovalLink, document: DocumentLink });

    expect(
      linksOf(schema, {
        task: "state.mdcx#task-LFE",
        approval: "approvals.mdcx#approval-plan-1",
        document: link,
      }),
    ).toEqual([
      { link: "state.mdcx#task-LFE", node: "task" },
      { link: "approvals.mdcx#approval-plan-1", node: "approval" },
      { link },
    ]);
  });

  it("should keep a link scalar's target type through a later refinement", () => {
    const schema = z.object({ task: TaskLink.refine((value) => value.length > 0) });

    expect(linksOf(schema, { task: "state.mdcx#task-LFE" })).toEqual([
      { link: "state.mdcx#task-LFE", node: "task" },
    ]);
  });

  it("should refuse a schema it cannot see inside rather than drop its links", () => {
    expect(() => linksOf(z.map(z.string(), DocumentLink), new Map([["a", link]]))).toThrow(TypeError);
  });
});

describe("fn:encodeDocument round trip", () => {
  it.each(["1e3", "0x10", "007", "true", "null", "2026-12-06", "- dash", "a: b", "#hash"])(
    "should read back a summary of %s as the same string",
    (summary) => {
      const decoded = decodeDocument(example("retrospective"), "retrospective", "");

      if (decoded.status !== "decoded") throw new Error("example must decode");

      const source = encodeDocument("retrospective", {
        attributes: { ...decoded.document.attributes, summary },
        blocks: decoded.document.blocks,
      });
      const reread = decodeDocument(source, "retrospective", "");

      expect(reread.status === "decoded" && reread.document.attributes.summary).toBe(summary);
    },
  );
});
