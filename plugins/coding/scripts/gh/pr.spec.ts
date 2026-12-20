import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { CONTRACT_VERSION, createReviewPublicationReceipt } from "../../skills/pr/scripts/review-publication.ts";
import { detectRoute } from "./detect.ts";
import { SUBCOMMANDS, UNSUPPORTED } from "./pr.ts";
import { parseRepositorySpec } from "./route.ts";
import { cloud, requestBody, restCalls, runScript } from "./spec-harness.ts";

import type { ReviewPublicationReceipt } from "../../skills/pr/scripts/review-publication.ts";
import type { Routes, RunOptions } from "./spec-harness.ts";

const scripts = join(import.meta.dirname, "..");
const head = "1".repeat(40);
const base = "2".repeat(40);
const pull = {
  number: 7,
  html_url: "https://github.com/example/project/pull/7",
  title: "Add widgets",
  body: "Body text",
  state: "open",
  draft: true,
  user: { login: "author" },
  base: { ref: "main", sha: base },
  head: {
    ref: "feat/widgets",
    sha: head,
    repo: {
      name: "project",
      full_name: "example/project",
      node_id: "R_1",
      owner: { login: "example", node_id: "U_1" },
    },
  },
  changed_files: 3,
  additions: 10,
  deletions: 2,
  mergeable_state: "clean",
  created_at: "2026-09-28T10:00:00Z",
  updated_at: "2026-09-28T11:00:00Z",
  closed_at: null,
  merged_at: null,
  merge_commit_sha: "3".repeat(40),
  labels: [{ node_id: "L_1", name: "implementation", description: null, color: "ededed" }],
  assignees: [{ node_id: "U_3", login: "assignee" }],
};
const passingRun = {
  name: "test",
  status: "completed",
  conclusion: "success",
  details_url: "https://github.com/example/project/actions/runs/12/job/34",
  started_at: "2026-09-28T09:58:00Z",
  completed_at: "2026-09-28T10:00:00Z",
};

/** runs the `gh-pr-<argv[0]>.ts` drop-in with the remaining arguments against the fake gh */
function run(argv: readonly string[], options: RunOptions = {}) {
  const [subcommand, ...rest] = argv;
  return runScript(join(scripts, `gh-pr-${subcommand}.ts`), rest, options);
}

const project = "repos/example/project";
const pullRoutes: Routes = {
  [`${project}/pulls/7`]: { body: pull },
  [`${project}/commits/${head}/check-runs`]: { body: { check_runs: [passingRun] } },
  [`${project}/commits/${head}/status`]: { body: { statuses: [] } },
};

const incident = "https://status.example.com/incidents/12";
const evidence = "a".repeat(64);
const identity = (login: string) => ({ agent_id: `${login}-session`, capability: `${login}-capability`, login });
/** an approved independent review of pull request 7 at `head` on `base`, shaped as the review publisher requires */
const assessment = {
  contract_version: CONTRACT_VERSION,
  kind: "review",
  publisher: identity("publisher"),
  reviewer: identity("reviewer"),
  semantic_approval: {
    approved: true,
    evidence_sha256: evidence,
    reviewer_agent_id: "reviewer-session",
    reviewer_capability: "reviewer-capability",
    reviewer_login: "reviewer",
  },
  target: { base_oid: base, base_ref: "main", head_oid: head, host: "github.com", owner: "example", pr_author_login: "author", pull_number: 7, repo: "project" },
  review_context: {
    human_signoff_required: false,
    ci: { expected_checks: [{ name: "test", workflow: ".github/workflows/ci.yml" }], expected_sources_confirmed: true, required_policy_sha256: evidence },
    review_evidence_sha256: evidence,
    zone: "green",
  },
  assessment: {
    alerts: { must_change: null, worth_considering: null, unanchored: null },
    statistics: { files_changed: 1, additions: 4, deletions: 0 },
    previous_reports: [],
    verdict_sentence: "The change is ready to merge.",
    findings: [],
    goal_alignment: "The widget list renders every widget.",
    intent_behavior: "Rendering iterates the full list.",
    limitations: { entries: [], review_complete: true },
    minimality: {
      contract: "Task requirement: render every widget.",
      scope: { result: "within_scope", evidence: "Only the renderer changed." },
      implementation: { result: "minimal", evidence: "One loop replaces the slice." },
      units: [{ location: "src/widgets.ts:4", purpose: "Render every widget.", basis: "Task requirement.", removal_impact: "The last widget would be dropped." }],
    },
    requirements_alignment: "Every widget renders.",
    reuse: "The existing renderer remains the entrypoint.",
    standards: [{
      standard: "universal",
      scans: ["coding:standards/universal/scan.md"],
      rules: [{ id: "GEN-SAFE-04", result: "passes", evidence: null }],
      evidence: "src/widgets.ts:4",
      result: "passes",
    }],
    substantive_verdict: "PASS",
    summary: "The renderer covers the full list.",
    tests: {
      confidence: "convincing",
      execution: { evidence: "widgets.spec.ts passed at the reviewed revision", status: "executed" },
      sensitivity: "Restoring the slice fails the last-widget case.",
    },
    trust_caps: [] as string[],
  },
} as const;

/**
 * creates the approval receipt of a review of pull request 7
 * @param trustCaps - trust caps the review carries
 * @param target - target fields that differ from the reviewed pull request
 * @returns the receipt
 */
function approval(trustCaps: readonly string[] = [], target: Partial<typeof assessment.target> = {}): ReviewPublicationReceipt {
  return createReviewPublicationReceipt({
    ...assessment,
    target: { ...assessment.target, ...target },
    assessment: { ...assessment.assessment, trust_caps: trustCaps },
  });
}

/**
 * writes a receipt where the ready drop-in can read it, removed when the test finishes
 * @param receipt - the approval receipt
 * @returns the file path
 */
function approvalFile(receipt: ReviewPublicationReceipt): string {
  const root = mkdtempSync(join(tmpdir(), "gh-pr-ready-spec-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "approval.json");
  writeFileSync(path, JSON.stringify(receipt));
  return path;
}

/**
 * the review GitHub returns for one posted CI variant of a receipt
 * @param receipt - the approval receipt
 * @param variant - the CI variant whose approved body was posted
 * @param overrides - fields that differ from the posted review
 * @returns the REST review
 */
function postedReview(receipt: ReviewPublicationReceipt, variant: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const payload = receipt.ci_variants![variant as keyof NonNullable<ReviewPublicationReceipt["ci_variants"]>].payload_utf8_base64;
  const { body } = JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as { body: string };
  return { id: 9, user: { login: "publisher" }, commit_id: head, state: "COMMENTED", body, ...overrides };
}

/** what one ready run finds on GitHub besides its posted review */
interface ReadyOptions {
  readonly env?: Record<string, string>;
  /** fields of pull request 7 that differ */
  readonly pull?: Record<string, unknown>;
  /** reviews posted beside review 9 */
  readonly reviews?: readonly Record<string, unknown>[];
  /** the check runs on the reviewed head */
  readonly runs?: readonly Record<string, unknown>[];
  /** the Actions workflow runs behind those check runs */
  readonly workflows?: Routes;
}

/**
 * runs the ready drop-in for pull request 7 with a posted review
 * @param receipt - the approval receipt the command names
 * @param review - the review GitHub lists as review 9
 * @param flags - flags after the evidence
 * @param options - route, pull-request, review, and CI overrides
 * @returns the run
 */
function ready(receipt: ReviewPublicationReceipt, review: Record<string, unknown>, flags: readonly string[] = [], options: ReadyOptions = {}) {
  return run(["ready", "7", "--repo", "example/project", "--approval", approvalFile(receipt), "--review-id", "9", ...flags], {
    env: options.env,
    routes: {
      ...pullRoutes,
      [`${project}/pulls/7`]: { body: { ...pull, ...options.pull } },
      [`${project}/${receipt.binding.submitted_event === null ? "issues/7/comments" : "pulls/7/reviews"}`]: { body: [review, ...(options.reviews ?? [])] },
      [`${project}/commits/${head}/check-runs`]: { body: { check_runs: options.runs ?? [passingRun] } },
      [`${project}/pulls/7/ccr/`]: { body: {} },
      ...options.workflows,
    },
  });
}

/**
 * a run of the `test` job in Actions workflow run `runId`, started at `startedAt`
 * @param runId - the workflow run
 * @param id - the check run
 * @param conclusion - how the job ended
 * @param startedAt - when it started
 * @returns the check run
 */
function jobRun(runId: number, id: number, conclusion: string, startedAt: string): Record<string, unknown> {
  const link = `https://github.com/example/project/actions/runs/${runId}/job/${id}`;
  return { ...passingRun, id, conclusion, details_url: link, html_url: link, started_at: startedAt, completed_at: startedAt };
}

/**
 * the Actions workflow runs `jobRun` links to, each running the Quality workflow
 * @param events - the triggering event of each workflow run, by run id
 * @returns their REST routes
 */
function workflowRoutes(events: Readonly<Record<number, string>>): Routes {
  return Object.fromEntries(
    Object.entries(events).map(([runId, event]) => [
      `${project}/actions/runs/${runId}`,
      { body: { id: Number(runId), path: ".github/workflows/quality.yml@refs/pull/7/merge", event } },
    ]),
  );
}

describe("fn:detectRoute", () => {
  it.each([
    [{}, "native"],
    [{ CLAUDE_CODE_REMOTE: "true" }, "rest"],
    [{ CLAUDE_CODE_REMOTE: "false" }, "native"],
    [{ CLAUDE_CODE_REMOTE: "true", GH_ROUTE: "native" }, "native"],
    [{ GH_ROUTE: "rest" }, "rest"],
  ] as const)("should route %j as %s", (env, expected) => {
    expect(detectRoute(env)).toBe(expected);
  });
});

describe("cmd:gh-pr-<subcommand>", () => {
  it("should ship one drop-in per REST subcommand and none for an unsupported one", () => {
    // gh-pr-threads.ts has no `gh pr` counterpart and serves itself
    const dropIns = readdirSync(scripts)
      .map((name) => /^gh-pr-([a-z-]+)\.ts$/u.exec(name)?.[1])
      .filter((name) => name !== undefined && name !== "threads")
      .sort();
    expect(dropIns).toEqual(Object.keys(SUBCOMMANDS).sort());
    expect(dropIns.filter((name) => name in UNSUPPORTED)).toEqual([]);
  });

  it("should pass every argument through to gh unchanged outside a cloud session", () => {
    const argv = ["view", "7", "--json", "number", "--repo", "example/project"];
    const result = run(argv, { nativeExit: 5 });
    expect(result.calls).toEqual([{ args: ["pr", ...argv], stdin: "" }]);
    expect(result.stdout).toBe(`native pr ${argv.join(" ")}\n`);
    expect(result.status).toBe(5);
  });

  it("should project REST fields onto gh's --json names in a cloud session", () => {
    const result = run(
      [
        "view",
        "7",
        "--repo",
        "example/project",
        "--json",
        "number,state,isDraft,headRefOid,baseRefOid,headRepositoryOwner,mergeStateStatus,statusCheckRollup",
      ],
      { env: cloud, routes: pullRoutes },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      number: 7,
      state: "OPEN",
      isDraft: true,
      headRefOid: head,
      baseRefOid: base,
      headRepositoryOwner: { id: "U_1", login: "example" },
      mergeStateStatus: "CLEAN",
      statusCheckRollup: [
        {
          __typename: "CheckRun",
          name: "test",
          status: "COMPLETED",
          conclusion: "SUCCESS",
          startedAt: "2026-09-28T09:58:00Z",
          completedAt: "2026-09-28T10:00:00Z",
          detailsUrl: passingRun.details_url,
        },
      ],
    });
    expect(result.calls.some((call) => call.args.includes("graphql"))).toBe(false);
  });

  it("should report a merged pull request as MERGED", () => {
    const result = run(["view", "7", "-R", "example/project", "--json", "state", "-q", ".state"], {
      env: cloud,
      routes: { [`${project}/pulls/7`]: { body: { ...pull, state: "closed", merged_at: "2026-09-29T00:00:00Z" } } },
    });
    expect(result.stdout).toBe("MERGED\n");
  });

  it("should project timestamps, merge details, labels and assignees", () => {
    const merged = { ...pull, state: "closed", closed_at: "2026-09-29T00:00:00Z", merged_at: "2026-09-29T00:00:00Z", merged_by: { login: "merger" } };
    const result = run(
      ["view", "7", "--repo", "example/project", "--json", "createdAt,updatedAt,closed,closedAt,mergedAt,mergedBy,mergeCommit,labels,assignees"],
      { env: cloud, routes: { [`${project}/pulls/7`]: { body: merged } } },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      createdAt: "2026-09-28T10:00:00Z",
      updatedAt: "2026-09-28T11:00:00Z",
      closed: true,
      closedAt: "2026-09-29T00:00:00Z",
      mergedAt: "2026-09-29T00:00:00Z",
      mergedBy: { login: "merger" },
      mergeCommit: { oid: "3".repeat(40) },
      labels: [{ id: "L_1", name: "implementation", description: "", color: "ededed" }],
      assignees: [{ id: "U_3", login: "assignee" }],
    });
  });

  it("should leave the merge commit null on an unmerged pull request", () => {
    const result = run(["view", "7", "--repo", "example/project", "--json", "mergeCommit,mergedAt,closed"], {
      env: cloud,
      routes: pullRoutes,
    });
    expect(JSON.parse(result.stdout)).toEqual({ mergeCommit: null, mergedAt: null, closed: false });
  });

  it("should list the accepted flags for --help without calling GitHub", () => {
    const result = run(["list", "--help"], { env: cloud });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("usage: gh-pr-list.ts");
    expect(result.stdout).toContain("-s, --state <value>");
    expect(result.stdout).toContain("-R, --repo <value>");
    expect(result.calls).toEqual([]);
  });

  it("should post a plain comment on a pull request as an issue comment", () => {
    const result = run(["comment", "7", "--repo", "example/project", "--body", "Rebased onto main."], {
      env: cloud,
      routes: {
        ...pullRoutes,
        [`${project}/issues/7/comments`]: { body: { html_url: "https://github.com/example/project/pull/7#issuecomment-1" } },
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("https://github.com/example/project/pull/7#issuecomment-1\n");
    expect(restCalls(result)).toEqual([`GET ${project}/pulls/7`, `POST ${project}/issues/7/comments`]);
    expect(JSON.parse(result.calls.at(-1)!.stdin)).toEqual({ body: "Rebased onto main." });
  });

  it.each([
    ["cloud", cloud],
    ["native", {}],
  ] as const)("should refuse a review verdict before calling GitHub on the %s route", (_, env) => {
    const result = run(["comment", "7", "--repo", "example/project", "--body", "Approved, ship it."], { env });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("review verdict");
    expect(result.calls).toEqual([]);
  });

  it("should pass a plain comment to gh pr comment on the native route", () => {
    const result = run(["comment", "7", "--repo", "example/project", "--body-file", "-"], {
      stdin: "Rebased onto main.",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      { args: ["pr", "comment", "7", "--repo", "example/project", "--body-file", "-"], stdin: "Rebased onto main." },
    ]);
  });

  it("should require exactly one comment body source", () => {
    const result = run(["comment", "7", "--repo", "example/project"], { env: cloud });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("exactly one of --body or --body-file");
  });

  it("should select a pull request by its head branch in any fork, preferring an open one", () => {
    const fork = { ...pull, number: 8, head: { ...pull.head, repo: { ...pull.head.repo, owner: { login: "contributor", node_id: "U_2" } } } };
    const result = run(["view", "feat/widgets", "--repo", "example/project", "--json", "number"], {
      env: cloud,
      routes: {
        [`${project}/pulls?state=open`]: { body: [{ ...pull, number: 5, head: { ...pull.head, ref: "other" } }, fork] },
      },
    });
    expect(JSON.parse(result.stdout)).toEqual({ number: 8 });
    expect(restCalls(result)).toEqual([`GET ${project}/pulls?state=open&per_page=100&page=1`]);
  });

  it("should fall back to a closed pull request when no open one has the head branch", () => {
    const result = run(["view", "example:feat/widgets", "--repo", "example/project", "--json", "number"], {
      env: cloud,
      routes: {
        [`${project}/pulls?state=open`]: { body: [] },
        [`${project}/pulls?state=all`]: { body: [{ ...pull, number: 6, state: "closed" }] },
      },
    });
    expect(JSON.parse(result.stdout)).toEqual({ number: 6 });
    expect(restCalls(result)).toEqual([
      `GET ${project}/pulls?state=open&head=example%3Afeat%2Fwidgets&per_page=100&page=1`,
      `GET ${project}/pulls?state=all&head=example%3Afeat%2Fwidgets&per_page=100&page=1`,
    ]);
  });

  it("should list by head branch in any fork and state with the requested fields", () => {
    const result = run(
      ["list", "--repo", "example/project", "--head", "feat/widgets", "--state", "all", "--json", "number,headRepositoryOwner"],
      { env: cloud, routes: { [`${project}/pulls?`]: { body: [{ ...pull, number: 5, head: { ...pull.head, ref: "other" } }, pull] } } },
    );
    expect(JSON.parse(result.stdout)).toEqual([
      { number: 7, headRepositoryOwner: { id: "U_1", login: "example" } },
    ]);
    expect(restCalls(result)).toEqual([`GET ${project}/pulls?state=all&per_page=100&page=1`]);
  });

  it("should print merged pull requests as MERGED like gh", () => {
    const merged = { ...pull, state: "closed", merged_at: "2026-09-29T10:00:00Z" };
    const result = run(["list", "--repo", "example/project", "--state", "all"], {
      env: cloud,
      routes: { [`${project}/pulls?`]: { body: [merged, { ...pull, number: 8, state: "closed" }] } },
    });
    expect(result.stdout).toBe("7\tAdd widgets\tfeat/widgets\tMERGED\n8\tAdd widgets\tfeat/widgets\tCLOSED\n");
  });

  it("should stop reading pages once --limit pull requests are found", () => {
    const page = Array.from({ length: 100 }, (_, index) => ({ ...pull, number: index + 1 }));
    const result = run(["list", "--repo", "example/project", "--limit", "100", "--json", "number"], {
      env: cloud,
      routes: { [`${project}/pulls?`]: { body: page } },
    });
    expect(JSON.parse(result.stdout)).toHaveLength(100);
    expect(restCalls(result)).toEqual([`GET ${project}/pulls?state=open&per_page=100&page=1`]);
  });

  it("should create a draft pull request from a stdin body and print its URL", () => {
    const result = run(
      ["create", "--repo", "example/project", "--draft", "--title", "Add widgets", "--body-file", "-", "--base", "main", "--head", "example:feat/widgets"],
      { env: cloud, stdin: "Body from stdin", routes: { [`${project}/pulls`]: { body: pull } } },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(`${pull.html_url}\n`);
    const call = result.calls.find((entry) => entry.args.includes("POST"))!;
    expect(JSON.parse(call.stdin)).toEqual({
      title: "Add widgets",
      body: "Body from stdin",
      base: "main",
      head: "example:feat/widgets",
      draft: true,
    });
  });

  it("should create a draft through REST when no draft flag is given", () => {
    const result = run(["create", "--repo", "example/project", "--title", "Add widgets", "--base", "main", "--head", "feat/widgets"], {
      env: cloud,
      routes: { [`${project}/pulls`]: { body: pull } },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(requestBody(result, `POST ${project}/pulls`)).toMatchObject({ draft: true });
  });

  it("should open a ready pull request through REST only for a named hotfix incident and the user's words", () => {
    const result = run(
      ["create", "--repo", "example/project", "--title", "Fix outage", "--base", "main", "--head", "fix/outage", "--hotfix-incident", incident, "--user-words", "Ship the outage fix now"],
      { env: cloud, routes: { [`${project}/pulls`]: { body: pull } } },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(requestBody(result, `POST ${project}/pulls`)).toMatchObject({ draft: false });
    expect(result.stdout).toBe(`${pull.html_url}\n`);
    expect(result.stderr).toContain(incident);
    expect(result.stderr).toContain('"Ship the outage fix now"');
  });

  it.each([
    [["--fill", "--label", "bug", "--label", "urgent"], ["--fill", "--label", "bug", "--label", "urgent"]],
    [["--title", "t", "--draft=false"], ["--title", "t"]],
    [["-t", "-d", "-d"], ["-t", "-d"]],
  ])("should always pass --draft to gh on the native route for %j", (argv, kept) => {
    const result = run(["create", ...argv, "--repo", "example/project"], { nativeExit: 4 });
    expect(result.calls).toEqual([{ args: ["pr", "create", ...kept, "--repo", "example/project", "--draft"], stdin: "" }]);
    expect(result.status).toBe(4);
  });

  it("should open a ready pull request through gh without the hotfix flags for a named incident and the user's words", () => {
    const result = run(["create", "--title", "Fix outage", "--hotfix-incident", incident, "--user-words", "Ship it now", "--repo", "example/project"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([{ args: ["pr", "create", "--title", "Fix outage", "--repo", "example/project"], stdin: "" }]);
    expect(result.stderr).toContain(incident);
    expect(result.stderr).toContain('"Ship it now"');
  });

  it.each([
    [["--draft", "--hotfix-incident", incident, "--user-words", "Ship it"], "--draft"],
    [["--hotfix-incident", "INC-12", "--user-words", "Ship it"], "incident URL"],
    [["--hotfix-incident", "http://status.example.com/incidents/12", "--user-words", "Ship it"], "incident URL"],
    [["--hotfix-incident", incident], "--user-words"],
    [["--hotfix-incident", incident, "--user-words", " "], "--user-words"],
    [["--user-words", "Ship it"], "--hotfix-incident"],
  ])("should refuse create %j before any call", (argv, message) => {
    for (const env of [{}, cloud]) {
      const result = run(["create", "--title", "Fix outage", ...argv, "--repo", "example/project"], { env });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.calls).toEqual([]);
    }
  });

  it("should edit the base through REST", () => {
    const result = run(["edit", "7", "--repo", "example/project", "--base", "develop"], {
      env: cloud,
      routes: pullRoutes,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(restCalls(result)).toEqual([`GET ${project}/pulls/7`, `PATCH ${project}/pulls/7`]);
    expect(JSON.parse(result.calls.at(-1)!.stdin)).toEqual({ base: "develop" });
  });

  it("should return a pull request to draft through the cloud proxy route without evidence", () => {
    const result = run(["ready", "7", "--undo", "--repo", "example/project"], {
      env: cloud,
      routes: { ...pullRoutes, [`${project}/pulls/7/ccr/`]: { body: {} } },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(restCalls(result)).toEqual([`GET ${project}/pulls/7`, `POST ${project}/pulls/7/ccr/convert_to_draft`]);
  });

  it("should return a pull request to draft through gh on the native route without evidence", () => {
    const result = run(["ready", "7", "--undo", "--repo", "example/project"], { nativeExit: 4 });
    expect(result.calls).toEqual([{ args: ["pr", "ready", "7", "--repo", "example/project", "--undo"], stdin: "" }]);
    expect(result.status).toBe(4);
  });

  it.each(["green", "not_run", "no_checks"])("should mark a pull request ready once its posted %s review passed", (variant) => {
    const receipt = approval();
    const result = ready(receipt, postedReview(receipt, variant), [], { env: cloud });
    expect(result.status, result.stderr).toBe(0);
    expect(restCalls(result).at(-1)).toBe(`POST ${project}/pulls/7/ccr/ready_for_review`);
  });

  it("should accept only the publisher's exact passing conversation review on a self-authored PR", () => {
    const receipt = approval([], { pr_author_login: "Publisher" });
    const { id, user, body } = postedReview(receipt, "green");
    const options = { env: cloud, pull: { user: { login: "publisher" } } };
    const result = ready(receipt, { id, user, body }, [], options);
    expect(result.status, result.stderr).toBe(0);
    expect(restCalls(result)).toContain(`GET ${project}/issues/7/comments?per_page=100`);
    expect(restCalls(result).some((call) => call.includes("/reviews"))).toBe(false);
    for (const change of [{ id: 10 }, { user: { login: "other" } }, { body: `edited ${body}` }]) {
      const refused = ready(receipt, { id, user, body, ...change }, [], options);
      expect(refused.status).not.toBe(0);
      expect(restCalls(refused)).not.toContain(`POST ${project}/pulls/7/ccr/ready_for_review`);
    }
  });

  it("should mark the verified pull request ready through gh on the native route", () => {
    const receipt = approval();
    const result = ready(receipt, postedReview(receipt, "green"));
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.at(-1)).toEqual({ args: ["pr", "ready", pull.html_url], stdin: "" });
  });

  it.each([
    ["a review posted while CI was red", (receipt: ReviewPublicationReceipt) => postedReview(receipt, "red"), {}, "approved passing"],
    ["a review posted while CI was pending", (receipt: ReviewPublicationReceipt) => postedReview(receipt, "pending"), {}, "approved passing"],
    ["an edited review body", (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green", { body: "LGTM" }), {}, "approved passing"],
    ["a review of another commit", (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green", { commit_id: "3".repeat(40) }), {}, "current head"],
    ["a review by another account", (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green", { user: { login: "intruder" } }), {}, "publisher"],
    ["a head that moved after review", (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green"), { head: { ...pull.head, sha: "3".repeat(40) } }, "current head"],
    ["a base that moved after review", (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green"), { base: { ref: "main", sha: "3".repeat(40) } }, "current head"],
    ["a closed pull request", (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green"), { state: "closed" }, "open"],
  ])("should refuse readiness on %s", (_, review, pullOverrides, message) => {
    const receipt = approval();
    for (const env of [{}, cloud]) {
      const result = ready(receipt, review(receipt), [], { env, pull: pullOverrides });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.calls.filter((entry) => entry.args[0] !== "api" || entry.args.includes("POST"))).toEqual([]);
    }
  });

  it("should refuse a review of another pull request", () => {
    const receipt = approval([], { pull_number: 8 });
    const result = ready(receipt, postedReview(receipt, "green"), [], { env: cloud });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("pull request");
    expect(restCalls(result).filter((call) => call.startsWith("POST"))).toEqual([]);
  });

  it("should refuse a tampered approval receipt", () => {
    const receipt = { ...approval(), payload_sha256: "b".repeat(64) };
    const result = ready(receipt, postedReview(approval(), "green"), [], { env: cloud });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("receipt");
    expect(result.calls).toEqual([]);
  });

  it("should mark a capped review ready only when the command quotes the user accepting every cap", () => {
    const receipt = approval(["spec-unreadable"]);
    const refused = ready(receipt, postedReview(receipt, "green"), [], { env: cloud });
    const accepted = ready(
      receipt,
      postedReview(receipt, "green"),
      ["--accept-trust-cap", "spec-unreadable", "--user-words", "Vouch for them"],
      { env: cloud },
    );
    expect([refused.status, accepted.status]).toEqual([1, 0]);
    expect(refused.stderr).toContain("--accept-trust-cap spec-unreadable");
    expect(restCalls(accepted).at(-1)).toBe(`POST ${project}/pulls/7/ccr/ready_for_review`);
    expect(accepted.stderr).toContain('"Vouch for them"');
  });

  it.each([
    ["a dismissed review", [], (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green", { state: "DISMISSED" }), "dismissed"],
    ["a review still pending submission", [], (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green", { state: "PENDING" }), "pending"],
    [
      "a review the publisher superseded on the same head",
      [{ id: 10, user: { login: "Publisher" }, commit_id: head, state: "CHANGES_REQUESTED", body: "Needs work" }],
      (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green"),
      "superseded",
    ],
    ["a review that is not posted on the pull request", [], (receipt: ReviewPublicationReceipt) => postedReview(receipt, "green", { id: 11 }), "not posted"],
  ])("should refuse readiness on %s", (_, reviews, review, message) => {
    const receipt = approval();
    const result = ready(receipt, review(receipt), [], { env: cloud, reviews });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(restCalls(result).filter((call) => call.startsWith("POST"))).toEqual([]);
  });

  it("should mark ready when later reviews are by another account, of another commit, or the publisher's thread replies", () => {
    const receipt = approval();
    const reviews = [
      { id: 10, user: { login: "someone" }, commit_id: head, state: "CHANGES_REQUESTED", body: "Needs work" },
      { id: 11, user: { login: "publisher" }, commit_id: "3".repeat(40), state: "CHANGES_REQUESTED", body: "Old head" },
      // a reply in a review thread is posted as an empty-bodied review of its own
      { id: 12, user: { login: "publisher" }, commit_id: head, state: "COMMENTED", body: "" },
    ];
    const result = ready(receipt, postedReview(receipt, "green"), [], { env: cloud, reviews });
    expect(result.status, result.stderr).toBe(0);
  });

  it("should refuse a receipt whose review requests changes", () => {
    const receipt = createReviewPublicationReceipt({
      ...assessment,
      assessment: {
        ...assessment.assessment,
        substantive_verdict: "REQUEST_CHANGES",
        verdict_sentence: "The change needs work.",
        alerts: { must_change: null, worth_considering: null, unanchored: "One finding has no anchor." },
        findings: [
          { id: "F1", priority: "P1", kind: null, path: null, line: null, side: null, start_line: null, subject: null, title: "Drops the last widget", body: "The slice drops it.", evidence: "src/widgets.ts:4" },
        ],
      },
    } as never);
    const result = ready(receipt, { id: 9, user: { login: "publisher" }, commit_id: head, state: "CHANGES_REQUESTED", body: "Needs work" }, [], { env: cloud });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not a passing independent review");
    expect(result.calls).toEqual([]);
  });

  it("should refuse a capped review that requests changes even when the user accepts its cap", () => {
    const receipt = createReviewPublicationReceipt({
      ...assessment,
      assessment: {
        ...assessment.assessment,
        substantive_verdict: "REQUEST_CHANGES",
        verdict_sentence: "The change needs work.",
        alerts: { must_change: null, worth_considering: null, unanchored: "One finding has no anchor." },
        findings: [
          { id: "F1", priority: "P1", kind: null, path: null, line: null, side: null, start_line: null, subject: null, title: "Drops the last widget", body: "The slice drops it.", evidence: "src/widgets.ts:4" },
        ],
        trust_caps: ["spec-unreadable"],
      },
    } as never);
    const result = ready(
      receipt,
      { id: 9, user: { login: "publisher" }, commit_id: head, state: "CHANGES_REQUESTED", body: "Needs work" },
      ["--accept-trust-cap", "spec-unreadable", "--user-words", "Ship it anyway"],
      { env: cloud },
    );
    expect(receipt.binding.submitted_event).toBe("REQUEST_CHANGES");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not a passing independent review");
    expect(result.calls).toEqual([]);
  });

  it.each([
    ["failed", { conclusion: "failure" }, "green"],
    ["cancelled", { conclusion: "cancelled" }, "not_run"],
    ["timed out", { conclusion: "timed_out" }, "no_checks"],
  ])("should refuse readiness while a check at the head %s", (_, run, variant) => {
    const receipt = approval();
    const result = ready(receipt, postedReview(receipt, variant), [], { env: cloud, runs: [{ ...passingRun, ...run }] });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("red");
    expect(restCalls(result).filter((call) => call.startsWith("POST"))).toEqual([]);
  });

  it.each([
    ["a newer workflow run", 11],
    ["a rerun attempt", 12],
  ] as const)("should mark ready when %s replaced a cancelled run that then succeeded", (_, cancelledRunId) => {
    const receipt = approval();
    const result = ready(receipt, postedReview(receipt, "green"), [], {
      env: cloud,
      runs: [jobRun(cancelledRunId, 33, "cancelled", "2026-09-28T09:00:00Z"), jobRun(12, 34, "success", "2026-09-28T09:05:00Z")],
      workflows: workflowRoutes({ 11: "pull_request", 12: "pull_request" }),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(restCalls(result).at(-1)).toBe(`POST ${project}/pulls/7/ccr/ready_for_review`);
  });

  it.each([
    ["the newest run is cancelled after an older success", "cancelled", "success", "pull_request"],
    ["the newest run fails after an older success", "failure", "success", "pull_request"],
    ["a cancelled pull_request run has only a push run beside it", "success", "cancelled", "push"],
  ] as const)("should refuse readiness when %s", (_, newest, older, newestEvent) => {
    const receipt = approval();
    const result = ready(receipt, postedReview(receipt, "green"), [], {
      env: cloud,
      runs: [jobRun(11, 33, older, "2026-09-28T09:00:00Z"), jobRun(12, 34, newest, "2026-09-28T09:05:00Z")],
      workflows: workflowRoutes({ 11: "pull_request", 12: newestEvent }),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("red");
    expect(restCalls(result).filter((call) => call.startsWith("POST"))).toEqual([]);
  });

  it.each([
    ["green", 1],
    ["no_checks", 1],
    ["not_run", 0],
  ])("should allow pending CI after a posted %s review only when it saw CI not run", (variant, status) => {
    const receipt = approval();
    const result = ready(receipt, postedReview(receipt, variant), [], {
      env: cloud,
      runs: [{ ...passingRun, status: "queued", conclusion: null, completed_at: null }],
    });
    expect(result.status, result.stderr).toBe(status);
    if (status === 1) expect(result.stderr).toContain("still running");
  });

  it.each([
    ["an accepted cap without the user's words", ["spec-unreadable"], ["--accept-trust-cap", "spec-unreadable"], "--user-words"],
    ["an accepted cap the review does not carry", [], ["--accept-trust-cap", "partial-review", "--user-words", "Ship it"], "partial-review"],
    ["an accepted red-CI cap", ["ci-red"], ["--accept-trust-cap", "ci-red", "--user-words", "Ignore CI"], "ci-red"],
    ["the user's words without an exception", [], ["--user-words", "Ship it"], "--user-words"],
    ["an unreviewed transition that also names a review", [], ["--unreviewed", "--user-words", "Ship it"], "--unreviewed"],
  ])("should refuse %s", (_, caps, flags, message) => {
    const receipt = approval(caps);
    const result = ready(receipt, postedReview(receipt, "green"), flags, { env: cloud });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(restCalls(result).filter((call) => call.startsWith("POST"))).toEqual([]);
  });

  it("should mark an unreviewed pull request ready only with the user's words", () => {
    const routes = { ...pullRoutes, [`${project}/pulls/7/ccr/`]: { body: {} } };
    const refused = run(["ready", "7", "--repo", "example/project", "--unreviewed"], { env: cloud, routes });
    const accepted = run(["ready", "7", "--repo", "example/project", "--unreviewed", "--user-words", "Mark it ready without review"], {
      env: cloud,
      routes,
    });
    expect([refused.status, accepted.status]).toEqual([1, 0]);
    expect(refused.calls).toEqual([]);
    expect(restCalls(accepted)).toEqual([`GET ${project}/pulls/7`, `POST ${project}/pulls/7/ccr/ready_for_review`]);
    expect(accepted.stderr).toContain('"Mark it ready without review"');
  });

  it.each([
    [[], "--approval"],
    [["--approval", "approval.json"], "--review-id"],
    [["--undo", "--unreviewed", "--user-words", "Ship it"], "--undo"],
  ])("should refuse ready %j before any call", (flags, message) => {
    for (const env of [{}, cloud]) {
      const result = run(["ready", "7", "--repo", "example/project", ...flags], { env, routes: pullRoutes });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.calls).toEqual([]);
    }
  });

  it("should merge with the selected method and keep the branch", () => {
    const result = run(["merge", "7", "--repo", "example/project", "--squash", "--delete-branch=false"], {
      env: cloud,
      routes: { ...pullRoutes, [`${project}/pulls/7/merge`]: { body: { merged: true } } },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(restCalls(result)).toEqual([`GET ${project}/pulls/7`, `PUT ${project}/pulls/7/merge`]);
    expect(JSON.parse(result.calls.at(-1)!.stdin)).toEqual({ merge_method: "squash" });
  });

  it.each([["--delete-branch"], ["-d"]])("should refuse merge %s before any write", (flag) => {
    const result = run(["merge", "7", "--squash", flag, "--repo", "example/project"], { env: cloud, routes: pullRoutes });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(UNSUPPORTED["--delete-branch"]);
    expect(result.calls).toEqual([]);
  });

  it.each([["--force"], ["--force=true"]])("should close through gh on the native route without passing %s on", (flag) => {
    const result = run(["close", "7", flag, "--repo", "example/project", "-c", "Peeled into its layers."], { nativeExit: 4 });
    expect(result.calls).toEqual([
      { args: ["pr", "close", "7", "--repo", "example/project", "--comment", "Peeled into its layers."], stdin: "" },
    ]);
    expect(result.status).toBe(4);
  });

  it("should close the pull request the arguments name when a comment value reads like --force", () => {
    const result = run(["close", "-c", "--force", "7", "--repo", "example/project"]);
    expect(result.calls).toEqual([
      { args: ["pr", "close", "7", "--repo", "example/project", "--comment", "--force"], stdin: "" },
    ]);
  });

  it("should post the closing comment, then close the pull request through REST", () => {
    const result = run(["close", "7", "--repo", "example/project", "--comment", "Peeled into its layers.", "--force"], {
      env: cloud,
      routes: { ...pullRoutes, [`${project}/issues/7/comments`]: { body: {} } },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(restCalls(result)).toEqual([
      `GET ${project}/pulls/7`,
      `POST ${project}/issues/7/comments`,
      `PATCH ${project}/pulls/7`,
    ]);
    expect(requestBody(result, `POST ${project}/issues/7/comments`)).toEqual({ body: "Peeled into its layers." });
    expect(requestBody(result, `PATCH ${project}/pulls/7`)).toEqual({ state: "closed" });
  });

  it("should refuse close --delete-branch through REST before any write", () => {
    const result = run(["close", "7", "--delete-branch", "--repo", "example/project"], { env: cloud, routes: pullRoutes });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(UNSUPPORTED["--delete-branch"]);
    expect(result.calls).toEqual([]);
  });

  it.each([
    [passingRun, 0],
    [{ ...passingRun, conclusion: "failure" }, 1],
    [{ ...passingRun, status: "in_progress", conclusion: null, completed_at: null }, 8],
  ] as const)("should exit like gh pr checks for %j", (checkRun, exit) => {
    const result = run(["checks", "7", "--repo", "example/project"], {
      env: cloud,
      routes: { ...pullRoutes, [`${project}/commits/${head}/check-runs`]: { body: { check_runs: [checkRun] } } },
    });
    expect(result.status).toBe(exit);
  });

  it("should list only the replacement when a newer run replaced a cancelled one, like gh pr checks", () => {
    const result = run(["checks", "7", "--repo", "example/project"], {
      env: cloud,
      routes: {
        ...pullRoutes,
        [`${project}/commits/${head}/check-runs`]: {
          body: { check_runs: [jobRun(11, 33, "cancelled", "2026-09-28T09:00:00Z"), jobRun(12, 34, "success", "2026-09-28T09:05:00Z")] },
        },
        ...workflowRoutes({ 11: "pull_request", 12: "pull_request" }),
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("test\tpass\thttps://github.com/example/project/actions/runs/12/job/34\n");
  });

  it.each([
    [["view", "7", "--web"], "--web"],
    [["checks", "7", "--json", "name"], "--json"],
    [["create", "--title", "Add widgets", "--body", "text"], "--body"],
  ])("should refuse %j by naming %s instead of ignoring it", (argv, flag) => {
    const result = run([...argv, "--repo", "example/project"], { env: cloud });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(flag);
    expect(result.calls).toEqual([]);
  });

  it("should refuse a --json field the REST route cannot produce", () => {
    const result = run(["view", "7", "--repo", "example/project", "--json", "reviewDecision"], {
      env: cloud,
      routes: pullRoutes,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("reviewDecision");
  });

});

describe("fn:parseRepositorySpec", () => {
  it.each([
    ["https://x-access-token:secret@github.com/example/project.git", "github.com"],
    ["ssh://git@ghe.example.com:2222/example/project.git", "ghe.example.com"],
    ["git@github.com:example/project.git", "github.com"],
    ["ghe.example.com/example/project", "ghe.example.com"],
  ])("should drop credentials and ports from %s", (spec, host) => {
    expect(parseRepositorySpec(spec)).toEqual({ host, owner: "example", repo: "project" });
  });
});
