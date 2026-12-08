/**
 * migrates a legacy Markdown state root to typed MDCX (layer-3 D1–D8). Every
 * verb prints one JSON object on stdout.
 *
 * usage:
 *   migrate-state plan --state-dir <root> [--backup-dir <dir>] [--planned-at <instant>]
 *   migrate-state apply --state-dir <root> --backup-dir <dir> --approve <plan digest>
 *       [--owner-work <id> --token <token> [--lease <id>=<token>]... [--acquire]] [--discard-changes] [--break-lock]
 *   migrate-state verify --state-dir <root> --backup-dir <dir>
 *   migrate-state restore --state-dir <root> --backup-dir <dir> --approve <manifest digest>
 *       --owner-work <id> --token <token> [--lease <id>=<token>]... [--acquire] [--discard-changes] [--break-lock]
 *
 * Every verb also takes `--states-parent <dir>`, the states folder a backup
 * directory must stay out of (default `~/.agents/states`).
 *
 * `plan` writes nothing but the backup directory's `plan.json` and `report.json`
 * and prints the plan digest the user approves; `apply` refuses any other digest.
 * A root with no legacy state document plans `nothing_to_migrate`; its `apply`
 * writes nothing and so takes no `--owner-work` or `--token`.
 * `restore` takes the manifest digest `verify` and `apply` print.
 *
 * Exit codes: 0 done (planned, nothing_to_migrate, applied, verified, restored); 1 partial, blocked,
 * rolled back, verify issues, or restore mismatch; 2 invalid usage or input;
 * 3 approval mismatch, state changed since the plan, or restore conflict;
 * 4 owning lease lost, or another run holds the backup's run lock.
 */

import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { stateContractRevision } from "../../../scripts/state-bootstrap.ts";
import { applyMigration, LEASE_LEDGER, stateLeases } from "./migration/apply.ts";
import { ActorsInvalid } from "./migration/actors.ts";
import { assertBackupLocation, BackupRefused, defaultStatesParent, storePlan } from "./migration/backup.ts";
import { registry } from "./migration/kinds/index.ts";
import { appendSweepEvent } from "./migration/kinds/journal.ts";
import { unexplainedFacts } from "./migration/parity.ts";
import { legacyInventory, planMigration, reportOf } from "./migration/plan.ts";
import { restoreMigration } from "./migration/restore.ts";
import { verifyMigration } from "./migration/verify.ts";
import { guardedFiles, leaseHeartbeat } from "./migration/writer.ts";

import type { ApplySession } from "./migration/apply.ts";
import type { PlanDependencies } from "./migration/plan.ts";

const dependencies: PlanDependencies = { registry, parity: unexplainedFacts, appendSweepEvent, contractRevision: stateContractRevision() };

const USAGE = `usage:
  migrate-state plan --state-dir <root> [--backup-dir <dir>] [--planned-at <instant>]
  migrate-state apply --state-dir <root> --backup-dir <dir> --approve <plan digest> [--owner-work <id> --token <token> [--lease <id>=<token>]... [--acquire]] [--discard-changes] [--break-lock]
  migrate-state verify --state-dir <root> --backup-dir <dir>
  migrate-state restore --state-dir <root> --backup-dir <dir> --approve <manifest digest> --owner-work <id> --token <token> [--lease <id>=<token>]... [--acquire] [--discard-changes] [--break-lock]
`;

/** the exit code of each outcome status */
const EXIT: Readonly<Record<string, number>> = {
  planned: 0,
  nothing_to_migrate: 0,
  applied: 0,
  verified: 0,
  restored: 0,
  partial: 1,
  rolled_back: 1,
  issues: 1,
  mismatch: 1,
  invalid: 2,
  approval_mismatch: 3,
  state_changed: 3,
  conflict: 3,
  lease_lost: 4,
  locked: 4,
};

/** one verb's JSON outcome */
type Outcome = { readonly status: string; readonly [detail: string]: unknown };

/** a usage error */
class UsageError extends Error {}

const OPTIONS = {
  "state-dir": { type: "string" },
  "backup-dir": { type: "string" },
  "planned-at": { type: "string" },
  approve: { type: "string" },
  "owner-work": { type: "string" },
  token: { type: "string" },
  lease: { type: "string", multiple: true },
  acquire: { type: "boolean" },
  "discard-changes": { type: "boolean" },
  "break-lock": { type: "boolean" },
  "states-parent": { type: "string" },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

/**
 * one required option
 * @param values parsed options
 * @param name option name
 * @returns its value
 */
function required(values: Values, name: "state-dir" | "backup-dir" | "approve" | "owner-work" | "token"): string {
  const value = values[name];

  if (!value) throw new UsageError(`--${name} is required`);

  return value;
}

/**
 * the plan clock, whole seconds in UTC (D8)
 * @param value `--planned-at`, when given
 * @returns the instant
 */
function plannedAt(value: string | undefined): string {
  if (value === undefined) return new Date().toISOString().replace(/\.\d+Z$/, "Z");

  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) throw new UsageError("--planned-at must be a UTC instant like 2026-01-02T03:04:05Z");

  return value;
}

/**
 * the default backup directory (D2): `~/.agents/backups/states/<state key>/<UTC stamp>-<input digest 12>`
 * @param stateRoot absolute state root
 * @param statesParent the states folder
 * @param at the plan clock
 * @param inputDigest the plan's input digest
 * @returns absolute path
 */
function defaultBackupDir(stateRoot: string, statesParent: string, at: string, inputDigest: string): string {
  const rel = relative(statesParent, stateRoot);
  const key = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : stateRoot.replace(/^\/+/, "");

  // the stamp already parts runs a second apart; 12 hex digits (48 bits) part different inputs planned in the same second, where a clash needs about 2^24 such plans
  return join(homedir(), ".agents", "backups", "states", key, `${at.replace(/[-:]/g, "")}-${inputDigest.slice(0, 12)}`);
}

/**
 * the owning stream's folder, which must be a live stream
 * @param stateRoot absolute state root
 * @param workId the owner's Work ID
 * @returns absolute folder
 */
function ownerDirectory(stateRoot: string, workId: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(workId)) throw new UsageError(`--owner-work is not a Work ID: ${workId}`);

  return join(stateRoot, "works", workId);
}

/**
 * stream tokens from `--lease <id>=<token>` flags
 * @param flags the flags
 * @returns Work ID → token
 */
function leaseTokens(flags: readonly string[]): Map<string, string> {
  return new Map(
    flags.map((flag) => {
      const at = flag.indexOf("=");

      if (at < 1) throw new UsageError(`--lease must be <id>=<token>: ${flag}`);

      return [flag.slice(0, at), flag.slice(at + 1)] as const;
    }),
  );
}

/**
 * the leases apply runs under: the owner's, and each `--lease` stream's
 * @param stateRoot absolute state root
 * @param backupDir absolute backup directory, which holds the lease ledger
 * @param values parsed options naming the owner and its token
 * @returns the apply session
 */
function applySession(stateRoot: string, backupDir: string, values: Values): ApplySession {
  const owner = required(values, "owner-work");
  const token = required(values, "token");
  const workDirectory = ownerDirectory(stateRoot, owner);
  const tokens = leaseTokens(values.lease ?? []);

  tokens.set(owner, token);

  return {
    heartbeat: leaseHeartbeat(workDirectory, token),
    owner: { workDirectory, token },
    leases: stateLeases(stateRoot, tokens, values.acquire ?? false, join(backupDir, LEASE_LEDGER)),
  };
}

/**
 * plans the migration and stores the plan in its backup directory
 * @param stateRoot absolute state root
 * @param statesParent directory every state root and backup lives under
 * @param values parsed options
 * @returns the planned outcome
 */
function planVerb(stateRoot: string, statesParent: string, values: Values): Outcome {
  const at = plannedAt(values["planned-at"]);
  // the input digest names the default backup directory before the plan digest exists
  const backupDir = resolve(
    values["backup-dir"] ??
      defaultBackupDir(stateRoot, statesParent, at, legacyInventory(stateRoot, at).inputDigest),
  );

  assertBackupLocation(backupDir, stateRoot, statesParent);

  const plan = planMigration({ stateRoot, backupDir, plannedAt: at, dependencies });
  const digest = storePlan(backupDir, plan);
  const report = reportOf(plan);

  return {
    // a root with no legacy state document plans no scope; apply then changes nothing and needs no lease
    status: plan.scopes.length ? "planned" : "nothing_to_migrate",
    planDigest: digest,
    backupDir,
    scopes: plan.scopes.map(({ scope, verdict, relocatedFrom }) => ({ scope, verdict: verdict.status, ...(relocatedFrom && { relocatedFrom }) })),
    kinds: report.kinds,
    unsupported: report.unsupported,
    residue: report.residue.length,
    blocked: report.blocked,
    ...(plan.actorsDocument && { actors: plan.actorsDocument }),
  };
}

/**
 * restores the backup under the owner's lease and each `--lease` stream's
 * @param stateRoot absolute state root
 * @param values parsed options
 * @returns the restore outcome
 */
function restoreVerb(stateRoot: string, values: Values): Outcome {
  const backupDir = resolve(required(values, "backup-dir"));
  const owner = required(values, "owner-work");
  const token = required(values, "token");
  const tokens = leaseTokens(values.lease ?? []);

  tokens.set(owner, token);

  return restoreMigration({
    backupDir,
    approve: required(values, "approve"),
    files: guardedFiles(stateRoot, leaseHeartbeat(ownerDirectory(stateRoot, owner), token)),
    leases: stateLeases(stateRoot, tokens, values.acquire ?? false, join(backupDir, LEASE_LEDGER)),
    discardChanges: values["discard-changes"] ?? false,
    dependencies,
    breakLock: values["break-lock"] ?? false,
  });
}

/**
 * runs one verb
 * @param verb the verb
 * @param values parsed options
 * @returns the JSON outcome
 */
function run(verb: string, values: Values): Outcome {
  const stateRoot = resolve(required(values, "state-dir"));
  const statesParent = values["states-parent"] ?? defaultStatesParent();

  switch (verb) {
    case "plan":
      return planVerb(stateRoot, statesParent, values);
    case "apply": {
      const backupDir = resolve(required(values, "backup-dir"));

      return applyMigration({
        stateRoot,
        backupDir,
        approve: required(values, "approve"),
        statesParent,
        ...(values["owner-work"] !== undefined || values.token !== undefined ? { session: applySession(stateRoot, backupDir, values) } : {}),
        dependencies,
        discardChanges: values["discard-changes"] ?? false,
        breakLock: values["break-lock"] ?? false,
      });
    }
    case "verify": {
      const outcome = verifyMigration({ stateRoot, backupDir: resolve(required(values, "backup-dir")), dependencies });

      // the scope list is long; failing scopes are what a reader acts on
      return outcome.status === "invalid"
        ? outcome
        : { ...outcome, scopes: outcome.scopes.filter(({ progress, changed, issues, legacy }) => progress !== "sealed" || changed.length || issues.length || legacy.length) };
    }
    case "restore":
      return restoreVerb(stateRoot, values);
    default:
      throw new UsageError(`unknown verb: ${verb}`);
  }
}

/**
 * the command line entry
 * @param argv arguments after the script
 * @returns the exit code
 */
export function main(argv: readonly string[]): number {
  try {
    const { values, positionals } = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true });

    if (positionals.length !== 1) throw new UsageError("name exactly one verb");

    const outcome = run(positionals[0]!, values);

    process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);

    return EXIT[outcome.status] ?? 1;
  } catch (error) {
    if (error instanceof UsageError || (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS"))) {
      process.stderr.write(`error: ${error.message}\n${USAGE}`);

      return 2;
    }

    if (error instanceof BackupRefused || error instanceof ActorsInvalid) {
      process.stdout.write(`${JSON.stringify({ status: "invalid", issues: [error.message] }, null, 2)}\n`);

      return 2;
    }

    throw error;
  }
}
