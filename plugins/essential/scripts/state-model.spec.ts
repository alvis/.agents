import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { PARKING, parkedStream } from "./state-codec/test-support.ts";
import { STATE_DOCUMENTS, stateMdcxSchema } from "./state-model.ts";
import { parse } from "contextual-markdown@1.1.0";

import type { DocumentKind } from "./state-model.ts";

const examples = resolve(import.meta.dirname, "../examples/state");

const locator = "{uri: ci/runs/4821, revision: afc05d67}";
const input =
  "{uri: plugins/essential/scripts/state-model.ts, revision: afc05d67}";
const evidence = `{summary: Contract tests pass, locator: ${locator}, inputs: [${input}]}`;
const receipt =
  "receipt: {uri: artifacts/spec-sync/materializations/rev-12.json, hash: 'file:sha256:1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0', base: rev-12}";

const read = (kind: DocumentKind): string =>
  readFileSync(resolve(examples, `${kind}.mdcx`), "utf8");

/** the kind's example with one exact substring replaced; a stale anchor fails loudly */
const edit = (kind: DocumentKind, from: string, to: string): string => {
  const source = read(kind);

  if (!source.includes(from)) {
    throw new Error(`the ${kind} example no longer contains: ${from}`);
  }

  return source.replace(from, to);
};

const validate = (kind: DocumentKind, source: string) =>
  parse(source).validate(stateMdcxSchema(kind));

/** a validation failure naming one offending node, and optionally its attribute */
const violation = (issue: {
  selector?: string;
  ref?: string;
  attribute?: string;
}): unknown =>
  expect.objectContaining({
    code: "MDCX_SCHEMA_VIOLATION",
    issues: expect.arrayContaining([
      expect.objectContaining({
        ...(issue.selector && { selector: issue.selector }),
        ...(issue.ref && { ref: issue.ref }),
        ...(issue.attribute && {
          attribute: expect.arrayContaining([issue.attribute]),
        }),
      }),
    ]),
  });

describe("evidence-log", () => {
  it("should hold evidence nodes only", () => {
    const task = ":: state:task {status: planned, summary: Nope, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Engineer}} #task-NOPE\n";

    expect(() => validate("evidence-log", `${read("evidence-log")}\n${task}`)).toThrow();
  });

  it("should share the evidence rule with the stream, so one ref family means one shape", () => {
    expect(STATE_DOCUMENTS["evidence-log"].nodes["state:evidence"]).toBe(STATE_DOCUMENTS.stream.nodes["state:evidence"]);
  });

  it("should take the journal's two locations, an index and numbered segments", () => {
    expect(STATE_DOCUMENTS["evidence-log"].paths).toEqual(["works/*/state/evidence.mdcx", "works/*/state/*-evidence.mdcx"]);
  });
});

describe("fn:stateMdcxSchema", () => {
  describe("accepted documents", () => {
    it.each([
      [
        "an overview indexing a stream, a waiting question, and a landed entry",
        "overview",
      ],
      ["a journal index entry linking a retrospective", "journals"],
      ["a retrospective with only front matter and prose", "retrospective"],
      ["an environment claim backed by bound evidence", "environment"],
      ["a trap with its verification evidence", "traps"],
      ["a backlog index row linking its item", "backlogs"],
      ["a filed backlog item with its tracker and history", "backlog"],
      ["an agent memory with facts, lessons, watchpoints, and links", "memory"],
      ["human, agent, and unknown actors", "actors"],
      [
        "a charter with a receipt-bound materialized specification",
        "charter",
      ],
      [
        "a completed root stream with evidence, tasks, a merged submission, and completion",
        "stream",
      ],
      ["a plan with no approval of its own", "plan"],
      ["a working focus linking registry tasks", "working"],
      ["plan detail keyed by task ref", "plan-detail"],
      ["a discovery observation with evidence", "discovery"],
      ["journal events linking evidence", "journal"],
      ["an evidence log holding evidence nodes beside its segments", "evidence-log"],
      ["a plan revision linking its approval", "revisions"],
      ["open questions owned by actors", "unresolved"],
      ["legacy, requested, and approved approvals", "approvals"],
      ["unverified, history-only, and raw history nodes", "history"],
      ["an accepted proposal with a bound deviation", "proposal"],
      ["an applied change linking its proposal", "change"],
      ["a superseded decision naming its successor", "decision"],
      ["a draft design record", "design"],
      ["a decisions index of linked records", "record-index"],
      ["a review roll-up whose derived counts match", "review"],
      [
        "a review area with fixed, acknowledged, and open findings",
        "review-area",
      ],
    ] as const)("should accept %s", (_, kind) => {
      expect(validate(kind, read(kind)).json()).toMatchObject({
        kind: "state",
        type: kind,
      });
    });

    it("should resolve a validated entity by its document-local ref", () => {
      const document = validate("stream", read("stream"));

      expect(document.get("task-LFE", "state")).toMatchObject({
        type: "task",
        attributes: { status: "done", acceptance: ["goal.mdcx#sc-1"] },
      });
    });

    it("should accept a parked retrospective and its index entry", () => {
      const retrospective = validate("retrospective", edit("retrospective", "summary: Added", "outcome: parked\nsummary: Added"));
      const journals = validate("journals", edit("journals", "summary: Added", "outcome: parked, summary: Added"));

      expect(retrospective.json().attributes).toMatchObject({ outcome: "parked" });
      expect(journals.get("journal-2026-12-01-state-lease", "state")).toMatchObject({ attributes: { outcome: "parked" } });
    });

    it("should reject an outcome other than completed or parked", () => {
      expect(() => validate("retrospective", edit("retrospective", "summary: Added", "outcome: abandoned\nsummary: Added"))).toThrow(
        violation({ selector: "state:retrospective", attribute: "outcome" }),
      );
    });

    it("should accept a child stream bound to its parent task", () => {
      const source = read("stream").replace(
        /role: root\n[\s\S]*?updated: /,
        "role: child\nstateRevision: 2\nparentTask: task-LFE\nupdated: ",
      );

      expect(validate("stream", source).json().attributes).toMatchObject({
        role: "child",
        parentTask: "task-LFE",
      });
    });

    it("should accept a charter marked as reconstructed", () => {
      const source = edit("charter", "revision: 1\n", "revision: 1\nreconstructed: true\n");

      expect(validate("charter", source).json().attributes).toMatchObject({
        reconstructed: true,
      });
    });

    it("should accept a coordinator charter that names lanes and no anchors", () => {
      const source = read("charter").replace(/^anchors: .*$/m, "lanes: [atlas-billing-api, atlas-billing-ui]");

      expect(validate("charter", source).json().attributes).toMatchObject({
        lanes: ["atlas-billing-api", "atlas-billing-ui"],
      });
      expect(validate("charter", source).json().attributes).not.toHaveProperty("anchors");
    });

    it("should reject a charter with neither anchors nor lanes", () => {
      const source = read("charter").replace(/^anchors: .*\n/m, "");

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter", attribute: "anchors" }),
      );
    });

    it("should accept a charter with no specification", () => {
      const source = read("charter").replace(
        /^specification: .*$/m,
        "specification: {sourceKind: none, verificationStatus: not-applicable}",
      );

      expect(validate("charter", source).json().attributes).toMatchObject({
        specification: { sourceKind: "none" },
      });
    });

    it("should accept a specification that is not yet materialized", () => {
      const source = edit(
        "charter",
        `, materialization: {copy: spec/, ${receipt}}`,
        "",
      );

      expect(validate("charter", source).json().attributes).toMatchObject({
        specification: { acceptedBase: "rev-12" },
      });
    });
  });

  describe("document structure", () => {
    it("should reject a ref on the document root", () => {
      const source = edit(
        "review",
        "type: review\n",
        "type: review\nref: rv\n",
      );

      expect(() => validate("review", source)).toThrow(
        violation({ selector: "state:review" }),
      );
    });

    it("should reject a document validated as another kind", () => {
      expect(() => validate("review", read("traps"))).toThrow(
        violation({ selector: "state:traps" }),
      );
    });

    it("should name the attribute that fails an entity with several shapes, by the shape it comes closest to", () => {
      const source = edit("review-area", "{severity: P1, status: fixed", "{severity: P9, status: fixed");

      expect(() => validate("review-area", source)).toThrow(
        violation({ selector: "state:finding", ref: "finding-unbound-locator", attribute: "severity" }),
      );
    });

    it.each([
      [
        "a fixed finding without evidence",
        "{severity: P1, status: fixed, summary: Locators were unbound, evidence: [{summary: Contract tests pass, locator: {uri: ci/runs/4821, revision: afc05d67}, inputs: [{uri: plugins/essential/scripts/state-model.ts, revision: afc05d67}]}]}",
        "{severity: P2, status: fixed, summary: Locators were unbound}",
        "evidence",
      ],
      [
        "an acknowledged P1 finding without risk acceptance",
        "{severity: P1, status: fixed, summary: Locators were unbound, evidence: [{summary: Contract tests pass, locator: {uri: ci/runs/4821, revision: afc05d67}, inputs: [{uri: plugins/essential/scripts/state-model.ts, revision: afc05d67}]}]}",
        "{severity: P1, status: acknowledged, summary: Locators were unbound, rationale: Low risk, owner: Tech lead, recheck: Next release}",
        "riskAcceptance",
      ],
    ] as const)("should name the missing attribute of %s over a value another shape rejects", (_, from, to, attribute) => {
      expect(() => validate("review-area", edit("review-area", from, to))).toThrow(
        violation({ selector: "state:finding", ref: "finding-unbound-locator", attribute }),
      );
    });

    it("should name the attribute of every shape an entry comes equally close to", () => {
      // a path with a publication flag misses the link shape's title and the capability shape's capability, and each shape rejects the other's key
      const source = edit(
        "overview",
        "{capability: \"coding:document\", pendingPublication: true}",
        "{path: docs/state.md, pendingPublication: true}",
      );
      const failure = (() => {
        try {
          validate("overview", source);
        } catch (error) {
          return error as { readonly issues: readonly { readonly ref?: string; readonly message: string }[] };
        }
      })();
      const message = failure?.issues.find((issue) => issue.ref === "stream-atlas-billing")?.message;

      expect(message).toContain("title");
      expect(message).toContain("capability");
    });

    it("should reject an entity type the kind does not declare", () => {
      const source = `${read("review")}\n:: state:task {status: planned} #task-ABC\n`;

      expect(() => validate("review", source)).toThrow(
        violation({ selector: "state:task", ref: "task-ABC" }),
      );
    });

    it("should reject an entity ref outside its pattern", () => {
      const source = edit("stream", "#task-JSN", "#task-json");

      expect(() => validate("stream", source)).toThrow(
        violation({ selector: "state:task", ref: "task-json" }),
      );
    });

    it("should reject a preamble ref borrowed from another ref family", () => {
      const source = edit("stream", "#preamble-summary", "#task-ABC");

      expect(() => validate("stream", source)).toThrow(
        violation({ selector: "state:preamble", ref: "task-ABC" }),
      );
    });

    it("should reject an entity nested inside another entity at its parent", () => {
      const source = edit(
        "unresolved",
        "awaitingUser: true} #q-1\n",
        "awaitingUser: true} #q-1\n  :: state:question {text: Nested, owner: User, waitingSince: 2026-12-05T12:00:00Z, awaitingUser: true} #q-3\n",
      );

      expect(() => validate("unresolved", source)).toThrow(
        violation({ selector: "state:question", ref: "q-1" }),
      );
    });

    it("should reject attributes on prose", () => {
      const source = edit(
        "design",
        "Cross-document links",
        ":: common:paragraph {weight: 1}\n  Cross-document links",
      );

      expect(() => validate("design", source)).toThrow(
        violation({ selector: "common:paragraph" }),
      );
    });

    it("should reject an HTML comment as an unknown node", () => {
      const source = `${read("design")}\n<!-- legacy marker -->\n`;

      expect(() => validate("design", source)).toThrow(
        violation({ selector: "html:html" }),
      );
    });

    it("should reject a legacy Markdown document without typed front matter", () => {
      const source = "# Decisions\n\n| Slug | Status |\n| --- | --- |\n";

      expect(() => validate("record-index", source)).toThrow(
        violation({ selector: "common:root" }),
      );
    });

    it("should reject an attribute the schema does not declare", () => {
      const source = edit("backlogs", "{path: ", "{weight: 1, path: ");

      expect(() => validate("backlogs", source)).toThrow(
        violation({ selector: "state:backlog-row", ref: "backlog-12" }),
      );
    });
  });

  describe("specification provenance", () => {
    it("should reject a materialized copy without its receipt", () => {
      const source = edit("charter", `, ${receipt}}`, "}");

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter", attribute: "specification" }),
      );
    });

    it("should reject a receipt that is not hash-bound", () => {
      const source = edit(
        "charter",
        "hash: 'file:sha256:1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0', base: rev-12",
        "base: rev-12",
      );

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter", attribute: "specification" }),
      );
    });

    it("should reject a receipt recorded against another base", () => {
      const source = edit("charter", "base: rev-12}", "base: rev-11}");

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter", attribute: "specification" }),
      );
    });

    it("should reject a verified specification without its verification time", () => {
      const source = edit("charter", "verifiedAt: 2026-12-04T08:30:00Z, ", "");

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter", attribute: "specification" }),
      );
    });

    it("should reject an external specification whose canonical source is not a URL", () => {
      const source = edit(
        "charter",
        "canonical: https://example.com/specs/state",
        "canonical: specs/state",
      );

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter", attribute: "specification" }),
      );
    });

    it.each([
      ["status", "status: approved"],
      [
        "approval",
        "approval: {artifact: {uri: plan.mdcx, hash: 1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0}}",
      ],
    ])("should reject a charter that records its own %s", (_, line) => {
      const source = edit("charter", "revision: 1\n", `revision: 1\n${line}\n`);

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter" }),
      );
    });

    it("should reject a plan that carries an approval receipt", () => {
      const source = edit(
        "plan",
        "workId: atlas-billing\n",
        "workId: atlas-billing\napprovalReceipt: {sha256: 1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0}\n",
      );

      expect(() => validate("plan", source)).toThrow(
        violation({ selector: "state:plan" }),
      );
    });
  });

  describe("evidence and locators", () => {
    it("should reject evidence without bound inputs", () => {
      const source = edit("environment", `inputs: [${input}]`, "inputs: []");

      expect(() => validate("environment", source)).toThrow(
        violation({
          selector: "state:claim",
          ref: "env-bun-runtime",
          attribute: "evidence",
        }),
      );
    });

    it.each([
      ["a branch name as its revision", "{uri: ci/runs/4821, revision: main}"],
      ["a non-http scheme", "{uri: 'javascript:alert(1)', revision: afc05d67}"],
      ["a hash that is neither tagged nor sha256 hex", "{uri: ci/runs/4821, hash: c0ffee}"],
      ["a tagged hash without a digest", "{uri: ci/runs/4821, hash: 'mdcx-c1:sha256:'}"],
      ["a sha256 digest shorter than 64 hex digits", "{uri: ci/runs/4821, hash: 'mdcx-c1:sha256:ab'}"],
    ])("should reject a locator with %s", (_, value) => {
      const source = edit("environment", locator, value);

      expect(() => validate("environment", source)).toThrow(
        violation({ selector: "state:claim", attribute: "evidence" }),
      );
    });

    it("should accept a locator that is a URI alone or carries a tagged receipt hash", () => {
      const source = edit(
        "environment",
        `inputs: [${input}]`,
        `inputs: [{uri: ci/runs/4821}, {uri: 'state.mdcx#ev-contract-tests', hash: 'mdcx-c1:sha256:${"ab".repeat(32)}'}]`,
      );

      expect(
        validate("environment", source).get("env-bun-runtime", "state"),
      ).toMatchObject({ attributes: { statement: expect.any(String) } });
    });

    it("should accept a materialization receipt an existing file binds by an untagged hash", () => {
      const source = edit(
        "charter",
        "hash: 'file:sha256:1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0', base: rev-12",
        "hash: 1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0, base: rev-12",
      );

      expect(() => validate("charter", source)).not.toThrow();
    });

    it("should reject a materialization receipt bound by a node hash", () => {
      const source = edit(
        "charter",
        "hash: 'file:sha256:1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0', base: rev-12",
        "hash: 'mdcx-c1:sha256:1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0', base: rev-12",
      );

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter", attribute: "specification" }),
      );
    });

    it("should accept a locator bound to a jj change id or a numeric revision", () => {
      const source = edit(
        "environment",
        `inputs: [${input}]`,
        "inputs: [{uri: state.mdcx, revision: wwqszrur}, {uri: 'https://example.com/page', revision: 12}]",
      );

      expect(
        validate("environment", source).get("env-bun-runtime", "state"),
      ).toMatchObject({ attributes: { statement: expect.any(String) } });
    });

    it.each([
      ["inline evidence", evidence],
      ["a link to a node outside the evidence family", '"../state.mdcx#task-LFE"'],
      ["a ref without its link marker", "ev-contract-tests"],
    ])("should reject a journal event citing %s", (_, value) => {
      const source = edit(
        "journal",
        'evidence: ["../state.mdcx#ev-contract-tests"]',
        `evidence: [${value}]`,
      );

      expect(() => validate("journal", source)).toThrow(
        violation({
          selector: "state:event",
          ref: "event-7-2",
          attribute: "evidence",
        }),
      );
    });

    it("should reject a pull request URL with a non-http scheme", () => {
      const source = edit(
        "stream",
        '"https://github.com/example/repository/pull/219"',
        '"ftp://github.com/example/repository/pull/219"',
      );

      expect(() => validate("stream", source)).toThrow(
        violation({ selector: "state:submission", ref: "submission" }),
      );
    });

    it("should reject a done task without evidence", () => {
      const source = edit(
        "stream",
        ', evidence: ["#ev-contract-tests"]} #task-LFE',
        "} #task-LFE",
      );

      expect(() => validate("stream", source)).toThrow(
        violation({ selector: "state:task", ref: "task-LFE" }),
      );
    });
  });

  describe("review approval", () => {
    it("should reject a reviewer without an authority", () => {
      const source = edit(
        "review-area",
        ", authority: Delegated correctness review}",
        "}",
      );

      expect(() => validate("review-area", source)).toThrow(
        violation({ selector: "state:review-area", attribute: "reviewer" }),
      );
    });

    it("should reject a P0/P1 risk disposition without a risk acceptance", () => {
      const source = edit(
        "review-area",
        "{severity: P1, status: open, summary: Cross-entity invariants are unchecked}",
        "{severity: P1, status: acknowledged, summary: Cross-entity invariants are unchecked, rationale: Layer 2 owns them, owner: Tech lead, recheck: Layer 2 review}",
      );

      expect(() => validate("review-area", source)).toThrow(
        violation({ selector: "state:finding", ref: "finding-cross-entity" }),
      );
    });

    it("should reject a fixed finding without evidence", () => {
      const source = edit(
        "review-area",
        `, evidence: [${evidence}]} #finding`,
        "} #finding",
      );

      expect(() => validate("review-area", source)).toThrow(
        violation({
          selector: "state:finding",
          ref: "finding-unbound-locator",
        }),
      );
    });

    it.each(["tbd", "—", "–"])(
      "should reject the placeholder %s where a statement is required",
      (placeholder) => {
        const source = edit(
          "review-area",
          "rationale: Strict prose until decided",
          `rationale: "${placeholder}"`,
        );

        expect(() => validate("review-area", source)).toThrow(
          violation({
            selector: "state:finding",
            ref: "finding-html-comments",
          }),
        );
      },
    );

    it.each([
      ["closed", "closed: 2", "closed: 3"],
      ["outstanding", "outstanding: 1", "outstanding: 0"],
    ])(
      "should reject a %s count that disagrees with the dispositions",
      (attribute, from, to) => {
        const source = edit("review", from, to);

        expect(() => validate("review", source)).toThrow(
          violation({
            selector: "state:area-summary",
            ref: "correctness",
            attribute,
          }),
        );
      },
    );
  });

  describe("pattern-typed links", () => {
    it.each([
      ["a criterion ordinal of zero", "goal.mdcx#sc-1", "goal.mdcx#sc-0"],
      [
        "a dependency that is not a task ref",
        "dependsOn: [], required: true",
        "dependsOn: [LFE], required: true",
      ],
    ])("should reject %s", (_, from, to) => {
      const source = edit("stream", from, to);

      expect(() => validate("stream", source)).toThrow(
        violation({ selector: "state:task", ref: "task-LFE" }),
      );
    });

    it("should reject a task link outside the stream registry", () => {
      const source = edit(
        "working",
        "../state.mdcx#task-LFE",
        "/state.mdcx#task-LFE",
      );

      expect(() => validate("working", source)).toThrow(
        violation({ selector: "state:working", attribute: "tasks" }),
      );
    });
  });

  describe("per-kind record status", () => {
    it("should reject a status that belongs to another record kind", () => {
      const source = edit("proposal", "status: accepted", "status: applied");

      expect(() => validate("proposal", source)).toThrow(
        violation({ selector: "state:proposal", attribute: "status" }),
      );
    });

    it("should reject a superseded decision without its successor", () => {
      const source = edit("decision", "supersededBy: zod-only.mdcx\n", "");

      expect(() => validate("decision", source)).toThrow(
        violation({ selector: "state:decision" }),
      );
    });
  });

  describe("timestamps", () => {
    it.each([
      ["a date-only value", "2026-12-05"],
      ["an impossible calendar date", "2026-02-30T00:00:00Z"],
      ["a space-separated time", "'2026-12-05 23:50:47'"],
    ])("should reject %s", (_, value) => {
      const source = edit(
        "review",
        "updated: 2026-12-06T08:00:00Z",
        `updated: ${value}`,
      );

      expect(() => validate("review", source)).toThrow(
        violation({ selector: "state:review", attribute: "updated" }),
      );
    });
  });

  describe("stream revisions", () => {
    it("should reject a contract stamp that names a moving branch", () => {
      const source = edit(
        "stream",
        "writtenUnder: afc05d67",
        "writtenUnder: main",
      );

      expect(() => validate("stream", source)).toThrow(
        violation({ selector: "state:stream", attribute: "writtenUnder" }),
      );
    });
  });

  describe("task transitions", () => {
    it("should reject a superseded task that is still required", () => {
      const source = edit(
        "stream",
        "required: false, acceptance: [], owner: {role: Tech lead}, reason",
        "required: true, acceptance: [], owner: {role: Tech lead}, reason",
      );

      expect(() => validate("stream", source)).toThrow(
        violation({ selector: "state:task", ref: "task-JSN" }),
      );
    });

    it("should reject a resolved question without its answer", () => {
      const source = edit(
        "unresolved",
        ", answer: Yes to stay under the jj limit",
        "",
      );

      expect(() => validate("unresolved", source)).toThrow(
        violation({ selector: "state:question", ref: "q-2" }),
      );
    });
  });

  describe("overview documentation", () => {
    it("should reject a durable documentation entry without its path", () => {
      const source = edit(
        "overview",
        "{title: State model, path: plugins/essential/references/state-model.md}",
        "{title: State model}",
      );

      expect(() => validate("overview", source)).toThrow(
        violation({
          selector: "state:stream-row",
          attribute: "documentations",
        }),
      );
    });

    it("should reject a next action longer than 200 characters", () => {
      const source = edit(
        "overview",
        "nextAction: Write the per-kind fixtures",
        `nextAction: ${"a".repeat(201)}`,
      );

      expect(() => validate("overview", source)).toThrow(
        violation({ selector: "state:stream-row", attribute: "nextAction" }),
      );
    });
  });

  describe("actors", () => {
    it.each([
      [
        "a human without an authority",
        ', authority: "Approves charters, plans, and risk acceptance"}',
        "}",
        "owner",
      ],
      [
        "an agent named by something other than a capability",
        'capability: "essential:takeover"',
        "capability: Tech Lead",
        "tech-lead",
      ],
      [
        "a party outside human, agent, and unknown",
        "party: unknown",
        "party: bot",
        "unrecorded",
      ],
    ])("should reject %s", (_, from, to, ref) => {
      const source = edit("actors", from, to);

      expect(() => validate("actors", source)).toThrow(
        violation({ selector: "state:actor", ref }),
      );
    });
  });

  describe("approval nodes", () => {
    const legacyOrigin =
      ", origin: {source: {uri: goal.md, hash: 5596c495b00170965ba914e63ae221fd1099704c9d0539f00263dfe2cdd64585}, migratedAt: 2026-12-04T09:00:00Z, line: 5}} #approval-charter-1";

    it.each([
      [
        "a legacy approval without its origin",
        legacyOrigin,
        "} #approval-charter-1",
        "approval-charter-1",
      ],
      [
        "an approval whose approver is not an actor link",
        "approver: ../../actors.mdcx#owner, decidedAt",
        "approver: Repository owner, decidedAt",
        "approval-plan-1",
      ],
      [
        "an approved node without its exceptions",
        "exceptions: [], ",
        "",
        "approval-plan-1",
      ],
      [
        "a request without its requester",
        "requestedBy: ../../actors.mdcx#tech-lead, ",
        "",
        "approval-plan-1-request",
      ],
      [
        "a receipt on a request",
        "scope: The full remainder} #approval-plan-1-request",
        "scope: The full remainder, receipt: {uri: artifacts/plan-approvals/1.json, hash: 1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0}} #approval-plan-1-request",
        "approval-plan-1-request",
      ],
      [
        "a subject bound by a node hash",
        "subject: {uri: plan.mdcx, hash: 1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0}, approver: ../../actors.mdcx#owner, requestedBy",
        "subject: {uri: plan.mdcx, hash: 'mdcx-c1:sha256:1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0'}, approver: ../../actors.mdcx#owner, requestedBy",
        "approval-plan-1-request",
      ],
      [
        "a receipt bound by an unknown tag",
        "receipt: {uri: artifacts/plan-approvals/1.json, hash: 6f32860910ca0fb2a20c7fda143666b09dbf8db5238195c90a586fb542ff0cad}",
        "receipt: {uri: artifacts/plan-approvals/1.json, hash: 'mdcx-c9:blake3:6f32860910ca0fb2a20c7fda143666b09dbf8db5238195c90a586fb542ff0cad'}",
        "approval-plan-1",
      ],
    ])("should reject %s", (_, from, to, ref) => {
      const source = edit("approvals", from, to);

      expect(() => validate("approvals", source)).toThrow(
        violation({ selector: "state:approval", ref }),
      );
    });

    it("should accept a withdrawn request naming who withdrew it", () => {
      const source = `${read("approvals")}\n:: state:approval {state: withdrawn, subject: {uri: plan.mdcx, hash: 1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0}, by: ../../actors.mdcx#tech-lead, at: 2026-12-05T11:00:00Z, reason: Superseded by revision 2} #approval-plan-1-withdrawn\n`;

      expect(
        validate("approvals", source).get("approval-plan-1-withdrawn", "state"),
      ).toMatchObject({ attributes: { state: "withdrawn" } });
    });

    it.each([
      [
        "a revision approved inline",
        "revisions",
        "approval: ../approvals.mdcx#approval-plan-1",
        "approval: {artifact: {uri: plan.mdcx, revision: afc05d67}}",
        "state:revision",
      ],
      [
        "a revision linking an approval outside approvals.mdcx",
        "revisions",
        "approval: ../approvals.mdcx#approval-plan-1",
        "approval: ../decisions.mdcx#approval-plan-1",
        "state:revision",
      ],
      [
        "a record approval naming something other than an approval node",
        "proposal",
        "approvals: [../approvals.mdcx#approval-plan-1]",
        "approvals: [../approvals.mdcx#plan-1]",
        "state:proposal",
      ],
      [
        "a question owner named by free text",
        "unresolved",
        "owner: ../../../actors.mdcx#owner",
        "owner: User",
        "state:question",
      ],
    ] as const)("should reject %s", (_, kind, from, to, selector) => {
      expect(() => validate(kind, edit(kind, from, to))).toThrow(
        violation({ selector }),
      );
    });

    it("should accept a P0/P1 risk acceptance that links an approval node", () => {
      const source = edit(
        "review-area",
        "{severity: P1, status: open, summary: Cross-entity invariants are unchecked}",
        "{severity: P1, status: acknowledged, summary: Cross-entity invariants are unchecked, rationale: Layer 2 owns them, owner: Tech lead, recheck: Layer 2 review, riskAcceptance: ../approvals.mdcx#approval-risk-1}",
      );

      expect(
        validate("review-area", source).get("finding-cross-entity", "state"),
      ).toMatchObject({
        attributes: { riskAcceptance: "../approvals.mdcx#approval-risk-1" },
      });
    });
  });

  describe("origin", () => {
    const migrated =
      "origin: {source: {uri: goal.md, hash: 5596c495b00170965ba914e63ae221fd1099704c9d0539f00263dfe2cdd64585}, migratedAt: 2026-12-04T09:00:00Z, original: {status: approved}}";

    it("should accept a root origin naming its source and migration time", () => {
      expect(validate("charter", read("charter")).json().attributes).toMatchObject({
        origin: { source: { uri: "goal.md" }, original: { status: "approved" } },
      });
    });

    it.each([
      ["its migration time", ", migratedAt: 2026-12-04T09:00:00Z", ""],
      [
        "its source",
        "source: {uri: goal.md, hash: 5596c495b00170965ba914e63ae221fd1099704c9d0539f00263dfe2cdd64585}, ",
        "",
      ],
    ])("should reject a root origin without %s", (_, from, to) => {
      const source = edit("charter", migrated, migrated.replace(from, to));

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:charter", attribute: "origin" }),
      );
    });

    it("should accept a node origin carrying only its legacy line and identity", () => {
      const source = edit(
        "charter",
        "{disposition: in}",
        "{disposition: in, origin: {line: 12, legacyPosition: 1, legacyId: S1}}",
      );

      expect(
        validate("charter", source).get("scope-contract", "state"),
      ).toMatchObject({ attributes: { origin: { line: 12 } } });
    });

    it.each([
      ["no field at all", "origin: {}"],
      ["a zero line", "origin: {line: 0}"],
      ["a property outside the origin shape", "origin: {line: 3, note: moved}"],
    ])("should reject a node origin with %s", (_, origin) => {
      const source = edit(
        "charter",
        "{disposition: in}",
        `{disposition: in, ${origin}}`,
      );

      expect(() => validate("charter", source)).toThrow(
        violation({ selector: "state:scope", ref: "scope-contract" }),
      );
    });
  });

  describe("completion", () => {
    const legacy = (origin: string): string =>
      read("stream").replace(
        /^:: state:completion .*$/m,
        `:: state:completion {state: legacy, quote: Shipped in 219${origin}} #completion`,
      );

    it("should accept a legacy completion quoting its words with an origin", () => {
      expect(
        validate("stream", legacy(", origin: {line: 40}")).get(
          "completion",
          "state",
        ),
      ).toMatchObject({ attributes: { state: "legacy" } });
    });

    it("should reject a legacy completion without an origin", () => {
      expect(() => validate("stream", legacy(""))).toThrow(
        violation({ selector: "state:completion", ref: "completion" }),
      );
    });

    it("should reject a recorded completion whose landing evidence is inline", () => {
      const source = edit(
        "stream",
        'landing: ["#ev-contract-tests"]',
        `landing: [${evidence}]`,
      );

      expect(() => validate("stream", source)).toThrow(
        violation({ selector: "state:completion", ref: "completion" }),
      );
    });
  });

  describe("parking", () => {
    it("should accept a parked stream whose parking node records when, why, from where, and by which approval", () => {
      expect(validate("stream", parkedStream(read("stream"))).get("parking", "state")).toMatchObject({
        attributes: {
          parkedAt: "2026-12-07T09:00:00Z",
          from: "working",
          approval: "approvals.mdcx#approval-plan-1",
        },
      });
    });

    it.each([
      ["a parkedAt outside UTC", "parkedAt: 2026-12-07T09:00:00Z", "parkedAt: 2026-12-07T09:00:00+08:00", "parkedAt"],
      ["a placeholder reason", "reason: The billing provider has not opened its API", "reason: tbd", "reason"],
      ["a from phase that never parks", "from: working", "from: completed", "from"],
      ["a from phase that is already parked", "from: working", "from: parked", "from"],
      ["an approval that is no approval link", "approval: approvals.mdcx#approval-plan-1", "approval: decisions/zod-only.mdcx", "approval"],
    ])("should reject %s", (_, from, to, attribute) => {
      expect(() => validate("stream", parkedStream(read("stream"), PARKING.replace(from, to)))).toThrow(
        violation({ selector: "state:parking", ref: "parking", attribute }),
      );
    });
  });

  describe("unverified form", () => {
    const unverifiedTrap =
      "{verification: unverified, unmet: [verifiedAt, evidence], symptom: bun test hangs, cause: The docs dev server holds port 4000, action: Stop the dev server first, origin: {line: 18, legacyPosition: 1}}";

    it("should reject the unverified form outside a history document", () => {
      const source = `${read("traps")}\n:: state:trap ${unverifiedTrap} #trap-legacy\n`;

      expect(() => validate("traps", source)).toThrow(
        violation({ selector: "state:trap", ref: "trap-legacy" }),
      );
    });

    it("should accept an unmet property holding the legacy text", () => {
      const source = edit(
        "history",
        "symptom: bun test hangs, cause",
        "symptom: bun test hangs, verifiedAt: last week, cause",
      );

      expect(validate("history", source).get("trap-01", "state")).toMatchObject(
        { attributes: { verifiedAt: "last week" } },
      );
    });

    it.each([
      [
        "a property it does not list keeping its own schema",
        "unmet: [verifiedAt, evidence], symptom: bun test hangs",
        "unmet: [evidence], verifiedAt: last week, symptom: bun test hangs",
        "trap-01",
      ],
      [
        "a required property it does not list",
        "unmet: [verifiedAt, evidence], symptom: bun test hangs, cause: The docs dev server holds port 4000, ",
        "unmet: [verifiedAt, evidence], symptom: bun test hangs, ",
        "trap-01",
      ],
      [
        "an empty list of unmet properties",
        "unmet: [verifiedAt, evidence]",
        "unmet: []",
        "trap-01",
      ],
      [
        "an unmet property the node type does not have",
        "unmet: [verifiedAt, evidence]",
        "unmet: [verifiedAt, evidence, severity]",
        "trap-01",
      ],
      [
        "an origin without its legacy line",
        "origin: {line: 18, legacyPosition: 1}",
        "origin: {legacyPosition: 1}",
        "trap-01",
      ],
      [
        "an origin naming its own source",
        "origin: {line: 18, legacyPosition: 1}",
        "origin: {line: 18, source: {uri: traps.md, hash: ac64efed47aadebdd63b87c6e8fe4165cfd7ebc0de0a93c85f87569b49048422}}",
        "trap-01",
      ],
      [
        "a record header that keeps its schema stamp",
        "status: rejected, origin: {line: 20}",
        "status: rejected, schema: essential.state/v1, origin: {line: 20}",
        "decision-json-schema",
      ],
    ])("should reject an unverified node with %s", (_, from, to, ref) => {
      const source = edit("history", from, to);

      expect(() => validate("history", source)).toThrow(
        violation({ ref }),
      );
    });
  });

  describe("history documents", () => {
    it.each([
      [
        "a raw node whose reason is outside the vocabulary",
        "reason: off-grammar",
        "reason: guessed",
        "raw-9",
      ],
      [
        "a raw node meant to become an unknown node type",
        "intended: event",
        "intended: memo",
        "raw-9",
      ],
      [
        "a direction given by free text",
        "by: ../../../actors.mdcx#owner, at: 2026-12-02,",
        "by: Repository owner, at: 2026-12-02,",
        "direction-1",
      ],
      [
        "a direction replacing something other than a direction",
        'supersedes: ["#direction-1"]',
        'supersedes: ["#raw-9"]',
        "direction-2",
      ],
      [
        "a pull-request check without its legacy line",
        "observedAt: 2026-12-03T08:12:00Z, origin: {line: 22}",
        "observedAt: 2026-12-03T08:12:00Z",
        "check-219-1",
      ],
    ])("should reject %s", (_, from, to, ref) => {
      const source = edit("history", from, to);

      expect(() => validate("history", source)).toThrow(
        violation({ ref }),
      );
    });

    const normalForm =
      "\n:: state:preamble {origin: {line: 30}} #preamble-goal\n  Kept from a charter whose provenance the schema refused.\n\n:: state:criterion {expectedEvidence: One fixture per kind validates, origin: {line: 31}} #sc-1\n";

    it("should accept live node types in their normal form", () => {
      const document = validate("history", `${read("history")}${normalForm}`);

      expect(document.get("sc-1", "state")).toMatchObject({
        attributes: { expectedEvidence: "One fixture per kind validates" },
      });
      expect(document.get("preamble-goal", "state")).toMatchObject({
        attributes: { origin: { line: 30 } },
      });
    });

    it("should reject a node in its normal form without its legacy line", () => {
      const source = `${read("history")}${normalForm.replace("origin: {line: 31}", "origin: {legacyId: SC-1}")}`;

      expect(() => validate("history", source)).toThrow(violation({ ref: "sc-1" }));
    });

    it.each([
      [
        "a pull-request check",
        "\n:: state:pr-check {verification: unverified, unmet: [check, conclusion, url, observedAt], pullRequest: 12, conclusion: green (4/4), origin: {line: 40}} #check-12-1\n",
        "check-12-1",
      ],
      [
        "a sync run",
        "\n:: state:sync-run {verification: unverified, unmet: [from, to], system: GitHub, item: \"#420\", outcome: \"skipped: GitHub-native\", at: 2026-11-24T09:07:49Z, origin: {line: 41}} #sync-2\n",
        "sync-2",
      ],
    ])("should accept %s in the unverified form", (_, node, ref) => {
      const document = validate("history", `${read("history")}${node}`);

      expect(document.get(ref, "state")).toMatchObject({
        attributes: { verification: "unverified" },
      });
    });

    it("should reject a history source that is not hash-bound", () => {
      const source = edit(
        "history",
        "hash: ac64efed47aadebdd63b87c6e8fe4165cfd7ebc0de0a93c85f87569b49048422}\nmigratedAt",
        "revision: afc05d67}\nmigratedAt",
      );

      expect(() => validate("history", source)).toThrow(
        violation({ selector: "state:history", attribute: "source" }),
      );
    });

    it("should reject a history-only node in a live document", () => {
      const source = `${read("journal")}\n:: state:raw {reason: off-grammar, origin: {line: 1}} #raw-1\n`;

      expect(() => validate("journal", source)).toThrow(
        violation({ selector: "state:raw", ref: "raw-1" }),
      );
    });
  });
});
