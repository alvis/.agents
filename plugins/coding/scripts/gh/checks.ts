/**
 * maps REST check runs and commit statuses onto the shapes `gh` reports, so
 * a REST-routed caller sees the same CI evidence as `gh pr checks` and
 * `gh pr view --json statusCheckRollup` without GraphQL
 */

import type { Repository } from "./route.ts";

/** one REST check run, as `GET repos/{o}/{r}/commits/{sha}/check-runs` returns it */
export type CheckRun = Readonly<Record<string, unknown>>;

/** one REST commit status, as `GET repos/{o}/{r}/commits/{sha}/status` returns it */
export type CommitStatus = Readonly<Record<string, unknown>>;

/** one REST workflow run, as `GET repos/{o}/{r}/actions/runs/{id}` returns it */
export type WorkflowRun = Readonly<Record<string, unknown>>;

/** one check in the `gh pr checks --json` shape */
export type CheckEntry = {
  readonly name: string;
  readonly bucket: "pass" | "fail" | "pending" | "skipping" | "cancel";
  readonly state: string;
  readonly link: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
};

function text(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} is not a string`);
  return value;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** conclusions `gh pr checks` reports as failed, plus `startup_failure`, which never completes and would otherwise stay pending; any other, such as `stale`, stays pending */
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "action_required", "startup_failure"]);

/**
 * normalizes one check run the way `gh pr checks` reports it: the details URL
 * is the link, and neutral stays distinct from skipped
 * @param run - REST check run
 * @returns the check entry
 */
export function checkFromRun(run: CheckRun): CheckEntry {
  const status = text(run.status, "CI check run status").toLowerCase();
  const conclusion =
    run.conclusion === null || run.conclusion === undefined
      ? null
      : text(run.conclusion, "CI check run conclusion").toLowerCase();
  const bucket =
    status !== "completed" || conclusion === null
      ? "pending"
      : conclusion === "success"
        ? "pass"
        : ["skipped", "neutral"].includes(conclusion)
          ? "skipping"
          : conclusion === "cancelled"
            ? "cancel"
            : FAILED_CONCLUSIONS.has(conclusion)
              ? "fail"
              : "pending";
  return {
    name: text(run.name, "CI check run name"),
    bucket,
    state: (status === "completed" && conclusion !== null ? conclusion : status).toUpperCase(),
    link: optionalText(run.details_url) ?? optionalText(run.html_url),
    startedAt: optionalText(run.started_at),
    completedAt: optionalText(run.completed_at),
  };
}

/**
 * normalizes one legacy commit status into the same shape
 * @param status - REST commit status
 * @returns the check entry
 */
export function checkFromStatus(status: CommitStatus): CheckEntry {
  const state = text(status.state, "commit status state").toLowerCase();
  return {
    name: text(status.context, "commit status context"),
    bucket: state === "success" ? "pass" : state === "pending" ? "pending" : "fail",
    state: state.toUpperCase(),
    link: optionalText(status.target_url),
    startedAt: optionalText(status.created_at),
    completedAt: state === "pending" ? null : optionalText(status.updated_at),
  };
}

/**
 * renders a check run as one `statusCheckRollup` entry of `gh pr view --json`
 * @param run - REST check run
 * @returns the rollup entry
 */
export function rollupFromRun(run: CheckRun): Record<string, unknown> {
  return {
    __typename: "CheckRun",
    name: text(run.name, "CI check run name"),
    status: text(run.status, "CI check run status").toUpperCase(),
    conclusion: optionalText(run.conclusion)?.toUpperCase() ?? "",
    startedAt: optionalText(run.started_at),
    completedAt: optionalText(run.completed_at),
    detailsUrl: optionalText(run.details_url) ?? optionalText(run.html_url),
  };
}

/**
 * renders a commit status as one `statusCheckRollup` entry
 * @param status - REST commit status
 * @returns the rollup entry
 */
export function rollupFromStatus(status: CommitStatus): Record<string, unknown> {
  return {
    __typename: "StatusContext",
    context: text(status.context, "commit status context"),
    state: text(status.state, "commit status state").toUpperCase(),
    targetUrl: optionalText(status.target_url),
    startedAt: optionalText(status.created_at),
  };
}

/**
 * returns the Actions workflow runs `latestCheckRuns` must read: those behind
 * a check that ran more than once, so a head with no duplicates costs no lookups
 * @param runs - every check run on one revision
 * @param repository - the repository the runs belong to
 * @returns the distinct workflow run ids
 */
export function workflowRunsToRead(runs: readonly CheckRun[], repository: Repository): string[] {
  const duplicated = [...Map.groupBy(runs, checkOf).values()].filter((check) => check.length > 1).flat();
  return [
    ...new Set(
      duplicated.flatMap((run) => actionsRunId(run.details_url ?? run.html_url, repository) ?? []),
    ),
  ];
}

/**
 * keeps only the newest run of each check, keyed by app, check name and, for
 * Actions, workflow path and triggering event, the way `gh pr checks` drops
 * duplicates: a rerun attempt or a newer workflow run for the same event on
 * the same head replaces the older run, so a run that concurrency cancelled
 * stops deciding CI once its replacement exists, while a newest run that was
 * cancelled still does; a `push` run and a `pull_request` run test different
 * refs, so neither replaces the other
 * @param runs - every check run on one revision
 * @param repository - the repository the runs belong to
 * @param workflows - each workflow run `workflowRunsToRead` named, by id
 * @returns the runs that decide CI, in their original order
 */
export function latestCheckRuns<Run extends CheckRun>(
  runs: readonly Run[],
  repository: Repository,
  workflows: ReadonlyMap<string, WorkflowRun>,
): Run[] {
  const workflowOf = (run: Run): string => {
    const runId = actionsRunId(run.details_url ?? run.html_url, repository);
    if (runId === null) return "";
    const workflow = workflows.get(runId);
    if (workflow === undefined) throw new Error(`CI workflow run ${runId} was not read`);
    return JSON.stringify([
      text(workflow.path, "CI workflow path").split("@")[0],
      text(workflow.event, "CI workflow event"),
    ]);
  };
  const kept = new Set(
    [...Map.groupBy(runs, checkOf).values()].flatMap((check) =>
      check.length === 1 ? check : [...Map.groupBy(check, workflowOf).values()].flatMap(newestCheckRuns),
    ),
  );
  return runs.filter((run) => kept.has(run));
}

/**
 * returns the id of the repository's Actions workflow run a check link points at
 * @param linkText - a check run's details or HTML URL
 * @param repository - the repository the run must belong to
 * @returns the run id, or null for any other link
 */
export function actionsRunId(linkText: unknown, repository: Repository): string | null {
  if (typeof linkText !== "string") return null;
  let link: URL;
  try {
    link = new URL(linkText);
  } catch {
    return null;
  }
  const segments = link.pathname.split("/").filter(Boolean);
  const [owner, repo, actions, runs, runId, job, jobId] = segments;
  if (
    link.protocol !== "https:" ||
    link.hostname !== repository.host ||
    owner?.toLowerCase() !== repository.owner.toLowerCase() ||
    repo?.toLowerCase() !== repository.repo.toLowerCase() ||
    actions !== "actions" ||
    runs !== "runs" ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    (segments.length !== 5 && !(segments.length === 7 && job === "job" && /^[1-9][0-9]*$/.test(jobId ?? "")))
  )
    return null;
  return runId!;
}

/**
 * returns the identity of the check a run belongs to: its app and check name
 * @param run - a check run
 * @returns the grouping key
 */
function checkOf(run: CheckRun): string {
  return JSON.stringify([
    typeof run.app === "object" && run.app !== null && "id" in run.app ? run.app.id : null,
    text(run.name, "CI check run name"),
  ]);
}

/**
 * returns the newest runs of one check; runs that cannot be ordered all stay
 * newest, so ambiguity never hides a run
 * @param runs - the runs of one check from one workflow and event
 * @returns the newest run, or every run tied for newest
 */
function newestCheckRuns<Run extends CheckRun>(runs: readonly Run[]): Run[] {
  return runs.reduce<Run[]>((newest, run) => {
    const order = newest.length === 0 ? 1 : compareCheckRuns(run, newest[0]!);
    return order > 0 ? [run] : order === 0 ? [...newest, run] : newest;
  }, []);
}

/**
 * orders check runs by start time, then completion time, then id, which GitHub
 * assigns in creation order; a missing time sorts newest, so a queued or
 * running rerun keeps CI pending
 * @param left - one check run
 * @param right - another run of the same check
 * @returns a positive number when left is newer, negative when older, 0 when they cannot be ordered
 */
function compareCheckRuns(left: CheckRun, right: CheckRun): number {
  for (const field of ["started_at", "completed_at"] as const) {
    const leftTime = optionalText(left[field]);
    const rightTime = optionalText(right[field]);
    if (leftTime === rightTime) continue;
    if (leftTime === null) return 1;
    if (rightTime === null) return -1;
    return leftTime > rightTime ? 1 : -1;
  }
  return typeof left.id === "number" && typeof right.id === "number" ? Math.sign(left.id - right.id) : 0;
}
