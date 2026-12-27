#!/usr/bin/env bun

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  actionsRunId,
  checkFromRun,
  checkFromStatus,
  latestCheckRuns,
  workflowRunsToRead,
} from "../../../scripts/gh/checks.ts";
import { detectRoute } from "../../../scripts/gh/detect.ts";
import {
  ASSIGNMENT,
  asksForHelp,
  hookEnvelope,
  hookHarness,
  LAUNCHERS,
  parseShellWords,
  SHELL_COMMAND_FLAG,
  unwrapCommand,
} from "../../../scripts/gh/guard.ts";
import { REVIEW_LANGUAGE_PATTERN } from "../../../scripts/gh/review-language.ts";
import { readShellScript, UNKNOWN } from "../../../scripts/gh/shell.ts";
import { listReviewThreads, threadResolutionRequest } from "../../../scripts/gh/threads.ts";

import type { GuardDecision } from "../../../scripts/gh/guard.ts";
import type { ResolvedWord, ShellCommand, ShellScript } from "../../../scripts/gh/shell.ts";

type JsonObject = Record<string, unknown>;
type PublicationKind =
  "discussion-reply" | "review" | "review-supplement" | "status";
type ReviewEvent = "COMMENT" | "REQUEST_CHANGES";
/**
 * `not_run` means no CI result exists for the head: every run of some expected
 * check was skipped, as a draft-gated job is, or none is expected and no check
 * on the head passed
 */
const CI_STATES = ["pending", "green", "red", "not_run"] as const;
type CiState = (typeof CI_STATES)[number];
/**
 * one approved review body per CI state, plus `no_checks`, the `not_run` body
 * for a head with no check at all, which has no skipped check to name
 */
const CI_VARIANTS = [...CI_STATES, "no_checks"] as const;
type CiVariant = (typeof CI_VARIANTS)[number];
/** variants a posted native review may still leave once CI starts or finishes */
const OPEN_CI_VARIANTS = ["pending", "not_run", "no_checks"] as const;
type TrustCap =
  "ci-red" | "partial-review" | "spec-unreadable" | "tests-unconvincing";
/**
 * the closing marker of a self-authored conversation review: its head, base, and assessment digest, which change
 * only when a new review replaces the comment's body, never on a CI update of the same review
 */
export const CONVERSATION_REVIEW_MARKER = /\n<!-- independent-review [a-f0-9]{40} [a-f0-9]{40} [a-f0-9]{64} -->$/u;

interface PublicationTarget {
  readonly base_oid: string;
  readonly base_ref: string;
  readonly head_oid: string;
  readonly host: string;
  readonly owner: string;
  readonly pr_author_login: string;
  readonly pull_number: number;
  readonly repo: string;
}

interface PublicationIdentity {
  readonly agent_id: string;
  readonly capability: string;
  readonly login: string;
}

interface SemanticApproval {
  readonly approved: true;
  readonly evidence_sha256: string;
  readonly reviewer_agent_id: string;
  readonly reviewer_capability: string;
  readonly reviewer_login: string;
}

interface ReviewFinding {
  readonly body: string;
  readonly evidence: string;
  readonly id: string;
  readonly kind: "chore" | "note" | "praise" | "question" | "thought" | null;
  readonly line: number | null;
  readonly path: string | null;
  readonly priority: "P0" | "P1" | "P2" | "P3" | "P4" | null;
  readonly side: "LEFT" | "RIGHT" | null;
  readonly start_line: number | null;
  readonly subject: string | null;
  readonly title: string;
}

interface ReviewAssessment {
  readonly alerts: {
    readonly must_change: string | null;
    readonly unanchored: string | null;
    readonly worth_considering: string | null;
  };
  readonly findings: readonly ReviewFinding[];
  readonly goal_alignment: string;
  readonly intent_behavior: string;
  readonly limitations: {
    readonly entries: readonly {
      readonly path: string;
      readonly reason: string;
    }[];
    readonly review_complete: boolean;
  };
  readonly minimality: {
    readonly contract: string | null;
    readonly implementation: {
      readonly evidence: string;
      readonly result: "minimal" | "removable" | "unverified";
    };
    readonly scope: {
      readonly evidence: string;
      readonly result: "within_scope" | "extra_scope" | "unverified";
    };
    readonly units: readonly {
      readonly basis: string | null;
      readonly location: string;
      readonly purpose: string;
      readonly removal_impact: string | null;
    }[];
  };
  readonly previous_reports: readonly {
    readonly evidence: string;
    readonly label: string;
    readonly url: string;
    readonly verdict: "does_not_apply" | "fixed" | "still_applies";
  }[];
  readonly requirements_alignment: string;
  readonly reuse: string;
  readonly standards: readonly StandardAssessment[];
  readonly substantive_verdict: "PASS" | "REQUEST_CHANGES";
  readonly statistics: {
    readonly additions: number;
    readonly deletions: number;
    readonly files_changed: number;
  };
  readonly summary: string;
  readonly tests: {
    readonly confidence: "convincing" | "unconvincing";
    readonly execution:
      | { readonly evidence: string; readonly status: "executed" | "failed" }
      | {
          readonly status: "waived";
          readonly waiver: {
            readonly authorized_by: string;
            readonly reason: string;
            readonly scope: string;
          };
        };
    readonly sensitivity: string;
  };
  readonly trust_caps: readonly TrustCap[];
  readonly verdict_sentence: string;
}

interface StandardAssessment {
  readonly evidence: string;
  readonly result: "not-applicable" | "passes" | "violates";
  readonly rules: readonly {
    readonly evidence: string | null;
    readonly id: string;
    readonly result: "passes" | "violates";
  }[];
  readonly scans: readonly string[];
  readonly standard: string;
}

interface ReviewTemplates {
  readonly inline: string;
  readonly markers: Readonly<Record<ReviewMarker, string>>;
  readonly overall: string;
  readonly sha256: {
    readonly inline_review: string;
    readonly overall_review: string;
  };
}

interface TemplateBlock {
  readonly fields: readonly string[];
  readonly rows: readonly Readonly<Record<string, string>>[];
}

type ReviewMarker =
  | "P0"
  | "P1"
  | "P2"
  | "P3"
  | "P4"
  | "chore"
  | "note"
  | "praise"
  | "question"
  | "thought";

interface CommonAssessment {
  readonly contract_version: typeof CONTRACT_VERSION;
  readonly kind: PublicationKind;
  readonly publisher: PublicationIdentity;
  readonly reviewer: PublicationIdentity;
  readonly semantic_approval: SemanticApproval;
  readonly target: PublicationTarget;
}

interface ReviewPublicationAssessment extends CommonAssessment {
  readonly assessment: ReviewAssessment;
  readonly review_context: {
    readonly ci: {
      readonly expected_checks: readonly ExpectedCiCheck[];
      readonly expected_sources_confirmed: boolean;
      readonly required_policy_sha256: string;
    };
    readonly human_signoff_required: boolean;
    readonly review_evidence_sha256: string;
    readonly zone: "black" | "green" | "red" | "yellow";
  };
  readonly kind: "review";
}

interface ExpectedCiCheck {
  readonly name: string;
  readonly workflow?: string;
  readonly link_prefix?: string;
  readonly app_id?: number;
}

interface ReviewSupplementAssessment extends CommonAssessment {
  readonly finding_ids: readonly string[];
  readonly kind: "review-supplement";
}

interface StatusAssessment extends CommonAssessment {
  readonly kind: "status";
  readonly status:
    | "merge-fix-published"
    | "review-blocked"
    | "review-complete"
    | "review-in-progress"
    | "review-started";
}

interface DiscussionReplyAssessment extends CommonAssessment {
  readonly body: string | null;
  readonly classification: {
    readonly contains_overall_assessment: false;
    readonly contains_verdict: false;
  };
  readonly comment_id: number | null;
  readonly kind: "discussion-reply";
  readonly operation:
    "reply-inline" | "reply-issue" | "resolve-thread" | "unresolve-thread";
  /** any comment in the thread a resolve/unresolve operation targets */
  readonly thread_comment_id: number | null;
}

type PublicationAssessment =
  | DiscussionReplyAssessment
  | ReviewPublicationAssessment
  | ReviewSupplementAssessment
  | StatusAssessment;

/** exact, deterministic evidence consumed by the publication-only command */
export interface ReviewPublicationReceipt {
  readonly approved_assessment: PublicationAssessment;
  readonly assessment_sha256: string;
  readonly binding: {
    readonly base_oid: string;
    readonly base_ref: string;
    readonly head_oid: string;
    readonly host: string;
    readonly inline_anchors_sha256: string;
    readonly owner: string;
    readonly pr_author_login: string;
    readonly publisher_agent_id: string;
    readonly publisher_capability: string;
    readonly publisher_login: string;
    readonly pull_number: number;
    readonly repo: string;
    readonly reviewer_agent_id: string;
    readonly reviewer_capability: string;
    readonly reviewer_login: string;
    readonly submitted_event: ReviewEvent | null;
    readonly substantive_verdict: "PASS" | "REQUEST_CHANGES" | null;
    readonly template_sha256: ReviewTemplates["sha256"] | null;
    readonly trust_caps: readonly TrustCap[];
  };
  readonly contract_version: typeof CONTRACT_VERSION;
  readonly ci_variants: Readonly<
    Record<
      CiVariant,
      {
        readonly payload_sha256: string;
        readonly payload_utf8_base64: string;
      }
    >
  > | null;
  readonly kind: PublicationKind;
  readonly parent_approval: ReviewPublicationReceipt | null;
  readonly payload_sha256: string;
  readonly payload_utf8_base64: string;
  readonly receipt_version: typeof RECEIPT_VERSION;
  readonly semantic_approval: SemanticApproval;
}

/** hook classifier result for one shell command */
export type ReviewWriteGuardDecision = GuardDecision;

interface PublicationRequest {
  readonly arguments_: readonly string[];
  readonly bytes: Buffer;
}

interface PublishOptions {
  readonly t3?: boolean;
  readonly dryRun?: boolean;
  readonly executable?: string;
}

export const CONTRACT_VERSION = "coding-pr-review-publication/v5" as const;
export const RECEIPT_VERSION = 4 as const;

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const OID_PATTERN = /^[0-9a-f]{40}$/;
const LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const HOST_PATTERN = /^[A-Za-z0-9.-]+$/;
const OWNER_PATTERN = /^[A-Za-z0-9_.-]+$/;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const RULE_ID_PATTERN = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{2}$/;
const SCAN_PATH_PATTERN =
  /^(?:[a-z][a-z0-9-]*:)?(?:\S*\/)?standards\/[a-z0-9][a-z0-9-]*\/scan\.md$/;
const TRUST_CAPS = new Set<TrustCap>([
  "ci-red",
  "partial-review",
  "spec-unreadable",
  "tests-unconvincing",
]);
const STATUS_TEXT: Readonly<Record<StatusAssessment["status"], string>> = {
  "merge-fix-published":
    "A merge-time fix was published; merging awaits explicit user approval.",
  "review-blocked": "Review is blocked pending new revision-bound evidence.",
  "review-complete":
    "Independent review is complete; see the published assessment for the verdict.",
  "review-in-progress": "Independent review is in progress.",
  "review-started": "Independent review has started.",
};
// a shell variable once quotes are removed: `$NAME`, `${NAME}`, or a
// single-level `${NAME…}` parameter form
const SHELL_VARIABLE = String.raw`\$(?:\w+|\{[^}]*\})`;
// an id slot holds the digits, or shell variables that expand to them or to the rest of them
const PROTECTED_ID = String.raw`(?:\d+|\d*(?:${SHELL_VARIABLE})+)`;
// the {owner}/{repo} slot holds two segments or one shell variable standing for
// both, such as `$GITHUB_REPOSITORY`
const PROTECTED_REPOSITORY = String.raw`(?:[^/]+/[^/]+|${SHELL_VARIABLE})`;
const PROTECTED_REST_PATTERN = new RegExp(
  String.raw`^(?:repos/REPOSITORY|repositories/ID)/pulls/(?:ID/(?:comments(?:/ID/replies)?|reviews(?:/ID(?:/events|/dismissals)?)?|ccr/comments/ID/(?:un)?resolve)|comments/ID|reviews/ID)(?:\?.*)?$`
    .replace("REPOSITORY", PROTECTED_REPOSITORY)
    .replaceAll("ID", PROTECTED_ID),
);
// a route that becomes a protected one when each unknown segment takes the
// right value, such as `repos/o/r/pulls/1/$KIND`
const POSSIBLE_REST_PATTERN = new RegExp(
  String.raw`^(?:repos/REPOSITORY|repositories/ID)/(?:pulls|ANY)/(?:ID/(?:(?:comments|ANY)(?:/ID/(?:replies|ANY))?|(?:reviews|ANY)(?:/ID(?:/(?:events|dismissals|ANY))?)?|ccr/comments/ID/(?:(?:un)?resolve|ANY))|(?:comments|reviews|ANY)/ID)(?:\?.*)?$`
    .replace("REPOSITORY", PROTECTED_REPOSITORY)
    .replaceAll("ID", PROTECTED_ID)
    .replaceAll("ANY", String.raw`[^/?]*${SHELL_VARIABLE}[^/?]*`),
);
// a character no route holds, left where the reader took a value for another one than the shell does
const UNREADABLE_PATH_PATTERN = /[^\w./:{}$@~-]/;
/** the path segments that name a review, a review comment or an action on one */
const REVIEW_RESOURCES = new Set(["comments", "reviews", "replies", "events", "dismissals", "ccr", "resolve", "unresolve"]);
// a path the server resolves to another one than it spells
const IRREGULAR_PATH_PATTERN = /\/\.{0,2}\/|%[\da-f]{2}/i;
// issue comments (addComment, updateIssueComment, deleteIssueComment) are
// deliberately unguarded so issue triage can publish; a pull-request target is
// accepted and writes its conversation comments (see review-publishing.md,
// "Guarded routes and limits")
const PROTECTED_GRAPHQL_PATTERN =
  /\b(?:addPullRequestReview|addPullRequestReviewComment|addPullRequestReviewThread|addPullRequestReviewThreadReply|deletePullRequestReview|deletePullRequestReviewComment|dismissPullRequestReview|resolveReviewThread|submitPullRequestReview|unresolveReviewThread|updatePullRequestReview|updatePullRequestReviewComment)\b/;
// each word named gh is classified as a possible gh invocation, and each may
// scan the rest of the command; a command with more is refused, not classified
const MAX_GH_CANDIDATES = 8;
const UNCLASSIFIABLE_WRITE =
  "the command shows a GitHub write but could not be classified safely";
// text that writes when a gh call takes it as its unknown arguments
const WRITE_ARGUMENT_PATTERN =
  /\bpr\s+(?:comment|review)\b|\bmutation\b|\b(?:POST|PATCH|PUT|DELETE)\b|-[fF][\s="']*\w+=|--(?:(?:raw-)?field|input|body(?:-file)?|approve|request-changes)\b/;
// text that sends a request body or names a writing method in a shell call,
// a client library or an argument list
const WRITE_REQUEST_PATTERN =
  /\b(?:POST|PATCH|PUT|DELETE)\b|(?:^| )(?:-X|--method|--request)[ =]*(?!GET\b)\S|\bmethod[ =:]+(?:post|patch|put|delete)\b|\.(?:post|patch|put|delete)\(|(?:^| )-[fF] ?(?:[rbfuRBFU]{1,2} )?\w+=|(?:^| )--(?:raw-field|field|input)\b|\bRequest\([^)]{0,200}\bdata\b/;
const TRANSFER_BODY_PATTERN = / (?:-d|-F|--(?:data|json|form|post|body))/;
// a protected route, or one whose last part a template fills in
const REVIEW_ROUTE_PATTERN =
  /\bpulls\/(?:comments|reviews)\b|\bpulls\/.{1,60}?\/(?:comments|reviews|ccr)\b|\bpulls\/[^ /]+\/[^ /]*[${%]/;

const modulePath = fileURLToPath(import.meta.url);
const defaultPluginRoot = resolve(dirname(modulePath), "../../..");
const templateDirectory = resolve(dirname(modulePath), "../templates");

/**
 * validates an independent assessment and creates its exact publication receipt
 * @param input untrusted assessment JSON
 * @param parentApproval required only for a review supplement
 * @returns deterministic approval evidence and exact outgoing bytes
 */
export function createReviewPublicationReceipt(
  input: unknown,
  parentApproval?: unknown,
): ReviewPublicationReceipt {
  const assessment = parseAssessment(input);
  const parent =
    assessment.kind === "review-supplement"
      ? validateReviewPublicationReceipt(parentApproval)
      : null;
  if (assessment.kind !== "review-supplement" && parentApproval !== undefined) {
    throw new Error("parent approval is valid only for a review supplement");
  }
  const templates =
    assessment.kind === "review" || assessment.kind === "review-supplement"
      ? loadReviewTemplates()
      : null;
  const publication = renderPublication(assessment, parent, templates);
  const payloadBytes = Buffer.from(
    `${JSON.stringify(publication.body)}\n`,
    "utf8",
  );
  const review = assessment.kind === "review" ? assessment : null;
  const ciVariants =
    review === null
      ? null
      : (Object.fromEntries(
          CI_VARIANTS.map((state) => {
            const variant = renderReview(review, templates!, state);
            const bytes = Buffer.from(
              `${JSON.stringify(variant.body)}\n`,
              "utf8",
            );
            return [
              state,
              {
                payload_sha256: hashBytes(bytes),
                payload_utf8_base64: bytes.toString("base64"),
              },
            ];
          }),
        ) as ReviewPublicationReceipt["ci_variants"]);
  return {
    approved_assessment: assessment,
    assessment_sha256: hashJson(assessment),
    binding: {
      base_oid: assessment.target.base_oid,
      base_ref: assessment.target.base_ref,
      head_oid: assessment.target.head_oid,
      host: assessment.target.host,
      inline_anchors_sha256: hashJson(
        review?.assessment.findings.map((finding) => ({
          id: finding.id,
          line: finding.line,
          path: finding.path,
          side: finding.side,
          start_line: finding.start_line,
        })) ?? [],
      ),
      owner: assessment.target.owner,
      pr_author_login: assessment.target.pr_author_login,
      publisher_agent_id: assessment.publisher.agent_id,
      publisher_capability: assessment.publisher.capability,
      publisher_login: assessment.publisher.login,
      pull_number: assessment.target.pull_number,
      repo: assessment.target.repo,
      reviewer_agent_id: assessment.reviewer.agent_id,
      reviewer_capability: assessment.reviewer.capability,
      reviewer_login: assessment.reviewer.login,
      submitted_event: publication.submittedEvent,
      substantive_verdict: publication.substantiveVerdict,
      template_sha256: templates?.sha256 ?? null,
      trust_caps: publication.trustCaps,
    },
    contract_version: CONTRACT_VERSION,
    ci_variants: ciVariants,
    kind: assessment.kind,
    parent_approval: parent,
    payload_sha256: hashBytes(payloadBytes),
    payload_utf8_base64: payloadBytes.toString("base64"),
    receipt_version: RECEIPT_VERSION,
    semantic_approval: assessment.semantic_approval,
  };
}

/**
 * reconstructs a receipt from its assessment and rejects changed bindings or bytes
 * @param input untrusted approval JSON
 * @returns the fully validated approval
 */
export function validateReviewPublicationReceipt(
  input: unknown,
): ReviewPublicationReceipt {
  const receipt = objectValue(input, "review publication receipt");
  const regenerated = createReviewPublicationReceipt(
    receipt.approved_assessment,
    receipt.parent_approval === null ? undefined : receipt.parent_approval,
  );
  if (canonicalJson(receipt) !== canonicalJson(regenerated)) {
    throw new Error(
      "review publication receipt is malformed, mutated, or stale",
    );
  }
  return regenerated;
}

/**
 * classifies a shell command before execution and denies supported raw review writes
 * @param command exact command string supplied to the shell tool
 * @param pluginRoot resolved coding plugin root
 * @returns allow, deny, or unrelated decision
 */
export function classifyReviewPublicationCommand(
  command: string,
  pluginRoot = defaultPluginRoot,
): ReviewWriteGuardDecision {
  const expectedScript = normalize(
    resolve(pluginRoot, "skills/pr/scripts/review-publication.ts"),
  );
  const isSuspect = looksLikeReviewWrite(command);
  let words: readonly string[] | null;
  try {
    words = unwrapCommand(parseShellWords(command));
  } catch {
    words = null;
  }
  // a compound command is read only when its text names a review route
  const protectedWrite =
    isSuspect || words?.some((word) => isGh(word) || basename(word) === PR_COMMENT_SCRIPT)
      ? classifyShellText(command, isSuspect)
      : null;
  if (protectedWrite !== null) {
    return {
      decision: "deny",
      reason: `Review publication blocked before GitHub write: ${protectedWrite}. Use coding:pr's canonical review-publication approval and publisher.`,
    };
  }
  if (words !== null && isCanonicalPublisher(words, expectedScript)) {
    return {
      decision: "allow",
      reason:
        "Review publication is delegated to the revision-bound canonical publisher.",
    };
  }
  return { decision: "ignore", reason: "unrelated command" };
}

/**
 * revalidates a receipt and live PR metadata immediately before one exact GitHub write
 * @param receipt validated publication evidence
 * @param options injectable transport and dry-run behavior
 * @returns GitHub response text, the exact dry-run body, or a T3 call without dispatch
 */
export function publishReviewPublication(
  receipt: ReviewPublicationReceipt,
  options: PublishOptions = {},
): string {
  const validated = validateReviewPublicationReceipt(receipt);
  const executable =
    options.executable ?? process.env.REVIEW_PUBLICATION_GH_BIN ?? "gh";
  const target = validated.approved_assessment.target;
  const repository = `${target.owner}/${target.repo}`;
  const surface = runGitHubRead(executable, [
    "api",
    "--hostname",
    target.host,
    `repos/${repository}/pulls/${target.pull_number}`,
  ]);
  const liveHead = stringValue(
    pathValue(surface, ["head", "sha"]),
    "live head OID",
  );
  const liveBase = stringValue(
    pathValue(surface, ["base", "sha"]),
    "live base OID",
  );
  const liveBaseRef = stringValue(
    pathValue(surface, ["base", "ref"]),
    "live base ref",
  );
  const liveAuthor = stringValue(
    pathValue(surface, ["user", "login"]),
    "live PR author",
  );
  if (
    liveHead !== target.head_oid ||
    liveBase !== target.base_oid ||
    liveBaseRef !== target.base_ref ||
    liveAuthor.toLowerCase() !== target.pr_author_login.toLowerCase()
  ) {
    throw new Error(
      "review publication refused: reviewed head/base or PR author changed",
    );
  }
  const currentUser = runGitHubRead(executable, [
    "api",
    "--hostname",
    target.host,
    "user",
  ]);
  const livePublisher = stringValue(currentUser.login, "live publisher login");
  if (
    livePublisher.toLowerCase() !==
    validated.binding.publisher_login.toLowerCase()
  ) {
    throw new Error("review publication refused: publisher identity changed");
  }
  validateLiveSelfReview(validated, liveAuthor);
  validateLiveDiscussionTarget(validated, executable);
  const ciVariant =
    validated.kind === "review" ? readLiveCiVariant(validated, executable) : null;
  if (ciVariant !== null) {
    assertLiveReviewTarget(validated, executable);
    assertLiveRequiredPolicy(validated, executable);
  }
  const variant = ciVariant === null ? null : validated.ci_variants?.[ciVariant];
  if (ciVariant !== null && variant === undefined) {
    throw new Error("approved CI review variant is missing");
  }
  const selected =
    variant === null
      ? validated
      : {
          ...validated,
          payload_sha256: variant!.payload_sha256,
          payload_utf8_base64: variant!.payload_utf8_base64,
        };
  if (options.t3) return canonicalJson(t3Call(selected, executable));
  const request = publicationRequest(selected, executable);
  if (options.dryRun === true) return request.bytes.toString("utf8");
  const completed = spawnSync(executable, request.arguments_, {
    encoding: "utf8",
    input: request.bytes,
  });
  if (completed.status !== 0) {
    throw new Error(
      `review publication write failed: ${completed.stderr.trim() || completed.stdout.trim() || `exit ${completed.status}`}`,
    );
  }
  if (ciVariant !== null) {
    const response = objectValue(
      JSON.parse(completed.stdout) as unknown,
      "published review response",
    );
    return `${JSON.stringify({
      ci_state: ciStateOf(ciVariant),
      review_id: positiveInteger(response.id, "published review ID"),
      review: response,
    })}\n`;
  }
  return completed.stdout;
}

/** Updates only the body of a previously submitted, exact-revision review. */
export function updateReviewPublication(
  receipt: ReviewPublicationReceipt,
  reviewId: number,
  options: PublishOptions = {},
): string {
  const validated = validateReviewPublicationReceipt(receipt);
  if (
    validated.kind !== "review" ||
    !Number.isSafeInteger(reviewId) ||
    reviewId < 1
  ) {
    throw new Error("a positive review ID and review receipt are required");
  }
  const executable =
    options.executable ?? process.env.REVIEW_PUBLICATION_GH_BIN ?? "gh";
  const target = validated.approved_assessment.target;
  const repository = `${target.owner}/${target.repo}`;
  assertLiveReviewTarget(validated, executable);
  const currentUser = runGitHubRead(executable, [
    "api",
    "--hostname",
    target.host,
    "user",
  ]);
  if (
    loginValue(currentUser.login, "live publisher login").toLowerCase() !==
    validated.binding.publisher_login.toLowerCase()
  ) {
    throw new Error("review update refused: publisher identity changed");
  }
  const conversation = validated.binding.submitted_event === null;
  const endpoint = conversation
    ? `repos/${repository}/issues/comments/${reviewId}`
    : `repos/${repository}/pulls/${target.pull_number}/reviews/${reviewId}`;
  const readPosted = (): JsonObject => {
    if (!conversation) return runGitHubRead(executable, ["api", "--hostname", target.host, endpoint]);
    const comment = findConversationReview(validated, executable);
    if (!comment) throw new Error("review update refused: missing conversation review");
    return comment;
  };
  const liveReview = readPosted();
  if (
    positiveInteger(liveReview.id, "live review ID") !== reviewId ||
    loginValue(
      pathValue(liveReview, ["user", "login"]),
      "live review author",
    ).toLowerCase() !== validated.binding.publisher_login.toLowerCase() ||
    (!conversation && oidValue(liveReview.commit_id, "live review commit") !== target.head_oid)
  ) {
    throw new Error(
      "review update refused: review ID, author, or revision differs",
    );
  }
  const currentBody = stringValue(liveReview.body, "live review body");
  const variants = validated.ci_variants!;
  const bodies = Object.fromEntries(
    CI_VARIANTS.map((state) => [
      state,
      stringValue(
        JSON.parse(
          Buffer.from(variants[state].payload_utf8_base64, "base64").toString(
            "utf8",
          ),
        ).body,
        "approved review body",
      ),
    ]),
  ) as Record<CiVariant, string>;
  const postedVariant = (conversation ? CI_VARIANTS : OPEN_CI_VARIANTS).find((state) => bodies[state] === currentBody);
  if (postedVariant === undefined) {
    throw new Error(
      "review update refused: current body is not an approved pending or not-run variant",
    );
  }
  const ciVariant = readLiveCiVariant(validated, executable);
  if (ciVariant === postedVariant)
    return `${JSON.stringify({
      ci_state: ciStateOf(ciVariant),
      waiting: ({
        pending: "Hosted CI is still running; waiting for its result.",
        not_run: "Hosted CI has not run; waiting for it to start.",
        no_checks: "No hosted checks have run on this head.",
      } as Partial<Record<CiVariant, string>>)[ciVariant],
    })}\n`;
  assertLiveReviewTarget(validated, executable);
  assertLiveRequiredPolicy(validated, executable);
  const afterPollReview = readPosted();
  if (
    positiveInteger(afterPollReview.id, "live review ID") !== reviewId ||
    loginValue(
      pathValue(afterPollReview, ["user", "login"]),
      "live review author",
    ).toLowerCase() !== validated.binding.publisher_login.toLowerCase() ||
    (!conversation && oidValue(afterPollReview.commit_id, "live review commit") !== target.head_oid) ||
    stringValue(afterPollReview.body, "live review body") !== currentBody
  ) {
    throw new Error("review update refused: review identity or body changed after CI lookup");
  }
  const bytes = Buffer.from(
    `${JSON.stringify({ body: bodies[ciVariant] })}\n`,
    "utf8",
  );
  if (options.dryRun === true) return bytes.toString("utf8");
  const completed = spawnSync(
    executable,
    [
      "api",
      "--hostname",
      target.host,
      "--method",
      conversation ? "PATCH" : "PUT",
      endpoint,
      "--input",
      "-",
    ],
    {
      encoding: "utf8",
      input: bytes,
    },
  );
  if (completed.status !== 0) {
    throw new Error(
      `review update failed: ${completed.stderr.trim() || completed.stdout.trim() || `exit ${completed.status}`}`,
    );
  }
  const response = objectValue(
    JSON.parse(completed.stdout) as unknown,
    "updated review response",
  );
  return `${JSON.stringify({
    ci_state: ciStateOf(ciVariant),
    review_id: positiveInteger(response.id, "updated review ID"),
    review: response,
  })}\n`;
}

function assertLiveReviewTarget(
  receipt: ReviewPublicationReceipt,
  executable: string,
): void {
  const target = receipt.approved_assessment.target;
  const live = runGitHubRead(executable, [
    "api",
    "--hostname",
    target.host,
    `repos/${target.owner}/${target.repo}/pulls/${target.pull_number}`,
  ]);
  if (
    pathValue(live, ["head", "sha"]) !== target.head_oid ||
    pathValue(live, ["base", "sha"]) !== target.base_oid ||
    pathValue(live, ["base", "ref"]) !== target.base_ref ||
    String(pathValue(live, ["user", "login"])).toLowerCase() !==
      target.pr_author_login.toLowerCase()
  ) {
    throw new Error(
      "review update refused: reviewed head/base or PR author changed",
    );
  }
}

function readLiveRequiredPolicyHash(
  executable: string,
  target: Pick<PublicationTarget, "host" | "owner" | "repo" | "base_ref">,
): string {
  const branch = encodeURIComponent(target.base_ref);
  const root = `repos/${target.owner}/${target.repo}`;
  const protection = runGitHubPolicyRead(
    executable,
    target.host,
    `${root}/branches/${branch}/protection`,
    { isUnprotectedAllowed: true },
  );
  if (protection !== null) objectValue(protection, "branch protection policy");
  const rulePages = arrayValue(
    runGitHubPolicyRead(
      executable,
      target.host,
      `${root}/rules/branches/${branch}?per_page=100`,
      { shouldPaginate: true, planGatedValue: [] },
    ),
    "effective branch rule pages",
  );
  const rules = rulePages.flatMap((page) => arrayValue(page, "effective branch rules"));
  return hashJson({
    protection,
    rules: [...rules].sort((left, right) =>
      canonicalJson(left).localeCompare(canonicalJson(right))),
  });
}

function assertLiveRequiredPolicy(
  receipt: ReviewPublicationReceipt,
  executable: string,
): void {
  const assessment = receipt.approved_assessment as ReviewPublicationAssessment;
  if (readLiveRequiredPolicyHash(executable, assessment.target) !==
      assessment.review_context.ci.required_policy_sha256)
    throw new Error("CI lookup refused: required-check policy changed after review approval");
}

/** options for one required-check policy read */
interface PolicyReadOptions {
  /** reads a missing or unreadable protection on an unprotected branch as null */
  isUnprotectedAllowed?: boolean;
  /** follows every page and returns them as one array of pages */
  shouldPaginate?: boolean;
  /** the value to return when the repository's plan refuses the endpoint */
  planGatedValue?: unknown;
}

function runGitHubPolicyRead(
  executable: string,
  host: string,
  endpoint: string,
  options: PolicyReadOptions = {},
): unknown {
  const { isUnprotectedAllowed = false, shouldPaginate = false, planGatedValue } = options;
  const arguments_ = shouldPaginate
    ? ["api", "--hostname", host, "--method", "GET", "--paginate", "--slurp", endpoint]
    : ["api", "--hostname", host, endpoint];
  const completed = spawnSync(executable, arguments_, { encoding: "utf8" });
  if (completed.status !== 0) {
    if (isUnprotectedAllowed && completed.stderr.includes("Branch not protected (HTTP 404)"))
      return null;
    // an integration token without administration read gets 403 here; the
    // branch's public `protected` flag proves the same absence the 404 does,
    // while a protected branch whose rules stay unreadable still refuses
    if (
      isUnprotectedAllowed &&
      completed.stderr.includes("(HTTP 403)") &&
      isBranchUnprotected(executable, host, endpoint.replace(/\/protection$/u, ""))
    )
      return null;
    // GitHub Free offers no branch rules on a private repository, so its
    // rules API refuses with an upgrade notice where no rule can exist
    if (
      planGatedValue !== undefined &&
      completed.stderr.includes("(HTTP 403)") &&
      completed.stderr.includes("Upgrade to GitHub Pro")
    )
      return planGatedValue;
    throw new Error(
      `required-check policy lookup failed: ${completed.stderr.trim() || completed.stdout.trim() || `exit ${completed.status}`}`,
    );
  }
  try {
    return JSON.parse(completed.stdout) as unknown;
  } catch {
    throw new Error("required-check policy lookup returned malformed JSON");
  }
}

function isBranchUnprotected(
  executable: string,
  host: string,
  branchEndpoint: string,
): boolean {
  try {
    return runGitHubRead(executable, ["api", "--hostname", host, branchEndpoint]).protected === false;
  } catch {
    return false;
  }
}

/** the CI state a reported variant stands for */
function ciStateOf(variant: CiVariant): CiState {
  return variant === "no_checks" ? "not_run" : variant;
}

/** the approved review variant the head's live CI selects */
function readLiveCiVariant(
  receipt: ReviewPublicationReceipt,
  executable: string,
): CiVariant {
  const target = receipt.approved_assessment.target;
  const context = (receipt.approved_assessment as ReviewPublicationAssessment)
    .review_context.ci;
  assertLiveRequiredPolicy(receipt, executable);
  const runs = readLiveCheckRuns(executable, target);
  const checks = readLiveCiChecks(executable, target, runs);
  let pending = false;
  for (const check of checks) {
    const bucket = stringValue(check.bucket, "CI bucket").toLowerCase();
    const state = stringValue(check.state, "CI state").toLowerCase();
    if (
      [
        "fail",
        "failure",
        "cancel",
        "cancelled",
        "timed_out",
        "timed-out",
      ].includes(bucket) ||
      [
        "fail",
        "failure",
        "cancel",
        "cancelled",
        "timed_out",
        "timed-out",
      ].includes(state)
    )
      return "red";
    if (
      !["pass", "success", "skipping", "skipped"].includes(bucket) ||
      ![
        "pass",
        "success",
        "skipping",
        "skipped",
        "completed",
      ].includes(state) ||
      !check.completedAt
    )
      pending = true;
  }
  // completion time of the newest skip of each expected check that only ever
  // ran as skipped on this head: such a check has not run, so it is not green
  const skippedAt: string[] = [];
  for (const expected of context.expected_checks) {
    if (expected.app_id !== undefined && expected.app_id !== -1) {
      const matchingRuns = runs.filter((run) => {
        const app = objectValue(run.app, "CI check app");
        return (
          matchesExpectedCheckName(
            expected.name,
            stringValue(run.name, "CI check run name"),
          ) &&
          run.head_sha === target.head_oid &&
          app.id === expected.app_id
        );
      });
      if (matchingRuns.length === 0) {
        pending = true;
        continue;
      }
      for (const run of matchingRuns) {
        const status = stringValue(run.status, "CI check run status").toLowerCase();
        const conclusion = run.conclusion === null
          ? null
          : stringValue(run.conclusion, "CI check run conclusion").toLowerCase();
        if (
          status === "completed" &&
          conclusion !== null &&
          ["failure", "cancelled", "timed_out", "action_required"].includes(conclusion)
        ) return "red";
        if (
          status !== "completed" ||
          !run.completed_at ||
          conclusion === null ||
          !["success", "skipped"].includes(conclusion)
        ) pending = true;
      }
      if (
        matchingRuns.every(
          (run) => typeof run.conclusion === "string" && run.conclusion.toLowerCase() === "skipped",
        )
      )
        skippedAt.push(latestCompletion(matchingRuns.map((run) => run.completed_at)));
      continue;
    }
    const matchingChecks = checks.filter((check) => {
      const name = stringValue(check.name, "CI check name");
      return (
        matchesExpectedCheckName(expected.name, name) &&
        (expected.workflow === undefined ||
          checkMatchesWorkflowPath(check, expected.workflow, target, executable)) &&
        (expected.link_prefix === undefined ||
          (typeof check.link === "string" &&
            matchesCiLinkSource(expected.link_prefix, check.link)))
      );
    });
    if (matchingChecks.length === 0) pending = true;
    else if (matchingChecks.every((check) => check.state === "SKIPPED"))
      skippedAt.push(latestCompletion(matchingChecks.map((check) => check.completedAt)));
  }
  if (pending) return "pending";
  // with no expected check left unresolved, a head on which nothing passed has
  // not run: no check at all, as when the workflow path-ignores every changed
  // file, or only skipped checks, which follow the expected-skip rule below
  if (skippedAt.length === 0 && !checks.some((check) => check.bucket === "pass")) {
    if (checks.length === 0) return "no_checks";
    skippedAt.push(latestCompletion(checks.map((check) => check.completedAt)));
  }
  if (skippedAt.length === 0) return "green";
  // leaving draft starts the checks a draft skips, so a skip recorded before
  // that transition is superseded by a run GitHub may not have listed yet
  const readyAt = readReadyForReviewAt(executable, target);
  return readyAt !== null && skippedAt.some((at) => at < readyAt)
    ? "pending"
    : "not_run";
}

/** GitHub's UTC ISO-8601 timestamps share one width, so they sort as text; an incomplete check already reads as pending */
function latestCompletion(times: readonly unknown[]): string {
  return times.filter((time): time is string => typeof time === "string").sort().at(-1) ?? "";
}

/**
 * reads when the PR last left draft over REST
 * @returns the newest `ready_for_review` event time, or null while the PR is a draft or never was one
 */
function readReadyForReviewAt(
  executable: string,
  target: PublicationTarget,
): string | null {
  const completed = spawnSync(
    executable,
    [
      "api",
      "--hostname",
      target.host,
      "--paginate",
      "--slurp",
      `repos/${target.owner}/${target.repo}/issues/${target.pull_number}/events?per_page=100`,
    ],
    { encoding: "utf8" },
  );
  if (completed.status !== 0)
    throw new Error(
      `PR event lookup failed: ${completed.stderr.trim() || `exit ${completed.status}`}`,
    );
  let pages: unknown;
  try {
    pages = JSON.parse(completed.stdout);
  } catch {
    throw new Error("PR event lookup returned malformed JSON");
  }
  const latest = arrayValue(pages, "PR event pages")
    .flatMap((page) => arrayValue(page, "PR events"))
    .map((event) => objectValue(event, "PR event"))
    .filter((event) => event.event === "ready_for_review" || event.event === "convert_to_draft")
    .map((event) => ({
      event: event.event,
      at: stringValue(event.created_at, "PR draft event time"),
    }))
    .sort((left, right) => left.at.localeCompare(right.at))
    .at(-1);
  return latest?.event === "ready_for_review" ? latest.at : null;
}

function matchesExpectedCheckName(expected: string, observed: string): boolean {
  return expected.endsWith("*")
    ? observed.startsWith(expected.slice(0, -1))
    : observed === expected;
}

function checkMatchesWorkflowPath(
  check: JsonObject,
  workflowPath: string,
  target: PublicationTarget,
  executable: string,
): boolean {
  const runId = actionsRunId(check.link, target);
  if (runId === null) return false;
  const run = readWorkflowRun(executable, target, runId);
  const path = stringValue(run.path, "CI workflow path").split("@")[0];
  return path === workflowPath &&
    oidValue(run.head_sha, "CI workflow head") === target.head_oid;
}

function readWorkflowRun(
  executable: string,
  target: Pick<PublicationTarget, "host" | "owner" | "repo">,
  runId: string,
): JsonObject {
  return runGitHubRead(executable, [
    "api",
    "--hostname",
    target.host,
    `repos/${target.owner}/${target.repo}/actions/runs/${runId}`,
  ]);
}

/**
 * reads every page of one per-revision CI resource over REST and returns the
 * items under `key`; check runs and commit statuses share this so their
 * failure handling cannot drift apart
 */
function readRevisionPages(
  executable: string,
  target: Pick<PublicationTarget, "host" | "owner" | "repo" | "head_oid">,
  resource: "check-runs" | "status",
  key: "check_runs" | "statuses",
  label: string,
): JsonObject[] {
  const completed = spawnSync(
    executable,
    [
      "api",
      "--hostname",
      target.host,
      "--paginate",
      "--slurp",
      `repos/${target.owner}/${target.repo}/commits/${target.head_oid}/${resource}?per_page=100`,
    ],
    { encoding: "utf8" },
  );
  if (completed.status !== 0)
    throw new Error(
      `CI ${label} lookup failed: ${completed.stderr.trim() || `exit ${completed.status}`}`,
    );
  let pages: unknown;
  try {
    pages = JSON.parse(completed.stdout);
  } catch {
    throw new Error(`CI ${label} lookup returned malformed JSON`);
  }
  return arrayValue(pages, `CI ${label} pages`).flatMap((page, index) =>
    arrayValue(objectValue(page, `CI ${label} page ${index + 1}`)[key], `CI ${label}s`).map(
      (item) => objectValue(item, `CI ${label}`),
    ),
  );
}

/**
 * reads the check runs that decide CI on one revision: the newest run of each
 * check under `latestCheckRuns`, so the publisher and the `checks` action that
 * the poll contract and the readiness gate classify see the same runs
 */
function readLiveCheckRuns(
  executable: string,
  target: Pick<PublicationTarget, "host" | "owner" | "repo" | "head_oid">,
): JsonObject[] {
  const runs = readRevisionPages(executable, target, "check-runs", "check_runs", "check-run");
  const workflows = new Map(
    workflowRunsToRead(runs, target).map((runId) => [runId, readWorkflowRun(executable, target, runId)]),
  );
  return latestCheckRuns(runs, target, workflows);
}

/**
 * lists the newest run of each check and every legacy commit status on one
 * revision over REST, in the bucket/state/link shape `gh pr checks` reports,
 * so callers need no GraphQL access
 */
function readLiveCiChecks(
  executable: string,
  target: Pick<PublicationTarget, "host" | "owner" | "repo" | "head_oid">,
  runs: readonly JsonObject[] = readLiveCheckRuns(executable, target),
): JsonObject[] {
  return [
    ...runs.map(checkFromRun),
    ...readLiveCommitStatuses(executable, target).map(checkFromStatus),
  ];
}

function readLiveCommitStatuses(
  executable: string,
  target: Pick<PublicationTarget, "host" | "owner" | "repo" | "head_oid">,
): JsonObject[] {
  return readRevisionPages(executable, target, "status", "statuses", "commit-status");
}

function matchesCiLinkSource(prefix: string, link: string): boolean {
  try {
    const expected = new URL(prefix);
    const observed = new URL(link);
    if (observed.origin !== expected.origin || !observed.href.startsWith(expected.href))
      return false;
    const next = observed.href[expected.href.length];
    return next === undefined || "/?#".includes(next) || "/?#".includes(expected.href.at(-1)!);
  } catch {
    return false;
  }
}

function parseAssessment(input: unknown): PublicationAssessment {
  const value = objectValue(input, "review publication assessment");
  if (value.contract_version !== CONTRACT_VERSION) {
    throw new Error(`contract_version must be ${CONTRACT_VERSION}`);
  }
  const common = parseCommonAssessment(value);
  switch (value.kind) {
    case "review":
      return parseReviewAssessment(value, common);
    case "review-supplement":
      return parseReviewSupplement(value, common);
    case "status":
      return parseStatus(value, common);
    case "discussion-reply":
      return parseDiscussionReply(value, common);
    default:
      throw new Error("unsupported review publication kind");
  }
}

function parseCommonAssessment(input: JsonObject): CommonAssessment {
  const target = parseTarget(input.target);
  const reviewer = parseIdentity(input.reviewer, "reviewer");
  const publisher = parseIdentity(input.publisher, "publisher");
  const semantic = objectValue(input.semantic_approval, "semantic approval");
  if (semantic.approved !== true)
    throw new Error("semantic approval is required");
  const approval: SemanticApproval = {
    approved: true,
    evidence_sha256: sha256Value(
      semantic.evidence_sha256,
      "semantic approval evidence",
    ),
    reviewer_agent_id: nonemptyString(
      semantic.reviewer_agent_id,
      "semantic approval reviewer agent ID",
    ),
    reviewer_capability: nonemptyString(
      semantic.reviewer_capability,
      "semantic approval reviewer capability",
    ),
    reviewer_login: loginValue(
      semantic.reviewer_login,
      "semantic approval reviewer login",
    ),
  };
  if (
    approval.reviewer_login.toLowerCase() !== reviewer.login.toLowerCase() ||
    approval.reviewer_agent_id !== reviewer.agent_id ||
    approval.reviewer_capability !== reviewer.capability
  ) {
    throw new Error("semantic approval identity does not match the reviewer");
  }
  return {
    contract_version: CONTRACT_VERSION,
    kind: input.kind as PublicationKind,
    publisher,
    reviewer,
    semantic_approval: approval,
    target,
  };
}

function parseReviewAssessment(
  input: JsonObject,
  common: CommonAssessment,
): ReviewPublicationAssessment {
  if (common.reviewer.agent_id === common.publisher.agent_id) {
    throw new Error(
      "reviewer and publication agent must be independent identities",
    );
  }
  const reviewContext = objectValue(input.review_context, "review context");
  const zone = enumValue(
    reviewContext.zone,
    ["black", "green", "red", "yellow"] as const,
    "review zone",
  );
  const assessment = parseReviewJudgment(input.assessment);
  const ci = objectValue(reviewContext.ci, "review CI context");
  const expectedChecks = arrayValue(ci.expected_checks, "expected CI checks").map(
    (entry): ExpectedCiCheck => {
      const check = objectValue(entry, "expected CI check");
      const name = nonemptyString(check.name, "expected CI check name");
      if (!/^[^*\r\n]+\*?$/.test(name))
        throw new Error("expected CI check must be an exact name or trailing-* prefix");
      const workflow = check.workflow === undefined
        ? undefined
        : nonemptyString(check.workflow, "expected CI workflow");
      if (workflow !== undefined && !/^\.github\/workflows\/[^/\r\n]+\.ya?ml$/.test(workflow))
        throw new Error("expected CI workflow must be a workflow file path");
      const link_prefix = check.link_prefix === undefined
        ? undefined
        : nonemptyString(check.link_prefix, "expected CI link prefix");
      const app_id = check.app_id;
      if (
        app_id !== undefined &&
        (!Number.isSafeInteger(app_id) || (Number(app_id) < 1 && app_id !== -1))
      )
        throw new Error("expected CI app ID must be positive or -1");
      if (link_prefix) {
        let parsed: URL;
        try {
          parsed = new URL(link_prefix);
        } catch {
          throw new Error("expected CI link prefix must be an absolute HTTPS URL");
        }
        if (parsed.protocol !== "https:" || parsed.username || parsed.password)
          throw new Error("expected CI link prefix must be an absolute HTTPS URL");
      }
      if ([workflow, link_prefix, app_id].filter((source) => source !== undefined).length !== 1)
        throw new Error("expected CI check requires exactly one workflow, link prefix, or app ID");
      return {
        name,
        ...(workflow ? { workflow } : {}),
        ...(link_prefix ? { link_prefix } : {}),
        ...(app_id !== undefined ? { app_id: Number(app_id) } : {}),
      };
    },
  );
  if (new Set(expectedChecks.map((check) => JSON.stringify(check))).size !== expectedChecks.length)
    throw new Error("expected CI checks must be unique");
  if (
    booleanValue(
      ci.expected_sources_confirmed,
      "expected CI source confirmation",
    ) !== true
  ) {
    throw new Error(
      "expected CI sources must be confirmed before review approval",
    );
  }
  const requiredPolicySha256 = sha256Value(
    ci.required_policy_sha256,
    "required-check policy digest",
  );
  validateVerdict(assessment);
  validateTrustCaps(assessment);
  return {
    ...common,
    assessment,
    review_context: {
      ci: {
        expected_checks: expectedChecks,
        expected_sources_confirmed: true,
        required_policy_sha256: requiredPolicySha256,
      },
      human_signoff_required: booleanValue(
        reviewContext.human_signoff_required,
        "human sign-off requirement",
      ),
      review_evidence_sha256: sha256Value(
        reviewContext.review_evidence_sha256,
        "review evidence digest",
      ),
      zone,
    },
    kind: "review",
  };
}

function parseReviewJudgment(input: unknown): ReviewAssessment {
  const value = objectValue(input, "review assessment");
  const tests = objectValue(value.tests, "test assessment");
  const execution = objectValue(tests.execution, "test execution");
  const executionStatus = enumValue(
    execution.status,
    ["executed", "failed", "waived"] as const,
    "test execution status",
  );
  const parsedExecution: ReviewAssessment["tests"]["execution"] =
    executionStatus === "waived"
      ? {
          status: "waived",
          waiver: parseWaiver(execution.waiver),
        }
      : {
          evidence: nonemptyString(
            execution.evidence,
            "test execution evidence",
          ),
          status: executionStatus,
        };
  const standards = arrayValue(value.standards, "standards assessment").map(
    parseStandard,
  );
  if (standards.length === 0)
    throw new Error("static standards assessment is required");
  const limitations = objectValue(value.limitations, "review limitations");
  const entries = arrayValue(
    limitations.entries,
    "review limitation entries",
  ).map((entry, index) => {
    const limitation = objectValue(entry, `review limitation ${index + 1}`);
    return {
      path: nonemptyString(limitation.path, "limitation path"),
      reason: nonemptyString(limitation.reason, "limitation reason"),
    };
  });
  const reviewComplete = booleanValue(
    limitations.review_complete,
    "review completeness",
  );
  if (reviewComplete === entries.length > 0) {
    throw new Error(
      reviewComplete
        ? "a complete review cannot declare excluded paths"
        : "an incomplete review must declare every excluded path",
    );
  }
  const trustCaps = uniqueArray(
    arrayValue(value.trust_caps, "trust caps").map((cap) => {
      if (typeof cap !== "string" || !TRUST_CAPS.has(cap as TrustCap)) {
        throw new Error("invalid review trust cap");
      }
      return cap as TrustCap;
    }),
  );
  const findings = arrayValue(value.findings, "review findings").map(
    parseFinding,
  );
  uniqueArray(findings.map((finding) => finding.id));
  const substantiveVerdict = enumValue(
    value.substantive_verdict,
    ["PASS", "REQUEST_CHANGES"] as const,
    "substantive verdict",
  );
  const alerts = objectValue(value.alerts, "review alerts");
  const parsedAlerts: ReviewAssessment["alerts"] = {
    must_change: nullableString(alerts.must_change, "must-change alert"),
    unanchored: nullableString(alerts.unanchored, "unanchored alert"),
    worth_considering: nullableString(
      alerts.worth_considering,
      "worth-considering alert",
    ),
  };
  const previousReports = arrayValue(
    value.previous_reports,
    "changed previous reports",
  ).map((entry, index) => {
    const report = objectValue(entry, `changed previous report ${index + 1}`);
    return {
      evidence: nonemptyString(report.evidence, "previous report evidence"),
      label: nonemptyString(report.label, "previous report label"),
      url: httpUrl(report.url, "previous report URL"),
      verdict: enumValue(
        report.verdict,
        ["does_not_apply", "fixed", "still_applies"] as const,
        "previous report verdict",
      ),
    };
  });
  const statistics = objectValue(value.statistics, "review statistics");
  validateReviewAlerts(parsedAlerts, findings, substantiveVerdict);
  return {
    alerts: parsedAlerts,
    findings,
    goal_alignment: nonemptyString(value.goal_alignment, "goal alignment"),
    intent_behavior: nonemptyString(
      value.intent_behavior,
      "intent behavior assessment",
    ),
    limitations: {
      entries,
      review_complete: reviewComplete,
    },
    minimality: parseMinimality(value.minimality),
    previous_reports: previousReports,
    requirements_alignment: nonemptyString(
      value.requirements_alignment,
      "requirements alignment",
    ),
    reuse: nonemptyString(value.reuse, "reuse assessment"),
    standards,
    substantive_verdict: substantiveVerdict,
    statistics: {
      additions: nonnegativeInteger(statistics.additions, "review additions"),
      deletions: nonnegativeInteger(statistics.deletions, "review deletions"),
      files_changed: nonnegativeInteger(
        statistics.files_changed,
        "review files changed",
      ),
    },
    summary: nonemptyString(value.summary, "review summary"),
    tests: {
      confidence: enumValue(
        tests.confidence,
        ["convincing", "unconvincing"] as const,
        "test confidence",
      ),
      execution: parsedExecution,
      sensitivity: nonemptyString(
        tests.sensitivity,
        "test-sensitivity reasoning",
      ),
    },
    trust_caps: trustCaps,
    verdict_sentence: nonemptyString(
      value.verdict_sentence,
      "review verdict sentence",
    ),
  };
}

/**
 * parses one standards entry, requiring proof of the scans read and rules checked
 * @param entry raw standards entry from the assessment
 * @param index zero-based entry position, used in error messages
 * @returns the validated standards entry
 */
function parseStandard(entry: unknown, index: number): StandardAssessment {
  const value = objectValue(entry, `standards assessment ${index + 1}`);
  const standard = nonemptyString(value.standard, "standard identity");
  const result = enumValue(
    value.result,
    ["not-applicable", "passes", "violates"] as const,
    "standards result",
  );
  const scans = uniqueArray(
    arrayValue(value.scans, `${standard} scan paths`).map((scan) =>
      patternString(scan, SCAN_PATH_PATTERN, `${standard} scan path`),
    ),
  );
  if (scans.length === 0)
    throw new Error(`${standard} must name the scan.md paths it applied`);
  const plugin = /^([a-z][a-z0-9-]*):/.exec(standard)?.[1];
  // an installed plugin sits under a version directory, as in .../react/1.0.0/standards/
  const installed =
    plugin === undefined ? undefined : new RegExp(`/${plugin}/(?:[^/]+/)?standards/`);
  if (
    plugin !== undefined &&
    !scans.some(
      (scan) =>
        scan.startsWith(`${plugin}:standards/`) || installed!.test(scan),
    )
  ) {
    throw new Error(`${standard} must name a ${plugin} scan.md path`);
  }
  const rules = arrayValue(value.rules, `${standard} rules`).map(
    (raw, ruleIndex) => {
      const rule = objectValue(raw, `${standard} rule ${ruleIndex + 1}`);
      const ruleResult = enumValue(
        rule.result,
        ["passes", "violates"] as const,
        `${standard} rule result`,
      );
      return {
        evidence:
          ruleResult === "violates"
            ? nonemptyString(rule.evidence, `${standard} violation evidence`)
            : nullableString(rule.evidence ?? null, `${standard} rule evidence`),
        id: patternString(rule.id, RULE_ID_PATTERN, `${standard} rule ID`),
        result: ruleResult,
      };
    },
  );
  uniqueArray(rules.map((rule) => rule.id));
  const hasViolation = rules.some((rule) => rule.result === "violates");
  if (result === "passes" && (rules.length === 0 || hasViolation))
    throw new Error(`${standard} passes only with checked, passing rule IDs`);
  if (result === "violates" && !hasViolation)
    throw new Error(`${standard} violates only with a violating rule ID`);
  if (result === "not-applicable" && hasViolation)
    throw new Error(`${standard} cannot be not-applicable with a violation`);
  return {
    evidence: nonemptyString(value.evidence, "standards evidence"),
    result,
    rules,
    scans,
    standard,
  };
}

function parseMinimality(input: unknown): ReviewAssessment["minimality"] {
  const value = objectValue(input, "minimality assessment");
  const scope = objectValue(value.scope, "minimality scope");
  const implementation = objectValue(
    value.implementation,
    "minimality implementation",
  );
  const minimality: ReviewAssessment["minimality"] = {
    contract: nullableString(value.contract, "minimality contract"),
    implementation: {
      evidence: nonemptyString(
        implementation.evidence,
        "minimality implementation evidence",
      ),
      result: enumValue(
        implementation.result,
        ["minimal", "removable", "unverified"] as const,
        "minimality implementation result",
      ),
    },
    scope: {
      evidence: nonemptyString(scope.evidence, "minimality scope evidence"),
      result: enumValue(
        scope.result,
        ["within_scope", "extra_scope", "unverified"] as const,
        "minimality scope result",
      ),
    },
    units: arrayValue(value.units, "minimality units").map((entry) => {
      const unit = objectValue(entry, "minimality unit");
      return {
        basis: nullableString(unit.basis, "minimality unit basis"),
        location: nonemptyString(unit.location, "minimality unit location"),
        purpose: nonemptyString(unit.purpose, "minimality unit purpose"),
        removal_impact: nullableString(
          unit.removal_impact,
          "minimality unit removal impact",
        ),
      };
    }),
  };
  if (
    minimality.contract === null &&
    minimality.scope.result !== "unverified"
  ) {
    throw new Error("unresolved minimality contract requires unverified scope");
  }
  if (
    (minimality.scope.result !== "unverified" ||
      minimality.implementation.result !== "unverified") &&
    minimality.units.length === 0
  ) {
    throw new Error("verified minimality requires a nonempty unit inventory");
  }
  if (
    minimality.scope.result === "within_scope" &&
    minimality.units.some((unit) => unit.basis === null)
  ) {
    throw new Error(
      "within-scope minimality requires a governing basis for every unit",
    );
  }
  if (
    minimality.implementation.result === "minimal" &&
    minimality.units.some((unit) => unit.removal_impact === null)
  ) {
    throw new Error(
      "minimal implementation requires a removal impact for every unit",
    );
  }
  return minimality;
}

function validateReviewAlerts(
  alerts: ReviewAssessment["alerts"],
  findings: readonly ReviewFinding[],
  substantiveVerdict: ReviewAssessment["substantive_verdict"],
): void {
  const anchored = findings.filter((finding) => finding.path !== null);
  const blocking = anchored.some(isBlockingFinding);
  const optional = anchored.some((finding) => !isBlockingFinding(finding));
  const unanchored = findings.some((finding) => finding.path === null);
  const expectsMustChange = substantiveVerdict === "REQUEST_CHANGES" && blocking;
  const expectsWorthConsidering = substantiveVerdict === "PASS" && optional;
  const expectations: readonly [string, boolean, string | null][] = [
    ["must_change", expectsMustChange, alerts.must_change],
    ["worth_considering", expectsWorthConsidering, alerts.worth_considering],
    ["unanchored", unanchored, alerts.unanchored],
  ];
  for (const [name, expected, value] of expectations) {
    if (expected !== (value !== null)) {
      throw new Error(
        `${name} alert must be ${expected ? "present" : "null"} for the recorded review`,
      );
    }
  }
}

function parseWaiver(input: unknown): {
  readonly authorized_by: string;
  readonly reason: string;
  readonly scope: string;
} {
  const waiver = objectValue(input, "runtime-test waiver");
  return {
    authorized_by: nonemptyString(waiver.authorized_by, "waiver authorizer"),
    reason: nonemptyString(waiver.reason, "waiver reason"),
    scope: nonemptyString(waiver.scope, "waiver scope"),
  };
}

function parseFinding(input: unknown, index: number): ReviewFinding {
  const finding = objectValue(input, `review finding ${index + 1}`);
  const priority =
    finding.priority === null
      ? null
      : enumValue(
          finding.priority,
          ["P0", "P1", "P2", "P3", "P4"] as const,
          "finding priority",
        );
  const kind =
    finding.kind === null
      ? null
      : enumValue(
          finding.kind,
          ["chore", "note", "praise", "question", "thought"] as const,
          "finding kind",
        );
  if ((priority === null) === (kind === null)) {
    throw new Error("each finding needs exactly one priority or kind");
  }
  const path = nullableString(finding.path, "finding path");
  const line = nullablePositiveInteger(finding.line, "finding line");
  const side =
    finding.side === null
      ? null
      : enumValue(finding.side, ["LEFT", "RIGHT"] as const, "finding side");
  const startLine = nullablePositiveInteger(
    finding.start_line,
    "finding start line",
  );
  if (
    (path === null || line === null || side === null) &&
    !(path === null && line === null && side === null && startLine === null)
  ) {
    throw new Error(
      "finding anchors must be entirely present or entirely null",
    );
  }
  if (startLine !== null && (line === null || startLine >= line)) {
    throw new Error("finding start_line must precede line");
  }
  return {
    body: nonemptyString(finding.body, "finding body"),
    evidence: nonemptyString(finding.evidence, "finding evidence"),
    id: safeId(finding.id, "finding ID"),
    kind,
    line,
    path,
    priority,
    side,
    start_line: startLine,
    subject: nullableString(finding.subject, "finding subject"),
    title: nonemptyString(finding.title, "finding title"),
  };
}

function parseReviewSupplement(
  input: JsonObject,
  common: CommonAssessment,
): ReviewSupplementAssessment {
  if (common.reviewer.agent_id === common.publisher.agent_id) {
    throw new Error("review supplement requires an independent reviewer");
  }
  const findingIds = uniqueArray(
    arrayValue(input.finding_ids, "supplement finding IDs").map((id) =>
      safeId(id, "supplement finding ID"),
    ),
  );
  if (findingIds.length === 0)
    throw new Error("review supplement needs approved findings");
  return { ...common, finding_ids: findingIds, kind: "review-supplement" };
}

function parseStatus(
  input: JsonObject,
  common: CommonAssessment,
): StatusAssessment {
  return {
    ...common,
    kind: "status",
    status: enumValue(
      input.status,
      [
        "merge-fix-published",
        "review-blocked",
        "review-complete",
        "review-in-progress",
        "review-started",
      ] as const,
      "review status",
    ),
  };
}

function parseDiscussionReply(
  input: JsonObject,
  common: CommonAssessment,
): DiscussionReplyAssessment {
  if (common.reviewer.agent_id === common.publisher.agent_id) {
    throw new Error(
      "free-form discussion replies require an independent classifier",
    );
  }
  const classification = objectValue(
    input.classification,
    "discussion classification",
  );
  if (
    classification.contains_overall_assessment !== false ||
    classification.contains_verdict !== false
  ) {
    throw new Error(
      "discussion reply cannot carry an overall assessment or verdict",
    );
  }
  const operation = enumValue(
    input.operation,
    [
      "reply-inline",
      "reply-issue",
      "resolve-thread",
      "unresolve-thread",
    ] as const,
    "discussion operation",
  );
  const body = nullableString(input.body, "discussion reply body");
  const commentId = nullablePositiveInteger(
    input.comment_id,
    "discussion comment ID",
  );
  const threadCommentId = nullablePositiveInteger(
    input.thread_comment_id,
    "discussion thread comment ID",
  );
  if (operation.startsWith("reply-") && body === null) {
    throw new Error("discussion reply body is required");
  }
  if (body !== null && REVIEW_LANGUAGE_PATTERN.test(body)) {
    throw new Error("discussion reply contains review-verdict language");
  }
  if (
    (operation === "reply-inline" || operation === "reply-issue") &&
    commentId === null
  ) {
    throw new Error("discussion reply needs its target comment ID");
  }
  if (
    (operation === "resolve-thread" || operation === "unresolve-thread") &&
    threadCommentId === null
  ) {
    throw new Error("thread operation needs a thread comment ID");
  }
  return {
    ...common,
    body,
    classification: {
      contains_overall_assessment: false,
      contains_verdict: false,
    },
    comment_id: commentId,
    kind: "discussion-reply",
    operation,
    thread_comment_id: threadCommentId,
  };
}

function parseTarget(input: unknown): PublicationTarget {
  const target = objectValue(input, "publication target");
  return {
    base_oid: oidValue(target.base_oid, "base OID"),
    base_ref: nonemptyString(target.base_ref, "base ref"),
    head_oid: oidValue(target.head_oid, "head OID"),
    host: patternString(target.host, HOST_PATTERN, "GitHub host"),
    owner: patternString(target.owner, OWNER_PATTERN, "repository owner"),
    pr_author_login: loginValue(target.pr_author_login, "PR author login"),
    pull_number: positiveInteger(target.pull_number, "pull request number"),
    repo: patternString(target.repo, REPO_PATTERN, "repository name"),
  };
}

function parseIdentity(
  input: unknown,
  description: string,
): PublicationIdentity {
  const identity = objectValue(input, `${description} identity`);
  return {
    agent_id: nonemptyString(identity.agent_id, `${description} agent ID`),
    capability: nonemptyString(
      identity.capability,
      `${description} capability`,
    ),
    login: loginValue(identity.login, `${description} login`),
  };
}

function validateVerdict(assessment: ReviewAssessment): void {
  const hasBlocker = assessment.findings.some(
    (finding) =>
      finding.priority === "P0" ||
      finding.priority === "P1" ||
      finding.kind === "chore",
  );
  const expected = hasBlocker ? "REQUEST_CHANGES" : "PASS";
  if (
    (assessment.minimality.scope.result === "extra_scope" ||
      assessment.minimality.implementation.result === "removable") &&
    !hasBlocker
  ) {
    throw new Error(
      "extra scope or removable implementation requires a blocking finding",
    );
  }
  if (assessment.substantive_verdict !== expected) {
    throw new Error(
      `substantive verdict must be ${expected} for the recorded findings`,
    );
  }
}

function validateTrustCaps(assessment: ReviewAssessment): void {
  const caps = new Set(assessment.trust_caps);
  if (
    (assessment.minimality.scope.result === "unverified" ||
      assessment.minimality.implementation.result === "unverified") &&
    !caps.has("partial-review")
  ) {
    throw new Error(
      "unverified minimality requires the partial-review trust cap",
    );
  }
  if (
    caps.has("tests-unconvincing") !==
    (assessment.tests.confidence === "unconvincing")
  ) {
    throw new Error(
      "tests-unconvincing cap must exactly match test confidence",
    );
  }
  if (caps.has("partial-review") !== !assessment.limitations.review_complete) {
    throw new Error(
      "partial-review cap must exactly match review completeness",
    );
  }
}

function isBlockingFinding(finding: ReviewFinding): boolean {
  return (
    finding.priority === "P0" ||
    finding.priority === "P1" ||
    finding.kind === "chore"
  );
}

function loadReviewTemplates(): ReviewTemplates {
  const inlinePath = resolve(templateDirectory, "inline-review.md");
  const overallPath = resolve(templateDirectory, "overall-review.md");
  let inlineSource: string;
  let overallSource: string;
  try {
    inlineSource = readFileSync(inlinePath, "utf8");
    overallSource = readFileSync(overallPath, "utf8");
  } catch (error) {
    throw new Error(
      `review template unavailable: ${(error as Error).message}`,
      { cause: error },
    );
  }
  const inlineMatch = /^<!--([\s\S]*?)-->\r?\n\r?\n([\s\S]+)$/.exec(
    inlineSource,
  );
  if (inlineMatch === null) {
    throw new Error("inline-review template has no canonical body");
  }
  const overallMatches = [
    ...overallSource.matchAll(/```markdown\r?\n([\s\S]*?)\r?\n```/g),
  ];
  if (overallMatches.length !== 1) {
    throw new Error("overall-review template must contain one canonical body");
  }
  const markerKeys: readonly ReviewMarker[] = [
    "P0",
    "P1",
    "P2",
    "P3",
    "P4",
    "chore",
    "note",
    "praise",
    "question",
    "thought",
  ];
  const markerEntries = [
    ...inlineMatch[1]!.matchAll(
      /^- `(P[0-4]|chore|note|praise|question|thought)`: `([^\r\n]+)`$/gm,
    ),
  ].map((match) => [match[1]!, match[2]!] as const);
  if (
    markerEntries.length !== markerKeys.length ||
    new Set(markerEntries.map(([key]) => key)).size !== markerKeys.length ||
    markerKeys.some((key) => !markerEntries.some(([entry]) => entry === key))
  ) {
    throw new Error("inline-review marker definitions are malformed");
  }
  const markers = Object.fromEntries(markerEntries) as Record<
    ReviewMarker,
    string
  >;
  const inline = canonicalTemplateBody(inlineMatch[2]!, "inline-review");
  const overall = canonicalTemplateBody(
    overallMatches[0]![1]!,
    "overall-review",
  );
  renderTemplate(
    inline,
    { body: "body", marker: "marker", title: "title" },
    {},
    "inline-review",
  );
  return {
    inline,
    markers,
    overall,
    sha256: {
      inline_review: hashBytes(Buffer.from(inlineSource, "utf8")),
      overall_review: hashBytes(Buffer.from(overallSource, "utf8")),
    },
  };
}

function canonicalTemplateBody(input: string, name: string): string {
  const normalized = input.replaceAll("\r\n", "\n");
  if (
    normalized.trim() === "" ||
    normalized !== normalized.trimStart() ||
    normalized.split("\n").some((line) => /[ \t]+$/.test(line))
  ) {
    throw new Error(`${name} canonical body is malformed`);
  }
  return `${normalized.trimEnd()}\n`;
}

function renderTemplate(
  template: string,
  values: Readonly<Record<string, string>>,
  blocks: Readonly<Record<string, TemplateBlock>>,
  name: string,
): string {
  const withoutTokens = template.replace(/{{(?:[#/]?[a-z][a-z0-9_]*)}}/g, "");
  const placeholderNames = [...template.matchAll(/{{([a-z][a-z0-9_]*)}}/g)].map(
    (match) => match[1]!,
  );
  const conditionOpenNames = [
    ...template.matchAll(/{{#([a-z][a-z0-9_]*)}}/g),
  ].map((match) => match[1]!);
  const conditionCloseNames = [
    ...template.matchAll(/{{\/([a-z][a-z0-9_]*)}}/g),
  ].map((match) => match[1]!);
  const blockNames = Object.keys(blocks);
  const allowedPlaceholders = [
    ...Object.keys(values),
    ...Object.values(blocks).flatMap((block) => block.fields),
  ];
  if (
    withoutTokens.includes("{{") ||
    withoutTokens.includes("}}") ||
    !sameStringSet(placeholderNames, allowedPlaceholders) ||
    !sameStringSet(conditionOpenNames, blockNames) ||
    !sameStringSet(conditionCloseNames, blockNames) ||
    conditionOpenNames.length !== conditionCloseNames.length
  ) {
    throw new Error(`${name} template placeholders are malformed`);
  }
  const rendered = renderTemplateSegment(template, values, blocks, name);
  return `${rendered.trimEnd()}\n`;
}

function renderTemplateSegment(
  template: string,
  values: Readonly<Record<string, string>>,
  blocks: Readonly<Record<string, TemplateBlock>>,
  name: string,
): string {
  const opening = /{{#([a-z][a-z0-9_]*)}}\n/g.exec(template);
  if (opening === null) {
    if (/{{\/[^}]+}}/.test(template)) {
      throw new Error(`${name} template condition blocks are malformed`);
    }
    return template.replace(/{{([a-z][a-z0-9_]*)}}/g, (_token, key: string) => {
      const value = values[key];
      if (value === undefined) {
        throw new Error(`${name} template placeholder ${key} is unavailable`);
      }
      return value;
    });
  }
  const blockName = opening[1]!;
  const bodyStart = opening.index + opening[0].length;
  const tokenPattern = /{{([#/])([a-z][a-z0-9_]*)}}\n?/g;
  tokenPattern.lastIndex = bodyStart;
  const stack = [blockName];
  let closing: RegExpExecArray | null = null;
  for (
    let token = tokenPattern.exec(template);
    token !== null;
    token = tokenPattern.exec(template)
  ) {
    const [, kind, tokenName] = token;
    if (kind === "#") stack.push(tokenName!);
    else if (stack.pop() !== tokenName) {
      throw new Error(`${name} template condition blocks are malformed`);
    }
    if (stack.length === 0) {
      closing = token;
      break;
    }
  }
  if (closing === null) {
    throw new Error(`${name} template condition blocks are malformed`);
  }
  const block = blocks[blockName];
  if (block === undefined) {
    throw new Error(`${name} template block ${blockName} is unavailable`);
  }
  const before = renderTemplateSegment(
    template.slice(0, opening.index),
    values,
    blocks,
    name,
  );
  const body = template.slice(bodyStart, closing.index);
  const repeated = block.rows
    .map((row) =>
      renderTemplateSegment(body, { ...values, ...row }, blocks, name),
    )
    .join("");
  const after = renderTemplateSegment(
    template.slice(closing.index + closing[0].length),
    values,
    blocks,
    name,
  );
  return `${before}${repeated}${after}`;
}

function sameStringSet(
  left: readonly string[],
  right: readonly string[],
): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return (
    leftSet.size === rightSet.size &&
    [...leftSet].every((value) => rightSet.has(value))
  );
}

function renderPublication(
  assessment: PublicationAssessment,
  parent: ReviewPublicationReceipt | null,
  templates: ReviewTemplates | null,
): {
  readonly body: JsonObject;
  readonly substantiveVerdict: "PASS" | "REQUEST_CHANGES" | null;
  readonly submittedEvent: ReviewEvent | null;
  readonly trustCaps: readonly TrustCap[];
} {
  switch (assessment.kind) {
    case "review":
      if (templates === null) {
        throw new Error("review templates are required for review rendering");
      }
      return renderReview(assessment, templates);
    case "review-supplement":
      if (templates === null) {
        throw new Error(
          "review templates are required for supplement rendering",
        );
      }
      return renderReviewSupplement(
        assessment,
        requiredParentReview(parent),
        templates,
      );
    case "status":
      return {
        body: { body: renderStatus(assessment) },
        substantiveVerdict: null,
        submittedEvent: null,
        trustCaps: [],
      };
    case "discussion-reply":
      return {
        body: renderDiscussionReply(assessment),
        substantiveVerdict: null,
        submittedEvent: null,
        trustCaps: [],
      };
  }
}

function renderReview(
  assessment: ReviewPublicationAssessment,
  templates: ReviewTemplates,
  ciVariant: CiVariant = "green",
): {
  readonly body: JsonObject;
  readonly substantiveVerdict: "PASS" | "REQUEST_CHANGES";
  readonly submittedEvent: ReviewEvent | null;
  readonly trustCaps: readonly TrustCap[];
} {
  const judgment = assessment.assessment;
  const isSelfReview =
    assessment.publisher.login.toLowerCase() ===
    assessment.target.pr_author_login.toLowerCase();
  const body = renderOverallReview(assessment, templates, ciVariant);
  if (isSelfReview) {
    const { head_oid, base_oid } = assessment.target;
    const verdict = `**Independent verdict** · ${judgment.substantive_verdict}`;
    const caps = judgment.trust_caps.length ? ` · Trust caps: ${judgment.trust_caps.join(", ")}` : "";
    const marker = `<!-- independent-review ${head_oid} ${base_oid} ${hashJson(assessment)} -->`;
    return {
      body: { body: [body.trimEnd(), verdict + caps, marker].join("\n\n") },
      substantiveVerdict: judgment.substantive_verdict,
      submittedEvent: null,
      trustCaps: judgment.trust_caps,
    };
  }
  // a trust cap only stops a pass from claiming full verification; it never hides a failure
  const submittedEvent =
    judgment.substantive_verdict === "REQUEST_CHANGES" ? "REQUEST_CHANGES" : "COMMENT";
  const comments = judgment.findings
    .filter((finding) => finding.path !== null)
    .map((finding) => ({
      body: renderInlineFinding(finding, templates),
      line: finding.line,
      path: finding.path,
      side: finding.side,
      start_line: finding.start_line ?? undefined,
      start_side: finding.start_line === null ? undefined : finding.side,
    }));
  return {
    body: {
      commit_id: assessment.target.head_oid,
      body,
      event: submittedEvent,
      comments,
    },
    substantiveVerdict: judgment.substantive_verdict,
    submittedEvent,
    trustCaps: judgment.trust_caps,
  };
}

function renderOverallReview(
  input: ReviewPublicationAssessment,
  templates: ReviewTemplates,
  ciVariant: CiVariant,
): string {
  const { assessment, target } = input;
  const blocking = assessment.findings.filter(
    (finding) => finding.path !== null && isBlockingFinding(finding),
  );
  const optional = assessment.findings.filter(
    (finding) => finding.path !== null && !blocking.includes(finding),
  );
  const unanchored = assessment.findings.filter(
    (finding) => finding.path === null,
  );
  const standards = assessment.standards.map(renderStandard).join("\n");
  const testExecution =
    assessment.tests.execution.status === "waived"
      ? `Runtime execution waived by ${assessment.tests.execution.waiver.authorized_by} for ${assessment.tests.execution.waiver.scope}: ${assessment.tests.execution.waiver.reason}`
      : `${assessment.tests.execution.status}: ${assessment.tests.execution.evidence}`;
  const hasCap = assessment.trust_caps.length > 0;
  const changesRequested = assessment.substantive_verdict === "REQUEST_CHANGES";
  const ciRed = ciVariant === "red";
  const failed = changesRequested || ciRed;
  const pending = !failed && ciVariant === "pending";
  const notRun = !failed && (ciVariant === "not_run" || ciVariant === "no_checks");
  const capped = !failed && !pending && !notRun && hasCap;
  const awaitingHuman =
    !failed && !pending && !notRun && !hasCap && input.review_context.human_signoff_required;
  const zoneGlyph = {
    black: "⬛",
    green: "🟩",
    red: "🟥",
    yellow: "🟨",
  } satisfies Record<typeof input.review_context.zone, string>;
  const ciSentence = (
    {
      pending: "Hosted CI is still running; waiting for its result.",
      not_run: "Hosted CI has not run: its expected checks were skipped.",
      no_checks: "Hosted CI has not run: no hosted checks ran on this head.",
      red: "Hosted CI failed.",
      green: "Hosted CI passed.",
    } satisfies Record<CiVariant, string>
  )[ciVariant];
  const humanSentence = input.review_context.human_signoff_required
    ? " Human reviewer sign-off is still required."
    : "";
  return renderTemplate(
    templates.overall,
    {
      additions: String(assessment.statistics.additions),
      deletions: String(assessment.statistics.deletions),
      files_changed: String(assessment.statistics.files_changed),
      goal_spec_verdict: [
        assessment.goal_alignment,
        assessment.requirements_alignment,
      ].join("\n\n"),
      head_sha_short: target.head_oid.slice(0, 7),
      intent_behavior_verdict: assessment.intent_behavior,
      minimality_verdict: renderMinimality(assessment.minimality),
      one_paragraph_read: assessment.summary,
      reuse_verdict: assessment.reuse,
      standards_verdict: standards,
      test_verdict: [
        assessment.tests.sensitivity,
        `${testExecution}. Confidence: ${assessment.tests.confidence}.`,
      ].join("\n\n"),
      unanchored_alert: assessment.alerts.unanchored ?? "",
      verdict_alert: failed
        ? "CAUTION"
        : pending || notRun || capped
          ? "WARNING"
          : "NOTE",
      verdict_status: failed
        ? `❌ ${[changesRequested && "Changes requested", ciRed && "CI failed"].filter(Boolean).join(", ")}.`
        : pending
          ? "⏳ CI running."
          : notRun
            ? "⏸️ CI not run."
            : capped
              ? "⚠️ Not fully verified."
              : awaitingHuman
                ? "✅✋ Passed, awaiting human approval."
                : "✅ Passed.",
      verdict_sentence: `${assessment.verdict_sentence} ${ciSentence}${humanSentence}`,
      zone: input.review_context.zone,
      zone_glyph: zoneGlyph[input.review_context.zone],
    },
    {
      excluded_paths: {
        fields: ["path", "reason"],
        rows: assessment.limitations.entries,
      },
      must_change: conditionBlock(blocking.length > 0),
      must_change_alert: textBlock(assessment.alerts.must_change),
      must_change_findings: findingBlocks(blocking, templates),
      not_reviewed: conditionBlock(assessment.limitations.entries.length > 0),
      previous_report_entries: {
        fields: ["evidence", "label", "url", "verdict"],
        rows: assessment.previous_reports,
      },
      previous_reports: conditionBlock(assessment.previous_reports.length > 0),
      unanchored: conditionBlock(unanchored.length > 0),
      unanchored_findings: findingBlocks(unanchored, templates),
      worth_considering: conditionBlock(optional.length > 0),
      worth_considering_alert: textBlock(assessment.alerts.worth_considering),
      worth_considering_findings: findingBlocks(optional, templates),
    },
    "overall-review",
  );
}

/**
 * renders one standards entry with its scans, passing rules, and violations
 * @param entry validated standards entry
 * @returns the Markdown bullet with nested evidence lines
 */
function renderStandard(entry: StandardAssessment): string {
  const formatCode = (value: string): string => `\`${value}\``;
  const passing = entry.rules
    .filter((rule) => rule.result === "passes")
    .map((rule) =>
      rule.evidence === null ? formatCode(rule.id) : `${formatCode(rule.id)} (${rule.evidence})`,
    );
  return [
    `- **${entry.standard}** — ${entry.result}: ${entry.evidence}`,
    `  - Scans: ${entry.scans.map(formatCode).join(", ")}`,
    ...(passing.length > 0 ? [`  - Passes: ${passing.join(", ")}`] : []),
    ...entry.rules
      .filter((rule) => rule.result === "violates")
      .map((rule) => `  - ${formatCode(rule.id)} violates: ${rule.evidence ?? ""}`),
  ].join("\n");
}

function renderMinimality(minimality: ReviewAssessment["minimality"]): string {
  return [
    `Approved scope: ${minimality.contract ?? "unverified"}`,
    `Scope: ${minimality.scope.result}. ${minimality.scope.evidence}`,
    `Implementation: ${minimality.implementation.result}. ${minimality.implementation.evidence}`,
    ...minimality.units.map(
      (unit) =>
        `- **${unit.location}** — ${unit.purpose}\n  Basis: ${unit.basis ?? "unverified"}\n  Removal impact: ${unit.removal_impact ?? "not established"}`,
    ),
  ].join("\n\n");
}

function findingBlocks(
  findings: readonly ReviewFinding[],
  templates: ReviewTemplates,
): TemplateBlock {
  return {
    fields: ["body", "evidence", "location", "marker", "title"],
    rows: findings.map((finding) => {
      const location =
        finding.path === null
          ? (finding.subject ?? "This PR")
          : `${finding.path}:${finding.line}`;
      return {
        body: finding.body,
        evidence: finding.evidence,
        location,
        marker: renderMarker(finding, templates),
        title: finding.title,
      };
    }),
  };
}

function conditionBlock(enabled: boolean): TemplateBlock {
  return { fields: [], rows: enabled ? [{}] : [] };
}

function textBlock(value: string | null): TemplateBlock {
  return {
    fields: ["text"],
    rows: value === null ? [] : [{ text: value }],
  };
}

function renderInlineFinding(
  finding: ReviewFinding,
  templates: ReviewTemplates,
): string {
  return renderTemplate(
    templates.inline,
    {
      body: `${finding.body}\n\nEvidence: ${finding.evidence}`,
      marker: renderMarker(finding, templates),
      title: finding.title,
    },
    {},
    "inline-review",
  );
}

function renderMarker(
  finding: ReviewFinding,
  templates: ReviewTemplates,
): string {
  return templates.markers[(finding.priority ?? finding.kind)!];
}

function renderReviewSupplement(
  assessment: ReviewSupplementAssessment,
  parent: ReviewPublicationReceipt,
  templates: ReviewTemplates,
): {
  readonly body: JsonObject;
  readonly substantiveVerdict: null;
  readonly submittedEvent: null;
  readonly trustCaps: readonly TrustCap[];
} {
  if (parent.kind !== "review")
    throw new Error("review supplement parent must be a review");
  const parentAssessment =
    parent.approved_assessment as ReviewPublicationAssessment;
  assertSameTarget(assessment.target, parentAssessment.target);
  if (
    assessment.reviewer.login.toLowerCase() !==
      parentAssessment.reviewer.login.toLowerCase() ||
    assessment.reviewer.agent_id !== parentAssessment.reviewer.agent_id ||
    assessment.reviewer.capability !== parentAssessment.reviewer.capability
  ) {
    throw new Error(
      "review supplement reviewer differs from the approved review",
    );
  }
  const findingsById = new Map(
    parentAssessment.assessment.findings.map((finding) => [
      finding.id,
      finding,
    ]),
  );
  const findings = assessment.finding_ids.map((id) => {
    const finding = findingsById.get(id);
    if (finding === undefined)
      throw new Error(`supplement finding ${id} is not approved`);
    return finding;
  });
  const parentDigest = hashJson(parent);
  return {
    body: {
      body: [
        `Review supplement for approved assessment \`${parentDigest.slice(0, 12)}\`:`,
        "",
        ...findings.map(
          (finding) =>
            `- ${renderMarker(finding, templates)} **${finding.subject ?? finding.path ?? "This PR"}** — ${finding.title}: ${finding.body} Evidence: ${finding.evidence}`,
        ),
        "",
      ].join("\n"),
    },
    substantiveVerdict: null,
    submittedEvent: null,
    trustCaps: [],
  };
}

function renderStatus(assessment: StatusAssessment): string {
  return `${STATUS_TEXT[assessment.status]} Revision \`${assessment.target.head_oid.slice(0, 12)}\` against \`${assessment.target.base_ref}\`.`;
}

function renderDiscussionReply(
  assessment: DiscussionReplyAssessment,
): JsonObject {
  if (
    assessment.operation === "resolve-thread" ||
    assessment.operation === "unresolve-thread"
  ) {
    // the approved content is the thread and its desired state; the request
    // that applies it depends on the route, so publication builds it live
    return {
      resolved: assessment.operation === "resolve-thread",
      thread_comment_id: assessment.thread_comment_id,
    };
  }
  return { body: assessment.body };
}

function requiredParentReview(
  parent: ReviewPublicationReceipt | null,
): ReviewPublicationReceipt {
  if (parent === null)
    throw new Error("review supplement requires its parent approval");
  return parent;
}

/** Scope edits to a unique publisher-owned review on this PR, across revisions. */
function findConversationReview(receipt: ReviewPublicationReceipt, executable: string): JsonObject | undefined {
  const { host, owner, repo, pull_number, publisher_login } = receipt.binding;
  const pages = readGitHubJson(executable, [
    "api", "--hostname", host, "--paginate", "--slurp",
    `repos/${owner}/${repo}/issues/${pull_number}/comments?per_page=100`,
  ]);
  const comments = arrayValue(pages, "comment pages")
    .flatMap((page) => arrayValue(page, "comments"));
  return selectConversationReview(comments, publisher_login);
}

/**
 * Selects the same PR conversation entry for publication, CI updates and readiness.
 * @param comments all issue comments on the target PR
 * @param publisher authenticated login bound to the receipt
 * @returns the unique review comment, if already posted
 */
export function selectConversationReview(comments: readonly unknown[], publisher: string): JsonObject | undefined {
  const matches = comments
    .map((item) => objectValue(item, "issue comment"))
    .filter((item) =>
      item.user != null &&
      stringValue(pathValue(item, ["user", "login"]), "comment author").toLowerCase() === publisher.toLowerCase() &&
      typeof item.body === "string" && CONVERSATION_REVIEW_MARKER.test(item.body),
    );
  if (matches.length > 1) throw new Error("multiple independent review comments on this PR");
  return matches[0];
}

function publicationRequest(
  receipt: ReviewPublicationReceipt,
  executable: string,
): PublicationRequest {
  const target = receipt.approved_assessment.target;
  const root = `repos/${target.owner}/${target.repo}`;
  const input = Buffer.from(receipt.payload_utf8_base64, "base64");
  if (hashBytes(input) !== receipt.payload_sha256) {
    throw new Error("review publication payload digest mismatch");
  }
  let endpoint: string;
  let method = "POST";
  if (receipt.kind === "review" && receipt.binding.submitted_event === null) {
    const existing = findConversationReview(receipt, executable);
    endpoint = `${root}/issues/${target.pull_number}/comments`;
    if (existing) {
      endpoint = `${root}/issues/comments/${positiveInteger(existing.id, "review comment ID")}`;
      method = "PATCH";
    }
    assertLiveReviewTarget(receipt, executable);
  } else if (receipt.kind === "review") {
    endpoint = `${root}/pulls/${target.pull_number}/reviews`;
  } else if (
    receipt.kind === "review-supplement" ||
    receipt.kind === "status"
  ) {
    endpoint = `${root}/issues/${target.pull_number}/comments`;
  } else {
    const discussion = receipt.approved_assessment as DiscussionReplyAssessment;
    if (discussion.operation === "reply-inline") {
      endpoint = `${root}/pulls/${target.pull_number}/comments/${discussion.comment_id}/replies`;
    } else if (discussion.operation === "reply-issue") {
      endpoint = `${root}/issues/${target.pull_number}/comments`;
    } else {
      const request = threadResolutionRequest(
        (arguments_) => runGitHubRead(executable, arguments_),
        detectRoute(process.env),
        {
          host: target.host,
          owner: target.owner,
          repo: target.repo,
          number: target.pull_number,
        },
        discussion.thread_comment_id!,
        discussion.operation === "resolve-thread",
      );
      return {
        arguments_: request.arguments_,
        bytes: Buffer.from(request.input, "utf8"),
      };
    }
  }
  return {
    arguments_: [
      "api",
      "--hostname",
      target.host,
      "--method",
      method,
      endpoint,
      "--input",
      "-",
    ],
    bytes: input,
  };
}

function runGitHubRead(executable: string, arguments_: readonly string[]): JsonObject {
  return objectValue(readGitHubJson(executable, arguments_), "GitHub metadata");
}

function readGitHubJson(
  executable: string,
  arguments_: readonly string[],
): unknown {
  const completed = spawnSync(executable, arguments_, { encoding: "utf8" });
  if (completed.status !== 0) {
    throw new Error(
      `review publication metadata lookup failed: ${completed.stderr.trim() || completed.stdout.trim() || `exit ${completed.status}`}`,
    );
  }
  try {
    return JSON.parse(completed.stdout) as unknown;
  } catch (error) {
    throw new Error(
      `review publication metadata is malformed: ${(error as Error).message}`,
    );
  }
}

function validateLiveSelfReview(
  receipt: ReviewPublicationReceipt,
  liveAuthor: string,
): void {
  if (receipt.binding.publisher_login.toLowerCase() !== liveAuthor.toLowerCase()) return;
  const assessment = receipt.approved_assessment;
  if (
    (assessment.kind === "review" && receipt.binding.submitted_event !== null) ||
    assessment.kind === "review-supplement" ||
    (assessment.kind === "discussion-reply" && assessment.operation === "reply-inline")
  ) {
    throw new Error("self-authored PRs require the complete review in one conversation comment");
  }
}

function validateLiveDiscussionTarget(
  receipt: ReviewPublicationReceipt,
  executable: string,
): void {
  if (receipt.kind !== "discussion-reply") return;
  const assessment = receipt.approved_assessment as DiscussionReplyAssessment;
  const target = assessment.target;
  const repository = `${target.owner}/${target.repo}`;
  const isInline = assessment.operation !== "reply-issue";
  const commentId = assessment.operation.endsWith("-thread")
    ? assessment.thread_comment_id
    : assessment.comment_id;
  const endpoint = isInline
    ? `repos/${repository}/pulls/comments/${commentId}`
    : `repos/${repository}/issues/comments/${commentId}`;
  const comment = runGitHubRead(executable, [
    "api",
    "--hostname",
    target.host,
    endpoint,
  ]);
  const relation = stringValue(
    comment[isInline ? "pull_request_url" : "issue_url"],
    "discussion target relation",
  );
  const expectedSuffix = isInline
    ? `/repos/${repository}/pulls/${target.pull_number}`
    : `/repos/${repository}/issues/${target.pull_number}`;
  if (!relation.endsWith(expectedSuffix)) {
    throw new Error(
      "discussion reply target does not belong to the approved pull request",
    );
  }
}

function assertSameTarget(
  left: PublicationTarget,
  right: PublicationTarget,
): void {
  if (canonicalJson(left) !== canonicalJson(right)) {
    throw new Error("review supplement target differs from its parent review");
  }
}

/**
 * classifies every command a shell text runs, resolving the values it assigns
 * @param text shell text, whole or nested in another command
 * @param isSuspect whether the whole command names a review route, so an unknown part may be a review write
 * @returns the denial reason, or null when nothing in it shows a protected write
 */
function classifyShellText(text: string, isSuspect: boolean): string | null {
  let script: ShellScript;
  try {
    script = readShellScript(text);
  } catch {
    return isSuspect && (WRITE_ARGUMENT_PATTERN.test(text) || mentionsReviewWrite(text)) ? UNCLASSIFIABLE_WRITE : null;
  }
  let isMentioned = false;
  for (const command of script.commands) {
    for (const resolved of script.resolve(command.words)) {
      const words = fillPlaceholders(resolved);
      const texts = words.map((word) => word.text);
      const nested = nestedShellText(texts);
      const denial =
        classifyProtectedGitHubWrite(words, text, isSuspect) ??
        (nested === null ? null : classifyShellText(nested, isSuspect));
      if (denial !== null) return denial;
      isMentioned ||= nested === null && !isGhCall(texts) && mentionsReviewWrite(texts.join(" "));
    }
    if (command.input === null) continue;
    for (const [input] of script.resolve([command.input])) {
      if (!feedsShell(command, input!.text)) {
        isMentioned ||= mentionsReviewWrite(input!.text);
        continue;
      }
      const denial = classifyShellText(input!.text, isSuspect);
      if (denial !== null) return denial;
    }
  }

  return isSuspect && isMentioned ? classifyMentionedWrite(script) : null;
}

/**
 * classifies one simple command, whose words may hold values known only at run time
 * @param words the command's words
 * @param text the shell text it stands in
 * @param isSuspect whether the whole command names a review route
 * @returns the denial reason, or null when these words make no protected write
 */
function classifyProtectedGitHubWrite(
  words: readonly ResolvedWord[],
  text: string,
  isSuspect: boolean,
): string | null {
  // gh-pr-comment.ts posts plain comments and refuses verdict language itself;
  // an inline verdict is refused here too, before the command runs. The
  // drop-in check only adds that denial: the gh check below always runs, so
  // a word that merely names the drop-in never exempts a gh write
  const texts = words.map((word) => word.text);
  const prComment = findPrCommentScript(texts);
  if (prComment !== -1) {
    const bodies = texts.slice(prComment + 1).flatMap((word, index, rest) => {
      const inline = /^(?:--body|-b)=(.*)$/su.exec(word);
      if (inline) return [inline[1]!];
      return word === "--body" || word === "-b" ? [rest[index + 1] ?? ""] : [];
    });
    if (bodies.some((body) => REVIEW_LANGUAGE_PATTERN.test(body)))
      return "gh-pr-comment.ts posts plain comments only, and this body reads as a review verdict";
  }
  // every word named gh, in any letter case, is a candidate: a prefix word
  // such as `X=/gh` or `>/tmp/gh` also has that basename, and a
  // case-insensitive filesystem runs `GH` as gh. A null from one candidate
  // must never mask a denial from a later one. Each candidate may scan to the
  // end of the command, so past a small count the command is refused instead
  // of classified, keeping the work linear in its length
  const program = programIndex(texts);
  const candidates = words.flatMap((word, index) =>
    isGh(word.text) || (isSuspect && index === program && word.hasUnknown) ? [index] : [],
  );
  if (candidates.length > MAX_GH_CANDIDATES)
    return "too many words named gh to classify a potential review write safely";
  for (const index of candidates) {
    // without a placeholder, xargs appends what it reads to the arguments shown
    const launchers = texts.slice(0, index);
    const isExtended = launchers.some((word) => basename(word) === "xargs") && !launchers.some((word) => /^-[IiJ]/.test(word));
    const denial = classifyGhInvocation(
      isExtended ? [...words, { text: UNKNOWN, hasUnknown: true, isOpen: true }] : words,
      index + 1,
      isSuspect && WRITE_ARGUMENT_PATTERN.test(text),
      isSuspect,
    );
    if (denial !== null) return denial;
  }
  return null;
}

/**
 * classifies one gh invocation for a protected review write
 * @param words words of one simple command
 * @param start index of the first word after the word named gh
 * @param showsWrite whether the text around it holds arguments that would write
 * @param isSuspect whether the whole command names a review route
 * @returns the denial reason, or null when these words make no protected write
 */
function classifyGhInvocation(
  words: readonly ResolvedWord[],
  start: number,
  showsWrite: boolean,
  isSuspect: boolean,
): string | null {
  let position = start;
  while (words[position]?.text.startsWith("-")) {
    const option = words[position++]!.text;
    if (["-R", "--repo", "--hostname"].includes(option)) {
      if (words[position++] === undefined)
        return "incomplete gh global option on a potential review write";
      continue;
    }
    if (
      /^-R.+/.test(option) ||
      /^--(?:repo|hostname)=.+/.test(option) ||
      ["--help", "--version"].includes(option)
    ) {
      continue;
    }
    return "unsupported gh global option on a potential review write";
  }
  const group = words[position];
  if (group?.hasUnknown) return showsWrite ? UNCLASSIFIABLE_WRITE : null;
  if (group?.text === "pr") {
    const subcommand = words[position + 1];
    if (subcommand?.hasUnknown) return isSuspect ? UNCLASSIFIABLE_WRITE : null;

    return ["comment", "review"].includes(subcommand?.text ?? "") &&
      !asksForHelp(words.slice(position + 2).map((word) => word.text))
      ? `raw gh pr ${subcommand!.text} bypasses the approved payload`
      : null;
  }
  if (group?.text !== "api") return null;
  const parsed = parseApiArguments(words, position + 1);
  const { endpoint } = parsed;
  const isGraphQl = endpoint?.text === "graphql" || endpoint?.text.startsWith("graphql?") === true;
  const isProtected = endpoint !== undefined && PROTECTED_REST_PATTERN.test(endpoint.text);
  if (parsed.ambiguous) {
    return isGraphQl || isProtected || parsed.hasPayload || parsed.method !== "GET"
      ? "ambiguous gh api command cannot be classified safely"
      : null;
  }
  const path = endpoint?.text.split("?", 1)[0] ?? "";
  const isPossible =
    isSuspect &&
    (endpoint === undefined ||
      endpoint.text === UNKNOWN ||
      IRREGULAR_PATH_PATTERN.test(path) ||
      UNREADABLE_PATH_PATTERN.test(path) ||
      namesReviewResource(path) ||
      (endpoint.hasUnknown && POSSIBLE_REST_PATTERN.test(endpoint.text)));
  if (parsed.isOpen && showsWrite && (isGraphQl || isProtected || isPossible)) return UNCLASSIFIABLE_WRITE;
  if (isGraphQl) return classifyGraphQlWrite(parsed, isSuspect);
  if (parsed.method === "GET") return null;
  if (isProtected)
    return `raw gh api ${parsed.method} targets a protected PR review/comment endpoint`;

  return isPossible ? UNCLASSIFIABLE_WRITE : null;
}

/** whether a path below `pulls`, or one whose start is unknown, names or may name a review resource outside an issue */
function namesReviewResource(path: string): boolean {
  const segments = path.split("/");
  const isStartUnknown = path.startsWith("$");
  const start = isStartUnknown ? 0 : segments.indexOf("pulls");
  if (start === -1 || segments.includes("issues")) return false;

  return (isStartUnknown && segments.at(-1) === UNKNOWN) || segments.slice(start + 1).some((segment) => REVIEW_RESOURCES.has(segment));
}

/**
 * locates the gh-pr-comment.ts drop-in when it is the command being run
 * @param words words of one simple command
 * @returns the script's index when it runs directly or as the script `bun` or `bun run` runs, otherwise -1
 */
function findPrCommentScript(words: readonly string[]): number {
  const commandIndex = programIndex(words);
  const command = words[commandIndex] ?? "";
  const scriptIndex =
    basename(command) === "bun"
      ? commandIndex + (words[commandIndex + 1] === "run" ? 2 : 1)
      : commandIndex;
  return basename(words[scriptIndex] ?? "") === PR_COMMENT_SCRIPT
    ? scriptIndex
    : -1;
}

interface ParsedApiArguments {
  readonly ambiguous: boolean;
  readonly endpoint: ResolvedWord | undefined;
  readonly hasInput: boolean;
  readonly hasPayload: boolean;
  /** whether an unknown word may add flags or fields to those parsed */
  readonly isOpen: boolean;
  readonly method: string;
  readonly queryValues: readonly ResolvedWord[];
}

/**
 * parses the arguments of one `gh api` call in place, without copying them
 * @param arguments_ words of one simple command
 * @param start index of the first word after `api`
 * @returns the endpoint, method, payload, and whether the call is ambiguous
 */
function parseApiArguments(
  arguments_: readonly ResolvedWord[],
  start: number,
): ParsedApiArguments {
  const valueOptions: Readonly<Record<string, string>> = {
    "--cache": "cache",
    "--field": "field",
    "--header": "header",
    "--hostname": "hostname",
    "--input": "input",
    "--jq": "jq",
    "--method": "method",
    "--preview": "preview",
    "--raw-field": "field",
    "--template": "template",
  };
  const shortValueOptions: Readonly<Record<string, string>> = {
    F: "field",
    H: "header",
    X: "method",
    f: "field",
    p: "preview",
    q: "jq",
    t: "template",
  };
  let endpoint: ResolvedWord | undefined;
  let ambiguous = false;
  let isOpen = false;
  let hasInput = false;
  let hasPayload = false;
  let afterOptions = false;
  const methods: string[] = [];
  const queryValues: ResolvedWord[] = [];
  const acceptValue = (kind: string, value: string, hasUnknown: boolean): void => {
    if (kind === "method") methods.push(value.toUpperCase());
    if (kind === "field") {
      hasPayload = true;
      queryValues.push({ text: value, hasUnknown, isOpen: false });
    }
    if (kind === "input") {
      hasInput = true;
      hasPayload = true;
    }
  };
  for (let index = start; index < arguments_.length; index += 1) {
    const word = arguments_[index]!;
    const argument = word.text;
    if (word.isOpen && argument === UNKNOWN) {
      isOpen = true;
      continue;
    }
    if (argument === "--" && !afterOptions) {
      afterOptions = true;
      continue;
    }
    if (!afterOptions && argument.startsWith("--")) {
      const equal = argument.indexOf("=");
      const option = equal === -1 ? argument : argument.slice(0, equal);
      const kind = valueOptions[option];
      if (kind !== undefined) {
        const value =
          equal === -1 ? arguments_[++index]?.text : argument.slice(equal + 1);
        if (value === undefined) ambiguous = true;
        else acceptValue(kind, value, arguments_[index]!.hasUnknown);
      } else if (
        ![
          "--allow-escape-sequences",
          "--help",
          "--include",
          "--paginate",
          "--silent",
          "--slurp",
          "--verbose",
        ].includes(option)
      ) {
        ambiguous = true;
      }
      continue;
    }
    if (!afterOptions && argument.startsWith("-") && argument !== "-") {
      const cluster = argument.slice(1);
      for (let position = 0; position < cluster.length; position += 1) {
        const shortOption = cluster[position]!;
        if (shortOption === "i") continue;
        const kind = shortValueOptions[shortOption];
        if (kind === undefined) {
          ambiguous = true;
          break;
        }
        const attached = cluster.slice(position + 1);
        const value =
          attached === ""
            ? arguments_[++index]?.text
            : attached.startsWith("=")
              ? attached.slice(1)
              : attached;
        if (value === undefined) ambiguous = true;
        else acceptValue(kind, value, arguments_[index]!.hasUnknown);
        break;
      }
      continue;
    }
    if (endpoint !== undefined) {
      ambiguous = true;
      continue;
    }
    endpoint = {
      ...word,
      text: argument
        .replace(/^https?:\/\/[^/]+\//i, "")
        .replace(/^\//, "")
        .replace(/^api\/(?:v3\/)?/, ""),
    };
  }
  if (methods.length > 1) ambiguous = true;
  return {
    ambiguous,
    endpoint,
    hasInput,
    hasPayload,
    isOpen,
    method: methods[0] ?? (hasPayload ? "POST" : "GET"),
    queryValues,
  };
}

function classifyGraphQlWrite(parsed: ParsedApiArguments, isSuspect: boolean): string | null {
  if (parsed.hasInput) {
    return "file/stdin GraphQL input is an ambiguous mutable review-write route";
  }
  const queries = parsed.queryValues.filter((value) => value.text.startsWith("query="));
  if (queries.some((value) => value.text.startsWith("query=@"))) {
    return "file-backed GraphQL query is an ambiguous mutable review-write route";
  }
  const query = queries.map((value) => value.text.slice("query=".length)).join("\n");
  const isMutation = /\bmutation\b/.test(query);
  if (isMutation && PROTECTED_GRAPHQL_PATTERN.test(query)) {
    return "raw gh api GraphQL mutation changes PR review/comment state";
  }
  // only the query's own text proves a read, so an unknown one stays refused
  const isRead = !isMutation && /^\s*(?:query\b|fragment\b|\{)/.test(query);
  return isSuspect && !isRead && queries.some((value) => value.hasUnknown)
    ? UNCLASSIFIABLE_WRITE
    : null;
}

function isCanonicalPublisher(
  words: readonly string[],
  expectedScript: string,
): boolean {
  if (basename(words[0] ?? "") !== "bun") return false;
  const invocation = words.slice(1);
  const scriptIndex = invocation[0] === "run" ? 1 : 0;
  const script = invocation[scriptIndex];
  if (
    script === undefined ||
    normalize(resolve(script)) !== expectedScript ||
    invocation[scriptIndex + 2] !== "--approval" ||
    typeof invocation[scriptIndex + 3] !== "string"
  )
    return false;
  const action = invocation[scriptIndex + 1];
  if (action === "publish") return invocation.length === scriptIndex + 4;
  return (
    action === "update" &&
    invocation[scriptIndex + 4] === "--review-id" &&
    /^[1-9][0-9]*$/.test(invocation[scriptIndex + 5] ?? "") &&
    invocation.length === scriptIndex + 6
  );
}

/** shells that run the text they are given */
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);

/** commands that run another command once for each item, put in place of a placeholder */
const PLACEHOLDER_COMMANDS = new Set(["xargs", "find", "parallel"]);

/** the drop-in that posts a plain pull-request comment */
const PR_COMMENT_SCRIPT = "gh-pr-comment.ts";

/** commands that only search text, so write-shaped text in their arguments is a pattern, not a call */
const TEXT_SEARCHERS = new Set(["grep", "egrep", "fgrep", "rg"]);

/** commands that only reshape piped text and never run it */
const TEXT_FILTERS = new Set(["head", "tail", "wc", "uniq", "cut", "tr", "nl", "cat"]);

/** commands that run nothing and read no command text, safe beside a search */
const INERT_COMMANDS = new Set(["cd", "ls", "pwd", "echo", "printf"]);

/** version-control subcommands that record, search or send text, each with the flags that would run it or write it to a file */
const TEXT_RECORDERS: Readonly<Record<string, { subcommands: ReadonlySet<string>; runner: RegExp }>> = {
  git: {
    subcommands: new Set(["add", "commit", "diff", "grep", "log", "push", "show", "status", "tag"]),
    runner: /^(?:-[A-Za-z]*O|--(?:op|out|ex|rec))/,
  },
  jj: {
    subcommands: new Set(["commit", "desc", "describe", "diff", "git", "log", "new", "show", "split", "squash", "st", "status"]),
    runner: /^--(?:conf|tool)/,
  },
};

/** a sed script that only prints the lines it selects */
const PRINTING_SED_SCRIPT = /^(?:[\d$]+(?:,[\d$]+)?|\/[^/]*\/(?:,\/[^/]*\/)?)p$/;

/**
 * classifies a script in which only data, such as a search pattern or a string,
 * spells a review write; every command must be a text search, a text filter, an
 * inert command, a version-control command that keeps text, or a gh call already
 * found to write nothing, because any other could run that text
 * @param script the script, none of whose commands makes the write itself
 * @returns the denial reason, or null when no command can run the text
 */
function classifyMentionedWrite(script: ShellScript): string | null {
  for (const command of script.commands) {
    if (command.outputs.length > 0) return "an output redirection could carry the review write to a file";
    const texts = script.resolve(command.words)[0]!.map((word) => word.text);
    // `xargs` adds arguments that are not shown, so it is no mere prefix
    const words = texts.slice(texts.findIndex((word) => word === "xargs" || !LAUNCHERS.includes(word)));
    const program = words[0];
    if (program === undefined || isGhCall(words) || TEXT_FILTERS.has(program)) continue;
    if (TEXT_SEARCHERS.has(program)) {
      if (words.some((word) => word.startsWith("--pre"))) return `${program} --pre could run the review write`;
      continue;
    }
    if (INERT_COMMANDS.has(program) && !command.isPiped) continue;
    if (keepsText(words)) continue;
    return UNCLASSIFIABLE_WRITE;
  }
  return null;
}

/** whether a version-control or sed command only records, searches or prints the text it is given */
function keepsText(words: readonly string[]): boolean {
  const [program, ...rest] = words;
  if (program === "sed") return rest[0] === "-n" && PRINTING_SED_SCRIPT.test(rest[1] ?? "") && !rest.slice(2).some((word) => word.startsWith("-"));
  const recorder = Object.hasOwn(TEXT_RECORDERS, program!) ? TEXT_RECORDERS[program!]! : null;
  const subcommand = rest.find((word, index) => word !== "--no-pager" && !["-C", "-R"].includes(word) && !["-C", "-R"].includes(rest[index - 1]!)) ?? "";

  return recorder !== null && recorder.subcommands.has(subcommand) && !rest.some((word) => recorder.runner.test(word));
}

/**
 * reports whether text spells a protected write, as a shell line, an argument
 * list or a request of a client library
 * @param text the text of a string, a file or a non-gh command
 * @returns whether running it could write
 */
function mentionsReviewWrite(text: string): boolean {
  const spelled = text.replace(/[\s"'`,\\[\]]+/g, " ");

  return (
    /(?:\b|-\w*O)[Gg][Hh]\b.{0,60}?\bpr (?:comment|review)\b/.test(spelled) ||
    (/\bmutation\b/.test(spelled) && PROTECTED_GRAPHQL_PATTERN.test(spelled)) ||
    (REVIEW_ROUTE_PATTERN.test(spelled) &&
      (WRITE_REQUEST_PATTERN.test(spelled) || (/\b(?:curl|wget)\b/.test(spelled) && TRANSFER_BODY_PATTERN.test(spelled))))
  );
}

/** marks the placeholder that `xargs`, `find` or `parallel` replaces with each item it reads */
function fillPlaceholders(words: readonly ResolvedWord[]): readonly ResolvedWord[] {
  if (!words.some(({ text }) => PLACEHOLDER_COMMANDS.has(basename(text)))) return words;
  const flag = words.findIndex(({ text }) => /^-[IJ]/.test(text));
  const placeholder = (flag === -1 ? "" : words[flag]!.text.slice(2) || words[flag + 1]?.text) || "{}";

  return words.map((word) =>
    word.text.includes(placeholder) ? { ...word, text: word.text.replaceAll(placeholder, UNKNOWN), hasUnknown: true } : word);
}

/** the text a command hands to a shell to run, or null when it hands none */
function nestedShellText(words: readonly string[]): string | null {
  if (words[programIndex(words)] === "eval") return words.slice(programIndex(words) + 1).join(" ");
  const shell = words.findIndex((word) => SHELLS.has(basename(word)));
  const flag = shell === -1 ? -1 : words.findIndex((word, index) => index > shell && SHELL_COMMAND_FLAG.test(word));

  return flag === -1 ? null : (words[flag + 1] ?? null);
}

/** whether a command's heredoc is a shell script, by its reader, its target file or its first line */
function feedsShell(command: ShellCommand, input: string): boolean {
  return (
    command.words.some((word) => SHELLS.has(basename(word.join("")))) ||
    command.outputs.some((target) => /\.(?:ba|z)?sh$/.test(target.join(""))) ||
    /^#!.*\b(?:ba|z)?sh\b/.test(input)
  );
}

/** the index of the word a simple command runs, behind its assignments and launchers */
function programIndex(words: readonly string[]): number {
  return words.findIndex((word) => !ASSIGNMENT.test(word) && !LAUNCHERS.includes(basename(word)) && !/^[-\d]/.test(word));
}

/** whether a simple command runs gh itself and cannot run its own arguments, as an alias or an extension would */
function isGhCall(words: readonly string[]): boolean {
  const program = programIndex(words);

  return isGh(words[program] ?? "") && !["alias", "extension", "codespace", "cs"].includes(words[program + 1] ?? "");
}

function isGh(word: string): boolean {
  return basename(word).toLowerCase() === "gh";
}

function looksLikeReviewWrite(command: string): boolean {
  // a lazy gh-then-subcommand pattern restarts at every gh word, which is
  // quadratic in their count; searching onward from the first gh is linear
  const gh = /\b[Gg][Hh]\b/.exec(command);
  if (gh === null) return false;
  const afterGh = gh.index + gh[0].length;

  return (
    matchesFrom(/\bpr\s+(?:comment|review)\b/g, command, afterGh) ||
    (matchesFrom(/\bapi\b/g, command, afterGh) &&
      (PROTECTED_GRAPHQL_PATTERN.test(command) || mentionsPullRoute(command)))
  );
}

/**
 * reports whether a whitespace-free word holds `repos/` or `repositories/` followed later by `/pulls/`
 * @param command shell command text
 * @returns whether any word names a REST pull-request route
 */
function mentionsPullRoute(command: string): boolean {
  // a backtracking `repos/[^\s]+/pulls/` pattern rescans the word from every
  // `repos/`, which is quadratic; locating the earliest prefix once is linear
  return command.split(/\s+/).some((word) => {
    const prefixEnd = Math.min(
      ...["repos/", "repositories/"].map((prefix) => {
        const index = word.indexOf(prefix);

        return index < 0 ? Infinity : index + prefix.length;
      }),
    );

    return prefixEnd !== Infinity && word.includes("/pulls/", prefixEnd + 1);
  });
}

/**
 * tests a global pattern against text from an offset, keeping word boundaries at the offset intact
 * @param pattern pattern with the global flag
 * @param text text to search
 * @param start offset at which the search begins
 * @returns whether the pattern matches at or after the offset
 */
function matchesFrom(pattern: RegExp, text: string, start: number): boolean {
  pattern.lastIndex = start;

  return pattern.test(text);
}

function canonicalJson(input: unknown): string {
  if (input === null || typeof input !== "object") {
    const serialized = JSON.stringify(input);
    if (serialized === undefined) {
      throw new Error("undefined is not valid canonical JSON");
    }
    return serialized;
  }
  if (Array.isArray(input)) return `[${input.map(canonicalJson).join(",")}]`;
  const object = input as JsonObject;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(",")}}`;
}

function hashJson(input: unknown): string {
  return hashBytes(Buffer.from(canonicalJson(input), "utf8"));
}

function hashBytes(input: Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

function objectValue(input: unknown, description: string): JsonObject {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`${description} must be an object`);
  }
  return input as JsonObject;
}

function arrayValue(input: unknown, description: string): readonly unknown[] {
  if (!Array.isArray(input)) throw new Error(`${description} must be an array`);
  return input;
}

function booleanValue(input: unknown, description: string): boolean {
  if (typeof input !== "boolean")
    throw new Error(`${description} must be a boolean`);
  return input;
}

function nonemptyString(input: unknown, description: string): string {
  if (typeof input !== "string" || input.trim() === "") {
    throw new Error(`${description} must be a nonempty string`);
  }
  return input;
}

function patternString(
  input: unknown,
  pattern: RegExp,
  description: string,
): string {
  const value = nonemptyString(input, description);
  if (!pattern.test(value)) throw new Error(`${description} is invalid`);
  return value;
}

function loginValue(input: unknown, description: string): string {
  return patternString(input, LOGIN_PATTERN, description);
}

function oidValue(input: unknown, description: string): string {
  return patternString(input, OID_PATTERN, description);
}

function sha256Value(input: unknown, description: string): string {
  return patternString(input, SHA256_PATTERN, description);
}

function safeId(input: unknown, description: string): string {
  return patternString(input, SAFE_ID_PATTERN, description);
}

function positiveInteger(input: unknown, description: string): number {
  if (!Number.isSafeInteger(input) || (input as number) <= 0) {
    throw new Error(`${description} must be a positive integer`);
  }
  return input as number;
}

function nonnegativeInteger(input: unknown, description: string): number {
  if (!Number.isSafeInteger(input) || (input as number) < 0) {
    throw new Error(`${description} must be a nonnegative integer`);
  }
  return input as number;
}

function nullablePositiveInteger(
  input: unknown,
  description: string,
): number | null {
  return input === null ? null : positiveInteger(input, description);
}

function nullableString(input: unknown, description: string): string | null {
  return input === null ? null : nonemptyString(input, description);
}

function httpUrl(input: unknown, description: string): string {
  const value = nonemptyString(input, description);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${description} must be an HTTP(S) URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${description} must be an HTTP(S) URL`);
  }
  return value;
}

function stringValue(input: unknown, description: string): string {
  if (typeof input !== "string")
    throw new Error(`${description} must be a string`);
  return input;
}

function enumValue<const Values extends readonly string[]>(
  input: unknown,
  values: Values,
  description: string,
): Values[number] {
  if (typeof input !== "string" || !values.includes(input)) {
    throw new Error(`${description} must be one of ${values.join(", ")}`);
  }
  return input as Values[number];
}

function uniqueArray<Value>(input: readonly Value[]): readonly Value[] {
  if (new Set(input).size !== input.length)
    throw new Error("duplicate values are not allowed");
  return input;
}

function pathValue(input: JsonObject, path: readonly string[]): unknown {
  let current: unknown = input;
  for (const segment of path) current = objectValue(current, segment)[segment];
  return current;
}

function readJsonFile(path: string, description: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`cannot read ${description}: ${(error as Error).message}`);
  }
}

function argumentValue(
  arguments_: readonly string[],
  name: string,
): string | undefined {
  const index = arguments_.indexOf(name);
  if (index === -1) return undefined;
  const value = arguments_[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

/** projects approved fields into T3’s schema for the same GitHub account */
function t3Call(receipt: ReviewPublicationReceipt, executable: string): JsonObject {
  const assessment = receipt.approved_assessment;
  const { owner, repo, host, pull_number: number, head_oid } = assessment.target;
  if (host !== "github.com") throw new Error("T3 relay requires github.com");
  const target = { repository: `${owner}/${repo}`, number };
  const payload = objectValue(JSON.parse(Buffer.from(receipt.payload_utf8_base64, "base64").toString("utf8")), "approved payload");
  if (assessment.kind === "review") {
    if (receipt.binding.submitted_event === null)
      throw new Error("self-authored PRs require the issue comments API via publish");
    const comments = (payload.comments as JsonObject[]).map(({ body, path, line, side, start_line }) => ({
      body, path, line, side: side === "LEFT" ? "old" : "new",
      ...(start_line === undefined ? {} : { startLine: start_line }),
    }));
    return {
      tool: "mcp__t3_code__pull_request_review",
      arguments: {
        ...target, expectedHeadSha: head_oid, body: payload.body, comments,
        verdict: payload.event === "REQUEST_CHANGES" ? "request-changes" : "comment",
      },
    };
  }
  const tool = "mcp__t3_code__pull_request_respond";
  if (assessment.kind !== "discussion-reply" || assessment.operation === "reply-issue")
    return { tool, arguments: { ...target, body: payload.body } };

  const reply = assessment.operation === "reply-inline";
  const id = reply ? assessment.comment_id : assessment.thread_comment_id;
  const threads = listReviewThreads(
    (args) => runGitHubRead(executable, args), "native", { host, owner, repo, number },
  );
  const reviewThreadId = threads.find((thread) => id !== null && thread.comment_ids.includes(id))?.node_id;
  if (!reviewThreadId) throw new Error("approved comment has no live T3 review thread");
  const operation = reply ? { body: payload.body } : { resolved: assessment.operation === "resolve-thread" };
  return { tool, arguments: { ...target, reviewThreadId, ...operation } };
}

// index the original file by the exact outgoing call because T3 has no approval argument,
// then repeat the live checks at PreToolUse, including CI selection
function relayIndex(call: JsonObject): string {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error("T3 relay requires a private Unix temporary directory");
  const directory = resolve(tmpdir(), `coding-review-${uid}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0)
    throw new Error("unsafe review relay directory");
  return resolve(directory, hashJson(call));
}

const REVIEW_TOOL = /^(?:.+__)?pull_request_(review|respond)$/u;
const GITHUB_REVIEW_TOOL = /^mcp__.+__github_(?:add_review_to_pr|dismiss_pull_request_review|reply_to_review_comment|update_review_comment|(?:un)?resolve_review_thread)$/u;
const RELAY_HELP = "Use coding:pr directions/review-publishing.md. Obtain independent approval, run review-publication.ts t3 --approval FILE and relay its exact overall body, inline comments and target or classified reply.";

function guardRelay(name: string, input: unknown): void {
  const action = REVIEW_TOOL.exec(name)?.[1];
  if (!action || !/^(?:(?:mcp__)?t3_code__)?pull_request_(?:review|respond)$/u.test(name))
    throw new Error("unsupported review transport");
  const call = { tool: `mcp__t3_code__pull_request_${action}`, arguments: objectValue(input, "review arguments") };
  const path = relayIndex(call);
  let index: JsonObject;
  try {
    index = objectValue(readJsonFile(path, "T3 relay index"), "relay index");
  } catch {
    throw new Error("No prepared relay matches these arguments.");
  }
  const receipt = validateReviewPublicationReceipt(readJsonFile(nonemptyString(index.path, "approval path"), "T3 approval"));
  if (hashJson(receipt) !== index.digest || publishReviewPublication(receipt, { t3: true }) !== canonicalJson(call))
    throw new Error("approval or live T3 arguments changed");
  process.stdout.write(hookEnvelope({ decision: "allow", reason: "Exact approved T3 review publication." }));
}

/** detects literal review tool access without evaluating wrapper code */
function accessesReviewTool(source: string): boolean {
  // load the parser only for possible review wrappers so shell guards need no packages
  if (!/pull_request_|github_|\\[ux]/u.test(source)) return false;
  const { parse } = require("acorn@8.15.0") as typeof import("acorn");
  const { simple } = require("acorn-walk@8.3.4") as typeof import("acorn-walk");
  const tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  let found = false;
  simple(tree, {
    MemberExpression({ object, property, computed }) {
      if (object.type !== "Identifier" || object.name !== "tools") return;
      let name: unknown;
      if (!computed && property.type === "Identifier") name = property.name;
      if (computed && property.type === "Literal") name = property.value;
      if (computed && property.type === "TemplateLiteral" && property.expressions.length === 0)
        name = property.quasis[0]?.value.cooked;
      if (typeof name === "string" && (REVIEW_TOOL.test(name) || GITHUB_REVIEW_TOOL.test(name))) found = true;
    },
  });
  return found;
}

/** validates the single generated review call in a wrapper */
function guardWrapper(input: unknown): void {
  const fields = typeof input === "string" ? { code: input } : objectValue(input, "wrapper input");
  const source = fields.code ?? fields.input ?? fields.source ?? fields.script ?? fields.command ?? fields.cmd;
  if (typeof source !== "string" || !accessesReviewTool(source)) return;
  const match = /^text\(await tools\.(mcp__t3_code__pull_request_(?:review|respond))\((\{[\s\S]*\})\)\);?$/u.exec(source.trim());
  if (!match) throw new Error("use one text(await tools.TOOL(JSON)) call");
  guardRelay(match[1], JSON.parse(match[2]));
}

function runGuard(): void {
  const rawInput = readFileSync(0, "utf8");
  let command: string;
  try {
    const envelope = objectValue(JSON.parse(rawInput) as unknown, "hook input");
    const name = String(envelope.tool_name ?? envelope.toolName ?? "");
    const raw = envelope.tool_input ?? envelope.toolInput;
    const wrapper = name === "functions.exec" || name === "functions__exec";
    if (wrapper || REVIEW_TOOL.test(name) || GITHUB_REVIEW_TOOL.test(name)) {
      try {
        if (wrapper) return guardWrapper(raw);
        const input = objectValue(raw, "review tool input");
        return guardRelay(name, hookHarness() === "grok" && input.tool_name === name ? input.tool_input : input);
      } catch (error) {
        throw new Error(`${RELAY_HELP} ${(error as Error).message}`);
      }
    }
    const toolInput = objectValue(raw, "hook tool input");
    const candidate = toolInput.command ?? toolInput.cmd;
    if (candidate === undefined && name && !["Bash", "exec_command", "shell_command", "shell"].includes(name)) return;
    if (typeof candidate !== "string")
      throw new Error("shell command is missing");
    command = candidate;
  } catch (error) {
    process.stdout.write(
      hookEnvelope({
        decision: "deny",
        reason: `Review publication validation is unavailable: ${(error as Error).message}`,
      }),
    );
    return;
  }
  const pluginRoot =
    process.env.PLUGIN_ROOT ??
    process.env.GROK_PLUGIN_ROOT ??
    process.env.CLAUDE_PLUGIN_ROOT ??
    defaultPluginRoot;
  const decision = classifyReviewPublicationCommand(command, pluginRoot);
  if (decision.decision !== "ignore")
    process.stdout.write(hookEnvelope(decision));
}

function printUsage(): never {
  process.stderr.write(
    [
      "usage:",
      "  review-publication.ts approve --assessment FILE [--parent-approval FILE]",
      "  review-publication.ts t3 --approval FILE [--wrapper]",
      "  review-publication.ts validate --approval FILE",
      "  review-publication.ts publish --approval FILE [--dry-run]",
      "  review-publication.ts update --approval FILE --review-id N [--dry-run]",
      "  review-publication.ts policy-hash --host HOST --owner OWNER --repo REPO --base-ref REF",
      "  review-publication.ts checks --host HOST --owner OWNER --repo REPO --head OID",
      "  review-publication.ts guard",
      "",
    ].join("\n"),
  );
  process.exit(2);
}

function main(arguments_: readonly string[]): void {
  const [action, ...options] = arguments_;
  if (action === "guard") {
    if (options.length > 0) printUsage();
    runGuard();
    return;
  }
  if (action === "policy-hash") {
    const host = argumentValue(options, "--host");
    const owner = argumentValue(options, "--owner");
    const repo = argumentValue(options, "--repo");
    const baseRef = argumentValue(options, "--base-ref");
    if (!host || !owner || !repo || !baseRef) printUsage();
    const target = {
      host: patternString(host, HOST_PATTERN, "GitHub host"),
      owner: patternString(owner, OWNER_PATTERN, "repository owner"),
      repo: patternString(repo, REPO_PATTERN, "repository name"),
      base_ref: nonemptyString(baseRef, "base ref"),
    };
    process.stdout.write(`${JSON.stringify({
      required_policy_sha256: readLiveRequiredPolicyHash(
        process.env.REVIEW_PUBLICATION_GH_BIN ?? "gh",
        target,
      ),
    })}\n`);
    return;
  }
  if (action === "checks") {
    const host = argumentValue(options, "--host");
    const owner = argumentValue(options, "--owner");
    const repo = argumentValue(options, "--repo");
    const head = argumentValue(options, "--head");
    if (!host || !owner || !repo || !head) printUsage();
    process.stdout.write(`${JSON.stringify(readLiveCiChecks(
      process.env.REVIEW_PUBLICATION_GH_BIN ?? "gh",
      {
        host: patternString(host, HOST_PATTERN, "GitHub host"),
        owner: patternString(owner, OWNER_PATTERN, "repository owner"),
        repo: patternString(repo, REPO_PATTERN, "repository name"),
        head_oid: oidValue(head, "head OID"),
      },
    ))}\n`);
    return;
  }
  const approvalPath = argumentValue(options, "--approval");
  if (action === "approve") {
    const assessmentPath = argumentValue(options, "--assessment");
    if (assessmentPath === undefined) printUsage();
    const parentPath = argumentValue(options, "--parent-approval");
    const receipt = createReviewPublicationReceipt(
      readJsonFile(assessmentPath, "review assessment"),
      parentPath === undefined
        ? undefined
        : readJsonFile(parentPath, "parent review approval"),
    );
    process.stdout.write(`${canonicalJson(receipt)}\n`);
    return;
  }
  if (
    (action === "t3" || action === "publish" || action === "validate" || action === "update") &&
    approvalPath !== undefined
  ) {
    const receipt = validateReviewPublicationReceipt(
      readJsonFile(approvalPath, "review publication approval"),
    );
    if (action === "t3") {
      const output = publishReviewPublication(receipt, { t3: true });
      const call = JSON.parse(output) as JsonObject;
      writeFileSync(
        relayIndex(call),
        canonicalJson({ path: resolve(approvalPath), digest: hashJson(receipt) }),
        { mode: 0o600 },
      );
      const relay = options.includes("--wrapper")
        ? `text(await tools.${call.tool}(${canonicalJson(call.arguments)}))`
        : output;
      process.stdout.write(`${relay}\n`);
      return;
    }
    if (action === "validate") {
      process.stdout.write(
        `${JSON.stringify({ valid: true, payload_sha256: receipt.payload_sha256 })}\n`,
      );
      return;
    }
    if (action === "update") {
      const id = argumentValue(options, "--review-id");
      if (id === undefined || !/^[1-9][0-9]*$/.test(id)) printUsage();
      process.stdout.write(
        updateReviewPublication(receipt, Number(id), {
          dryRun: options.includes("--dry-run"),
        }),
      );
      return;
    }
    const output = publishReviewPublication(receipt, {
      dryRun: options.includes("--dry-run"),
    });
    process.stdout.write(output);
    return;
  }
  printUsage();
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exit(1);
  }
}
