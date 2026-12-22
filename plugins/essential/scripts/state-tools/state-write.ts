#!/usr/bin/env -S bun --install=force
/**
 * the `state-write` command: one lease-verified write or removal through `lease-write.ts`, then the checkpoint mark of the session that owns the stream
 * @module
 */

import { lstatSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { recordWrites } from "../state-checkpoint.ts";
import { LeaseWriter } from "./lease-write.ts";
import { TTL_SECONDS } from "./stream-lease.ts";

import type { LeaseRefusal, LeaseTarget } from "./lease-write.ts";

/** what one command line asks for */
interface Request {
  readonly work: string;
  readonly token: string;
  readonly target: LeaseTarget;
  readonly ttl: number;
  readonly remove: boolean;
  readonly contentFile?: string;
  readonly expected?: string;
}

/** the command line's options */
const OPTIONS = {
  "work-dir": { type: "string" },
  token: { type: "string" },
  target: { type: "string" },
  "state-target": { type: "string" },
  "content-file": { type: "string" },
  "expect-sha256": { type: "string" },
  remove: { type: "boolean" },
  ttl: { type: "string" },
} as const;

const USAGE = `usage: state-write --work-dir <dir> [--token <token>] \\
         <--target <work-relative path>|--state-target <state-relative path>> \\
         [--content-file <path> | --remove] [--ttl <s>] \\
         [--expect-sha256 <hex>|none]
Global targets: overview.mdcx, journals.mdcx, backlogs.mdcx, actors.mdcx,
journals/<domain>/<YYYY-MM-DD>-<owned-work-id>.mdcx, or
backlogs/backlog-<n>-<slug>.mdcx under the state root.
Content is read from --content-file, else stdin. A .mdcx target must be a
valid document of the kind its location binds and keep the invariants it can
break on its own. --remove deletes a .mdcx target under the same lease and path
checks (absent is already removed).
approvals.mdcx is also checked through the graph its links reach: an approver
that does not resolve to an actor, or an origin-gated node that reaches no source,
refuses it.
--expect-sha256 names the SHA-256 of the bytes the writer read from the target,
or none when it read no file; the write is refused when the target holds
anything else. An actors.mdcx write holds the state root's lock while it checks
and replaces and is refused when another write holds it for 3s.
Exit codes: 0 written or removed, 1 the file system failed the write, 2 invalid
usage or content, 3 stale (the target no longer holds the expected bytes), 4
lease free/expired, 5 foreign lease or wrong token, 6 legacy_stream (the target
is, or stands beside, a legacy .md state document the tools leave to hand editing).
`;

/** exit code of each refusal */
const EXIT_CODES = {
  invalid: 2,
  stale: 3,
  lease_free: 4,
  lease_corrupt: 4,
  lease_expired: 4,
  lease_not_renewed: 4,
  lease_foreign: 5,
  legacy_stream: 6,
} as const satisfies Record<LeaseRefusal["status"], number>;

/** a command line the writer cannot act on */
class Misuse extends Error {}

/**
 * reads the command line
 * @param argv the arguments after the program name
 * @param env the environment, which carries the token when the arguments do not: only this user can read it, while every local `ps` shows an argument
 * @returns the request, or undefined when help was asked for
 * @throws {Misuse} when a value is missing or unusable
 */
function parseRequest(argv: readonly string[], env: NodeJS.ProcessEnv): Request | undefined {
  if (argv.includes("-h") || argv.includes("--help")) return undefined;

  const values = readArguments(argv);
  const work = values["work-dir"];
  const token = values.token || env.ESSENTIAL_LEASE_TOKEN;
  const { target, "state-target": stateTarget, "content-file": contentFile, "expect-sha256": expected } = values;
  const ttl = values.ttl ?? String(TTL_SECONDS);

  if (!work) throw new Misuse("--work-dir is required");

  const folder = lstatSync(work, { throwIfNoEntry: false });

  if (folder?.isSymbolicLink()) throw new Misuse(`work directory must not be a symlink: ${work}`);

  if (!folder?.isDirectory()) throw new Misuse(`work directory does not exist: ${work}`);

  if (!token) throw new Misuse("the lease token is required: set ESSENTIAL_LEASE_TOKEN or pass --token");

  if (target && stateTarget) throw new Misuse("--target and --state-target are mutually exclusive");

  const place: LeaseTarget | undefined = target ? { scope: "work", path: target } : stateTarget ? { scope: "state", path: stateTarget } : undefined;

  if (place === undefined) throw new Misuse("--target or --state-target is required");

  if (!/^[0-9]+$/.test(ttl) || Number(ttl) === 0) throw new Misuse("--ttl must be a positive integer");

  if (values.remove && contentFile) throw new Misuse("--remove takes no content");

  if (expected !== undefined && !/^(?:none|[0-9a-f]{64})$/.test(expected)) throw new Misuse("--expect-sha256 must be a lowercase SHA-256 hex digest or none");

  return {
    work,
    token,
    target: place,
    ttl: Number(ttl),
    remove: values.remove === true,
    contentFile: contentFile || undefined,
    expected,
  };
}

/**
 * splits the command line into its options
 * @param argv the arguments after the program name
 * @returns the options' values
 * @throws {Misuse} on an unknown option or a missing value
 */
function readArguments(argv: readonly string[]): ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>["values"] {
  try {
    return parseArgs({ args: [...argv], options: OPTIONS }).values;
  } catch (exception) {
    throw new Misuse((exception as Error).message);
  }
}

/**
 * reads the content file a caller names
 * @param path the file
 * @returns its bytes
 * @throws {Misuse} when it is not a regular file
 */
function readContent(path: string): Buffer {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Misuse(`content file is not a regular file: ${path}`);

  return readFileSync(path);
}

/**
 * runs one request
 * @param request what the command line asked for
 * @returns the receipt or refusal to print
 */
function run(request: Request): { readonly status: string } {
  const { work, token, target, ttl, expected } = request;
  const writer = new LeaseWriter({ workDirectory: work, token, ttl });

  // a removal undoes a write this holder made, whose checkpoint mark stands
  if (request.remove) return writer.remove(target, { expected });

  const content = request.contentFile === undefined ? readFileSync(0) : readContent(request.contentFile);
  const result = writer.write(target, content, { expected });

  if (result.status !== "written") return result;

  const { previous, changed, ...receipt } = result;

  // `pending` only when a registered session owns the stream, `untracked` when none does
  return { ...receipt, checkpoint: changed ? recordWrites(writer, result.lease, [{ target, previous }]) : "unchanged" } as { readonly status: string };
}

if (import.meta.main) {
  let outcome: { readonly status: string };

  try {
    const request = parseRequest(process.argv.slice(2), process.env);

    if (request === undefined) {
      process.stderr.write(USAGE);
      process.exit(0);
    }

    outcome = run(request);
  } catch (exception) {
    if (!(exception instanceof Misuse)) throw exception;

    outcome = { status: "invalid", error: exception.message } as { readonly status: string };
  }

  process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
  process.exitCode = EXIT_CODES[outcome.status as LeaseRefusal["status"]] ?? 0;
}
