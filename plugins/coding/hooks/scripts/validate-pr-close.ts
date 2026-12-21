#!/usr/bin/env bun
/**
 * PreToolUse guard that refuses to close a pull request that still changes
 * files: a `direction-review` draft closes only once its peel-off leaves zero
 * residual diff (coding:directions/staged-delivery.md), and a close the agent
 * means anyway goes through `gh-pr-close.ts --force`, which this guard does not
 * check. Closes through raw REST or GraphQL calls are outside its reach
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CLOSE_FLAGS, parseArgs, value } from "../../scripts/gh/args.ts";
import { UNEXPANDED, hookEnvelope, scanGhInvocations } from "../../scripts/gh/guard.ts";
import { readCommand } from "../../scripts/gh/read.ts";

import type { GuardDecision, GhInvocation } from "../../scripts/gh/guard.ts";

/** a pull request's identity and how many files it still changes */
export interface PullChanges {
  readonly changedFiles: number;
  readonly number: number;
}

/**
 * reads one pull request's changed-file count from the repository at `cwd`
 * unless `repo` names one, throwing with the reason when it cannot
 */
export type PullChangesReader = (
  selector: string | undefined,
  repo: string | undefined,
  cwd: string,
) => PullChanges;

const DROP_IN = "gh-pr-close.ts";
const CLOSE = ["close"];
// an argument that needs no quoting when shown back as a command
const PLAIN_ARGUMENT = /^[\w./:@=+-]+$/u;
// the changed-file read gets 20 seconds, well under Claude Code's 60-second hook timeout: a harness that times a hook out runs the command, so a read that never answers must fail first to refuse the close
const READ_TIMEOUT_MS = 20_000;
const DRAFT_WARNING =
  "If this is a direction-review draft, finish the peel-off in coding:directions/staged-delivery.md first; a draft closes only once its residual diff is zero.";

/**
 * decides whether a shell command may close the pull requests it names
 * @param command exact command string supplied to the shell tool
 * @param pluginRoot resolved coding plugin root, for the forced-close command
 * @param cwd directory the command starts in
 * @param readChanges reads a pull request's changed-file count
 * @returns deny with the reason, or ignore to leave the command to the harness
 */
export function classifyPrCloseCommand(
  command: string,
  pluginRoot: string,
  cwd: string,
  readChanges: PullChangesReader,
): GuardDecision {
  const ignore: GuardDecision = { decision: "ignore", reason: "no close of a pull request with changes" };
  const scan = scanGhInvocations(command, "pr", CLOSE, cwd);
  if (scan.status === "unreadable")
    return {
      decision: "deny",
      reason: `Close refused: this command could not be read safely (${scan.error.message}). Run the close as one plain command so the pull request it names can be checked. ${DRAFT_WARNING}`,
    };
  if (scan.status === "nested")
    return {
      decision: "deny",
      reason: `Close refused: the close runs inside another command, so the pull request it closes cannot be checked. Run it as one plain command. ${DRAFT_WARNING}`,
    };
  if (scan.status === "retargeted")
    return {
      decision: "deny",
      reason: `Close refused: GH_REPO or GH_HOST changes which repository gh closes in. Name it with --repo [HOST/]OWNER/REPO instead. ${DRAFT_WARNING}`,
    };
  for (const { invocation, cwd: directory } of scan.invocations) {
    const refusal = checkClose(invocation, pluginRoot, directory, readChanges);
    if (refusal !== null) return { decision: "deny", reason: refusal };
  }
  return ignore;
}

/**
 * reads a pull request's changed-file count through the coding `gh pr view`
 * drop-in, so the check also works where GitHub's GraphQL endpoint is blocked
 * @param pluginRoot resolved coding plugin root
 * @param timeoutMs how long a read may take before it counts as unreadable
 * @returns the reader
 */
export function createPullChangesReader(pluginRoot: string, timeoutMs = READ_TIMEOUT_MS): PullChangesReader {
  return (selector, repo, cwd) => {
    const output = readCommand(
      "bun",
      [
        join(pluginRoot, "scripts/gh-pr-view.ts"),
        ...(selector === undefined ? [] : [selector]),
        ...(repo === undefined ? [] : ["--repo", repo]),
        "--json",
        "number,changedFiles",
      ],
      { cwd, timeoutMs, label: "gh pr view" },
    );
    const parsed = JSON.parse(output) as Partial<PullChanges>;
    if (!Number.isInteger(parsed.number) || !Number.isInteger(parsed.changedFiles))
      throw new Error(`gh pr view returned no changed-file count: ${output.trim()}`);
    return { number: parsed.number!, changedFiles: parsed.changedFiles! };
  };
}

/**
 * checks one close
 * @param invocation the close
 * @param pluginRoot resolved coding plugin root
 * @param cwd directory the close runs in, or null when a `cd` or `env -C` left it unknown
 * @param readChanges reads a pull request's changed-file count
 * @returns the refusal, or null when the close may run
 */
function checkClose(
  invocation: GhInvocation,
  pluginRoot: string,
  cwd: string | null,
  readChanges: PullChangesReader,
): string | null {
  if (invocation.argv.some((argument) => argument === "--help" || argument === "-h")) return null;
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(invocation.argv, CLOSE_FLAGS);
  } catch (error) {
    return `Close refused: its arguments could not be read (${(error as Error).message}). ${DRAFT_WARNING}`;
  }
  const selector = parsed.positionals[0];
  const repo = value(parsed, "repo");
  if ([selector, repo].some((target) => target !== undefined && UNEXPANDED.test(target)))
    return `Close refused: the pull request or repository is a shell expression, which this hook reads before the shell expands it. Spell both literally. ${DRAFT_WARNING}`;
  const forcedClose = `bun "${join(pluginRoot, "scripts", DROP_IN)}" ${[...invocation.argv.filter((argument) => !/^--force(?:=|$)/u.test(argument)), "--force"].map(quote).join(" ")}`;
  const force = `To close it deliberately, run \`${forcedClose}\`; this hook does not check a forced close.`;
  if (parsed.booleans.has("force"))
    return invocation.viaDropIn
      ? null
      : `Close refused: \`gh pr close\` has no --force flag, so gh would reject this command. ${DRAFT_WARNING} ${force}`;
  if (repo === undefined && cwd === null)
    return `Close refused: the close runs in a directory this hook cannot follow, so its repository is unknown. Name it with --repo. ${DRAFT_WARNING}`;
  let changes: PullChanges;
  try {
    changes = readChanges(selector, repo, cwd ?? ".");
  } catch (error) {
    return `Close refused: whether the pull request still has changes could not be read (${(error as Error).message}). ${DRAFT_WARNING} ${force}`;
  }
  if (changes.changedFiles === 0) return null;
  return `Close refused: pull request #${changes.number} still changes ${changes.changedFiles} file${changes.changedFiles === 1 ? "" : "s"}. ${DRAFT_WARNING} ${force}`;
}

/**
 * quotes one argument for display as a shell word, keeping a variable expandable
 * @param argument the argument
 * @returns the argument, quoted when it holds shell syntax
 */
function quote(argument: string): string {
  if (PLAIN_ARGUMENT.test(argument)) return argument;
  return UNEXPANDED.test(argument) ? `"${argument.replace(/["\\]/gu, "\\$&")}"` : `'${argument.replaceAll("'", `'\\''`)}'`;
}

/**
 * reads the hook input and prints a denial when the command may not run
 * @param pluginRoot coding plugin root the entry script resolved from the harness
 */
function main(pluginRoot: string): void {
  let command: string;
  let cwd = process.cwd();
  try {
    const envelope = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
    const toolInput = (envelope.tool_input ?? envelope.toolInput) as Record<string, unknown> | undefined;
    const candidate = toolInput?.command ?? toolInput?.cmd;
    if (typeof candidate !== "string") throw new Error("shell command is missing");
    command = candidate;
    if (typeof envelope.cwd === "string") cwd = envelope.cwd;
  } catch (error) {
    process.stdout.write(
      hookEnvelope({ decision: "deny", reason: `Close validation is unavailable: ${(error as Error).message}` }),
    );
    return;
  }
  const decision = classifyPrCloseCommand(command, pluginRoot, cwd, createPullChangesReader(pluginRoot));
  if (decision.decision !== "ignore") process.stdout.write(hookEnvelope(decision));
}

if (import.meta.main) main(process.argv[2] ?? join(import.meta.dirname, "../.."));
