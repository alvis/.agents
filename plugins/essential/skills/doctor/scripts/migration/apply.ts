/**
 * applies an approved migration plan (D3, D4): backs the scopes up, then per scope
 * `mark → retain → retire → commit → seal`, journaling each step, rolling a failed
 * commit back at once, and resuming an interrupted run from the stored plan
 * @module
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  commitStateTransaction,
  stateWriter,
} from "../../../../scripts/state-transaction.ts";
import { z } from "zod@4.6.7";
import {
  assertBackupLocation,
  BackupRefused,
  backupFile,
  bindingIssues,
  createBackup,
  loadPlan,
  onDisk,
  readJson,
  scopeManifest,
  takeRunLock,
  verifyBackup,
  writeAtomic,
} from "./backup.ts";
import {
  markerPath,
  materializeActors,
  materializeWrites,
  planDigest,
  planMigration,
  retainedPath,
  scopeRoot,
  sha256,
} from "./plan.ts";
import {
  changedBackedFiles,
  currentHash,
  isRelocated,
  readProgress,
  recordProgress,
  resetScope,
  scopeProgress,
  unplannedFiles,
  unrelocate,
} from "./restore.ts";
import { ACTORS_PATH } from "./actors.ts";
import { guardedCommit, guardedFiles, LeaseLost, parkedLeaseIssue } from "./writer.ts";

import type {
  StateWriter,
  WriteResult,
} from "../../../../scripts/state-transaction.ts";
import type { BackupManifest } from "./backup.ts";
import type { MigrationScope } from "./contract.ts";
import type {
  MaterializedWrite,
  MigrationPlan,
  PlanDependencies,
  PlannedScope,
} from "./plan.ts";
import type { ProgressRecord, Step } from "./restore.ts";
import type { FileMutation, GuardedFiles, Heartbeat } from "./writer.ts";

const SCRIPTS = resolve(import.meta.dirname, "../../../../scripts");

/** where a fault hook may interrupt: a step's start, or one mutation inside it */
export interface FaultPoint {
  readonly step: Step | "rollback";
  readonly scope: MigrationScope;
  /** the file about to be mutated; absent at the step's start */
  readonly path?: string;
  /** what the guarded writer is about to do to the file; absent for stream writes and at the step's start */
  readonly operation?: FileMutation["operation"];
}

/** a stream's own lease for this run */
export type StreamLease =
  | { readonly status: "held"; readonly token: string; readonly acquired: boolean }
  | { readonly status: "skipped"; readonly reason: string };

/** finds or acquires each stream's lease */
export interface LeaseProvider {
  lease(scope: `works/${string}`): StreamLease;
  /** releases every lease this run acquired, and only those */
  release(): void;
}

/** what apply takes */
export interface ApplyOptions {
  readonly stateRoot: string;
  readonly backupDir: string;
  /** the plan digest the user approved */
  readonly approve: string;
  /** the states folder a backup must stay out of; injectable for tests */
  readonly statesParent?: string;
  /** the leases a run that mutates needs; a plan with no scope mutates nothing and needs none */
  readonly session?: ApplySession;
  readonly dependencies: PlanDependencies;
  /** test seam: throws to interrupt the run at a step or mutation */
  readonly fault?: (point: FaultPoint) => void;
  /** builds a stream's lease-verified writer; defaults to state-write */
  readonly streamWriter?: typeof stateWriter;
  /** removes a run lock a dead run left; the user's call, never automatic */
  readonly breakLock?: boolean;
  /** lets a resumed scope's rollback remove or reset files a session added or changed after the crash */
  readonly discardChanges?: boolean;
}

/** the leases an apply that mutates the state root runs under */
export interface ApplySession {
  /** the owning lease's heartbeat, called before every mutation */
  readonly heartbeat: Heartbeat;
  /** the owning stream's folder and token, which the actors pre-step writes `actors.mdcx` under */
  readonly owner: { readonly workDirectory: string; readonly token: string };
  readonly leases: LeaseProvider;
}

/** how one scope ended */
export interface ScopeResult {
  readonly scope: MigrationScope;
  /** `lease_lost` when the stream's own lease was lost mid-commit, leaving the scope interrupted for a resume to roll back */
  readonly status: "committed" | "skipped" | "blocked" | "rolled_back" | "changed" | "lease_lost";
  readonly detail?: readonly string[];
}

/** how apply ended */
export type ApplyOutcome =
  | {
      /** `applied` when every scope committed, `partial` when any was skipped, blocked, or changed */
      readonly status: "applied" | "partial" | "rolled_back";
      readonly planDigest: string;
      readonly scopes: readonly ScopeResult[];
    }
  | { readonly status: "lease_lost"; readonly detail: string; readonly scopes: readonly ScopeResult[] }
  /** the plan holds no scope: the root has no legacy state document, so apply changes nothing */
  | { readonly status: "nothing_to_migrate"; readonly planDigest: string }
  | { readonly status: "approval_mismatch" | "state_changed" | "invalid" | "locked"; readonly issues: readonly string[] };

/** a legacy file whose bytes differ from the backup it was planned from */
class StateChanged extends Error {}

/** a stream's own lease, not the owning one, lost during its commit */
class StreamLeaseLost extends Error {}

/** the backup directory's record of the stream leases a run acquired and has not released */
export const LEASE_LEDGER = "leases.json";

/**
 * the stream lease tokens a run's ledger records
 * @param ledger the ledger file, when the run keeps one
 * @returns the tokens by Work ID, none without a ledger, or the issue that made the ledger unreadable
 */
function readLedger(ledger: string | undefined): { readonly tokens: Record<string, string> } | { readonly issue: string } {
  if (!ledger || !existsSync(ledger)) return { tokens: {} };

  const read = readJson(ledger);

  return "issue" in read ? read : { tokens: read.value as Record<string, string> };
}

/**
 * records a stream's lease token in the ledger, or drops it without a token; an unreadable ledger is left alone
 * @param ledger the ledger file, when the run keeps one
 * @param workId stream identity
 * @param token the token the run now holds, or nothing once released
 */
function recordLease(ledger: string | undefined, workId: string, token?: string): void {
  const current = readLedger(ledger);

  if (!ledger || "issue" in current) return;

  const { [workId]: _dropped, ...rest } = current.tokens;

  mkdirSync(dirname(ledger), { recursive: true });
  // lease tokens authorize writes, so only the owner may read them
  writeAtomic(ledger, JSON.stringify(token ? { ...rest, [workId]: token } : rest), 0o600);
}

/**
 * runs one `state-lease` verb on a stream as the Doctor capability
 * @param verb `ensure`, `heartbeat`, or `release`
 * @param workDirectory absolute stream directory
 * @param token the lease token, when the verb needs one
 * @returns the parsed result, or an `invalid` status carrying stderr when stdout is not JSON
 */
function runStateLease(verb: string, workDirectory: string, token?: string): Record<string, unknown> {
  const completed = spawnSync(
    join(SCRIPTS, "state-lease"),
    [verb, "--work-dir", workDirectory, "--capability", "essential:doctor", ...(token ? ["--token", token] : [])],
    { encoding: "utf8" },
  );

  try {
    return JSON.parse(completed.stdout) as Record<string, unknown>;
  } catch {
    return { status: "invalid", error: completed.stderr.trim() };
  }
}

/**
 * the real lease provider: `--lease id=token` tokens, else `state-lease ensure` when acquiring
 * @param stateRoot absolute state root
 * @param tokens stream tokens by Work ID, the owner's included
 * @param acquire whether to run `state-lease ensure` for a stream without a token
 * @param ledger file recording the tokens this provider acquired until it releases them, so a
 * run resumed after a crash renews the leases the crashed run still holds instead of contending with them
 * @returns the provider
 */
export function stateLeases(
  stateRoot: string,
  tokens: ReadonlyMap<string, string>,
  acquire: boolean,
  ledger?: string,
): LeaseProvider {
  const acquired: { workId: string; workDirectory: string; token: string }[] = [];

  return {
    lease(scope) {
      const workId = scope.slice("works/".length);
      const token = tokens.get(workId);

      if (token) {
        // a passed token is only a claim until state-lease renews it, so nothing in the stream moves on a stale one
        const renewed = runStateLease("heartbeat", join(stateRoot, scope), token);

        return renewed.status === "renewed" ? { status: "held", token, acquired: false } : { status: "skipped", reason: `lease_${String(renewed.status)}` };
      }

      if (!acquire) return { status: "skipped", reason: "no_lease" };

      const workDirectory = join(stateRoot, scope);
      const ledgered = readLedger(ledger);

      if ("issue" in ledgered) return { status: "skipped", reason: `lease ledger unreadable: ${ledgered.issue}` };

      const previous = ledgered.tokens[workId];
      const result = runStateLease("ensure", workDirectory, previous);
      // `ensure` returns a token only for a fresh lease; renewing the recorded one keeps its token
      const held = typeof result.token === "string" ? result.token : result.status === "renewed" ? previous : undefined;

      if (held === undefined) return { status: "skipped", reason: String(result.status) };

      acquired.push({ workId, workDirectory, token: held });
      recordLease(ledger, workId, held);

      return { status: "held", token: held, acquired: true };
    },
    release() {
      for (const { workId, workDirectory, token } of acquired.splice(0)) {
        runStateLease("release", workDirectory, token);
        recordLease(ledger, workId);
      }
    },
  };
}

/**
 * applies the approved plan, resuming from `progress.jsonl` when one exists
 * @param options state root, backup, approval, leases, helpers, and test seams
 * @returns the outcome; nothing is mutated unless the approval, plan, and backup all check out
 */
export function applyMigration(options: ApplyOptions): ApplyOutcome {
  const { stateRoot, backupDir, approve } = options;

  try {
    assertBackupLocation(backupDir, stateRoot, options.statesParent);
  } catch (error) {
    if (error instanceof BackupRefused) return { status: "invalid", issues: [error.message] };

    throw error;
  }

  const stored = loadPlan(backupDir);

  if (stored.status === "invalid") return stored;
  if (stored.digest !== approve) return { status: "approval_mismatch", issues: [`the stored plan's digest is ${stored.digest}`] };

  // a resume skips the fresh-plan check below, so the plan itself must name this root and backup
  const binding = bindingIssues(stored.plan, stateRoot, backupDir);

  if (binding.length) return { status: "invalid", issues: binding };
  if (!stored.plan.scopes.length) return applyNothing(options, stored.plan);
  if (!options.session) return { status: "invalid", issues: [`the plan migrates ${stored.plan.scopes.length} scopes, which needs the owner's lease`] };

  const lock = takeRunLock(backupDir, options.breakLock ?? false);

  if (lock.status === "locked") return lock;

  try {
    return applyLocked(options, options.session, stored.plan);
  } finally {
    lock.release();
  }
}

/**
 * the apply of a plan with no scope: it confirms the root still has nothing to migrate and writes nothing, so it takes no lock or lease
 * @param options the apply options
 * @param plan the approved plan
 * @returns `nothing_to_migrate`, or `state_changed` when legacy state appeared since the plan
 */
function applyNothing(options: ApplyOptions, plan: MigrationPlan): ApplyOutcome {
  const fresh = planMigration({ stateRoot: options.stateRoot, backupDir: plan.backupDir, plannedAt: plan.plannedAt, dependencies: options.dependencies });

  return planDigest(fresh) === options.approve
    ? { status: "nothing_to_migrate", planDigest: options.approve }
    : { status: "state_changed", issues: ["the state root changed since the plan was made"] };
}

/** runs one step of a scope, recording its begin and end and offering the fault seam between them */
type StepRunner = (scope: MigrationScope, name: Step, body: () => void) => void;

/**
 * the apply run under the backup's run lock
 * @param options the apply options
 * @param session the run's leases
 * @param plan the approved plan, bound to this root and backup
 * @returns the outcome
 */
function applyLocked(options: ApplyOptions, session: ApplySession, plan: MigrationPlan): ApplyOutcome {
  const { stateRoot, backupDir, approve } = options;
  const fault = options.fault ?? (() => undefined);
  const step: StepRunner = (scope, name, body) => {
    recordProgress(backupDir, { scope, step: name, phase: "begin" });
    fault({ step: name, scope });
    body();
    recordProgress(backupDir, { scope, step: name, phase: "end" });
  };
  const prepared = prepareBackup(options, plan, step);

  if (!("manifest" in prepared)) return prepared;

  let current: Step | "rollback" = "mark";
  const files = guardedFiles(stateRoot, session.heartbeat, (mutation: FileMutation) =>
    fault({ step: current, scope: scopeOf(plan, mutation.path), path: mutation.path, operation: mutation.operation }),
  );

  return migrateScopes({ options, session, plan, manifest: prepared.manifest, files, digest: approve, setStep: (name) => (current = name) });
}

/**
 * backs the state root up on a fresh run, after confirming it still matches the plan, then verifies the backup
 * @param options the apply options
 * @param plan the approved plan, bound to this root and backup
 * @param step the run's step recorder
 * @returns the verified manifest, or the outcome that stops the run
 */
function prepareBackup(options: ApplyOptions, plan: MigrationPlan, step: StepRunner): { readonly manifest: BackupManifest } | ApplyOutcome {
  const { stateRoot, backupDir, approve } = options;
  const started = existsSync(join(backupDir, "manifest.json"));

  if (!started) {
    const fresh = planMigration({ stateRoot, backupDir: plan.backupDir, plannedAt: plan.plannedAt, dependencies: options.dependencies });

    if (planDigest(fresh) !== approve) return { status: "state_changed", issues: ["the state root changed since the plan was made"] };
  }

  if (!started)
    step("", "backup", () => createBackup({ stateRoot, backupDir, plan, planDigest: approve, createdAt: new Date().toISOString() }));

  let manifest: BackupManifest | undefined;

  const issues: string[] = [];

  step("", "verify", () => {
    const verdict = verifyBackup(backupDir, stateRoot);

    if (verdict.status === "invalid") issues.push(...verdict.issues);
    else if (verdict.manifest.planDigest !== approve) issues.push("the backup manifest cites another plan");
    else manifest = verdict.manifest;
  });

  return manifest ? { manifest } : { status: "invalid", issues };
}

/**
 * writes the actors registry, then migrates each scope in plan order, releasing the run's stream leases however it ends
 * @param run the verified run
 * @returns the outcome
 */
function migrateScopes(run: Run): ApplyOutcome {
  const results: ScopeResult[] = [];

  try {
    const refused = writeActors(run);

    if (refused) return { status: "invalid", issues: refused };

    for (const scope of run.plan.scopes) results.push(migrateScope(run, scope, results));
  } catch (error) {
    if (error instanceof LeaseLost) return { status: "lease_lost", detail: error.detail, scopes: results };

    throw error;
  } finally {
    run.session.leases.release();
  }

  return {
    status: results.some(({ status }) => status === "rolled_back")
      ? "rolled_back"
      : results.every(({ status }) => status === "committed")
        ? "applied"
        : "partial",
    planDigest: run.digest,
    scopes: results,
  };
}

interface Run {
  readonly options: ApplyOptions;
  readonly session: ApplySession;
  readonly plan: MigrationPlan;
  readonly manifest: BackupManifest;
  readonly files: GuardedFiles;
  readonly digest: string;
  readonly setStep: (step: Step | "rollback") => void;
}

/**
 * the scope a state-root-relative path belongs to, for fault points
 * @param plan the plan
 * @param path state-root-relative path
 * @returns the owning scope
 */
function scopeOf(plan: MigrationPlan, path: string): MigrationScope {
  return (
    plan.scopes.find(({ scope, sources, writes }) =>
      scope === ""
        ? false
        : path.startsWith(`${scope}/`) || sources.some((source) => source.path === path) || writes.some((write) => write.path === path),
    )?.scope ?? ""
  );
}

/**
 * migrates, skips, verifies, or redoes one scope
 * @param run the run
 * @param scope planned scope
 * @param earlier results of the scopes before it
 * @returns the scope's result
 */
function migrateScope(run: Run, scope: PlannedScope, earlier: readonly ScopeResult[]): ScopeResult {
  const { plan, files, options } = run;

  if (scope.verdict.status === "blocked") return { scope: scope.scope, status: "blocked", detail: scope.verdict.issues };

  if (scope.type === "global") {
    const blocking = earlier.filter(({ scope: other, status }) => other.startsWith("works/") && status !== "committed");

    if (blocking.length) return { scope: "", status: "blocked", detail: blocking.map(({ scope: other }) => other) };
  }

  const writes = materializeWrites(plan, scope, run.digest, options.dependencies);
  const progress = scopeProgress(readProgress(options.backupDir), scope.scope);

  // a sealed scope is only read back, so it needs no lease and another session may hold it
  if (progress === "sealed") {
    const changed = writes.filter(({ path, sha256 }) => currentHash(files.stateRoot, path) !== sha256).map(({ path }) => path);

    return changed.length ? { scope: scope.scope, status: "changed", detail: changed } : { scope: scope.scope, status: "committed" };
  }

  const lease = scope.type === "stream" ? run.session.leases.lease(scope.scope as `works/${string}`) : undefined;

  if (lease?.status === "skipped") return { scope: scope.scope, status: "skipped", detail: [lease.reason] };

  const parkedLease = parkedLeaseIssue(files.stateRoot, scope);

  if (parkedLease) return { scope: scope.scope, status: "skipped", detail: [parkedLease] };

  if (progress === "pending") {
    const changed = scope.sources
      .filter(({ path, sha256 }) => currentHash(files.stateRoot, onDisk(files.stateRoot, plan, path)) !== sha256)
      .map(({ path }) => path);

    if (changed.length) return { scope: scope.scope, status: "changed", detail: changed };
  }

  // the stream's lease may have changed hands since the crash, so a later session's files are not ours to remove
  const discarded = progress === "pending" ? [] : resumeConflicts(run, scope, writes);

  if (discarded.length && !options.discardChanges) return { scope: scope.scope, status: "changed", detail: discarded };

  if (progress !== "pending") rollBack(run, scope);

  relocate(run, scope);

  try {
    const result = runSteps(run, scope, writes, lease?.status === "held" ? lease.token : undefined);

    return discarded.length ? { ...result, detail: [...(result.detail ?? []), ...discarded.map((path) => `discarded ${path}`)] } : result;
  } catch (error) {
    if (error instanceof StateChanged) return { scope: scope.scope, status: "changed", detail: [error.message] };
    if (error instanceof StreamLeaseLost) return { scope: scope.scope, status: "lease_lost", detail: [error.message] };

    throw error;
  }
}

/**
 * the actors pre-step (P3): writes `actors.mdcx` through state-write, under its actors lock and the owning lease, before any scope commits
 * @param run the run
 * @returns issues when the document changed since the plan or state-write refused it; undefined once it holds the planned bytes
 */
function writeActors(run: Run): readonly string[] | undefined {
  const { plan, options, files } = run;
  const planned = plan.actorsDocument;
  const current = currentHash(files.stateRoot, ACTORS_PATH);

  if (!planned || current === planned.sha256) return undefined;

  if (current !== planned.before) return [`${ACTORS_PATH} changed since the plan`];

  const before = planned.before === undefined ? undefined : readFileSync(backupFile(options.backupDir, ACTORS_PATH), "utf8");
  const content = materializeActors(plan, before)!;

  run.setStep("actors");
  recordProgress(options.backupDir, { scope: "", step: "actors", phase: "begin" });
  options.fault?.({ step: "actors", scope: "" });
  files.guard();

  const result = (options.streamWriter ?? stateWriter)(run.session.owner.workDirectory, run.session.owner.token)({ path: ACTORS_PATH, content });

  if (result.status === "lease_lost") throw new LeaseLost(result.detail);

  if (result.status !== "written") return [`state-write refused ${ACTORS_PATH}: ${result.detail}`];

  recordProgress(options.backupDir, { scope: "", step: "actors", phase: "end" });

  return undefined;
}

/**
 * moves a parked stream's folder into its archive scope before the scope's steps (option-E Q1)
 * @param run the run
 * @param scope planned scope
 */
function relocate(run: Run, scope: PlannedScope): void {
  const from = scope.relocatedFrom;
  const { stateRoot } = run.files;

  if (!from || existsSync(join(stateRoot, scope.scope)) || !existsSync(join(stateRoot, from))) return;

  run.setStep("relocate");
  recordProgress(run.options.backupDir, { scope: scope.scope, step: "relocate", phase: "begin" });
  run.options.fault?.({ step: "relocate", scope: scope.scope });
  run.files.guard();
  mkdirSync(join(stateRoot, "archive"), { recursive: true });
  renameSync(join(stateRoot, from), join(stateRoot, scope.scope));
  recordProgress(run.options.backupDir, { scope: scope.scope, step: "relocate", phase: "end" });
}

/** a checkpoint state-write records under a stream lease */
const CHECKPOINT = /\/state\/checkpoints\/[0-9a-f]{64}\.json$/;

/** the field of a checkpoint naming the lease it was recorded under */
const CHECKPOINT_LEASE = z.object({ lease_token_sha256: z.string() });

/**
 * the lease token hash a checkpoint was recorded under
 * @param stateRoot absolute state root
 * @param path state-root-relative checkpoint path
 * @returns the hash, or undefined when the file does not parse as a checkpoint
 */
function checkpointToken(stateRoot: string, path: string): string | undefined {
  try {
    const parsed = CHECKPOINT_LEASE.safeParse(JSON.parse(readFileSync(join(stateRoot, path), "utf8")));

    return parsed.success ? parsed.data.lease_token_sha256 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * the files a resumed scope's rollback would remove or reset that the crashed run did not
 * write: files the backup lacks and the plan never wrote, backed-up files changed since the
 * backup, and planned writes or retained copies holding neither their backed nor their planned
 * bytes. A checkpoint counts as the crashed run's own only when it was recorded under a lease
 * token one of the scope's commits began under, since the lease may have changed hands since
 * @param run the run
 * @param scope planned scope, interrupted or rolled back
 * @param writes the scope's planned writes
 * @returns state-root-relative paths; empty when the rollback resets nothing (a parked stream back in its folder)
 */
function resumeConflicts(run: Run, scope: PlannedScope, writes: readonly MaterializedWrite[]): string[] {
  const { stateRoot } = run.files;
  const records = readProgress(run.options.backupDir).filter((record) => record.scope === scope.scope);

  if (scope.relocatedFrom && !isRelocated(stateRoot, records, scope)) return [];

  const tokens = new Set(records.flatMap(({ step, phase, tokenSha256 }) => (step === "commit" && phase === "begin" && tokenSha256 ? [tokenSha256] : [])));
  const foreign = (path: string): boolean => !CHECKPOINT.test(path) || !tokens.has(checkpointToken(stateRoot, path) ?? "");
  const backed = new Map(scopeManifest(run.manifest, run.plan, scope.scope).map(({ path, sha256: hash }) => [path, hash] as const));
  const retained = scope.sources.flatMap(({ path, sha256: hash }) => {
    const copy = retainedPath(scope.scope, path);

    return copy ? [{ path: copy, sha256: hash }] : [];
  });
  const amended = [...writes, ...retained].flatMap(({ path, sha256: planned }) => {
    const actual = currentHash(stateRoot, path);

    return actual === undefined || actual === planned || actual === backed.get(path) ? [] : [path];
  });

  return [
    ...unplannedFiles(stateRoot, run.manifest, run.plan, scope).filter(foreign),
    ...changedBackedFiles(stateRoot, run.manifest, run.plan, scope).filter(foreign),
    ...amended,
  ];
}

/**
 * returns a scope to its backed-up bytes, journaled as a rollback
 * @param run the run
 * @param scope planned scope
 * @returns paths whose bytes still differ from the backup
 */
function rollBack(run: Run, scope: PlannedScope): string[] {
  run.setStep("rollback");
  recordProgress(run.options.backupDir, { scope: scope.scope, step: "rollback", phase: "begin" });

  const relocated = isRelocated(run.files.stateRoot, readProgress(run.options.backupDir), scope);
  const unrestored =
    relocated || !scope.relocatedFrom
      ? resetScope(run.files, run.options.backupDir, run.manifest, run.plan, scope, unplannedFiles(run.files.stateRoot, run.manifest, run.plan, scope))
      : [];

  unrelocate(run.files, run.options.backupDir, scope);

  recordProgress(run.options.backupDir, { scope: scope.scope, step: "rollback", phase: "end" });

  return unrestored;
}

/**
 * runs `mark → retain → retire → commit → seal` for one scope
 * @param run the run
 * @param scope planned scope
 * @param writes the scope's final documents
 * @param token the stream's lease token, for stream scopes
 * @returns the scope's result
 */
function runSteps(run: Run, scope: PlannedScope, writes: readonly MaterializedWrite[], token?: string): ScopeResult {
  const { files, options } = run;
  const marker = markerPath(scope.scope);
  const step = (name: Step, body: () => void, begin: Pick<ProgressRecord, "tokenSha256"> = {}): void => {
    run.setStep(name);
    recordProgress(options.backupDir, { scope: scope.scope, step: name, phase: "begin", ...begin });
    options.fault?.({ step: name, scope: scope.scope });
    body();
    recordProgress(options.backupDir, { scope: scope.scope, step: name, phase: "end" });
  };
  const markerContent = (status: string): string =>
    `${JSON.stringify({ schema: "essential.state-migration-marker/v1", backupDir: run.plan.backupDir, planDigest: run.digest, status }, null, 2)}\n`;
  const backedUp = new Map(scopeManifest(run.manifest, run.plan, scope.scope).map((file) => [file.path, file] as const));
  let committed: ScopeResult | undefined;

  step("mark", () => {
    files.write(marker, markerContent("migrating"));
  });
  step("retain", () => {
    for (const { path } of scope.sources) {
      const retained = retainedPath(scope.scope, path);

      if (retained) files.write(retained, readFileSync(backupFile(options.backupDir, path)));
    }
  });
  step("retire", () => {
    for (const source of scope.sources.filter(({ status }) => scope.scope !== "" || status !== "unsupported")) {
      if (currentHash(files.stateRoot, source.path) !== backedUp.get(source.path)?.sha256)
        throw new StateChanged(`${source.path} changed since the backup`);

      files.remove(source.path);
    }
  });
  step("commit", () => {
    const failure = scope.type === "stream" ? commitStream(run, scope, writes, token!) : commitGuarded(run, scope, writes);

    if (failure) {
      rollBack(run, scope);
      committed = { scope: scope.scope, status: "rolled_back", detail: failure };
    }
  }, token === undefined ? {} : { tokenSha256: sha256(token) });

  if (committed) return committed;

  step("seal", () => {
    files.write(marker, markerContent("committed"));

    sealReceipt(run, scope, writes);
  });

  return { scope: scope.scope, status: "committed" };
}

/**
 * commits a stream through the layer-2 transaction, each write heartbeating the owning lease first
 * @param run the run
 * @param scope stream scope
 * @param writes final documents
 * @param token the stream's lease token
 * @returns failure details, or undefined when committed; throws {@link LeaseLost}
 */
function commitStream(run: Run, scope: PlannedScope, writes: readonly MaterializedWrite[], token: string): readonly string[] | undefined {
  const workDirectory = join(run.files.stateRoot, scope.scope);
  const documents = new Map(writes.map(({ path, content }) => [path, content] as const));
  const scratch = mkdtempSync(join(tmpdir(), "migrate-state-root-"));
  const registryFile = join(scratch, "state.mdcx");

  writeFileSync(registryFile, documents.get(scopeRoot(scope.scope)) ?? "");

  const base = (run.options.streamWriter ?? stateWriter)(workDirectory, token, { registryFile });
  // state-write reports either lease's loss the same way, so the owning lease's loss is remembered here
  let ownerLost: string | undefined;
  const writer: StateWriter = (operation): WriteResult => {
    try {
      run.files.guard();
    } catch (error) {
      if (!(error instanceof LeaseLost)) throw error;

      ownerLost = error.detail;

      return { status: "lease_lost", detail: error.detail };
    }

    run.options.fault?.({ step: "commit", scope: scope.scope, path: operation.path });

    return base(operation);
  };

  try {
    const outcome = commitStateTransaction({ workDirectory, token, documents, writer });

    if (outcome.status === "committed") return undefined;
    if (outcome.status === "lease_lost") throw ownerLost === undefined ? new StreamLeaseLost(outcome.detail) : new LeaseLost(ownerLost);
    if (outcome.status === "rolled_back") return [`${outcome.failed}: ${outcome.detail}`, ...outcome.unrestored.map((path) => `unrestored ${path}`)];

    return outcome.issues.map((issue) => `${issue.code} ${issue.path}: ${issue.message}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * commits an archive or global scope through the guarded writer
 * @param run the run
 * @param scope archive or global scope
 * @param writes final documents
 * @returns failure details, or undefined when committed; rethrows {@link LeaseLost}
 */
function commitGuarded(run: Run, scope: PlannedScope, writes: readonly MaterializedWrite[]): readonly string[] | undefined {
  try {
    const outcome = guardedCommit(run.files, scope.scope, writes);

    return outcome.status === "committed" ? undefined : outcome.issues.map((issue) => `${issue.code} ${issue.path}: ${issue.message}`);
  } catch (error) {
    if (error instanceof LeaseLost) throw error;

    return [String(error)];
  }
}

/**
 * records a sealed scope in `receipts/migration.json`
 * @param run the run
 * @param scope sealed scope
 * @param writes the documents it wrote
 */
function sealReceipt(run: Run, scope: PlannedScope, writes: readonly MaterializedWrite[]): void {
  const path = join(run.options.backupDir, "receipts", "migration.json");
  const read = readJson(path);
  // the receipt only reports sealed scopes, which `progress.jsonl` also records, so an unreadable one restarts
  const receipt: { planDigest: string; scopes: Record<string, unknown> } =
    "issue" in read ? { planDigest: run.digest, scopes: {} } : (read.value as { planDigest: string; scopes: Record<string, unknown> });

  receipt.scopes[scope.scope || "<global>"] = {
    sealedAt: new Date().toISOString(),
    written: writes.map(({ path: written, sha256 }) => ({ path: written, sha256 })),
    retired: scope.sources.map(({ path: retired, sha256 }) => ({ path: retired, sha256 })),
  };
  mkdirSync(join(run.options.backupDir, "receipts"), { recursive: true });
  writeAtomic(path, `${JSON.stringify(receipt, null, 2)}\n`);
}
