/**
 * the `gh pr` subcommands behind the `gh-pr-<subcommand>.ts` drop-ins. on a
 * developer machine each runs `gh pr <subcommand>` unchanged; in environments
 * that block GitHub's GraphQL endpoint (see route.ts for why) it is served
 * through REST and the Claude Code cloud proxy's `/ccr/` routes. on both
 * routes `create` opens a draft unless a hotfix names its incident, and
 * `ready` leaves draft only on the evidence its command names.
 */

import { CLOSE_FLAGS, CREATE_FLAGS, JSON_FLAGS, READY_FLAGS, parseArgs, value } from "./args.ts";
import {
  checkFromRun,
  checkFromStatus,
  latestCheckRuns,
  rollupFromRun,
  rollupFromStatus,
  workflowRunsToRead,
} from "./checks.ts";
import { detectRoute } from "./detect.ts";
import { REVIEW_LANGUAGE_PATTERN } from "./review-language.ts";
import {
  api,
  apiItems,
  currentBranch,
  parseRepositorySpec,
  printJson,
  readBody,
  requestedFields,
  resolveRepository,
  runWrapper,
  WrapperError,
} from "./route.ts";

import type { ReviewPublicationReceipt } from "../../skills/pr/scripts/review-publication.ts";
import type { CheckRun, CommitStatus, WorkflowRun } from "./checks.ts";
import type { ParsedArgs } from "./args.ts";
import type { Handler, Repository } from "./route.ts";

/** the evidence one ready command names for its transition */
type ReadinessRequest =
  | { readonly kind: "undo" }
  | { readonly kind: "unreviewed"; readonly userWords: string }
  | {
      readonly kind: "reviewed";
      readonly approval: string;
      readonly reviewId: number;
      readonly acceptedCaps: readonly string[];
      /** the user's words accepting the caps, present exactly when caps are accepted */
      readonly userWords: string | undefined;
    };

/** the create drop-in's own flag: the documented incident URL that authorizes opening a hotfix ready */
const HOTFIX = "hotfix-incident";

/** the drop-ins' flag quoting the user's own words for an exception to review */
const USER_WORDS = "user-words";

/** the GitHub review state each review event the publisher submits leaves */
const SUBMITTED_STATES: Readonly<Record<string, string>> = { COMMENT: "COMMENTED", REQUEST_CHANGES: "CHANGES_REQUESTED" };

/**
 * CI variants of an approved review body that report a passing review: green
 * CI, or CI that has not run because its checks skip drafts or the head has
 * none, which leaving draft starts
 */
const PASSING_VARIANTS = ["green", "not_run", "no_checks"] as const;

/** the REST review fields the ready check reads */
interface Review {
  readonly id: number;
  readonly commit_id: string;
  readonly body: string;
  readonly state: string;
  readonly user: { readonly login: string } | null;
}

/** the REST pull-request fields this wrapper reads */
interface Pull {
  readonly number: number;
  readonly html_url: string;
  readonly title: string;
  readonly body: string | null;
  readonly state: string;
  readonly draft?: boolean;
  readonly user: { readonly login: string } | null;
  readonly base: { readonly ref: string; readonly sha: string };
  readonly head: {
    readonly ref: string;
    readonly sha: string;
    readonly user?: { readonly login: string };
    readonly repo: {
      readonly name: string;
      readonly full_name: string;
      readonly node_id: string;
      readonly owner: { readonly login: string; readonly node_id: string };
    } | null;
  };
  readonly changed_files?: number;
  readonly additions?: number;
  readonly deletions?: number;
  readonly mergeable_state?: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly closed_at: string | null;
  readonly merged_at: string | null;
  readonly merge_commit_sha: string | null;
  readonly merged_by?: { readonly login: string } | null;
  readonly labels: readonly { readonly node_id: string; readonly name: string; readonly description: string | null; readonly color: string }[];
  readonly assignees: readonly { readonly node_id: string; readonly login: string }[];
}

/**
 * operations the coding skills run that the REST route cannot serve, with the
 * reason; a flag here fails fast instead of half-working
 */
export const UNSUPPORTED: Readonly<Record<string, string>> = {
  "closing-issue links":
    "closingIssuesReferences and add/removeCloseIssueReferences are GraphQL-only; publish without them and report each resolving issue for a maintainer to link in the PR's Development sidebar",
  "gh stack":
    "the gh-stack extension calls GitHub itself and cannot be rerouted by this wrapper",
  "--delete-branch":
    "the Claude Code cloud proxy refuses deleting a branch ref through REST and git push alike; delete the branch from a developer machine",
};

/** `--json` fields the REST route can produce for `view` and `list` */
const PR_FIELDS = [
  "number",
  "url",
  "title",
  "body",
  "state",
  "isDraft",
  "baseRefName",
  "baseRefOid",
  "headRefName",
  "headRefOid",
  "headRepository",
  "headRepositoryOwner",
  "author",
  "changedFiles",
  "additions",
  "deletions",
  "mergeStateStatus",
  "statusCheckRollup",
  "createdAt",
  "updatedAt",
  "closed",
  "closedAt",
  "mergedAt",
  "mergedBy",
  "mergeCommit",
  "labels",
  "assignees",
] as const;

/** fields the list endpoint omits, which need the per-PR detail read */
const DETAIL_FIELDS = new Set(["changedFiles", "additions", "deletions", "mergeStateStatus", "mergedBy"]);

/**
 * names a pull request's state as `gh` does, which REST reports as `closed` for merged ones
 * @param pull - REST pull request
 * @returns OPEN, CLOSED or MERGED
 */
function displayState(pull: Pull): string {
  return pull.merged_at ? "MERGED" : String(pull.state).toUpperCase();
}

/**
 * projects one REST pull request onto `gh`'s field names
 * @param repository - target repository
 * @param pull - REST pull request
 * @param fields - requested field names
 * @returns the projection
 */
async function project(
  repository: Repository,
  pull: Pull,
  fields: readonly string[],
): Promise<Record<string, unknown>> {
  const detail = fields.some((field) => DETAIL_FIELDS.has(field)) && pull.changed_files === undefined
    ? await api<Pull>(repository, `repos/${repository.owner}/${repository.repo}/pulls/${pull.number}`)
    : pull;
  const headOwner = detail.head.repo?.owner.login ?? detail.head.user?.login;
  const projections: Record<string, () => unknown> = {
    number: () => detail.number,
    url: () => detail.html_url,
    title: () => detail.title,
    body: () => detail.body ?? "",
    state: () => displayState(detail),
    isDraft: () => detail.draft === true,
    baseRefName: () => detail.base.ref,
    baseRefOid: () => detail.base.sha,
    headRefName: () => detail.head.ref,
    headRefOid: () => detail.head.sha,
    headRepository: () => (detail.head.repo ? { id: detail.head.repo.node_id, name: detail.head.repo.name } : null),
    headRepositoryOwner: () => ({ id: detail.head.repo?.owner.node_id ?? "", login: headOwner }),
    author: () => ({ login: detail.user?.login }),
    changedFiles: () => detail.changed_files,
    additions: () => detail.additions,
    deletions: () => detail.deletions,
    mergeStateStatus: () => String(detail.mergeable_state ?? "unknown").toUpperCase(),
    createdAt: () => detail.created_at,
    updatedAt: () => detail.updated_at,
    closed: () => detail.state === "closed",
    closedAt: () => detail.closed_at,
    mergedAt: () => detail.merged_at,
    mergedBy: () => (detail.merged_by ? { login: detail.merged_by.login } : null),
    mergeCommit: () => (detail.merged_at && detail.merge_commit_sha ? { oid: detail.merge_commit_sha } : null),
    labels: () =>
      detail.labels.map((label) => ({ id: label.node_id, name: label.name, description: label.description ?? "", color: label.color })),
    assignees: () => detail.assignees.map((assignee) => ({ id: assignee.node_id, login: assignee.login })),
  };
  const entries: [string, unknown][] = [];
  for (const field of fields) {
    entries.push([
      field,
      field === "statusCheckRollup"
        ? await rollup(repository, detail.head.sha)
        : projections[field]!(),
    ]);
  }
  return Object.fromEntries(entries);
}

async function readRuns(repository: Repository, sha: string): Promise<CheckRun[]> {
  const pages = await api<{ check_runs: CheckRun[] }[]>(
    repository,
    `repos/${repository.owner}/${repository.repo}/commits/${sha}/check-runs?per_page=100`,
    { paginate: true },
  );
  return pages.flatMap((page) => page.check_runs);
}

/**
 * reads the check runs that decide CI on one revision: the newest run of each
 * check under `latestCheckRuns`, the rule the review publisher applies, so a
 * run that concurrency cancelled and replaced cannot hold CI red
 * @param repository - target repository
 * @param sha - the revision
 * @returns the deciding check runs
 */
async function readLatestRuns(repository: Repository, sha: string): Promise<CheckRun[]> {
  const runs = await readRuns(repository, sha);
  const workflows = new Map(
    await Promise.all(
      workflowRunsToRead(runs, repository).map(
        async (runId) =>
          [runId, await api<WorkflowRun>(repository, `repos/${repository.owner}/${repository.repo}/actions/runs/${runId}`)] as const,
      ),
    ),
  );
  return latestCheckRuns(runs, repository, workflows);
}

async function readStatuses(repository: Repository, sha: string): Promise<CommitStatus[]> {
  const pages = await api<{ statuses: CommitStatus[] }[]>(
    repository,
    `repos/${repository.owner}/${repository.repo}/commits/${sha}/status?per_page=100`,
    { paginate: true },
  );
  return pages.flatMap((page) => page.statuses);
}

async function rollup(repository: Repository, sha: string): Promise<unknown[]> {
  const [runs, statuses] = await Promise.all([
    readRuns(repository, sha),
    readStatuses(repository, sha),
  ]);
  return [...runs.map(rollupFromRun), ...statuses.map(rollupFromStatus)];
}

/**
 * resolves a pull-request selector — number, URL, or branch — like `gh pr`
 * @param repository - target repository
 * @param selector - the positional selector, or undefined for the current branch
 * @returns the target repository and the REST pull request
 */
async function selectPull(
  repository: Repository,
  selector: string | undefined,
): Promise<{ repository: Repository; pull: Pull }> {
  const url = selector ? /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/(\d+)/u.exec(selector) : null;
  const target = url ? parseRepositorySpec(selector!) : repository;
  const root = `repos/${target.owner}/${target.repo}`;
  const number = url?.[1] ?? (selector && /^#?\d+$/u.test(selector) ? selector.replace("#", "") : undefined);
  if (number !== undefined)
    return { repository: target, pull: await api<Pull>(target, `${root}/pulls/${number}`) };
  // like `gh pr view`, the current branch is looked up in the target repository's
  // own namespace, while a named branch matches any head, a fork's included
  const branch = selector ?? `${target.owner}:${await currentBranch()}`;
  const [owner, ref] = branch.includes(":") ? branch.split(":", 2) : [undefined, branch];
  const head = owner === undefined ? "" : `&head=${encodeURIComponent(`${owner}:${ref}`)}`;
  const pull =
    (await firstHead(target, `${root}/pulls?state=open${head}`, ref!)) ??
    (await firstHead(target, `${root}/pulls?state=all${head}`, ref!));
  if (!pull) throw new WrapperError(`no pull requests found for branch "${ref}"`);
  return { repository: target, pull };
}

/**
 * finds the first pull request on a list endpoint whose head branch is `ref`
 * @param repository - supplies the host
 * @param path - the pulls list path
 * @param ref - the head branch name
 * @returns the pull request, or undefined when no page has one
 */
async function firstHead(repository: Repository, path: string, ref: string): Promise<Pull | undefined> {
  for await (const pull of apiItems<Pull>(repository, path)) if (pull.head.ref === ref) return pull;
  return undefined;
}

async function repositoryFor(parsed: ParsedArgs): Promise<Repository> {
  return await resolveRepository(value(parsed, "repo"), process.env);
}

async function view(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, JSON_FLAGS);
  const { repository, pull } = await selectPull(await repositoryFor(parsed), parsed.positionals[0]);
  const fields = value(parsed, "json");
  if (fields === undefined) {
    process.stdout.write(
      `${pull.title} #${pull.number}\n${displayState(pull)}${pull.draft ? " (draft)" : ""} • ${pull.user?.login} wants to merge into ${pull.base.ref} from ${pull.head.ref}\n\n${pull.body ?? ""}\n\nView this pull request on GitHub: ${pull.html_url}\n`,
    );
    return 0;
  }
  await printJson(await project(repository, pull, requestedFields(fields, PR_FIELDS)), value(parsed, "jq"));
  return 0;
}

async function listPulls(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    values: ["head", "state", "limit", ...JSON_FLAGS.values],
    aliases: { H: "head", s: "state", L: "limit", ...JSON_FLAGS.aliases },
  });
  const repository = await repositoryFor(parsed);
  const state = value(parsed, "state") ?? "open";
  if (!["open", "closed", "merged", "all"].includes(state))
    throw new WrapperError(`invalid --state "${state}"`);
  const query = new URLSearchParams({ state: state === "merged" ? "closed" : state });
  // REST filters a head only as OWNER:BRANCH, while `gh pr list --head` matches the branch in any fork
  const head = value(parsed, "head");
  if (head?.includes(":")) query.set("head", head);
  const ref = head?.includes(":") ? head.split(":", 2)[1] : head;
  const limit = Number(value(parsed, "limit") ?? 30);
  const pulls: Pull[] = [];
  for await (const pull of apiItems<Pull>(repository, `repos/${repository.owner}/${repository.repo}/pulls?${query}`)) {
    if (ref !== undefined && pull.head.ref !== ref) continue;
    if (state === "merged" && !pull.merged_at) continue;
    pulls.push(pull);
    if (pulls.length >= limit) break;
  }
  const fields = value(parsed, "json");
  if (fields === undefined) {
    for (const pull of pulls)
      process.stdout.write(`${pull.number}\t${pull.title}\t${pull.head.ref}\t${displayState(pull)}\n`);
    return 0;
  }
  const names = requestedFields(fields, PR_FIELDS);
  const rows = [];
  for (const pull of pulls) rows.push(await project(repository, pull, names));
  await printJson(rows, value(parsed, "jq"));
  return 0;
}

/**
 * reads the hotfix exception, the one way to open a pull request that is not a draft
 * @param parsed - parsed create arguments
 * @returns the documented incident's URL and the user's words authorizing it, or undefined for an ordinary draft
 */
function hotfixIncident(parsed: ParsedArgs): { readonly url: string; readonly userWords: string } | undefined {
  const url = value(parsed, HOTFIX);
  const userWords = value(parsed, USER_WORDS);
  if (url === undefined) {
    if (userWords !== undefined) throw new WrapperError(`--${USER_WORDS} quotes the user only beside --${HOTFIX}`);
    return undefined;
  }
  if (parsed.booleans.has("draft"))
    throw new WrapperError(`--${HOTFIX} opens a ready pull request, so it cannot be combined with --draft`);
  if (!/^https:\/\/[^\s/]+\/\S+$/u.test(url))
    throw new WrapperError(`--${HOTFIX} needs the documented incident URL that authorizes the hotfix, such as https://<host>/<incident>`);
  if (userWords === undefined || userWords.trim() === "")
    throw new WrapperError(`--${HOTFIX} needs --${USER_WORDS} quoting the user authorizing the hotfix to open ready`);
  return { url, userWords };
}

/**
 * records the exception a transition rests on, on stderr so stdout stays the command's own output
 * @param lines - the exception's evidence, one line each
 */
function reportException(...lines: readonly string[]): void {
  process.stderr.write(lines.map((line) => `${line}\n`).join(""));
}

/**
 * opens a pull request as a draft, or ready only for a hotfix whose incident
 * the command names. gh receives every other argument verbatim, so the
 * native route keeps all of gh's own create flags
 * @param argv - arguments after the subcommand
 * @returns the exit code
 */
async function create(argv: readonly string[]): Promise<number> {
  if (detectRoute(process.env) === "native") {
    const parsed = parseArgs(argv, { ...CREATE_FLAGS, values: [...CREATE_FLAGS.values, HOTFIX, USER_WORDS] });
    const incident = hotfixIncident(parsed);
    const forwarded = parsed.tokens
      .filter((token) => token.flag !== "draft" && token.flag !== HOTFIX && token.flag !== USER_WORDS)
      .flatMap((token) => token.words);
    const child = Bun.spawn(["gh", "pr", "create", ...forwarded, ...(incident === undefined ? ["--draft"] : [])], {
      stdio: ["inherit", "inherit", "inherit"],
    });
    const status = await child.exited;
    if (status === 0 && incident !== undefined) reportHotfix(incident);
    return status;
  }
  const parsed = parseArgs(argv, {
    values: ["title", "body-file", "base", "head", HOTFIX, USER_WORDS],
    booleans: ["draft"],
    aliases: { t: "title", F: "body-file", B: "base", H: "head", d: "draft" },
  });
  const incident = hotfixIncident(parsed);
  const repository = await repositoryFor(parsed);
  const root = `repos/${repository.owner}/${repository.repo}`;
  const title = value(parsed, "title");
  if (title === undefined) throw new WrapperError("--title is required when routed through REST");
  const base =
    value(parsed, "base") ?? (await api<{ default_branch: string }>(repository, root)).default_branch;
  const pull = await api<Pull>(repository, `${root}/pulls`, {
    method: "POST",
    body: {
      title,
      body: (await readBody(value(parsed, "body-file"))) ?? "",
      base,
      head: value(parsed, "head") ?? (await currentBranch()),
      draft: incident === undefined,
    },
  });
  process.stdout.write(`${pull.html_url}\n`);
  if (incident !== undefined) reportHotfix(incident);
  return 0;
}
create.routesItself = true;

/**
 * records the incident and the user's words a hotfix opened ready on
 * @param incident - the hotfix exception
 * @param incident.url - the documented incident
 * @param incident.userWords - the user's words authorizing it
 */
function reportHotfix(incident: { readonly url: string; readonly userWords: string }): void {
  reportException(`opened ready for hotfix incident ${incident.url}`, `on the user's words: ${JSON.stringify(incident.userWords)}`);
}

async function edit(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    values: ["title", "body-file", "base"],
    aliases: { t: "title", F: "body-file", B: "base" },
  });
  const { repository, pull } = await selectPull(await repositoryFor(parsed), parsed.positionals[0]);
  const changes: Record<string, string> = {};
  const title = value(parsed, "title");
  if (title !== undefined) changes.title = title;
  const body = await readBody(value(parsed, "body-file"));
  if (body !== undefined) changes.body = body;
  const base = value(parsed, "base");
  if (base !== undefined) changes.base = base;
  if (Object.keys(changes).length > 0)
    await api(repository, `repos/${repository.owner}/${repository.repo}/pulls/${pull.number}`, { method: "PATCH", body: changes });
  process.stdout.write(`${pull.html_url}\n`);
  return 0;
}

/**
 * reads which readiness evidence a ready command names, refusing a mix before any call
 * @param parsed - parsed ready arguments
 * @returns the transition and the evidence it rests on
 */
function readinessRequest(parsed: ParsedArgs): ReadinessRequest {
  const approval = value(parsed, "approval");
  const reviewId = value(parsed, "review-id");
  const acceptedCaps = parsed.values.get("accept-trust-cap") ?? [];
  const userWords = value(parsed, "user-words");
  const isUnreviewed = parsed.booleans.has("unreviewed");
  const namesReview = approval !== undefined || reviewId !== undefined || acceptedCaps.length > 0;
  if (parsed.booleans.has("undo")) {
    if (namesReview || isUnreviewed || userWords !== undefined)
      throw new WrapperError("--undo returns a pull request to draft and takes no readiness evidence");
    return { kind: "undo" };
  }
  if (userWords !== undefined && userWords.trim() === "") throw new WrapperError("--user-words needs the user's own words");
  if (isUnreviewed) {
    if (namesReview)
      throw new WrapperError("--unreviewed names no review, so it takes no --approval, --review-id, or --accept-trust-cap");
    if (userWords === undefined)
      throw new WrapperError("--unreviewed needs --user-words quoting the user's request to mark the pull request ready without review");
    return { kind: "unreviewed", userWords };
  }
  if (approval === undefined)
    throw new WrapperError(
      "marking a pull request ready needs --approval <receipt> --review-id <id> of its posted passing review, or --unreviewed --user-words <quote> when the user asked for readiness without review; --undo returns it to draft",
    );
  if (reviewId === undefined || !/^[1-9]\d*$/u.test(reviewId))
    throw new WrapperError("--review-id needs the numeric ID of the review the approval receipt published");
  if (acceptedCaps.length > 0 && userWords === undefined)
    throw new WrapperError("--accept-trust-cap needs --user-words quoting the user accepting it");
  if (acceptedCaps.length === 0 && userWords !== undefined)
    throw new WrapperError("--user-words quotes the user only for --unreviewed or --accept-trust-cap");
  return { kind: "reviewed", approval, reviewId: Number(reviewId), acceptedCaps, userWords };
}

/**
 * reads an approval receipt and checks that its review passed, with every trust cap accepted
 * @param path - the receipt file
 * @param acceptedCaps - trust caps the command quotes the user accepting
 * @returns the validated receipt
 */
async function readPassingApproval(path: string, acceptedCaps: readonly string[]): Promise<ReviewPublicationReceipt> {
  // loaded only here, so no other drop-in loads the review publisher
  const { validateReviewPublicationReceipt } = await import("../../skills/pr/scripts/review-publication.ts");
  let receipt: ReviewPublicationReceipt;
  try {
    receipt = validateReviewPublicationReceipt(JSON.parse(await Bun.file(path).text()) as unknown);
  } catch (error) {
    throw new WrapperError(`the approval receipt is unusable: ${(error as Error).message}`);
  }
  if (receipt.kind !== "review" || receipt.binding.substantive_verdict !== "PASS")
    throw new WrapperError("the approval receipt is not a passing independent review");
  const caps: readonly string[] = receipt.binding.trust_caps;
  for (const cap of acceptedCaps) {
    // a red-CI cap leaves the review loop for CI repair, so no user acceptance can stand in for green CI
    if (cap === "ci-red") throw new WrapperError("the ci-red trust cap is repaired, never accepted");
    if (!caps.includes(cap)) throw new WrapperError(`the review carries no ${cap} trust cap to accept`);
  }
  const unaccepted = caps.filter((cap) => !acceptedCaps.includes(cap));
  if (unaccepted.length > 0)
    throw new WrapperError(
      `the review carries the ${unaccepted.join(", ")} trust cap; mark it ready only after the user accepts it, with ${unaccepted.map((cap) => `--accept-trust-cap ${cap}`).join(" ")} --user-words "<their words>"`,
    );
  return receipt;
}

/**
 * checks that the receipt's review is posted, submitted, and still the publisher's latest verdict on the selected pull request's current head and base
 * @param repository - target repository
 * @param pull - the live pull request
 * @param receipt - the validated approval receipt
 * @param reviewId - the posted review's ID
 * @returns the CI variant whose approved body the review carries
 */
async function assertPostedReview(
  repository: Repository,
  pull: Pull,
  receipt: ReviewPublicationReceipt,
  reviewId: number,
): Promise<(typeof PASSING_VARIANTS)[number]> {
  const { binding } = receipt;
  if (
    binding.host.toLowerCase() !== repository.host.toLowerCase() ||
    binding.owner.toLowerCase() !== repository.owner.toLowerCase() ||
    binding.repo.toLowerCase() !== repository.repo.toLowerCase() ||
    binding.pull_number !== pull.number
  )
    throw new WrapperError("the approval receipt reviews another pull request");
  if (pull.state !== "open") throw new WrapperError("only an open pull request can be marked ready");
  if (pull.head.sha !== binding.head_oid || pull.base.sha !== binding.base_oid || pull.base.ref !== binding.base_ref)
    throw new WrapperError("the review does not cover the pull request's current head and base; review the current head first");
  if (pull.user?.login.toLowerCase() !== binding.pr_author_login.toLowerCase())
    throw new WrapperError("the approval receipt names another pull request author");
  let body: unknown;
  if (binding.submitted_event === null) {
    const { selectConversationReview } = await import("../../skills/pr/scripts/review-publication.ts");
    const pages = await api<unknown[][]>(repository, `repos/${repository.owner}/${repository.repo}/issues/${pull.number}/comments?per_page=100`, {
      paginate: true,
    });
    const comment = selectConversationReview(pages.flat(), binding.publisher_login);
    if (comment?.id !== reviewId) throw new WrapperError(`review comment ${reviewId} is not posted by the publisher on this pull request`);
    body = comment.body;
  } else {
    const pages = await api<Review[][]>(repository, `repos/${repository.owner}/${repository.repo}/pulls/${pull.number}/reviews?per_page=100`, {
      paginate: true,
    });
    const reviews = pages.flat();
    const review = reviews.find((candidate) => candidate.id === reviewId);
    if (review === undefined) throw new WrapperError(`review ${reviewId} is not posted on this pull request`);
    const byPublisher = (candidate: Review): boolean => candidate.user?.login.toLowerCase() === binding.publisher_login.toLowerCase();
    if (!byPublisher(review)) throw new WrapperError(`review ${reviewId} was not posted by the receipt's publisher`);
    if (review.commit_id !== binding.head_oid) throw new WrapperError(`review ${reviewId} is not of the current head`);
    if (review.state !== SUBMITTED_STATES[binding.submitted_event ?? ""])
      throw new WrapperError(`review ${reviewId} is ${review.state.toLowerCase()}, not the submitted review the receipt published`);
    // a later submitted review with a body by the publisher on the same head replaces this one as its verdict; a reply in a
    // review thread is posted as an empty-bodied review of its own and carries no verdict
    const latest = Math.max(
      ...reviews
        .filter(
          (candidate) =>
            byPublisher(candidate) && candidate.commit_id === binding.head_oid && candidate.state !== "PENDING" && candidate.body.trim() !== "",
        )
        .map((candidate) => candidate.id),
    );
    if (latest !== reviewId) throw new WrapperError(`review ${reviewId} is superseded by the publisher's later review ${latest} of the same head`);
    body = review.body;
  }
  const variant = PASSING_VARIANTS.find((candidate) => {
    const payload = receipt.ci_variants![candidate].payload_utf8_base64;
    return (JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as { body: string }).body === body;
  });
  if (variant === undefined)
    throw new WrapperError(
      `review ${reviewId} is not an approved passing review body: update it once CI finishes, or repair red CI and review again`,
    );
  return variant;
}

/**
 * refuses readiness while CI on the reviewed head is red, or still running after a review that saw it settle;
 * a review that saw CI not run allows pending checks, because a draft's checks may start only once it leaves draft
 * @param repository - target repository
 * @param sha - the reviewed head
 * @param variant - the CI variant the posted review carries
 */
async function assertCiAllowsReadiness(repository: Repository, sha: string, variant: (typeof PASSING_VARIANTS)[number]): Promise<void> {
  const [runs, statuses] = await Promise.all([readLatestRuns(repository, sha), readStatuses(repository, sha)]);
  const checks = [...runs.map(checkFromRun), ...statuses.map(checkFromStatus)];
  if (checks.some((check) => check.bucket === "fail" || check.bucket === "cancel"))
    throw new WrapperError("CI is red on the reviewed head; repair it and review again before marking the pull request ready");
  if (variant !== "not_run" && checks.some((check) => check.bucket === "pending"))
    throw new WrapperError(
      "CI is still running on the reviewed head; wait for it to finish and update the review before marking the pull request ready",
    );
}

/**
 * marks a pull request ready only on evidence the command names, or returns it to draft freely
 * @param argv - arguments after the subcommand
 * @returns the exit code
 */
async function ready(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    values: ["approval", "review-id", "accept-trust-cap", "user-words"],
    booleans: [...READY_FLAGS.booleans, "unreviewed"],
  });
  const request = readinessRequest(parsed);
  const receipt = request.kind === "reviewed" ? await readPassingApproval(request.approval, request.acceptedCaps) : undefined;
  const isNative = detectRoute(process.env) === "native";
  const selector = parsed.positionals[0];
  const repo = value(parsed, "repo");
  const report = (): void => {
    if (request.kind !== "undo" && request.userWords !== undefined) reportException(`ready on the user's words: ${JSON.stringify(request.userWords)}`);
  };
  if (isNative && request.kind !== "reviewed") {
    const child = Bun.spawn(
      [
        "gh",
        "pr",
        "ready",
        ...(selector === undefined ? [] : [selector]),
        ...(repo === undefined ? [] : ["--repo", repo]),
        ...(request.kind === "undo" ? ["--undo"] : []),
      ],
      { stdout: "inherit", stderr: "inherit" },
    );
    const status = await child.exited;
    if (status === 0) report();
    return status;
  }
  const { repository, pull } = await selectPull(await repositoryFor(parsed), selector);
  if (request.kind === "reviewed")
    await assertCiAllowsReadiness(repository, pull.head.sha, await assertPostedReview(repository, pull, receipt!, request.reviewId));
  if (isNative) {
    // the URL pins exactly the pull request whose review was just verified
    const child = Bun.spawn(["gh", "pr", "ready", pull.html_url], { stdout: "inherit", stderr: "inherit" });
    const status = await child.exited;
    if (status === 0) report();
    return status;
  }
  // GitHub has no REST endpoint for the draft state; these are the Claude Code cloud proxy's routes
  const route = request.kind === "undo" ? "convert_to_draft" : "ready_for_review";
  await api(repository, `repos/${repository.owner}/${repository.repo}/pulls/${pull.number}/ccr/${route}`, { method: "POST" });
  report();
  return 0;
}
ready.routesItself = true;

async function merge(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, {
    booleans: ["merge", "squash", "rebase", "delete-branch"],
    aliases: { m: "merge", s: "squash", r: "rebase", d: "delete-branch" },
  });
  // refused before any write, so a merge never half-completes
  if (parsed.booleans.has("delete-branch"))
    throw new WrapperError(`gh pr merge --delete-branch is unavailable through REST: ${UNSUPPORTED["--delete-branch"]}`);
  const methods = (["merge", "squash", "rebase"] as const).filter((method) => parsed.booleans.has(method));
  if (methods.length !== 1) throw new WrapperError("specify exactly one of --merge, --squash, or --rebase");
  const { repository, pull } = await selectPull(await repositoryFor(parsed), parsed.positionals[0]);
  await api(repository, `repos/${repository.owner}/${repository.repo}/pulls/${pull.number}/merge`, {
    method: "PUT",
    body: { merge_method: methods[0] },
  });
  return 0;
}

/**
 * posts one plain comment on a pull request. review verdicts belong to
 * coding:pr's revision-bound review publisher, so a body using verdict language
 * is refused on both routes before anything is sent
 * @param argv - arguments after the subcommand
 * @returns the exit code
 */
async function comment(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, { values: ["body", "body-file"], aliases: { b: "body", F: "body-file" } });
  const inline = value(parsed, "body");
  const file = value(parsed, "body-file");
  if ((inline === undefined) === (file === undefined)) throw new WrapperError("specify exactly one of --body or --body-file");
  const body = inline ?? (await readBody(file))!;
  if (body.trim() === "") throw new WrapperError("the comment body is empty");
  if (REVIEW_LANGUAGE_PATTERN.test(body))
    throw new WrapperError("the body reads as a review verdict; publish reviews through coding:pr's review publisher instead");
  if (detectRoute(process.env) === "native") {
    const selector = parsed.positionals[0];
    const repo = value(parsed, "repo");
    const child = Bun.spawn(
      ["gh", "pr", "comment", ...(selector === undefined ? [] : [selector]), ...(repo === undefined ? [] : ["--repo", repo]), "--body-file", "-"],
      { stdin: new Response(body), stdout: "inherit", stderr: "inherit" },
    );
    return await child.exited;
  }
  const { repository, pull } = await selectPull(await repositoryFor(parsed), parsed.positionals[0]);
  // a pull request's conversation comments are issue comments in REST
  const created = await api<{ html_url: string }>(
    repository,
    `repos/${repository.owner}/${repository.repo}/issues/${pull.number}/comments`,
    { method: "POST", body: { body } },
  );
  process.stdout.write(`${created.html_url}\n`);
  return 0;
}
comment.routesItself = true;

/**
 * closes one pull request. `--force` belongs to this drop-in alone: the coding
 * close hook skips its changed-files check for a forced close, and gh, which
 * has no such flag, never receives it
 * @param argv - arguments after the subcommand
 * @returns the exit code
 */
async function close(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, CLOSE_FLAGS);
  const selector = parsed.positionals[0];
  const repo = value(parsed, "repo");
  const closing = value(parsed, "comment");
  if (detectRoute(process.env) === "native") {
    // rebuilt from the parsed values, so gh closes exactly the pull request the hook checked
    const child = Bun.spawn(
      [
        "gh",
        "pr",
        "close",
        ...(selector === undefined ? [] : [selector]),
        ...(repo === undefined ? [] : ["--repo", repo]),
        ...(closing === undefined ? [] : ["--comment", closing]),
        ...(parsed.booleans.has("delete-branch") ? ["--delete-branch"] : []),
      ],
      { stdout: "inherit", stderr: "inherit" },
    );
    return await child.exited;
  }
  // refused before any write, so a close never half-completes
  if (parsed.booleans.has("delete-branch"))
    throw new WrapperError(`gh pr close --delete-branch is unavailable through REST: ${UNSUPPORTED["--delete-branch"]}`);
  const { repository, pull } = await selectPull(await repositoryFor(parsed), selector);
  // a pull request's conversation comments are issue comments in REST
  if (closing !== undefined)
    await api(repository, `repos/${repository.owner}/${repository.repo}/issues/${pull.number}/comments`, {
      method: "POST",
      body: { body: closing },
    });
  await api(repository, `repos/${repository.owner}/${repository.repo}/pulls/${pull.number}`, {
    method: "PATCH",
    body: { state: "closed" },
  });
  return 0;
}
close.routesItself = true;

async function checks(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs(argv, {});
  const { repository, pull } = await selectPull(await repositoryFor(parsed), parsed.positionals[0]);
  const entries = [
    ...(await readLatestRuns(repository, pull.head.sha)).map(checkFromRun),
    ...(await readStatuses(repository, pull.head.sha)).map(checkFromStatus),
  ];
  for (const entry of entries) process.stdout.write(`${entry.name}\t${entry.bucket}\t${entry.link ?? ""}\n`);
  // `gh pr checks` exits 1 when a check failed and 8 while any is pending
  if (entries.some((entry) => entry.bucket === "fail" || entry.bucket === "cancel")) return 1;
  return entries.some((entry) => entry.bucket === "pending") ? 8 : 0;
}

/** the REST implementation of every subcommand with a `gh-pr-<subcommand>.ts` drop-in */
export const SUBCOMMANDS: Readonly<Record<string, Handler>> = {
  view,
  list: listPulls,
  create,
  edit,
  ready,
  merge,
  close,
  checks,
  comment,
};

/**
 * runs one `gh pr <subcommand>` invocation on the selected route
 * @param subcommand - the drop-in's `gh pr` subcommand
 * @param argv - arguments after the subcommand
 * @param env - process environment
 * @returns the exit code
 */
export async function run(
  subcommand: string,
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  return await runWrapper("pr", subcommand, SUBCOMMANDS, argv, env);
}
