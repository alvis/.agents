/**
 * checks an applied migration without writing: the backup still verifies, every
 * sealed scope holds the bytes its plan wrote and passes the codec's graph and
 * invariant checks, and the actors document matches the pre-step
 * @module
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describeIssue, isFilesystemMetadata, isLegacyStatePath, legacyStatePaths } from "../../../../scripts/state-codec.ts";
import { ACTORS_PATH } from "./actors.ts";
import { verifyBackup } from "./backup.ts";
import { materializeWrites } from "./plan.ts";
import { currentHash, readProgress, scopeProgress } from "./restore.ts";
import { checkScope } from "./writer.ts";

import type { MigrationScope } from "./contract.ts";
import type { PlanDependencies } from "./plan.ts";
import type { ScopeProgress } from "./restore.ts";

/** one scope as verify found it */
export interface VerifiedScope {
  readonly scope: MigrationScope;
  readonly progress: ScopeProgress;
  /** migration-written files whose bytes differ from the plan */
  readonly changed: readonly string[];
  /** codec graph and invariant issues of the scope as it stands */
  readonly issues: readonly string[];
  /** legacy `.md` state documents still in the scope */
  readonly legacy: readonly string[];
}

/** typed-node totals over the history documents the migration wrote */
export interface HistoryTotals {
  /** raw nodes by reason */
  readonly raw: Readonly<Record<string, number>>;
  /** nodes in the unverified form */
  readonly unverified: number;
}

/** how verify ended */
export type VerifyOutcome =
  | {
      /** `verified` when every scope sealed clean and the actors document matches */
      readonly status: "verified" | "issues";
      readonly planDigest: string;
      readonly manifestDigest: string;
      readonly scopes: readonly VerifiedScope[];
      readonly actors: "unchanged" | "matches" | "differs";
      readonly history: HistoryTotals;
    }
  | { readonly status: "invalid"; readonly issues: readonly string[] };

// attributes encode in key order with `reason` last, and nested values such as `origin` hold braces, so the last `reason:` is the attribute
const RAW_LINE = /^:+ state:raw \{.*\breason: ([a-z-]+)/;
const UNVERIFIED = /\bverification: unverified\b/;

/**
 * every regular file under a scope folder, state-root-relative, filesystem metadata aside
 * @param stateRoot absolute state root
 * @param scope stream or archive scope
 * @returns the paths; empty when the folder is gone
 */
function filesOf(stateRoot: string, scope: MigrationScope): string[] {
  try {
    return readdirSync(join(stateRoot, scope), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(stateRoot.length + 1))
      .filter((path) => !isFilesystemMetadata(path));
  } catch {
    return [];
  }
}

/**
 * counts raw and unverified nodes in written history documents
 * @param stateRoot absolute state root
 * @param paths state-root-relative paths the plan wrote
 * @returns the totals
 */
function historyTotals(stateRoot: string, paths: readonly string[]): HistoryTotals {
  const raw: Record<string, number> = {};
  let unverified = 0;

  for (const path of paths.filter((entry) => /(?:^|\/)legacy\/.*\.mdcx$/.test(entry))) {
    if (currentHash(stateRoot, path) === undefined) continue;

    for (const line of readFileSync(join(stateRoot, path), "utf8").split("\n")) {
      const reason = RAW_LINE.exec(line)?.[1];

      if (reason) raw[reason] = (raw[reason] ?? 0) + 1;
      else if (line.startsWith(":") && UNVERIFIED.test(line)) unverified += 1;
    }
  }

  return { raw, unverified };
}

/**
 * verifies an applied migration from its backup directory
 * @param options state root, backup directory, and the converters that materialize the plan's writes
 * @param options.stateRoot absolute state root
 * @param options.backupDir backup directory
 * @param options.dependencies plan dependencies
 * @returns the outcome
 */
export function verifyMigration(options: {
  readonly stateRoot: string;
  readonly backupDir: string;
  readonly dependencies: Pick<PlanDependencies, "appendSweepEvent">;
}): VerifyOutcome {
  const { stateRoot, backupDir } = options;
  const backup = verifyBackup(backupDir, stateRoot);

  if (backup.status === "invalid") return backup;

  const { plan } = backup;
  const digest = backup.manifest.planDigest;
  const records = readProgress(backupDir);
  const scopes = plan.scopes.map((scope): VerifiedScope => {
    const progress = scopeProgress(records, scope.scope);

    if (progress !== "sealed") return { scope: scope.scope, progress, changed: [], issues: [], legacy: [] };

    const changed = materializeWrites(plan, scope, digest, options.dependencies)
      .filter(({ path, sha256 }) => currentHash(stateRoot, path) !== sha256)
      .map(({ path }) => path);
    const issues = checkScope(stateRoot, scope.scope, new Map()).map(describeIssue);
    // the global scope keeps the files no kind migration accepts in place, and a stream not yet sealed keeps the globals it took (D1)
    const kept = new Set([
      ...scope.sources.filter(({ status }) => status === "unsupported").map(({ path }) => path),
      ...plan.scopes.filter((other) => scopeProgress(records, other.scope) !== "sealed").flatMap(({ sources }) => sources.map(({ path }) => path)),
    ]);
    const legacy =
      scope.scope === ""
        ? legacyStatePaths(stateRoot, "").filter((path) => !kept.has(path))
        : filesOf(stateRoot, scope.scope).filter((path) => !path.includes("/artifacts/") && isLegacyStatePath(path));

    return { scope: scope.scope, progress, changed, issues, legacy };
  });
  const actorsHash = currentHash(stateRoot, ACTORS_PATH);
  const actors = !records.some(({ step }) => step === "actors")
    ? "unchanged"
    : actorsHash === plan.actorsDocument?.sha256
      ? "matches"
      : "differs";
  const clean = scopes.every(
    ({ progress, changed, issues, legacy }) => progress === "sealed" && !changed.length && !issues.length && !legacy.length,
  );

  return {
    status: clean && actors !== "differs" ? "verified" : "issues",
    planDigest: digest,
    manifestDigest: backup.manifestDigest,
    scopes,
    actors,
    history: historyTotals(
      stateRoot,
      plan.scopes.flatMap(({ writes }) => writes.map(({ path }) => path)),
    ),
  };
}
