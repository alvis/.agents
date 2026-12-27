import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CONTRACT_VERSION,
  carryOverReview,
  createReviewPublicationReceipt,
  validateReviewPublicationReceipt,
} from "./review-publication";

import type { ReviewPublicationReceipt } from "./review-publication";

interface TransportRecord {
  arguments: string[];
  body: string;
  operation: "read" | "write";
}

interface RunOptions {
  action?: "t3" | "approve" | "checks" | "publish" | "update";
  inspectRelay?: (
    call: { tool: string; arguments: Record<string, unknown> },
    guard: (name: string, input: unknown) => string,
    wrapper: string,
  ) => void;
  checkRunsExit?: number;
  statusesExit?: number;
  statusesBody?: string;
  statuses?: readonly Record<string, unknown>[];
  protectionStatus?: 403 | 404;
  branchProtected?: boolean;
  /** how the rules API refuses: `plan` as for a private repository on GitHub Free, `forbidden` as for a rate limit or missing permission */
  rulesRefusal?: "plan" | "forbidden";
  existingReview?: Record<string, unknown>;
  commentPages?: readonly (readonly Record<string, unknown>[])[];
  reviewAfterCi?: Record<string, unknown>;
  checkRuns?: string;
  prEvents?: readonly Record<string, unknown>[];
  prEventsExit?: number;
  workflowRun?: Record<string, unknown>;
  /** workflow runs by id; any other id gets `workflowRun` */
  workflowRuns?: Record<string, Record<string, unknown>>;
  policyRules?: readonly unknown[];
  policyRulePages?: readonly (readonly unknown[])[];
  policyRulesAfterCi?: readonly unknown[];
  author?: string;
  baseOid?: string;
  baseRef?: string;
  headOid?: string;
  isMissing?: boolean;
  metadata?: string;
  metadataAfterCi?: string;
  metadataExit?: number;
  parent?: ReviewPublicationReceipt;
  publisher?: string;
  rawInput?: string;
  relationPullNumber?: number;
  route?: "native" | "rest";
  threadMetadata?: string;
  templateMutation?: {
    readonly name: "inline-review.md" | "overall-review.md";
    readonly content: string | null | ((source: string) => string);
  };
}

/** a review, and the revision its pull request moved to since */
interface MovedReview {
  readonly approval: ReviewPublicationReceipt;
  readonly current: { readonly base_oid: string; readonly head_oid: string };
  readonly repository: string;
}

/** what changed after the review; a null content deletes the file */
interface Movement {
  readonly base?: Readonly<Record<string, string | null>>;
  readonly head?: Readonly<Record<string, string | null>>;
  /** a file the new head makes executable */
  readonly executable?: string;
  /** whether the pull request stays on its old base commit while the base moves */
  readonly isLeftBehind?: boolean;
  /** what the review recorded instead of a complete pass */
  readonly assessment?: Readonly<Record<string, unknown>>;
}

interface RunResult {
  records: TransportRecord[];
  status: number | null;
  stderr: string;
  stdout: string;
  writes: TransportRecord[];
}

const headOid = "1".repeat(40);
const baseOid = "2".repeat(40);
const changedOid = "3".repeat(40);
const actionsJob = "https://github.com/example/project/actions/runs/12/job/34";
const passingRun = {
  name: "test",
  head_sha: headOid,
  app: { id: 15368 },
  status: "completed",
  conclusion: "success",
  details_url: actionsJob,
  html_url: actionsJob,
  completed_at: "2026-09-28T10:00:00Z",
} as const;
const runningRun = {
  ...passingRun,
  status: "in_progress",
  conclusion: null,
  completed_at: null,
} as const;
const failedRun = { ...passingRun, conclusion: "failure" } as const;
const skippedRun = { ...passingRun, conclusion: "skipped" } as const;
/** a `ready_for_review` issue event at the given time */
function readyEvent(createdAt: string): Record<string, unknown> {
  return { event: "ready_for_review", created_at: createdAt };
}

/** serializes check runs as the single REST page `gh api --paginate --slurp` returns */
function checkRunPages(...runs: readonly Record<string, unknown>[]): string {
  return JSON.stringify([{ check_runs: runs }]);
}
const evidenceDigest = "a".repeat(64);
const requiredPolicyDigest = createHash("sha256")
  .update(JSON.stringify({ protection: null, rules: [] }))
  .digest("hex");
const scriptPath = join(import.meta.dirname, "review-publication.ts");
const common = {
  contract_version: CONTRACT_VERSION,
  publisher: {
    agent_id: "publisher-session",
    capability: "publication-agent",
    login: "publisher",
  },
  reviewer: {
    agent_id: "reviewer-session",
    capability: "independent-code-review",
    login: "reviewer",
  },
  semantic_approval: {
    approved: true,
    evidence_sha256: evidenceDigest,
    reviewer_agent_id: "reviewer-session",
    reviewer_capability: "independent-code-review",
    reviewer_login: "reviewer",
  },
  target: {
    base_oid: baseOid,
    base_ref: "main",
    head_oid: headOid,
    host: "github.com",
    owner: "example",
    pr_author_login: "author",
    pull_number: 35,
    repo: "project",
  },
} as const;
const finding = {
  body: "The empty input is handled before indexing the sequence.",
  evidence: "src/sequence.ts:12 and sequence.spec.ts empty-input case",
  id: "empty-input",
  kind: "note",
  line: 12,
  path: "src/sequence.ts",
  priority: null,
  side: "RIGHT",
  start_line: 10,
  subject: null,
  title: "Empty input handling",
} as const;
const review = {
  ...common,
  kind: "review",
  review_context: {
    human_signoff_required: false,
    ci: {
      expected_checks: [{ name: "test", workflow: ".github/workflows/ci.yml" }],
      expected_sources_confirmed: true,
      required_policy_sha256: requiredPolicyDigest,
    },
    review_evidence_sha256: evidenceDigest,
    zone: "green",
  },
  assessment: {
    alerts: {
      must_change: null,
      worth_considering:
        "The note provides context for future boundary changes.",
      unanchored: null,
    },
    statistics: { files_changed: 2, additions: 8, deletions: 1 },
    previous_reports: [],
    verdict_sentence: "The change is ready to merge.",
    findings: [finding],
    goal_alignment: "The change returns an empty result for an empty sequence.",
    intent_behavior:
      "The guard precedes all indexing and preserves nonempty inputs.",
    limitations: { entries: [], review_complete: true },
    minimality: {
      contract: "Task requirement: empty sequences return an empty result.",
      scope: { result: "within_scope", evidence: "The input guard implements the requested empty-sequence boundary." },
      implementation: { result: "minimal", evidence: "The existing parser needs only the boundary guard." },
      units: [{
        location: "src/sequence.ts:12 and sequence.spec.ts:24",
        purpose: "Handle and verify empty input.",
        basis: "Task requirement: support empty sequences.",
        removal_impact: "Empty sequences would throw instead of returning an empty result.",
      }],
    },
    requirements_alignment:
      "Both empty and nonempty inputs satisfy the stated contract.",
    reuse: "The existing sequence parser remains the entrypoint.",
    standards: [
      {
        standard: "universal",
        scans: ["coding:standards/universal/scan.md"],
        rules: [{ id: "GEN-SAFE-04", result: "passes", evidence: null }],
        evidence: "src/sequence.ts:12 validates input",
        result: "passes",
      },
    ],
    substantive_verdict: "PASS",
    summary:
      "The empty-input boundary is covered and preserves existing behavior.",
    tests: {
      confidence: "convincing",
      execution: {
        evidence: "sequence.spec.ts passed at the reviewed revision",
        status: "executed",
      },
      sensitivity:
        "Removing the empty-input guard makes the empty-array case throw instead of returning [].",
    },
    trust_caps: [],
  },
} as const;
const reply = {
  ...common,
  kind: "discussion-reply",
  body: "The empty-input fixture is in sequence.spec.ts at line 24.",
  classification: {
    contains_overall_assessment: false,
    contains_verdict: false,
  },
  comment_id: 81,
  operation: "reply-inline",
  thread_comment_id: null,
} as const;
const supplement = {
  ...common,
  kind: "review-supplement",
  finding_ids: ["empty-input"],
} as const;
const receipt = createReviewPublicationReceipt(review);

function approvedBody(
  approval: ReviewPublicationReceipt,
  state: "pending" | "green" | "red" | "not_run" | "no_checks",
): string {
  const payload = approval.ci_variants?.[state].payload_utf8_base64;
  if (!payload) throw new Error(`missing approved ${state} CI variant`);
  return JSON.parse(Buffer.from(payload, "base64").toString("utf8")).body;
}

function reviewStructure(body: string): {
  summary: string | null;
  alert: string | null;
} {
  return {
    summary: /^(.+?) Reviewed `/u.exec(body.split("\n")[2] ?? "")?.[1] ?? null,
    alert:
      [...body.matchAll(/^> \[!(WARNING|CAUTION|NOTE|TIP)\]$/gm)].at(-1)?.[1] ??
      null,
  };
}

describe("T3 review relay", () => {
  it("should bind the live review, inline range, target and event to one receipt", async () => {
    const result = await runCommand(receipt, {
      action: "t3",
      inspectRelay({ tool, arguments: args }, guard, wrapper) {
        expect(tool).toBe("mcp__t3_code__pull_request_review");
        const payload = JSON.parse(Buffer.from(receipt.ci_variants!.green.payload_utf8_base64, "base64").toString());
        expect(args).toEqual({
          repository: "example/project", number: 35, expectedHeadSha: headOid,
          verdict: "comment", body: payload.body,
          comments: [{ body: payload.comments[0].body, path: finding.path, line: 12, startLine: 10, side: "new" }],
        });
        expect(guard(tool, args)).toBe("allow");
        for (const change of [
          { verdict: "approve" }, { body: "LGTM" }, { number: 36 }, { expectedHeadSha: changedOid },
          { comments: [] }, { comments: [{ ...(args.comments as object[])[0], body: "Fix this" }] },
        ]) expect(guard(tool, { ...args, ...change })).toBe("deny");
        const code = wrapper.trim();
        expect(code).toBe(`text(await tools.${tool}(${JSON.stringify(args)}))`);
        expect(guard("functions.exec", { code })).toBe("allow");
        expect(guard("functions.exec", code + "; doSomething()")).toBe("deny");
        expect(guard("functions.exec", "await tools.mcp__t3_code__pull_request_review(args)")).toBe("deny");
        expect(guard("functions.exec", "await tools.mcp__t3_code__pull_request_read({})")).toBe("ignore");
      },
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.writes).toEqual([]);
  });

  it.each(["reply-issue", "reply-inline", "resolve-thread", "unresolve-thread"])(
    "should relay only the approved %s operation", async (operation) => {
      const resolution = operation.endsWith("-thread");
      const approval = createReviewPublicationReceipt({
        ...reply, operation, ...(resolution ? { body: null, comment_id: null, thread_comment_id: 81 } : {}),
      });
      const result = await runCommand(approval, {
        action: "t3",
        inspectRelay({ tool, arguments: args }, guard) {
          expect(tool).toBe("mcp__t3_code__pull_request_respond");
          expect(args).toEqual({
            repository: "example/project", number: 35,
            ...(operation === "reply-issue" ? {} : { reviewThreadId: "PRRT_123" }),
            ...(resolution ? { resolved: operation === "resolve-thread" } : { body: reply.body }),
          });
          expect(guard(tool, args)).toBe("allow");
          expect(guard(tool, { ...args, reviewThreadId: "other" })).toBe("deny");
          expect(guard(tool, { ...args, body: "Approved" })).toBe("deny");
        },
      });
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it("should refuse a moved revision before returning T3 arguments", async () => {
    const result = await runCommand(receipt, { action: "t3", headOid: changedOid });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.writes).toEqual([]);
  });
});

describe.concurrent("cmd:review-publication form", () => {
  it.each([
    ["review", review],
    ["review-supplement", supplement],
    ["status", { ...common, kind: "status", status: "review-started" }],
    ["discussion-reply", reply],
  ])("should print a %s form that passes once it is filled in", async (kind, values) => {
    const parent = kind === "review-supplement" ? receipt : undefined;

    const result = await spawnCommand("bun", [scriptPath, "form", "--kind", kind], process.env);

    expect(result.status, result.stderr).toBe(0);
    const form = JSON.parse(result.stdout) as unknown;
    expect(() => createReviewPublicationReceipt(form, parent)).toThrow("is not filled in");
    expect(createReviewPublicationReceipt(fillForm(form, values), parent)).toEqual(
      createReviewPublicationReceipt(values, parent),
    );
  });

  it("should show the values a field accepts and the size of a list", async () => {
    const result = await spawnCommand("bun", [scriptPath, "form", "--kind", "review"], process.env);

    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: "review",
      semantic_approval: { approved: "<true>" },
      assessment: {
        findings: ["<0 or more of>", { priority: "<P0 | P1 | P2 | P3 | P4 | null; exactly one of priority and kind>" }],
        standards: ["<1 or more of>", { result: "<not-applicable | passes | violates>" }],
        tests: { execution: { evidence: "<text when executed or failed>", waiver: { reason: "<text when waived>" } } },
      },
    });
  });

  it("should refuse a review that leaves one field blank", () => {
    const partial = { ...review, assessment: { ...review.assessment, summary: "<text>" } };

    expect(() => createReviewPublicationReceipt(partial)).toThrow("review summary is not filled in");
  });

  it("should refuse an unknown kind", async () => {
    const result = await spawnCommand("bun", [scriptPath, "form", "--kind", "verdict"], process.env);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("kind must be one of review, review-supplement, status, discussion-reply");
  });
});

describe.concurrent("cmd:review-publication carry-over", () => {
  it("should carry a review over to a rebased head whose changed files are identical", async () => {
    await withMovedReview({ base: { "src/other.ts": "moved" } }, async ({ approval, current, repository }) => {
      const approvalPath = join(repository, "approval.json");
      writeFileSync(approvalPath, JSON.stringify(approval));

      const result = await spawnCommand(
        "bun",
        [scriptPath, "carry-over", "--approval", approvalPath, "--head", current.head_oid, "--base", current.base_oid],
        process.env,
        repository,
      );

      expect(result.status, result.stderr).toBe(0);
      const carried = validateReviewPublicationReceipt(JSON.parse(result.stdout));
      expect(carried.parent_approval).toEqual(approval);
      expect(carried.semantic_approval).toEqual(approval.semantic_approval);
      expect(carried.binding).toMatchObject({
        ...current,
        reviewer_agent_id: approval.binding.reviewer_agent_id,
        substantive_verdict: "PASS",
        trust_caps: [],
      });
      expect(carried.approved_assessment).toMatchObject({
        carry_over: {
          reviewed_base_oid: approval.binding.base_oid,
          reviewed_head_oid: approval.binding.head_oid,
        },
      });
      const body = approvedBody(carried, "green");
      expect(body).toContain(`Reviewed \`${approval.binding.head_oid.slice(0, 7)}\``);
      expect(body).toContain(`Carried over to \`${current.head_oid.slice(0, 7)}\``);
    });
  });

  it("should compare a second carry-over with the revision the reviewer read", async () => {
    await withMovedReview({ base: { "src/other.ts": "moved" } }, ({ approval, current, repository }) => {
      const next = commitFiles(repository, current.head_oid, { "src/other.ts": "from the pull request" });
      const carried = carryOverReview(approval, current, repository);

      const again = carryOverReview(carried, current, repository);

      expect(again).toEqual(carried);
      expect(() => carryOverReview(carried, { ...current, head_oid: next }, repository)).toThrow(
        "src/other.ts: not changed by the pull request when it was reviewed",
      );
    });
  });

  it.each<[string, Movement, string]>([
    ["a file has new content", { head: { "src/sequence.ts": "edited" } }, "src/sequence.ts: different content"],
    ["a file has a new mode", { executable: "src/sequence.ts" }, "src/sequence.ts: different mode, 100755 instead of 100644"],
    ["a file was added", { head: { "src/extra.ts": "new" } }, "src/extra.ts: not changed by the pull request when it was reviewed"],
    ["a file was dropped", { head: { "src/added.ts": null } }, "src/added.ts: no longer changed by the pull request"],
    ["the pull request was rebased onto a base that changed a file", { base: { "src/sequence.ts": "base" } }, "src/sequence.ts: changed on the base"],
    [
      "the base changed a file and the pull request was not rebased",
      { base: { "src/sequence.ts": "base" }, isLeftBehind: true },
      "src/sequence.ts: changed on the base",
    ],
    [
      "the base changed a workflow",
      { base: { ".github/workflows/ci.yml": "on: push" } },
      ".github/workflows/ci.yml: changed on the base, which may change the expected checks",
    ],
    [
      "the base changed a workflow and the pull request was not rebased",
      { base: { ".github/workflows/ci.yml": "on: push" }, isLeftBehind: true },
      ".github/workflows/ci.yml: changed on the base, which may change the expected checks",
    ],
    [
      "the review carries a trust cap",
      {
        assessment: {
          limitations: { entries: [{ path: "vendor", reason: "Generated." }], review_complete: false },
          trust_caps: ["partial-review"],
        },
      },
      "the trust caps partial-review name evidence that was missing",
    ],
  ])("should refuse to carry a review over when %s", async (_, movement, refusal) => {
    await withMovedReview(movement, ({ approval, current, repository }) => {
      expect(() => carryOverReview(approval, current, repository)).toThrow(refusal);
    });
  });

  it("should refuse a revision whose commits are not in the repository", async () => {
    await withMovedReview({}, ({ approval, current, repository }) => {
      expect(() => carryOverReview(approval, { ...current, head_oid: changedOid }, repository)).toThrow("fetch every head and base commit first");
    });
  });

  it("should refuse a carried-over record that no comparison issued or that changes the review", async () => {
    await withMovedReview({ base: { "src/other.ts": "moved" } }, async ({ approval, current, repository }) => {
      const carried = carryOverReview(approval, current, repository);
      const assessment = carried.approved_assessment as unknown as typeof review;
      const changed = { ...assessment, assessment: { ...assessment.assessment, summary: "Everything is verified." } };

      const result = await runCommand(assessment, { action: "approve", parent: approval });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("only carry-over records a carried-over review");
      expect(() => createReviewPublicationReceipt(changed, approval)).toThrow("differs from its original approval");
      expect(() => createReviewPublicationReceipt(assessment)).toThrow();
    });
  });

  it("should publish a carried-over review with the CI state of the new head and no repeated inline comments", async () => {
    await withMovedReview({ base: { "src/other.ts": "moved" } }, async ({ approval, current, repository }) => {
      const carried = carryOverReview(approval, current, repository);

      const result = await runCommand(carried, {
        baseOid: current.base_oid,
        checkRuns: checkRunPages({ ...runningRun, head_sha: current.head_oid }),
        headOid: current.head_oid,
      });

      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.writes[0]!.body)).toMatchObject({
        body: approvedBody(carried, "pending"),
        comments: [],
        commit_id: current.head_oid,
      });
    });
  });
});

describe.concurrent("cmd:review-publication", () => {
  it.each([
    "Only the sequence boundary changes.",
    null,
    {},
    { ...review.assessment.minimality, scope: { result: "unverified" } },
    { ...review.assessment.minimality, implementation: { result: "small", evidence: "One guard." } },
    { ...review.assessment.minimality, contract: null },
    { ...review.assessment.minimality, units: [] },
    { ...review.assessment.minimality, scope: { result: "within_scope", evidence: " " } },
    { ...review.assessment.minimality, implementation: { result: "minimal", evidence: "" } },
    ...["location", "purpose", "basis", "removal_impact"].map(field => ({
      ...review.assessment.minimality,
      units: [{ ...review.assessment.minimality.units[0], [field]: null }],
    })),
  ])("should reject unsupported or malformed minimality evidence %#", (minimality) => {
    expect(() => createReviewPublicationReceipt({
      ...review, assessment: { ...review.assessment, minimality },
    })).toThrow();
  });

  it.each([
    "react:standards/components/scan.md",
    "plugins/react/standards/components/scan.md",
    "/home/u/.claude/plugins/cache/alvis/react/1.0.0/standards/components/scan.md",
  ])("should accept a plugin standard whose scan is named as %s", (scan) => {
    expect(() => createReviewPublicationReceipt({
      ...review, assessment: { ...review.assessment, standards: [
        ...review.assessment.standards,
        { standard: "react:components", scans: [scan], rules: [{ id: "RC-NAMING-01", result: "passes", evidence: null }], evidence: "Components are named by role.", result: "passes" },
      ] },
    })).not.toThrow();
  });

  it("should publish the scans and rule verdicts behind each standards result", () => {
    const body = approvedBody(createReviewPublicationReceipt({
      ...review, assessment: { ...review.assessment, standards: [
        ...review.assessment.standards,
        {
          standard: "react:project-structure",
          scans: ["plugins/react/standards/project-structure/scan.md"],
          rules: [
            { id: "RPS-ROUTE-01", result: "passes", evidence: "Route files stay thin." },
            { id: "RPS-ROUTE-02", result: "violates", evidence: "app/layout.spec.tsx imports the layout entry." },
          ],
          evidence: "app/layout.spec.tsx tests a route entry directly.",
          result: "violates",
        },
      ] },
    }), "green");

    expect(body).toContain("  - Scans: `coding:standards/universal/scan.md`");
    expect(body).toContain("  - Passes: `GEN-SAFE-04`");
    expect(body).toContain("  - Passes: `RPS-ROUTE-01` (Route files stay thin.)");
    expect(body).toContain(
      "  - `RPS-ROUTE-02` violates: app/layout.spec.tsx imports the layout entry.",
    );
  });

  it.each([
    { scans: null },
    { scans: [] },
    { scans: undefined },
    { scans: ["react standards"] },
    { scans: ["coding:standards/universal/write.md"] },
    { standard: "react:components" },
    { rules: [] },
    { rules: [{ id: "gen-safe-04", result: "passes" }] },
    { rules: [{ id: "GEN-SAFE-04", result: "skipped" }] },
    { rules: [{ id: "GEN-SAFE-04", result: "passes" }, { id: "GEN-SAFE-04", result: "passes" }] },
    { result: "violates", rules: [{ id: "GEN-SAFE-04", result: "violates", evidence: null }] },
    { rules: [{ id: "GEN-SAFE-04", result: "violates", evidence: "src/sequence.ts:12" }] },
    { result: "violates" },
    { result: "not-applicable", rules: [{ id: "GEN-SAFE-04", result: "violates", evidence: "src/sequence.ts:12" }] },
  ])("should reject standards evidence that does not prove its scans and rules %#", (change) => {
    expect(() => createReviewPublicationReceipt({
      ...review, assessment: { ...review.assessment, standards: [
        { ...review.assessment.standards[0], ...change },
      ] },
    })).toThrow();
  });

  it("should accept a not-applicable standard that names its scan without rule IDs", () => {
    expect(() => createReviewPublicationReceipt({
      ...review, assessment: { ...review.assessment, standards: [
        ...review.assessment.standards,
        {
          standard: "python",
          scans: ["coding:standards/python/scan.md"],
          rules: [],
          evidence: "No Python files changed.",
          result: "not-applicable",
        },
      ] },
    })).not.toThrow();
  });

  it.each(["scope", "implementation"] as const)(
    "should reject an uncapped unverified %s assessment", (axis) => {
      expect(() => createReviewPublicationReceipt({
        ...review, assessment: { ...review.assessment, minimality: {
          ...review.assessment.minimality,
          [axis]: { result: "unverified", evidence: "The governing evidence is unavailable." },
        } },
      })).toThrow();
    },
  );

  it("should cap and render uncertainty when the task contract and unit evidence are unavailable", () => {
    const approval = createReviewPublicationReceipt({
      ...review, assessment: { ...review.assessment,
        minimality: {
          contract: null,
          scope: { result: "unverified", evidence: "The task contract is unavailable." },
          implementation: { result: "unverified", evidence: "Removal impact could not be assessed." },
          units: [{ ...review.assessment.minimality.units[0], basis: null, removal_impact: null }],
        },
        trust_caps: ["partial-review"],
        limitations: { review_complete: false, entries: [{ path: "src/sequence.ts", reason: "The task contract is unavailable." }] },
      },
    });
    expect(approval.binding.trust_caps).toEqual(["partial-review"]);
    const body = approvedBody(approval, "green");
    expect(body).toContain("unverified");
    expect(body).toContain("The task contract is unavailable.");
    expect(body).toContain("Removal impact could not be assessed.");
    expect(body).not.toMatch(/\b(?:null|undefined)\b/);
    expect(reviewStructure(body)).toEqual({ summary: "⚠️ Not fully verified.", alert: "WARNING" });
  });

  it.each([
    { scope: { result: "extra_scope", evidence: "The guard includes an unrelated cleanup." } },
    { implementation: { result: "removable", evidence: "The helper can be removed without affecting empty input." } },
  ])("should require a blocker for excess scope or removable implementation %#", (change) => {
    expect(() => createReviewPublicationReceipt({
      ...review, assessment: { ...review.assessment,
        minimality: { ...review.assessment.minimality, ...change },
      },
    })).toThrow();
  });

  it.each([
    { scope: { result: "extra_scope", evidence: "The guard includes an unrelated cleanup." }, blocker: { kind: null, priority: "P1" } },
    { implementation: { result: "removable", evidence: "The helper can be removed without affecting empty input." }, blocker: { kind: "chore", priority: null } },
  ])("should publish excess minimality evidence with a blocking finding %#", ({ blocker, ...change }) => {
    const approval = createReviewPublicationReceipt({
      ...review, assessment: { ...review.assessment,
        minimality: { ...review.assessment.minimality, ...change },
        findings: [{ ...finding, ...blocker }],
        substantive_verdict: "REQUEST_CHANGES",
        alerts: { must_change: "Remove the unnecessary change.", worth_considering: null, unanchored: null },
      },
    });
    expect(approval.binding.substantive_verdict).toBe("REQUEST_CHANGES");
    expect(reviewStructure(approvedBody(approval, "green"))).toEqual({ summary: "❌ Changes requested.", alert: "CAUTION" });
  });

  it.each(["head", "base"])(
    "should refuse initial publication when %s changes during CI lookup",
    async (revision) => {
      const result = await runCommand(receipt, {
        metadataAfterCi: JSON.stringify({
          head: { sha: revision === "head" ? changedOid : headOid },
          base: {
            sha: revision === "base" ? changedOid : baseOid,
            ref: "main",
          },
          user: { login: "author" },
        }),
      });
      expect(result.status).not.toBe(0);
      expect(
        result.records.some((record) =>
          record.arguments.some((argument) => argument.includes("/check-runs?")),
        ),
      ).toBe(true);
      expect(result.writes).toEqual([]);
    },
  );

  it.each(["publish", "update"] as const)(
    "should refuse %s when live required-check policy differs from approval",
    async (action) => {
      const result = await runCommand(receipt, {
        action,
        policyRules: [
          {
            type: "required_status_checks",
            parameters: {
              required_status_checks: [
                { context: "new-required-check", integration_id: 7 },
              ],
            },
          },
        ],
        existingReview: {
          id: 91,
          user: { login: "publisher" },
          commit_id: headOid,
          body: approvedBody(receipt, "pending"),
          state: "COMMENTED",
        },
      });
      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it.each(["publish", "update"] as const)(
    "should refuse %s when required policy changes while CI is queried",
    async (action) => {
      const result = await runCommand(receipt, {
        action,
        policyRulesAfterCi: [
          {
            type: "required_status_checks",
            parameters: {
              required_status_checks: [
                { context: "new-required-check", integration_id: 7 },
              ],
            },
          },
        ],
        existingReview: {
          id: 91,
          user: { login: "publisher" },
          commit_id: headOid,
          body: approvedBody(receipt, "pending"),
          state: "COMMENTED",
        },
      });
      expect(result.status).not.toBe(0);
      expect(
        result.records.some((record) =>
          record.arguments.some((argument) => argument.includes("/check-runs?")),
        ),
      ).toBe(true);
      expect(result.writes).toEqual([]);
    },
  );

  it("should bind an update lookup to the receipt PR rather than another PR owning the review", async () => {
    const differentPr = createReviewPublicationReceipt({
      ...review,
      target: { ...common.target, pull_number: 36 },
    });
    const result = await runCommand(differentPr, {
      action: "update",
      existingReview: {
        id: 91,
        user: { login: "publisher" },
        commit_id: headOid,
        body: approvedBody(receipt, "pending"),
        state: "COMMENTED",
      },
    });
    expect(result.status).not.toBe(0);
    expect(
      result.records.some((record) =>
        record.arguments.includes("repos/example/project/pulls/36/reviews/91"),
      ),
    ).toBe(true);
    expect(result.writes).toEqual([]);
  });

  it.each(["publish", "update"] as const)(
    "should refuse %s when a later required-policy page differs",
    async (action) => {
      const result = await runCommand(receipt, {
        action,
        policyRulePages: [
          [],
          [
            {
              type: "required_status_checks",
              parameters: {
                required_status_checks: [
                  { context: "page-two-check", integration_id: 7 },
                ],
              },
            },
          ],
        ],
        existingReview: {
          id: 91,
          user: { login: "publisher" },
          commit_id: headOid,
          body: approvedBody(receipt, "pending"),
          state: "COMMENTED",
        },
      });
      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it("should reject a tampered approved CI variant before accessing GitHub", async () => {
    const changed = {
      ...receipt,
      ci_variants: {
        ...receipt.ci_variants!,
        red: { ...receipt.ci_variants!.red, payload_sha256: "0".repeat(64) },
      },
    };
    const result = await runCommand(changed);
    expect(result.status).not.toBe(0);
    expect(result.records).toEqual([]);
  });

  it("should check live CI and publish a waiting summary while checks run", async () => {
    const result = await runCommand(receipt, {
      checkRuns: checkRunPages(runningRun),
    });
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.writes[0]!.body);
    expect(payload.body).toBe(approvedBody(receipt, "pending"));
    expect(reviewStructure(payload.body).summary).toBe("⏳ CI running.");
    expect(payload.event).toBe("COMMENT");
    expect(payload.comments).toHaveLength(1);
  });

  const noExpectedChecksReceipt = createReviewPublicationReceipt({
    ...review,
    review_context: {
      ...review.review_context,
      ci: { ...review.review_context.ci, expected_checks: [] },
    },
  });

  it.each([
    {
      label: "no check runs or commit statuses",
      runs: [],
      ciState: "not_run",
      variant: "no_checks",
    },
    {
      label: "only skipped check runs",
      runs: [skippedRun, { ...skippedRun, name: "e2e" }],
      ciState: "not_run",
      variant: "not_run",
    },
    { label: "a passing check run", runs: [passingRun], ciState: "green", variant: "green" },
    { label: "a running check run", runs: [runningRun], ciState: "pending", variant: "pending" },
  ] as const)(
    "should read a head without expected checks that has $label as $ciState",
    async ({ runs, ciState, variant }) => {
      const result = await runCommand(noExpectedChecksReceipt, {
        checkRuns: checkRunPages(...runs),
      });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ ci_state: ciState });
      expect(JSON.parse(result.writes[0]!.body).body).toBe(
        approvedBody(noExpectedChecksReceipt, variant),
      );
    },
  );

  it.each([
    {
      variant: "no_checks",
      sentence: "Hosted CI has not run: no hosted checks ran on this head.",
    },
    {
      variant: "not_run",
      sentence: "Hosted CI has not run: its expected checks were skipped.",
    },
  ] as const)(
    "should say why CI has not run in the $variant review body",
    ({ variant, sentence }) => {
      const body = approvedBody(noExpectedChecksReceipt, variant);
      expect(reviewStructure(body)).toEqual({
        summary: "⏸️ CI not run.",
        alert: "WARNING",
      });
      expect(body).toContain(sentence);
    },
  );

  it("should publish a passed summary when an app-scoped run passed after the skip", async () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      review_context: {
        ...review.review_context,
        ci: {
          ...review.review_context.ci,
          expected_checks: [{ name: "test", app_id: 15368 }],
        },
      },
    });
    const result = await runCommand(approval, {
      checkRuns: checkRunPages(skippedRun, passingRun),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(approval, "green"),
    );
  });

  it.each([
    {
      label: "after the latest ready transition",
      events: [readyEvent("2026-09-28T09:55:00Z")],
      ciState: "not_run",
    },
    {
      label: "before the latest ready transition",
      events: [
        readyEvent("2026-09-28T09:50:00Z"),
        { event: "convert_to_draft", created_at: "2026-09-28T09:55:00Z" },
        { event: "labeled", created_at: "2026-09-28T10:10:00Z" },
        readyEvent("2026-09-28T10:05:00Z"),
      ],
      ciState: "pending",
    },
    {
      label: "before a ready transition the PR has since reverted to draft",
      events: [
        readyEvent("2026-09-28T10:05:00Z"),
        { event: "convert_to_draft", created_at: "2026-09-28T10:07:00Z" },
      ],
      ciState: "not_run",
    },
  ] as const)(
    "should read a skip completed $label as $ciState",
    async ({ events, ciState }) => {
      const result = await runCommand(receipt, {
        checkRuns: checkRunPages(skippedRun),
        prEvents: events,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.writes[0]!.body).body).toBe(
        approvedBody(receipt, ciState),
      );
    },
  );

  it("should block publication when the PR draft history cannot be read", async () => {
    const result = await runCommand(receipt, {
      checkRuns: checkRunPages(skippedRun),
      prEventsExit: 4,
    });
    expect(result.status).not.toBe(0);
    expect(result.writes).toEqual([]);
  });

  it("should mark a pass awaiting human approval without warning when CI is green", async () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      review_context: {
        ...review.review_context,
        human_signoff_required: true,
        zone: "black",
      },
    });
    const result = await runCommand(approval);
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.writes[0]!.body);
    expect(payload.body).toBe(approvedBody(approval, "green"));
    expect(payload.body.split("\n")[2]).toBe(
      "✅✋ Passed, awaiting human approval. Reviewed `1111111` — 2 files, +8/-1, black zone ⬛",
    );
    expect(reviewStructure(payload.body)).toEqual({
      summary: "✅✋ Passed, awaiting human approval.",
      alert: "NOTE",
    });
  });

  it("should keep a trust-capped review a warning when human sign-off is also required", () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      assessment: { ...review.assessment, trust_caps: ["ci-red"] },
      review_context: {
        ...review.review_context,
        human_signoff_required: true,
      },
    });

    expect(reviewStructure(approvedBody(approval, "green"))).toEqual({
      summary: "⚠️ Not fully verified.",
      alert: "WARNING",
    });
  });

  it.each([
    { zone: "green", square: "🟩" },
    { zone: "yellow", square: "🟨" },
    { zone: "red", square: "🟥" },
    { zone: "black", square: "⬛" },
  ] as const)("should end the $zone zone status line with $square", ({ zone, square }) => {
    const approval = createReviewPublicationReceipt({
      ...review,
      review_context: { ...review.review_context, zone },
    });

    expect(approvedBody(approval, "green").split("\n")[2]).toMatch(
      new RegExp(` ${zone} zone ${square}$`, "u"),
    );
  });

  it.each([
    {
      appId: 7,
      runs: [
        {
          name: "test",
          head_sha: headOid,
          app: { id: 8 },
          status: "completed",
          conclusion: "success",
          completed_at: "2026-09-28T10:00:00Z",
        },
      ],
      state: "pending",
    },
    {
      appId: 7,
      runs: [
        {
          name: "test",
          head_sha: headOid,
          app: { id: 7 },
          status: "completed",
          conclusion: "success",
          completed_at: "2026-09-28T10:00:00Z",
        },
      ],
      state: "green",
    },
    {
      appId: -1,
      runs: [
        {
          name: "test",
          head_sha: headOid,
          app: { id: 8 },
          status: "completed",
          conclusion: "success",
          completed_at: "2026-09-28T10:00:00Z",
        },
      ],
      state: "green",
    },
    {
      appId: 7,
      runs: [
        {
          name: "test",
          head_sha: changedOid,
          app: { id: 7 },
          status: "completed",
          conclusion: "success",
          completed_at: "2026-09-28T10:00:00Z",
        },
      ],
      state: "pending",
    },
    {
      appId: 7,
      runs: [
        {
          name: "test",
          head_sha: headOid,
          app: { id: 7 },
          status: "in_progress",
          conclusion: null,
          completed_at: null,
        },
      ],
      state: "pending",
    },
  ] as const)(
    "should require observed matching app-backed evidence %#",
    async ({ appId, runs, state }) => {
      const approval = createReviewPublicationReceipt({
        ...review,
        review_context: {
          ...review.review_context,
          ci: {
            expected_sources_confirmed: true,
            required_policy_sha256: requiredPolicyDigest,
            expected_checks: [{ name: "test", app_id: appId }],
          },
        },
      });
      const result = await runCommand(approval, {
        checkRuns: JSON.stringify([{ check_runs: runs }]),
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.writes[0]!.body).body).toBe(
        approvedBody(approval, state),
      );
    },
  );

  it("should reject malformed app-provider evidence without publishing", async () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      review_context: {
        ...review.review_context,
        ci: {
          expected_sources_confirmed: true,
          required_policy_sha256: requiredPolicyDigest,
          expected_checks: [{ name: "test", app_id: 7 }],
        },
      },
    });
    const result = await runCommand(approval, {
      checkRuns: JSON.stringify([{ check_runs: "unavailable" }]),
    });
    expect(result.status).not.toBe(0);
    expect(result.writes).toEqual([]);
  });

  it.each([0, -2, "7", 1.5])(
    "should reject malformed expected app identity %s",
    (app_id) => {
      expect(() =>
        createReviewPublicationReceipt({
          ...review,
          review_context: {
            ...review.review_context,
            ci: {
              expected_sources_confirmed: true,
              required_policy_sha256: requiredPolicyDigest,
              expected_checks: [{ name: "test", app_id }],
            },
          },
        }),
      ).toThrow();
    },
  );

  it("should refuse an update when the body changes during CI lookup", async () => {
    const existingReview = {
      id: 91,
      user: { login: "publisher" },
      commit_id: headOid,
      body: approvedBody(receipt, "pending"),
      state: "COMMENTED",
    };
    const result = await runCommand(receipt, {
      action: "update",
      existingReview,
      reviewAfterCi: {
        ...existingReview,
        body: "Edited by the publisher while CI was queried.",
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.writes).toEqual([]);
  });

  it.each([
    ["stale", "pending"],
    ["timed_out", "fail"],
  ] as const)("should bucket a %s check run as %s, like gh pr checks", async (conclusion, bucket) => {
    const result = await runCommand(receipt, {
      action: "checks",
      checkRuns: checkRunPages({ ...passingRun, conclusion }),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)[0].bucket).toBe(bucket);
  });

  it("should keep an unapproved neutral CI result pending", async () => {
    const result = await runCommand(receipt, {
      checkRuns: checkRunPages({ ...passingRun, conclusion: "neutral" }),
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "pending"),
    );
  });

  it("should list a revision's check runs and commit statuses in the checks shape", async () => {
    const result = await runCommand(receipt, {
      action: "checks",
      checkRuns: checkRunPages(
        { ...runningRun, name: "build", started_at: "2026-09-28T09:58:00Z" },
        { ...passingRun, conclusion: "skipped" },
      ),
      statuses: [
        {
          context: "lint",
          state: "error",
          target_url: "https://ci.example.com/jobs/1",
          created_at: "2026-09-28T09:59:00Z",
          updated_at: "2026-09-28T10:00:00Z",
        },
      ],
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      {
        name: "build",
        bucket: "pending",
        state: "IN_PROGRESS",
        link: actionsJob,
        startedAt: "2026-09-28T09:58:00Z",
        completedAt: null,
      },
      {
        name: "test",
        bucket: "skipping",
        state: "SKIPPED",
        link: actionsJob,
        startedAt: null,
        completedAt: "2026-09-28T10:00:00Z",
      },
      {
        name: "lint",
        bucket: "fail",
        state: "ERROR",
        link: "https://ci.example.com/jobs/1",
        startedAt: "2026-09-28T09:59:00Z",
        completedAt: "2026-09-28T10:00:00Z",
      },
    ]);
    expect(result.writes).toEqual([]);
  });

  it("should read CI through REST without the GraphQL-backed checks command", async () => {
    const result = await runCommand(receipt);
    expect(result.status, result.stderr).toBe(0);
    expect(
      result.records.some(
        ({ arguments: arguments_ }) =>
          arguments_.includes("graphql") ||
          (arguments_[0] === "pr" && arguments_[1] === "checks"),
      ),
    ).toBe(false);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "green"),
    );
  });

  it.each([
    [{ state: "failure", context: "lint" }, "red"],
    [{ state: "error", context: "lint" }, "red"],
    [{ state: "pending", context: "lint" }, "pending"],
    [{ state: "success", context: "lint" }, "green"],
  ] as const)(
    "should classify a legacy commit status %j as %s CI",
    async (status, expectedState) => {
      const result = await runCommand(receipt, {
        statuses: [
          {
            ...status,
            target_url: "https://ci.example.com/jobs/1",
            updated_at: "2026-09-28T10:00:00Z",
          },
        ],
      });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.writes[0]!.body).body).toBe(
        approvedBody(receipt, expectedState),
      );
    },
  );

  it("should treat a forbidden protection read on an unprotected branch as unprotected", async () => {
    const result = await runCommand(receipt, {
      protectionStatus: 403,
      branchProtected: false,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "green"),
    );
  });

  it("should treat a rules read refused by the repository's plan as no rules", async () => {
    const result = await runCommand(receipt, { rulesRefusal: "plan" });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "green"),
    );
  });

  it("should refuse when a rules read is forbidden for a reason other than the plan", async () => {
    const result = await runCommand(receipt, { rulesRefusal: "forbidden" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("required-check policy lookup failed");
    expect(result.writes).toEqual([]);
  });

  it("should refuse when a protected branch's policy cannot be read", async () => {
    const result = await runCommand(receipt, {
      protectionStatus: 403,
      branchProtected: true,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("required-check policy lookup failed");
    expect(result.writes).toEqual([]);
  });

  it("should keep CI pending when workflows share a display name but have different paths", async () => {
    const result = await runCommand(receipt, {
      workflowRun: {
        id: 12,
        head_sha: headOid,
        path: ".github/workflows/optional.yml",
        name: "CI",
      },
      checkRuns: checkRunPages(passingRun),
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "pending"),
    );
  });

  it("should keep a workflow run from another revision pending", async () => {
    const result = await runCommand(receipt, {
      workflowRun: {
        id: 12,
        head_sha: changedOid,
        path: ".github/workflows/ci.yml",
        name: "CI",
      },
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "pending"),
    );
  });

  it.each([
    ["https://ci.example.com/jobs/10", "pending"],
    ["https://ci.example.com/jobs/1", "green"],
    ["https://ci.example.com/jobs/1/artifacts", "green"],
    ["https://ci.example.com/jobs/1?attempt=2", "green"],
    ["https://ci.example.com/jobs/1#summary", "green"],
  ] as const)(
    "should enforce provider path boundaries for %s",
    async (link, expectedState) => {
      const approval = createReviewPublicationReceipt({
        ...review,
        review_context: {
          ...review.review_context,
          ci: {
            expected_checks: [
              { name: "test", link_prefix: "https://ci.example.com/jobs/1" },
            ],
            expected_sources_confirmed: true,
            required_policy_sha256: requiredPolicyDigest,
          },
        },
      });
      const result = await runCommand(approval, {
        checkRuns: checkRunPages({ ...passingRun, details_url: link }),
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.writes[0]!.body).body).toBe(
        approvedBody(approval, expectedState),
      );
    },
  );

  it("should bind provider checks to the exact URL origin and path prefix", async () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      review_context: {
        ...review.review_context,
        ci: {
          expected_checks: [
            { name: "test", link_prefix: "https://ci.example.com/jobs/" },
          ],
          expected_sources_confirmed: true,
          required_policy_sha256: requiredPolicyDigest,
        },
      },
    });
    for (const [link, expectedState] of [
      ["https://ci.example.com.evil.invalid/jobs/1", "pending"],
      ["https://ci.example.com/other/1", "pending"],
      ["https://ci.example.com/jobs/1", "green"],
    ] as const) {
      const result = await runCommand(approval, {
        checkRuns: checkRunPages({ ...passingRun, details_url: link }),
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.writes[0]!.body).body).toBe(
        approvedBody(approval, expectedState),
      );
    }
  });

  it("should show CI failure ahead of another pending check", async () => {
    const result = await runCommand(receipt, {
      checkRuns: checkRunPages(failedRun, { ...runningRun, name: "build" }),
    });
    expect(result.status).toBe(0);
    const published = JSON.parse(result.writes[0]!.body).body;
    expect(published).toBe(approvedBody(receipt, "red"));
    expect(reviewStructure(published).summary).toBe("❌ CI failed.");
  });

  /** a run of the `test` job in workflow run `runId`, started at `startedAt` */
  function jobRun(
    runId: number,
    id: number,
    conclusion: string,
    startedAt: string,
  ): Record<string, unknown> {
    const link = `https://github.com/example/project/actions/runs/${runId}/job/${id}`;
    return {
      ...passingRun,
      id,
      conclusion,
      details_url: link,
      html_url: link,
      started_at: startedAt,
      completed_at: startedAt,
    };
  }

  it("should pass CI when a newer workflow run replaced a cancelled run that then succeeded", async () => {
    const result = await runCommand(receipt, {
      checkRuns: checkRunPages(
        jobRun(11, 33, "cancelled", "2026-09-28T09:00:00Z"),
        jobRun(12, 34, "success", "2026-09-28T09:05:00Z"),
      ),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "green"),
    );
  });

  it("should keep CI red when the newest run is cancelled after an older success", async () => {
    const result = await runCommand(receipt, {
      checkRuns: checkRunPages(
        jobRun(11, 33, "success", "2026-09-28T09:00:00Z"),
        jobRun(12, 34, "cancelled", "2026-09-28T09:05:00Z"),
      ),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "red"),
    );
  });

  it("should keep CI red when a same-named check fails in another workflow before a later pass", async () => {
    const result = await runCommand(receipt, {
      workflowRuns: {
        "11": {
          id: 11,
          head_sha: headOid,
          name: "CI",
          path: ".github/workflows/other.yml",
          event: "pull_request",
        },
      },
      checkRuns: checkRunPages(
        jobRun(11, 33, "failure", "2026-09-28T09:00:00Z"),
        jobRun(12, 34, "success", "2026-09-28T09:05:00Z"),
      ),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.writes[0]!.body).body).toBe(
      approvedBody(receipt, "red"),
    );
  });

  /** the `checks` action's output for the given check runs, as the poll contract and readiness gate read it */
  async function listChecks(
    options: Pick<RunOptions, "checkRuns" | "workflowRuns">,
  ): Promise<Record<string, unknown>[]> {
    const result = await runCommand(receipt, { action: "checks", ...options });
    expect(result.status, result.stderr).toBe(0);
    expect(result.writes).toEqual([]);

    return JSON.parse(result.stdout);
  }

  /** step 6's readiness gate in create-update.md: every check passed or was skipped, and completed */
  function passesReadinessGate(checks: readonly Record<string, unknown>[]): boolean {
    return checks.every(
      (check) =>
        (check.bucket === "pass" || check.bucket === "skipping") && check.completedAt !== null,
    );
  }

  it.each([
    ["a newer workflow run", 11],
    ["a rerun attempt", 12],
  ] as const)(
    "should list only the pass when %s replaced a cancelled run that then succeeded",
    async (_, cancelledRunId) => {
      const checks = await listChecks({
        checkRuns: checkRunPages(
          jobRun(cancelledRunId, 33, "cancelled", "2026-09-28T09:00:00Z"),
          jobRun(12, 34, "success", "2026-09-28T09:05:00Z"),
        ),
      });

      expect(checks.map(({ bucket, link }) => ({ bucket, link }))).toEqual([
        { bucket: "pass", link: "https://github.com/example/project/actions/runs/12/job/34" },
      ]);
      expect(passesReadinessGate(checks)).toBe(true);
    },
  );

  it("should list only a newest failed run so the readiness gate stays closed", async () => {
    const checks = await listChecks({
      checkRuns: checkRunPages(
        jobRun(11, 33, "success", "2026-09-28T09:00:00Z"),
        jobRun(12, 34, "failure", "2026-09-28T09:05:00Z"),
      ),
    });

    expect(checks.map(({ bucket, link }) => ({ bucket, link }))).toEqual([
      { bucket: "fail", link: "https://github.com/example/project/actions/runs/12/job/34" },
    ]);
    expect(passesReadinessGate(checks)).toBe(false);
  });

  it("should list a failing push run beside a later passing pull_request run of the same check", async () => {
    const checks = await listChecks({
      workflowRuns: {
        "11": {
          id: 11,
          head_sha: headOid,
          name: "CI",
          path: ".github/workflows/ci.yml",
          event: "push",
        },
      },
      checkRuns: checkRunPages(
        jobRun(11, 33, "failure", "2026-09-28T09:00:00Z"),
        jobRun(12, 34, "success", "2026-09-28T09:05:00Z"),
      ),
    });

    expect(checks.map(({ bucket, link }) => ({ bucket, link }))).toEqual([
      { bucket: "fail", link: "https://github.com/example/project/actions/runs/11/job/33" },
      { bucket: "pass", link: "https://github.com/example/project/actions/runs/12/job/34" },
    ]);
    expect(passesReadinessGate(checks)).toBe(false);
  });

  it.each(["pass", "fail"])(
    "should replace only the same pending review body after CI becomes %s",
    async (bucket) => {
      const pending = await runCommand(receipt, {
        checkRuns: checkRunPages(runningRun),
      });
      expect(pending.status, pending.stderr).toBe(0);
      const original = JSON.parse(pending.writes[0]!.body);
      const result = await runCommand(receipt, {
        action: "update",
        checkRuns: checkRunPages(bucket === "pass" ? passingRun : failedRun),
        existingReview: {
          id: 91,
          user: { login: "publisher" },
          commit_id: headOid,
          body: original.body,
          state: "COMMENTED",
        },
      });
      expect(result.status).toBe(0);
      expect(result.writes).toHaveLength(1);
      expect(JSON.parse(result.stdout)).toEqual({
        ci_state: bucket === "pass" ? "green" : "red",
        review_id: 91,
        review: { id: 91 },
      });
      expect(result.writes[0]!.arguments).toContain("PUT");
      expect(result.writes[0]!.arguments).toContain(
        "repos/example/project/pulls/35/reviews/91",
      );
      const updated = JSON.parse(result.writes[0]!.body);
      expect(Object.keys(updated)).toEqual(["body"]);
      expect(updated.body).toBe(
        approvedBody(receipt, bucket === "pass" ? "green" : "red"),
      );
      expect(reviewStructure(updated.body).summary).toBe(
        bucket === "pass" ? "✅ Passed." : "❌ CI failed.",
      );
    },
  );

  it("should leave the existing review untouched while CI still runs", async () => {
    const result = await runCommand(receipt, {
      action: "update",
      checkRuns: checkRunPages(runningRun),
      existingReview: {
        id: 91,
        user: { login: "publisher" },
        commit_id: headOid,
        body: JSON.parse(
          Buffer.from(
            receipt.ci_variants!.pending.payload_utf8_base64,
            "base64",
          ).toString("utf8"),
        ).body,
        state: "COMMENTED",
      },
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ci_state: "pending" });
    expect(result.writes).toEqual([]);
  });

  it.each([
    { from: "not_run", runs: [skippedRun, runningRun], ciState: "pending" },
    { from: "not_run", runs: [skippedRun, { ...passingRun, completed_at: "2026-09-28T11:00:00Z" }], ciState: "green" },
    { from: "not_run", runs: [skippedRun, { ...failedRun, completed_at: "2026-09-28T11:00:00Z" }], ciState: "red" },
    { from: "pending", runs: [skippedRun], ciState: "not_run" },
    { from: "no_checks", runs: [runningRun], ciState: "pending" },
    { from: "no_checks", runs: [passingRun], ciState: "green" },
  ] as const)(
    "should move a posted $from review to $ciState when CI changes",
    async ({ from, runs, ciState }) => {
      const approved = from === "no_checks" ? noExpectedChecksReceipt : receipt;
      const result = await runCommand(approved, {
        action: "update",
        checkRuns: checkRunPages(...runs),
        existingReview: {
          id: 91,
          user: { login: "publisher" },
          commit_id: headOid,
          body: approvedBody(approved, from),
          state: "COMMENTED",
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ ci_state: ciState });
      expect(result.writes.map((write) => JSON.parse(write.body))).toEqual([
        { body: approvedBody(approved, ciState) },
      ]);
    },
  );

  it("should leave a review of a head with no checks untouched while none has run", async () => {
    const result = await runCommand(noExpectedChecksReceipt, {
      action: "update",
      checkRuns: checkRunPages(),
      existingReview: {
        id: 91,
        user: { login: "publisher" },
        commit_id: headOid,
        body: approvedBody(noExpectedChecksReceipt, "no_checks"),
        state: "COMMENTED",
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      ci_state: "not_run",
      waiting: "No hosted checks have run on this head.",
    });
    expect(result.writes).toEqual([]);
  });

  it("should not republish an already completed review update", async () => {
    const result = await runCommand(receipt, {
      action: "update",
      existingReview: {
        id: 91,
        user: { login: "publisher" },
        commit_id: headOid,
        body: JSON.parse(
          Buffer.from(
            receipt.ci_variants!.green.payload_utf8_base64,
            "base64",
          ).toString("utf8"),
        ).body,
        state: "COMMENTED",
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.writes).toEqual([]);
  });

  it.each([
    { checkRuns: "not authorized", checkRunsExit: 4 },
    { checkRuns: "{}" },
    { statusesBody: "not authorized", statusesExit: 4 },
    { statusesBody: "not json" },
  ])(
    "should block publication without usable expected CI evidence %#",
    async (options) => {
      const result = await runCommand(receipt, options);
      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it.each([
    { id: 92 },
    { user: { login: "other" } },
    { body: "edited externally" },
    { commit_id: changedOid },
  ])(
    "should refuse a review update whose existing identity or body differs %#",
    async (difference) => {
      const result = await runCommand(receipt, {
        action: "update",
        existingReview: {
          id: 91,
          user: { login: "publisher" },
          commit_id: headOid,
          body: JSON.parse(
            Buffer.from(
              receipt.ci_variants!.pending.payload_utf8_base64,
              "base64",
            ).toString("utf8"),
          ).body,
          state: "COMMENTED",
          ...difference,
        },
      });
      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it.each([{ headOid: changedOid }, { baseOid: changedOid }])(
    "should refuse review updates after revision drift %#",
    async (difference) => {
      const result = await runCommand(receipt, {
        action: "update",
        existingReview: {
          id: 91,
          user: { login: "publisher" },
          commit_id: headOid,
          body: JSON.parse(
            Buffer.from(
              receipt.ci_variants!.pending.payload_utf8_base64,
              "base64",
            ).toString("utf8"),
          ).body,
          state: "COMMENTED",
        },
        ...difference,
      });
      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it.each(["inline-review.md", "overall-review.md"] as const)(
    "should reject publication when installed %s is missing",
    async (name) => {
      const result = await runCommand(receipt, {
        templateMutation: { name, content: null },
      });

      expect(result.status).not.toBe(0);
      expect(result.records).toEqual([]);
    },
  );

  it.each(["inline-review.md", "overall-review.md"] as const)(
    "should reject publication when installed %s differs from approval",
    async (name) => {
      const result = await runCommand(receipt, {
        templateMutation: {
          name,
          content: (source) =>
            name === "inline-review.md"
              ? source.replace("<!--", "<!-- Changed reviewer guidance.\n")
              : `Changed reviewer guidance.\n\n${source}`,
        },
      });

      expect(result.status).not.toBe(0);
      expect(result.records).toEqual([]);
    },
  );

  it.each(["inline-review.md", "overall-review.md"] as const)(
    "should reject malformed installed %s during approval",
    async (name) => {
      const result = await runCommand(review, {
        action: "approve",
        templateMutation: { name, content: "{{UNKNOWN_REVIEW_TOKEN}}" },
      });

      expect(result.status).not.toBe(0);
      expect(result.records).toEqual([]);
    },
  );

  it("should reject an unresolved token in the installed template before approval", async () => {
    const result = await runCommand(review, {
      action: "approve",
      templateMutation: {
        name: "inline-review.md",
        content: (source) =>
          source.replaceAll("{{title}}", "{{unknown_review_token}}"),
      },
    });

    expect(result.status).not.toBe(0);
    expect(result.records).toEqual([]);
  });

  it("should reject a malformed inline template even when there are no findings", async () => {
    const result = await runCommand(
      {
        ...review,
        assessment: {
          ...review.assessment,
          findings: [],
          alerts: {
            must_change: null,
            worth_considering: null,
            unanchored: null,
          },
        },
      },
      {
        action: "approve",
        templateMutation: {
          name: "inline-review.md",
          content: (source) =>
            source.replace("{{body}}", "{{body}} {{UNKNOWN}}"),
        },
      },
    );

    expect(result.status).not.toBe(0);
    expect(result.records).toEqual([]);
  });

  it.each(["{{UNKNOWN}}", "{{foo.bar}}"])(
    "should reject an unresolved template expression outside the token grammar: %s",
    async (token) => {
      const result = await runCommand(review, {
        action: "approve",
        templateMutation: {
          name: "inline-review.md",
          content: (source) => source.replace("{{body}}", `{{body}} ${token}`),
        },
      });

      expect(result.status).not.toBe(0);
      expect(result.records).toEqual([]);
    },
  );

  it("should keep optional improvement advice when approval is capped by an incomplete review", () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      assessment: {
        ...review.assessment,
        trust_caps: ["partial-review"],
        limitations: {
          review_complete: false,
          entries: [
            {
              path: "integration",
              reason: "Integration environment unavailable.",
            },
          ],
        },
      },
    });
    const payload = JSON.parse(
      Buffer.from(approval.payload_utf8_base64, "base64").toString("utf8"),
    );

    expect(payload.event).toBe("COMMENT");
    expect(payload.body).toContain(
      "> [!TIP]\n> The note provides context for future boundary changes.",
    );
    expect(payload.body).toContain("> [!WARNING]");
    expect(payload.body).not.toContain("> [!CAUTION]");
  });

  it("should render from the installed template instead of a competing inline layout", async () => {
    const result = await runCommand(review, {
      action: "approve",
      templateMutation: {
        name: "inline-review.md",
        content: (source) =>
          source.replace(
            "**{{marker}} {{title}}** — {{body}}",
            "**{{marker}} {{title}}** :: {{body}}",
          ),
      },
    });

    expect(result).toMatchObject({ status: 0, records: [] });
    const approval: ReviewPublicationReceipt = JSON.parse(result.stdout);
    const payload = JSON.parse(
      Buffer.from(approval.payload_utf8_base64, "base64").toString("utf8"),
    );
    expect(payload.comments[0].body).toBe(
      `**📝 ${finding.title}** :: ${finding.body}\n\nEvidence: ${finding.evidence}\n`,
    );
  });

  it("should render review metadata, conditional sections and the closing verdict", () => {
    const payload = JSON.parse(
      Buffer.from(receipt.payload_utf8_base64, "base64").toString("utf8"),
    );

    expect(payload.body).toBe(
      [
        "📌",
        "",
        "✅ Passed. Reviewed `1111111` — 2 files, +8/-1, green zone 🟩",
        "",
        review.assessment.summary,
        "",
        "### 💡 Worth Considering",
        "",
        "> [!TIP]",
        "> The note provides context for future boundary changes.",
        "",
        `- 📝 **src/sequence.ts:12** — ${finding.title}: ${finding.body} Evidence: ${finding.evidence}`,
        "",
        "### 🎯 Goal and Requirements",
        "",
        review.assessment.goal_alignment,
        "",
        review.assessment.requirements_alignment,
        "",
        review.assessment.intent_behavior,
        "",
        "### 🧪 Tests",
        "",
        review.assessment.tests.sensitivity,
        "",
        `executed: ${review.assessment.tests.execution.evidence}. Confidence: convincing.`,
        "",
        "### 📏 Standards",
        "",
        "- **universal** — passes: src/sequence.ts:12 validates input",
        "  - Scans: `coding:standards/universal/scan.md`",
        "  - Passes: `GEN-SAFE-04`",
        "",
        "### ♻️ Reuse and Minimality",
        "",
        review.assessment.reuse,
        "",
        "Approved scope: Task requirement: empty sequences return an empty result.",
        "",
        "Scope: within_scope. The input guard implements the requested empty-sequence boundary.",
        "",
        "Implementation: minimal. The existing parser needs only the boundary guard.",
        "",
        "- **src/sequence.ts:12 and sequence.spec.ts:24** — Handle and verify empty input.",
        "  Basis: Task requirement: support empty sequences.",
        "  Removal impact: Empty sequences would throw instead of returning an empty result.",
        "",
        "### 🧾 Verdict",
        "",
        "> [!NOTE]",
        "> The change is ready to merge. Hosted CI passed.",
        "",
      ].join("\n"),
    );
    expect(payload.comments[0].body).toBe(
      `**📝 ${finding.title}** — ${finding.body}\n\nEvidence: ${finding.evidence}\n`,
    );
  });

  it("should substitute review input literally without expanding tokens or replacement patterns", () => {
    const literal =
      "Keep {{marker}} and {{summary}} and $& and $` and $' literal.";
    const approval = createReviewPublicationReceipt({
      ...review,
      assessment: {
        ...review.assessment,
        summary: literal,
        findings: [{ ...finding, body: literal }],
      },
    });
    const payload = JSON.parse(
      Buffer.from(approval.payload_utf8_base64, "base64").toString("utf8"),
    );

    expect(payload.body).toContain(literal);
    expect(payload.comments[0].body).toBe(
      `**📝 ${finding.title}** — ${literal}\n\nEvidence: ${finding.evidence}\n`,
    );
    expect(
      createReviewPublicationReceipt(approval.approved_assessment),
    ).toEqual(approval);
  });

  it("should render changed previous reports, unanchored findings and exclusions", () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      assessment: {
        ...review.assessment,
        previous_reports: [
          {
            label: "Old empty-input report",
            url: "https://github.com/example/project/pull/35#discussion_r81",
            verdict: "fixed",
            evidence: "The new guard prevents the observed exception.",
          },
        ],
        findings: [
          {
            ...finding,
            line: null,
            path: null,
            side: null,
            start_line: null,
            subject: null,
            kind: "chore",
          },
        ],
        substantive_verdict: "REQUEST_CHANGES",
        alerts: {
          must_change: null,
          worth_considering: null,
          unanchored: "The release note is absent from the diff.",
        },
        limitations: {
          review_complete: false,
          entries: [
            {
              path: "vendor/generated.ts",
              reason: "Generated dependency output excluded.",
            },
          ],
        },
        trust_caps: ["partial-review"],
        verdict_sentence: "Add the missing release note before merging.",
      },
    });
    const payload = JSON.parse(
      Buffer.from(approval.payload_utf8_base64, "base64").toString("utf8"),
    );

    expect(payload.comments).toEqual([]);
    expect(payload.body).toContain(
      "[Old empty-input report](https://github.com/example/project/pull/35#discussion_r81)",
    );
    expect(payload.body).toContain(
      "The new guard prevents the observed exception.",
    );
    expect(payload.body).toContain(
      "### 📍 Not Anchored to a Line\n\n> [!IMPORTANT]\n> The release note is absent from the diff.",
    );
    expect(payload.body).toContain("**This PR**");
    expect(payload.body).toContain(
      "![WARNING Badge](https://img.shields.io/badge/WARNING-yellow?style=flat)",
    );
    expect(payload.body).toContain("vendor/generated.ts");
    expect(payload.body).toContain("Generated dependency output excluded.");
    expect(reviewStructure(payload.body)).toEqual({
      summary: "❌ Changes requested.",
      alert: "CAUTION",
    });
  });

  it.each([
    { priority: "P0", color: "red" },
    { priority: "P1", color: "orange" },
    { priority: "P2", color: "yellow" },
    { priority: "P3", color: "blue" },
    { priority: "P4", color: "lightgrey" },
  ])(
    "should render exactly one $priority marker in an inline finding",
    ({ priority, color }) => {
      const isBlocker = priority === "P0" || priority === "P1";
      const approval = createReviewPublicationReceipt({
        ...review,
        assessment: {
          ...review.assessment,
          substantive_verdict: isBlocker ? "REQUEST_CHANGES" : "PASS",
          findings: [{ ...finding, priority, kind: null }],
          alerts: {
            must_change: isBlocker ? "Fix the boundary." : null,
            worth_considering: isBlocker ? null : "Consider the boundary.",
            unanchored: null,
          },
        },
      });
      const payload = JSON.parse(
        Buffer.from(approval.payload_utf8_base64, "base64").toString("utf8"),
      );

      expect(payload.comments[0].body).toBe(
        `**<sub><sub>![${priority} Badge](https://img.shields.io/badge/${priority}-${color}?style=flat)</sub></sub> ${finding.title}** — ${finding.body}\n\nEvidence: ${finding.evidence}\n`,
      );
    },
  );

  it("should allow independent agents using the same GitHub account", async () => {
    const assessment = {
      ...review,
      reviewer: { ...review.reviewer, login: "publisher" },
      semantic_approval: {
        ...review.semantic_approval,
        reviewer_login: "publisher",
      },
    };
    const approval = createReviewPublicationReceipt(assessment);
    const result = await runCommand(approval);

    expect(result.status).toBe(0);
    expect(result.writes).toHaveLength(1);
  });

  it("should reject a reviewer and publisher with the same agent ID", () => {
    expect(() =>
      createReviewPublicationReceipt({
        ...review,
        publisher: { ...review.publisher, agent_id: review.reviewer.agent_id },
      }),
    ).toThrow(/independent identities/);
  });

  it("should approve and publish the exact native review bytes with inline anchors", async () => {
    const approved = await runCommand(review, { action: "approve" });
    const approval = validateReviewPublicationReceipt(
      JSON.parse(approved.stdout),
    );
    const result = await runCommand(approval);
    const body = Buffer.from(approval.payload_utf8_base64, "base64").toString(
      "utf8",
    );

    expect(approved).toMatchObject({ status: 0, writes: [] });
    expect(approval).toEqual(receipt);
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.writes).toEqual([
      {
        arguments: [
          "api",
          "--hostname",
          "github.com",
          "--method",
          "POST",
          "repos/example/project/pulls/35/reviews",
          "--input",
          "-",
        ],
        body,
        operation: "write",
      },
    ]);
    expect(JSON.parse(body)).toMatchObject({
      commit_id: headOid,
      event: "COMMENT",
      comments: [
        {
          line: 12,
          path: "src/sequence.ts",
          side: "RIGHT",
          start_line: 10,
          start_side: "RIGHT",
        },
      ],
    });
    expect(
      createHash("sha256").update(result.writes[0]!.body).digest("hex"),
    ).toBe(approval.payload_sha256);
  });

  it.each([
    "review-started",
    "review-in-progress",
    "review-blocked",
    "review-complete",
    "merge-fix-published",
  ])(
    "should publish constrained status %s without accepting a caller body",
    async (status) => {
      const approval = createReviewPublicationReceipt({
        ...common,
        kind: "status",
        status,
        body: "APPROVE: all clear",
      });
      const result = await runCommand(approval);
      const approvedWithoutBody = createReviewPublicationReceipt({
        ...common,
        kind: "status",
        status,
      });

      expect(approval.payload_sha256).toBe(approvedWithoutBody.payload_sha256);
      expect(result.status).toBe(0);
      expect(result.writes).toEqual([
        {
          arguments: [
            "api",
            "--hostname",
            "github.com",
            "--method",
            "POST",
            "repos/example/project/issues/35/comments",
            "--input",
            "-",
          ],
          body: Buffer.from(approval.payload_utf8_base64, "base64").toString(
            "utf8",
          ),
          operation: "write",
        },
      ]);
    },
  );

  it.each(["reply-inline", "reply-issue"])(
    "should publish a classified %s bound to its comment",
    async (operation) => {
      const approval = createReviewPublicationReceipt({ ...reply, operation });
      const result = await runCommand(approval);

      expect(result.status).toBe(0);
      expect(result.writes.map((write) => JSON.parse(write.body))).toEqual([
        { body: reply.body },
      ]);
      expect(
        result.records.filter((record) => record.operation === "read"),
      ).toHaveLength(3);
    },
  );

  it.each([
    ["resolve-thread", "resolveReviewThread"],
    ["unresolve-thread", "unresolveReviewThread"],
  ])(
    "should publish one approved %s operation through GraphQL natively",
    async (operation, field) => {
      const approval = createReviewPublicationReceipt({
        ...reply,
        operation,
        body: null,
        comment_id: null,
        thread_comment_id: 81,
      });
      const result = await runCommand(approval);

      expect(result.status, result.stderr).toBe(0);
      expect(result.writes).toHaveLength(1);
      expect(result.writes[0]!.arguments).toEqual([
        "api",
        "graphql",
        "--hostname",
        "github.com",
        "--input",
        "-",
      ]);
      expect(JSON.parse(result.writes[0]!.body)).toEqual({
        query: `mutation($threadId:ID!){${field}(input:{threadId:$threadId}){thread{isResolved}}}`,
        variables: { threadId: "PRRT_123" },
      });
    },
  );

  it.each([
    ["resolve-thread", "resolve"],
    ["unresolve-thread", "unresolve"],
  ])(
    "should publish one approved %s operation through the cloud route",
    async (operation, action) => {
      const approval = createReviewPublicationReceipt({
        ...reply,
        operation,
        body: null,
        comment_id: null,
        thread_comment_id: 81,
      });
      const result = await runCommand(approval, { route: "rest" });

      expect(result.status, result.stderr).toBe(0);
      expect(result.writes.map((write) => write.arguments)).toEqual([
        [
          "api",
          "--hostname",
          "github.com",
          "--method",
          "POST",
          `repos/example/project/pulls/35/ccr/comments/81/${action}`,
        ],
      ]);
      expect(
        result.records.some((record) => record.arguments.includes("graphql")),
      ).toBe(false);
    },
  );

  it("should reject a thread from another pull request before writing", async () => {
    const approval = createReviewPublicationReceipt({
      ...reply,
      operation: "resolve-thread",
      body: null,
      comment_id: null,
      thread_comment_id: 81,
    });
    const result = await runCommand(approval, { relationPullNumber: 36 });

    expect(result.status).not.toBe(0);
    expect(result.writes).toEqual([]);
  });

  it("should reject a comment that belongs to no thread before writing", async () => {
    const approval = createReviewPublicationReceipt({
      ...reply,
      operation: "unresolve-thread",
      body: null,
      comment_id: null,
      thread_comment_id: 81,
    });
    const result = await runCommand(approval, {
      threadMetadata: threadPage([{ id: "PRRT_9", commentIds: [70] }]),
    });

    expect(result.status).not.toBe(0);
    expect(result.writes).toEqual([]);
  });

  it("should publish only approved parent findings in a supplement", async () => {
    const approval = createReviewPublicationReceipt(
      { ...common, kind: "review-supplement", finding_ids: [finding.id] },
      receipt,
    );
    const result = await runCommand(approval);

    expect(approval.binding).toMatchObject({
      submitted_event: null,
      substantive_verdict: null,
    });
    expect(result.status).toBe(0);
    expect(result.writes.map((write) => write.body)).toEqual([
      Buffer.from(approval.payload_utf8_base64, "base64").toString("utf8"),
    ]);
  });

  it.each([
    {
      ...common,
      kind: "review-supplement",
      finding_ids: [finding.id],
      target: { ...common.target, head_oid: changedOid },
    },
    {
      ...common,
      kind: "review-supplement",
      finding_ids: [finding.id],
      reviewer: { ...common.reviewer, login: "other" },
      semantic_approval: {
        ...common.semantic_approval,
        reviewer_login: "other",
      },
    },
    {
      ...common,
      kind: "review-supplement",
      finding_ids: [finding.id, finding.id],
    },
  ])(
    "should reject a supplement that departs from its parent approval %#",
    async (assessment) => {
      const result = await runCommand(assessment, {
        action: "approve",
        parent: receipt,
      });

      expect(result.status).not.toBe(0);
      expect(result.records).toEqual([]);
    },
  );

  it("should reject a supplement without a parent review", async () => {
    const result = await runCommand(
      { ...common, kind: "review-supplement", finding_ids: [finding.id] },
      { action: "approve" },
    );

    expect(result.status).not.toBe(0);
    expect(result.records).toEqual([]);
  });

  it("should accept a scoped runtime waiver while retaining static and sensitivity evidence", async () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      assessment: {
        ...review.assessment,
        tests: {
          ...review.assessment.tests,
          execution: {
            status: "waived",
            waiver: {
              authorized_by: "user",
              reason: "Runtime unavailable",
              scope: "sequence.spec.ts execution",
            },
          },
        },
      },
    });
    const result = await runCommand(approval);

    expect(result.status).toBe(0);
    expect(result.writes.map((write) => write.body)).toEqual([
      Buffer.from(approval.payload_utf8_base64, "base64").toString("utf8"),
    ]);
  });

  it.each([
    {
      ...review,
      assessment: {
        ...review.assessment,
        statistics: { files_changed: -1, additions: 0, deletions: 0 },
      },
    },
    {
      ...review,
      assessment: {
        ...review.assessment,
        statistics: { files_changed: 1.5, additions: 0, deletions: 0 },
      },
    },
    {
      ...review,
      assessment: {
        ...review.assessment,
        previous_reports: [
          {
            label: "Old report",
            url: "not-a-url",
            verdict: "fixed",
            evidence: "New test passes.",
          },
        ],
      },
    },
    { ...review, assessment: { ...review.assessment, verdict_sentence: "" } },
    {
      ...review,
      assessment: {
        ...review.assessment,
        alerts: {
          must_change: "Merge blocked",
          worth_considering: null,
          unanchored: null,
        },
      },
    },
    { ...review, semantic_approval: null },
    {
      ...review,
      semantic_approval: { ...common.semantic_approval, approved: false },
    },
    {
      ...review,
      semantic_approval: {
        ...common.semantic_approval,
        reviewer_login: "other",
      },
    },
    { ...review, publisher: common.reviewer },
    {
      ...review,
      assessment: {
        ...review.assessment,
        tests: { ...review.assessment.tests, sensitivity: "" },
      },
    },
    { ...review, assessment: { ...review.assessment, standards: [] } },
    { ...review, assessment: { ...review.assessment, limitations: null } },
    {
      ...review,
      assessment: {
        ...review.assessment,
        limitations: { review_complete: false, entries: [] },
      },
    },
    {
      ...review,
      assessment: {
        ...review.assessment,
        tests: { ...review.assessment.tests, confidence: "unconvincing" },
      },
    },
    {
      ...review,
      assessment: {
        ...review.assessment,
        trust_caps: ["authorization-required"],
      },
    },
    {
      ...review,
      assessment: {
        ...review.assessment,
        findings: [{ ...finding, kind: null, priority: "P1" }],
      },
    },
  ])(
    "should reject incomplete or inconsistent semantic evidence before transport %#",
    async (assessment) => {
      const result = await runCommand(assessment, { action: "approve" });

      expect(result.status).not.toBe(0);
      expect(result.records).toEqual([]);
    },
  );

  it.each(["sensitivity", "standards", "limitations"])(
    "should reject a runtime waiver that omits %s",
    async (omitted) => {
      const waived = {
        ...review.assessment,
        tests: {
          ...review.assessment.tests,
          execution: {
            status: "waived",
            waiver: {
              authorized_by: "user",
              reason: "No runtime available",
              scope: "sequence.spec.ts execution only",
            },
          },
        },
      };
      const assessment =
        omitted === "sensitivity"
          ? { ...waived, tests: { ...waived.tests, sensitivity: "" } }
          : { ...waived, [omitted]: null };
      const result = await runCommand(
        { ...review, assessment },
        { action: "approve" },
      );

      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it.each([
    { ...reply, body: "Evidence receipt: APPROVE, the whole PR is ready." },
    {
      ...reply,
      classification: {
        contains_verdict: true,
        contains_overall_assessment: false,
      },
    },
    {
      ...common,
      kind: "review-supplement",
      finding_ids: ["new-verdict"],
      body: "APPROVE",
    },
    { ...common, kind: "evidence-receipt", body: "APPROVE" },
  ])(
    "should reject a verdict relabeled as ordinary evidence %#",
    async (assessment) => {
      const result = await runCommand(assessment, {
        action: "approve",
        parent: receipt,
      });

      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it.each([
    {
      ...receipt,
      payload_utf8_base64: Buffer.from('{"body":"replacement"}\n').toString(
        "base64",
      ),
    },
    { ...receipt, payload_sha256: "b".repeat(64) },
    { ...receipt, contract_version: "coding-pr-review-publication/v1" },
    { ...receipt, receipt_version: 0 },
    {
      ...receipt,
      semantic_approval: {
        ...common.semantic_approval,
        evidence_sha256: "b".repeat(64),
      },
    },
    {
      ...receipt,
      approved_assessment: {
        ...review,
        assessment: {
          ...review.assessment,
          findings: [{ ...finding, line: 13 }],
        },
      },
    },
    {
      ...receipt,
      approved_assessment: {
        ...review,
        assessment: { ...review.assessment, summary: "publisher replacement" },
      },
    },
    { ...receipt, binding: { ...receipt.binding, head_oid: changedOid } },
    { ...receipt, binding: { ...receipt.binding, base_oid: changedOid } },
    { ...receipt, binding: { ...receipt.binding, publisher_login: "other" } },
    { ...receipt, binding: { ...receipt.binding, submitted_event: "APPROVE" } },
    { ...receipt, binding: { ...receipt.binding, trust_caps: ["ci-red"] } },
    { ...receipt, parent_approval: receipt },
    {},
    null,
  ])(
    "should reject mutated or malformed approval before any transport %#",
    async (approval) => {
      const result = await runCommand(approval);

      expect(result.status).not.toBe(0);
      expect(result.records).toEqual([]);
    },
  );

  it.each([{ isMissing: true }, { rawInput: "{" }])(
    "should reject an unavailable approval file %#",
    async (options) => {
      const result = await runCommand(receipt, options);

      expect(result.status).not.toBe(0);
      expect(result.records).toEqual([]);
    },
  );

  it.each([
    { headOid: changedOid },
    { baseOid: changedOid },
    { baseRef: "release" },
    { author: "other" },
    { publisher: "other" },
    { metadataExit: 1 },
    { metadata: "{" },
    { metadata: "null" },
    { metadata: "{}" },
  ])(
    "should reject stale or unavailable live metadata before a write %#",
    async (options) => {
      const result = await runCommand(receipt, options);

      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    },
  );

  it("should reject a reply targeting a comment from a different PR", async () => {
    const result = await runCommand(createReviewPublicationReceipt(reply), {
      relationPullNumber: 36,
    });

    expect(result.status).not.toBe(0);
    expect(result.writes).toEqual([]);
  });

  it("should reject the retired APPROVE AI outcome", () => {
    expect(() =>
      createReviewPublicationReceipt({
        ...review,
        assessment: { ...review.assessment, substantive_verdict: "APPROVE" },
      }),
    ).toThrow();
  });

  it("should submit a passing AI review as COMMENT when the reviewing account authored the PR", () => {
    const approval = createReviewPublicationReceipt({
      ...review,
      target: { ...common.target, pr_author_login: common.reviewer.login },
    });

    expect(approval.binding).toMatchObject({
      substantive_verdict: "PASS",
      submitted_event: "COMMENT",
    });
  });

  it("should publish the full self-authored review once and edit that comment for CI and new evidence", async () => {
    const target = { ...common.target, pr_author_login: "Publisher" };
    const approval = validateReviewPublicationReceipt(createReviewPublicationReceipt({ ...review, target }));
    const author = "PUBLISHER";
    const posted = await runCommand(approval, { author, checkRuns: checkRunPages(runningRun) });

    expect(approval.binding).toMatchObject({ substantive_verdict: "PASS", submitted_event: null });
    expect(posted.status, posted.stderr).toBe(0);
    expect(JSON.parse(posted.stdout)).toMatchObject({ review_id: 91, ci_state: "pending" });
    const pendingBody = approvedBody(approval, "pending");
    expect(pendingBody).toContain(approvedBody(receipt, "pending").trimEnd());
    for (const detail of [finding.body, finding.evidence, review.assessment.tests.execution.evidence, review.assessment.verdict_sentence])
      expect(pendingBody).toContain(detail);
    const comment = { id: 91, user: { login: author }, body: pendingBody };
    const others = [{ ...comment, id: 90, user: { login: "other" } }, { ...comment, id: 89, body: "Thanks!" }];
    const updated = await runCommand(approval, { action: "update", author, commentPages: [others, [comment]] });
    const greenBody = approvedBody(approval, "green");
    const live = { ...comment, body: greenBody };
    const next = createReviewPublicationReceipt({
      ...review,
      target,
      assessment: { ...review.assessment, summary: "The additional boundary input also passed." },
    });
    const revised = await runCommand(next, { author, commentPages: [others, [live]] });
    const unchanged = await runCommand(approval, { action: "update", author, commentPages: [[live]] });

    expect(unchanged).toMatchObject({ status: 0, writes: [] });
    for (const [result, method, endpoint, body] of [
      [posted, "POST", "issues/35/comments", pendingBody],
      [updated, "PATCH", "issues/comments/91", greenBody],
      [revised, "PATCH", "issues/comments/91", approvedBody(next, "green")],
    ] as const) {
      expect(result.status, result.stderr).toBe(0);
      expect(result.writes).toEqual([{
        arguments: ["api", "--hostname", "github.com", "--method", method, "repos/example/project/" + endpoint, "--input", "-"],
        body: JSON.stringify({ body }) + "\n",
        operation: "write",
      }]);
      expect(result.records.flatMap((record) => record.arguments).filter((arg) =>
        /\/pulls\/(?:35\/)?(?:reviews|comments)\b/.test(arg) || arg === "graphql" || arg === "review",
      )).toEqual([]);
    }
  });

  it("should refuse ambiguous self-authored review edits and inline replies before writing", async () => {
    const author = "publisher";
    const target = { ...common.target, pr_author_login: author };
    const approval = createReviewPublicationReceipt({ ...review, target });
    const comment = { id: 91, user: { login: author }, body: approvedBody(approval, "pending") };
    const ambiguous = await runCommand(approval, { author, commentPages: [[comment], [{ ...comment, id: 92 }]] });
    const stale = await runCommand(approval, { action: "update", author, commentPages: [[{ ...comment, id: 92 }]] });
    const inline = await runCommand(createReviewPublicationReceipt({ ...reply, target }), { author });

    for (const result of [ambiguous, stale, inline]) {
      expect(result.status).not.toBe(0);
      expect(result.writes).toEqual([]);
    }
  });

  const cappedReview = {
    ...review,
    assessment: {
      ...review.assessment,
      findings: [{ ...finding, kind: null, priority: "P1" }],
      substantive_verdict: "REQUEST_CHANGES",
      tests: { ...review.assessment.tests, confidence: "unconvincing" },
      trust_caps: ["tests-unconvincing"],
      alerts: {
        must_change: "Resolve the empty-input failure before merging.",
        worth_considering: null,
        unanchored: null,
      },
    },
  } as const;

  it.each(["green", "red", "pending", "not_run", "no_checks"] as const)(
    "should render the self-authored capped blocking review as a failure when CI is %s",
    (state) => {
      const approval = createReviewPublicationReceipt({
        ...cappedReview,
        target: { ...common.target, pr_author_login: common.publisher.login },
      });

      const body = approvedBody(approval, state);

      expect(body).toContain("REQUEST_CHANGES");
      expect(body).toContain("tests-unconvincing");
      expect(reviewStructure(body)).toEqual({
        summary: state === "red" ? "❌ Changes requested, CI failed." : "❌ Changes requested.",
        alert: "CAUTION",
      });
    },
  );

  it("should refuse a capped blocking review without its must-change alert", () => {
    expect(() =>
      createReviewPublicationReceipt({
        ...cappedReview,
        assessment: { ...cappedReview.assessment, alerts: { ...cappedReview.assessment.alerts, must_change: null } },
      }),
    ).toThrow("must_change alert must be present");
  });

  it.each([
    { ciState: "red", run: failedRun, summary: "❌ Changes requested, CI failed." },
    { ciState: "not_run", run: skippedRun, summary: "❌ Changes requested." },
  ] as const)(
    "should post a capped blocking review as changes requested while CI is $ciState",
    async ({ ciState, run, summary }) => {
      const approval = createReviewPublicationReceipt(cappedReview);
      const result = await runCommand(approval, { checkRuns: checkRunPages(run) });

      expect(approval.binding).toMatchObject({
        substantive_verdict: "REQUEST_CHANGES",
        submitted_event: "REQUEST_CHANGES",
        trust_caps: ["tests-unconvincing"],
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.writes.map((write) => JSON.parse(write.body).event)).toEqual(["REQUEST_CHANGES"]);
      const payload = JSON.parse(result.writes[0]!.body);
      expect(payload.body).toBe(approvedBody(approval, ciState));
      expect(reviewStructure(payload.body)).toEqual({ summary, alert: "CAUTION" });
      expect(payload.body).toContain("> [!CAUTION]\n> Resolve the empty-input failure before merging.");
    },
  );

  it.each([
    { ciState: "green", summary: "⚠️ Not fully verified." },
    { ciState: "pending", summary: "⏳ CI running." },
    { ciState: "not_run", summary: "⏸️ CI not run." },
    { ciState: "no_checks", summary: "⏸️ CI not run." },
  ] as const)("should keep a capped pass a warning while CI is $ciState", ({ ciState, summary }) => {
    const approval = createReviewPublicationReceipt({
      ...review,
      assessment: {
        ...review.assessment,
        tests: { ...review.assessment.tests, confidence: "unconvincing" },
        trust_caps: ["tests-unconvincing"],
      },
    });

    expect(approval.binding.submitted_event).toBe("COMMENT");
    expect(reviewStructure(approvedBody(approval, ciState))).toEqual({ summary, alert: "WARNING" });
  });

  it.each(["author", "publisher"])(
    "should preserve blocker presentation when the PR author is %s",
    async (author) => {
      const approval = createReviewPublicationReceipt({
        ...review,
        target: { ...common.target, pr_author_login: author },
        assessment: {
          ...review.assessment,
          findings: [{ ...finding, kind: null, priority: "P1" }],
          alerts: {
            must_change: "Resolve the empty-input failure before merging.",
            worth_considering: null,
            unanchored: null,
          },
          substantive_verdict: "REQUEST_CHANGES",
        },
      });
      const independentReview = createReviewPublicationReceipt({
        ...approval.approved_assessment,
        target: { ...common.target, pr_author_login: "author" },
      });
      expect(approvedBody(approval, "green")).toContain(approvedBody(independentReview, "green").trimEnd());
      const result = await runCommand(approval, { author });
      const relay = await runCommand(approval, { author, action: "t3" });
      expect(relay.writes).toEqual([]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.writes).toHaveLength(1);
      const payload = JSON.parse(result.writes[0]!.body);
      expect(approval.binding).toMatchObject({
        substantive_verdict: "REQUEST_CHANGES",
        submitted_event: author === "publisher" ? null : "REQUEST_CHANGES",
      });
      if (author === "publisher") {
        expect(relay.status).not.toBe(0);
        expect(relay.stdout).toBe("");
        expect(result.writes[0]!.arguments).toContain("repos/example/project/issues/35/comments");
        expect(payload).toEqual({ body: approvedBody(approval, "green") });
      } else {
        expect(JSON.parse(relay.stdout).arguments).toMatchObject({
          body: approvedBody(approval, "green"),
          verdict: "request-changes",
        });
        expect(result.writes[0]!.arguments).toContain("repos/example/project/pulls/35/reviews");
        expect(payload.event).toBe("REQUEST_CHANGES");
      }
      expect(payload.body).toMatch(/^📌\n\n❌/);
      expect(payload.body).toContain(
        "> [!CAUTION]\n> Resolve the empty-input failure before merging.",
      );
      expect(payload.body).not.toContain("> [!WARNING]");
    },
  );
});

/** one native GraphQL review-thread page holding the given threads */
function threadPage(
  threads: readonly { id: string; commentIds: readonly number[] }[],
): string {
  const done = { hasNextPage: false, endCursor: null };
  return JSON.stringify({
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            pageInfo: done,
            nodes: threads.map((thread) => ({
              id: thread.id,
              isResolved: false,
              isOutdated: false,
              path: "src/index.ts",
              line: 3,
              comments: {
                pageInfo: done,
                nodes: thread.commentIds.map((databaseId) => ({ databaseId })),
              },
            })),
          },
        },
      },
    },
  });
}

/** fills a blank form with the values of a valid assessment, which may use only the fields the form shows */
function fillForm(form: unknown, values: unknown): unknown {
  if (Array.isArray(form) && Array.isArray(values)) return values.map((value) => fillForm(form[1], value));
  if (form === null || typeof form !== "object" || values === null || typeof values !== "object") return values;
  const given = new Map(Object.entries(values));
  const filled = Object.entries(form)
    .filter(([name]) => given.has(name))
    .map(([name, blank]) => [name, fillForm(blank, given.get(name))] as const);
  expect(filled.map(([name]) => name).sort()).toEqual([...given.keys()].sort());

  return Object.fromEntries(filled);
}

/** commits files on top of a commit, or as the first commit, and returns the new commit */
function commitFiles(
  repository: string,
  parent: string | null,
  files: Readonly<Record<string, string | null>>,
  executable?: string,
): string {
  const git = (...arguments_: string[]): string => {
    const completed = spawnSync("git", ["-C", repository, ...arguments_], { encoding: "utf8" });
    expect(completed.status, completed.stderr).toBe(0);

    return completed.stdout.trim();
  };
  if (parent === null) git("init", "--quiet");
  else git("checkout", "--quiet", "--detach", parent);
  for (const [path, content] of Object.entries(files)) {
    const target = join(repository, path);
    mkdirSync(dirname(target), { recursive: true });
    if (content === null) rmSync(target);
    else writeFileSync(target, content);
    git("add", "--all", "--", path);
  }
  if (executable !== undefined) git("update-index", "--chmod=+x", executable);
  const identity = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false"];
  git(...identity, "commit", "--quiet", "--allow-empty", "--no-verify", "--message", "test: fixture");

  return git("rev-parse", "HEAD");
}

/** reviews a pull request in a temporary repository, moves it, and removes the repository after the check */
async function withMovedReview(
  { assessment, base = {}, executable, head = {}, isLeftBehind = false }: Movement,
  check: (moved: MovedReview) => Promise<void> | void,
): Promise<void> {
  const repository = mkdtempSync(join(tmpdir(), "review-carry-over-spec-"));
  try {
    const changed = { "src/added.ts": "added", "src/sequence.ts": "reviewed" };
    const reviewedBase = commitFiles(repository, null, {
      ".github/workflows/ci.yml": "on: pull_request",
      "src/other.ts": "other",
      "src/sequence.ts": "original",
    });
    const reviewedHead = commitFiles(repository, reviewedBase, changed);
    const currentBase = commitFiles(repository, reviewedBase, base);
    const rebasedHead = commitFiles(repository, isLeftBehind ? reviewedBase : currentBase, changed, executable);
    const currentHead = commitFiles(repository, rebasedHead, head);
    const target = { ...review.target, base_oid: reviewedBase, head_oid: reviewedHead };
    const approval = createReviewPublicationReceipt({ ...review, assessment: { ...review.assessment, ...assessment }, target });
    await check({ approval, current: { base_oid: currentBase, head_oid: currentHead }, repository });
  } finally {
    rmSync(repository, { force: true, recursive: true });
  }
}

/** runs a command to completion without blocking concurrent tests */
async function spawnCommand(
  command: string,
  arguments_: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
): Promise<{ status: number | null; stderr: string; stdout: string }> {
  const child = spawn(command, arguments_, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  const [status] = (await once(child, "close")) as [number | null];

  return { status, stderr, stdout };
}

async function runCommand(
  input: unknown,
  options: RunOptions = {},
): Promise<RunResult> {
  const root = mkdtempSync(join(tmpdir(), "review-publication-spec-"));
  try {
    const approvalPath = join(root, "input.json");
    const parentPath = join(root, "parent.json");
    const recordPath = join(root, "transport.jsonl");
    const executable = join(root, "gh");
    if (options.isMissing !== true)
      writeFileSync(approvalPath, options.rawInput ?? JSON.stringify(input));
    writeFileSync(parentPath, JSON.stringify(options.parent ?? null));
    writeFileSync(
      executable,
      `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const isWrite = args.includes("--input") || args.includes("POST");
const body = isWrite ? readFileSync(0, "utf8") : "";
appendFileSync(process.env.PUBLICATION_RECORD, JSON.stringify({arguments: args, body, operation: isWrite ? "write" : "read"}) + "\\n");
if (isWrite) { process.stdout.write('{"id":91}\\n'); process.exit(0); }
if (Number(process.env.PUBLICATION_METADATA_EXIT)) process.exit(Number(process.env.PUBLICATION_METADATA_EXIT));
if (args.some(arg => arg.endsWith("/branches/main/protection"))) { process.stderr.write(process.env.PUBLICATION_PROTECTION_STATUS === "403" ? "Resource not accessible by integration (HTTP 403)" : "Branch not protected (HTTP 404)"); process.exit(1); }
else if (args.some(arg => arg.endsWith("/branches/main"))) process.stdout.write(JSON.stringify({name: "main", protected: process.env.PUBLICATION_BRANCH_PROTECTED === "true"}));
else if (args.some(arg => arg.includes("/rules/branches/main?")) && process.env.PUBLICATION_RULES_REFUSAL === "plan") { process.stderr.write("gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)"); process.exit(1); }
else if (args.some(arg => arg.includes("/rules/branches/main?")) && process.env.PUBLICATION_RULES_REFUSAL === "forbidden") { process.stderr.write("gh: API rate limit exceeded for installation. (HTTP 403)"); process.exit(1); }
else if (args.some(arg => arg.includes("/rules/branches/main?"))) { const pages = JSON.parse(process.env.PUBLICATION_POLICY_RULES_AFTER_CI && readFileSync(process.env.PUBLICATION_RECORD, "utf8").includes('/check-runs?') ? process.env.PUBLICATION_POLICY_RULES_AFTER_CI : process.env.PUBLICATION_POLICY_RULES); process.stdout.write(JSON.stringify(args.includes("--paginate") && args.includes("--slurp") ? pages : pages[0])); }
else if (args.includes("user")) process.stdout.write(JSON.stringify({login: process.env.PUBLICATION_USER}));
else if (args.some(arg => /actions\\/runs\\/[0-9]+$/.test(arg))) { const runs = JSON.parse(process.env.PUBLICATION_WORKFLOW_RUNS); const id = args.find(arg => /actions\\/runs\\/[0-9]+$/.test(arg)).split("/").at(-1); process.stdout.write(runs[id] ? JSON.stringify(runs[id]) : process.env.PUBLICATION_WORKFLOW_RUN); }
else if (args.some(arg => arg.includes("/issues/35/comments?"))) { const pages = JSON.parse(process.env.PUBLICATION_COMMENT_PAGES); process.stdout.write(JSON.stringify(args.includes("--paginate") && args.includes("--slurp") ? pages : pages[0])); }
else if (args.some(arg => arg.includes("/issues/35/events?"))) { process.stdout.write(process.env.PUBLICATION_PR_EVENTS); process.exit(Number(process.env.PUBLICATION_PR_EVENTS_EXIT)); }
else if (args.some(arg => arg.includes("/check-runs?"))) { process.stdout.write(process.env.PUBLICATION_CHECK_RUNS); process.exit(Number(process.env.PUBLICATION_CHECK_RUNS_EXIT)); }
else if (args.some(arg => arg.includes("/status?"))) { process.stdout.write(process.env.PUBLICATION_STATUSES_BODY || JSON.stringify([{state: "pending", statuses: JSON.parse(process.env.PUBLICATION_STATUSES)}])); process.exit(Number(process.env.PUBLICATION_STATUSES_EXIT)); }
else if (args.some(arg => /pulls\\/36\\/reviews\\/91$/.test(arg))) { process.stderr.write("Not Found (HTTP 404)"); process.exit(1); }
else if (args.some(arg => /reviews\\/91$/.test(arg))) process.stdout.write(process.env.PUBLICATION_REVIEW_AFTER_CI && readFileSync(process.env.PUBLICATION_RECORD, "utf8").includes('/check-runs?') ? process.env.PUBLICATION_REVIEW_AFTER_CI : process.env.PUBLICATION_REVIEW);
else if (args.includes("graphql")) process.stdout.write(process.env.PUBLICATION_THREAD_METADATA);
else if (args.some(arg => /comments\\/81$/.test(arg))) process.stdout.write(JSON.stringify({pull_request_url: "https://api.github.com/repos/example/project/pulls/" + process.env.PUBLICATION_RELATION, issue_url: "https://api.github.com/repos/example/project/issues/" + process.env.PUBLICATION_RELATION}));
else process.stdout.write(process.env.PUBLICATION_METADATA_AFTER_CI && readFileSync(process.env.PUBLICATION_RECORD, "utf8").includes('/check-runs?') ? process.env.PUBLICATION_METADATA_AFTER_CI : process.env.PUBLICATION_METADATA);
`,
      { mode: 0o755 },
    );
    const installedScript = join(
      root,
      "skills/pr/scripts/review-publication.ts",
    );
    if (options.templateMutation !== undefined) {
      cpSync(import.meta.dirname, join(root, "skills/pr/scripts"), { recursive: true });
      cpSync(
        join(import.meta.dirname, "../../../scripts/gh"),
        join(root, "scripts/gh"),
        { recursive: true },
      );
      const templates = join(import.meta.dirname, "../templates");
      cpSync(templates, join(root, "skills/pr/templates"), { recursive: true });
      const templatePath = join(
        root,
        "skills/pr/templates",
        options.templateMutation.name,
      );
      if (options.templateMutation.content === null)
        rmSync(templatePath, { force: true });
      else
        writeFileSync(
          templatePath,
          typeof options.templateMutation.content === "function"
            ? options.templateMutation.content(
                readFileSync(templatePath, "utf8"),
              )
            : options.templateMutation.content,
        );
    }
    const executableScript =
      options.templateMutation === undefined ? scriptPath : installedScript;
    const arguments_ =
      options.action === "checks"
        ? [
            executableScript,
            "checks",
            "--host",
            "github.com",
            "--owner",
            "example",
            "--repo",
            "project",
            "--head",
            options.headOid ?? headOid,
          ]
        : options.action === "approve"
        ? [
            executableScript,
            "approve",
            "--assessment",
            approvalPath,
            ...(options.parent === undefined
              ? []
              : ["--parent-approval", parentPath]),
          ]
        : [
            executableScript,
            options.action ?? "publish",
            "--approval",
            approvalPath,
            ...(options.action === "update" ? ["--review-id", "91"] : []),
          ];
    const env = {
      ...process.env,
      TMPDIR: root,
      REVIEW_PUBLICATION_GH_BIN: executable,
      PUBLICATION_RECORD: recordPath,
      PUBLICATION_STATUSES: JSON.stringify(options.statuses ?? []),
      PUBLICATION_STATUSES_EXIT: String(options.statusesExit ?? 0),
      PUBLICATION_STATUSES_BODY: options.statusesBody ?? "",
      PUBLICATION_PROTECTION_STATUS: String(options.protectionStatus ?? 404),
      PUBLICATION_BRANCH_PROTECTED: String(options.branchProtected ?? false),
      PUBLICATION_RULES_REFUSAL: options.rulesRefusal ?? "",
      PUBLICATION_WORKFLOW_RUN: JSON.stringify(
        options.workflowRun ?? {
          id: 12,
          head_sha: headOid,
          path: ".github/workflows/ci.yml",
          name: "CI",
          event: "pull_request",
        },
      ),
      PUBLICATION_WORKFLOW_RUNS: JSON.stringify(options.workflowRuns ?? {}),
      PUBLICATION_CHECK_RUNS_EXIT: String(options.checkRunsExit ?? 0),
      PUBLICATION_COMMENT_PAGES: JSON.stringify(options.commentPages ?? [[]]),
      PUBLICATION_REVIEW: JSON.stringify(options.existingReview ?? {}),
      PUBLICATION_REVIEW_AFTER_CI: options.reviewAfterCi
        ? JSON.stringify(options.reviewAfterCi)
        : "",
      PUBLICATION_CHECK_RUNS: options.checkRuns ?? checkRunPages(passingRun),
      PUBLICATION_PR_EVENTS: JSON.stringify([options.prEvents ?? []]),
      PUBLICATION_PR_EVENTS_EXIT: String(options.prEventsExit ?? 0),
      PUBLICATION_USER: options.publisher ?? "publisher",
      PUBLICATION_RELATION: String(options.relationPullNumber ?? 35),
      GH_ROUTE: options.route ?? "native",
      PUBLICATION_THREAD_METADATA:
        options.threadMetadata ?? threadPage([{ id: "PRRT_123", commentIds: [80, 81] }]),
      PUBLICATION_POLICY_RULES: JSON.stringify(
        options.policyRulePages ?? [options.policyRules ?? []],
      ),
      PUBLICATION_POLICY_RULES_AFTER_CI: options.policyRulesAfterCi
        ? JSON.stringify([options.policyRulesAfterCi])
        : "",
      PUBLICATION_METADATA_EXIT: String(options.metadataExit ?? 0),
      PUBLICATION_METADATA_AFTER_CI: options.metadataAfterCi ?? "",
      PUBLICATION_METADATA:
        options.metadata ??
        JSON.stringify({
          head: { sha: options.headOid ?? headOid },
          base: {
            sha: options.baseOid ?? baseOid,
            ref: options.baseRef ?? "main",
          },
          user: { login: options.author ?? "author" },
        }),
    };
    const result = await spawnCommand("bun", arguments_, env);
    if (result.status === 0 && options.inspectRelay) {
      const wrapper = await spawnCommand("bun", [...arguments_, "--wrapper"], env);
      expect(wrapper.status).toBe(0);
      const guard = (toolName: string, toolInput: unknown) => {
        const hook = spawnSync("bun", [scriptPath, "guard"], {
          input: JSON.stringify({ toolName, toolInput }), encoding: "utf8",
          env: { ...env, PLUGIN_ROOT: join(import.meta.dirname, "../../..") },
        });
        expect(hook.status).toBe(0);
        return hook.stdout ? JSON.parse(hook.stdout).hookSpecificOutput.permissionDecision : "ignore";
      };
      const call = JSON.parse(result.stdout);
      options.inspectRelay(call, guard, wrapper.stdout);
      env.PUBLICATION_METADATA = JSON.stringify({
        ...JSON.parse(env.PUBLICATION_METADATA), head: { sha: changedOid },
      });
      expect(guard(call.tool, call.arguments)).toBe("deny");
      env.PUBLICATION_METADATA = JSON.stringify({
        ...JSON.parse(env.PUBLICATION_METADATA), head: { sha: headOid },
      });
      writeFileSync(approvalPath, "{}");
      expect(guard(call.tool, call.arguments)).toBe("deny");
    }
    const records: TransportRecord[] = existsSync(recordPath)
      ? readFileSync(recordPath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
    return {
      records,
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
      writes: records.filter((record) => record.operation === "write"),
    };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}
