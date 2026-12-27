/** compares what a pull request changes at two revisions, reading only commits the local repository holds */

import { spawnSync } from "node:child_process";

/** the head and base commits a pull request is read at */
export interface SurfaceRevision {
  readonly base_oid: string;
  readonly head_oid: string;
}

/** the outcome of comparing one pull request at two revisions */
export interface SurfaceComparison {
  /** each changed path with its mode and content before and after the change, at the first revision */
  readonly changes: Readonly<Record<string, FileChange>>;
  /** what differs, one sentence for each path; empty when nothing does */
  readonly differences: readonly string[];
}

/** one changed file: Git modes and object IDs, all zeros where the file does not exist */
interface FileChange {
  readonly mode_after: string;
  readonly mode_before: string;
  readonly oid_after: string;
  readonly oid_before: string;
}

/** the output a comparison may read, far above the raw diff of a very large base movement */
const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024;
/** the files that decide which hosted checks a revision gets */
const CI_CONFIGURATION = /^\.github\//u;

/**
 * compares the files a pull request changes at two revisions, and what its base changed in between
 * @param repository a directory of the repository that holds all four commits
 * @param reviewed the revision that was reviewed
 * @param current the revision to compare with it
 * @returns the reviewed changes and every difference
 * @throws {Error} when a commit is missing locally, or a revision's head and base share no history
 */
export function compareSurfaces(repository: string, reviewed: SurfaceRevision, current: SurfaceRevision): SurfaceComparison {
  const before = readSurface(repository, reviewed);
  const after = readSurface(repository, current);
  const differences = new Map<string, string>();
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const difference = describeDifference(before.get(path), after.get(path));
    if (difference !== null) differences.set(path, difference);
  }
  // a base that moved without a rebase leaves the pull request's own diff unchanged
  const baseChanges = [...readChanges(repository, reviewed.base_oid, current.base_oid).keys()];
  const headChanges = [...readChanges(repository, reviewed.head_oid, current.head_oid).keys()];
  for (const path of baseChanges)
    if ((before.has(path) || after.has(path)) && !differences.has(path)) differences.set(path, "changed on the base");
  for (const path of [...baseChanges, ...headChanges])
    if (CI_CONFIGURATION.test(path) && !differences.has(path)) differences.set(path, "changed on the base, which may change the expected checks");

  return {
    changes: Object.fromEntries(before),
    differences: [...differences].map(([path, difference]) => `${path}: ${difference}`),
  };
}

function describeDifference(before: FileChange | undefined, after: FileChange | undefined): string | null {
  if (after === undefined) return "no longer changed by the pull request";
  if (before === undefined) return "not changed by the pull request when it was reviewed";
  if (before.oid_before !== after.oid_before || before.mode_before !== after.mode_before) return "changed on the base";
  if (before.oid_after !== after.oid_after) return "different content";
  if (before.mode_after !== after.mode_after) return `different mode, ${after.mode_after} instead of ${before.mode_after}`;

  return null;
}

/** reads what a pull request changes: its head against the commit where it left the base */
function readSurface(repository: string, { base_oid, head_oid }: SurfaceRevision): ReadonlyMap<string, FileChange> {
  const fork = runGit(repository, ["merge-base", base_oid, head_oid]).trim();

  return readChanges(repository, fork, head_oid);
}

function readChanges(repository: string, from: string, to: string): ReadonlyMap<string, FileChange> {
  // a submodule may be configured to hide its changes from a diff
  const fields = runGit(repository, ["diff-tree", "-r", "-z", "--no-renames", "--ignore-submodules=none", from, to]).split("\0");
  const changes = new Map<string, FileChange>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [mode_before, mode_after, oid_before, oid_after] = fields[index]!.slice(1).split(" ");
    changes.set(fields[index + 1]!, { mode_after: mode_after!, mode_before: mode_before!, oid_after: oid_after!, oid_before: oid_before! });
  }

  return changes;
}

function runGit(repository: string, arguments_: readonly string[]): string {
  const completed = spawnSync("git", ["-C", repository, ...arguments_], { encoding: "utf8", maxBuffer: MAX_GIT_OUTPUT_BYTES });
  if (completed.status !== 0) {
    const reason = completed.error?.message ?? (completed.stderr.trim() || `exit ${completed.status}`);
    throw new Error(`git ${arguments_[0]} failed, so the revisions cannot be compared; fetch every head and base commit first: ${reason}`);
  }

  return completed.stdout;
}
