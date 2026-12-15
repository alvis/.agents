#!/usr/bin/env bun
/**
 * PreToolUse reminder a plugin registers so that a pull request changing the
 * files its standards govern is reviewed against them. The calling plugin
 * passes its root; its `hooks/scripts/publication-match.ts` groups the changed
 * files it governs under the scans that apply, and its `hooks/PUBLICATION.md`
 * holds the reminder. The hook never blocks: it adds context for the main agent
 * only, and when the governed files cannot be derived it reminds anyway
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  findGhInvocation,
  ghCommandAtPosition,
  ghCommandText,
  hookHarness,
  parseShellWords,
  splitShellSegments,
  unwrapCommand,
} from "../../scripts/gh/guard.ts";

/** the files a pull request changes, as absolute paths, with the repository root they belong to */
export interface ChangeSet {
  readonly root: string;
  readonly files: readonly string[];
}

/** changed files a plugin governs and the scans their review must follow */
export interface StandardsGroup {
  /** absolute paths of the governed changed files; a group without files is ignored */
  readonly files: readonly string[];
  /** scan paths relative to the plugin root, such as `standards/typescript/scan.md` */
  readonly scans: readonly string[];
}

/**
 * the `match` export of a plugin's `hooks/scripts/publication-match.ts`
 * @param files absolute paths of the changed files
 * @param root the repository root the files belong to
 * @returns the governed files grouped by the scans that apply to them
 */
export type PublicationMatch = (files: readonly string[], root: string) => readonly StandardsGroup[];

const PR_CREATE = ["create", "new"];
const STACK_CREATE = ["submit"];
const STACK_SCRIPT = "sync-pr-stack.sh";
const CREATE_TEXT = [ghCommandText("pr", PR_CREATE), ghCommandText("stack", STACK_CREATE), new RegExp(STACK_SCRIPT, "u")];
const CREATE_AT_COMMAND = [ghCommandAtPosition("pr", PR_CREATE), ghCommandAtPosition("stack", STACK_CREATE)];
const SHELL_TOOLS = new Set(["Bash", "exec_command", "shell_command", "run_terminal_command"]);
const SHELLS = new Set(["bash", "sh", "zsh"]);
const SKILL_CREATE = /^\s*(?:create|update)\b/u;
const MCP_CREATE = /^mcp__.+__pull_request_create$/u;
// Grok Build names an MCP tool `<server>__<tool>` where Claude Code and Codex name it `mcp__<server>__<tool>`
const GROK_MCP_TOOL = /^(?!mcp__)[^_].*__/u;
const HELP = /^(?:-h|--help)$/u;
const MATCHER = "hooks/scripts/publication-match.ts";
const REMINDER = "hooks/PUBLICATION.md";
// enough files to point the reviewer at the change without flooding the context
const LISTED_FILES = 20;

/**
 * tells whether a tool call creates or publishes a pull request: `gh pr create`, `gh stack submit`, their coding
 * drop-ins, `sync-pr-stack.sh`, a `coding:pr create|update` skill load, or an MCP `pull_request_create` tool
 * @param toolName the tool the harness is about to run
 * @param toolInput the tool's input
 * @returns true when the call may open or update a pull request
 */
export function createsPullRequest(toolName: string, toolInput: Readonly<Record<string, unknown>> | undefined): boolean {
  if (MCP_CREATE.test(toolName)) return true;
  if (toolName === "Skill")
    return toolInput?.skill === "coding:pr" && typeof toolInput.args === "string" && SKILL_CREATE.test(toolInput.args);
  if (!SHELL_TOOLS.has(toolName)) return false;
  const command = [toolInput?.command, toolInput?.cmd].find((value): value is string => typeof value === "string");
  if (command === undefined || !CREATE_TEXT.some((pattern) => pattern.test(command))) return false;
  let segments: ReturnType<typeof splitShellSegments>;
  try {
    segments = splitShellSegments(command);
  } catch {
    return CREATE_AT_COMMAND.some((pattern) => pattern.test(command));
  }
  return segments.some((segment) => {
    let words: readonly string[];
    try {
      words = unwrapCommand(parseShellWords(segment.text));
    } catch {
      return CREATE_AT_COMMAND.some((pattern) => pattern.test(segment.text));
    }
    const script = SHELLS.has(words[0] ?? "") ? words[1] : words[0];
    if (script !== undefined && basename(script) === STACK_SCRIPT) return true;
    const invocation = findGhInvocation(words, "pr", PR_CREATE) ?? findGhInvocation(words, "stack", STACK_CREATE);
    return invocation !== null && !invocation.argv.some((argument) => HELP.test(argument));
  });
}

/**
 * lists the files the current change adds over its trunk: jj from the fork point with `trunk()`, else Git from the
 * merge base with `origin/HEAD`, including uncommitted edits
 * @param cwd the directory the publication runs in
 * @returns the repository root and the changed files
 */
export function listChangedFiles(cwd: string): ChangeSet {
  const run = (command: string, args: readonly string[], directory: string): string => {
    const result = spawnSync(command, args, { cwd: directory, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`${command} ${args[0]} failed: ${(result.stderr || result.error?.message || "").trim()}`);
    return result.stdout;
  };
  const listNonEmptyLines = (output: string): readonly string[] => output.split("\n").filter((line) => line !== "");
  let root: string;
  let names: readonly string[];
  try {
    root = run("jj", ["root"], cwd).trim();
    names = listNonEmptyLines(run("jj", ["diff", "--name-only", "--from", "fork_point(trunk() | @)", "--to", "@"], root));
  } catch {
    root = run("git", ["rev-parse", "--show-toplevel"], cwd).trim();
    names = listNonEmptyLines(run("git", ["diff", "--name-only", "--merge-base", "origin/HEAD"], root));
  }
  return { root, files: names.map((name) => resolve(root, name)) };
}

/**
 * builds the reminder for a pull-request publication, naming for each governed file group the scans to review it
 * against, or nothing when the change touches no file the calling plugin governs
 * @param pluginRoot the calling plugin's root
 * @param cwd the directory the publication runs in
 * @param list derives the change set; it throws when the change cannot be read
 * @returns the context to add, or undefined
 */
export async function remind(pluginRoot: string, cwd: string, list: (cwd: string) => ChangeSet = listChangedFiles): Promise<string | undefined> {
  const text = readFileSync(join(pluginRoot, REMINDER), "utf8").replaceAll("{{PLUGIN_DIR}}", pluginRoot).trim();
  const governed = await loadGovernedGroups(pluginRoot, cwd, list).catch((error: unknown) => error as Error);
  if (governed instanceof Error)
    return `${text}\n\nThe governed files could not be derived (${governed.message}); select the matching scans for the whole pull request.`;
  const groups = governed.groups.filter((group) => group.files.length > 0);
  if (groups.length === 0) return undefined;
  const lines = groups.map((group) => {
    const scans = group.scans.map((scan) => `\`${join(pluginRoot, scan)}\``).join(", ");
    const files = group.files.map((file) => relative(governed.root, file));
    const more = files.length > LISTED_FILES ? `, and ${files.length - LISTED_FILES} more` : "";
    return `- ${scans}: ${files.slice(0, LISTED_FILES).join(", ")}${more}`;
  });
  return [text, "", "Review each governed file group against the scans named for it:", ...lines].join("\n");
}

/**
 * derives the change and groups its governed files with the calling plugin's matcher
 * @param pluginRoot the calling plugin's root
 * @param cwd the directory the publication runs in
 * @param list derives the change set
 * @returns the repository root and the governed file groups
 */
async function loadGovernedGroups(
  pluginRoot: string,
  cwd: string,
  list: (cwd: string) => ChangeSet,
): Promise<{ readonly root: string; readonly groups: readonly StandardsGroup[] }> {
  const change = list(cwd);
  const match = await loadMatch(pluginRoot);
  return { root: change.root, groups: match(change.files, change.root) };
}

/**
 * loads the `match` export of the calling plugin's matcher module
 * @param pluginRoot the calling plugin's root
 * @returns the plugin's matcher
 * @throws {Error} when the module exports no `match` function
 */
async function loadMatch(pluginRoot: string): Promise<PublicationMatch> {
  const path = join(pluginRoot, MATCHER);
  const module = (await import(pathToFileURL(path).href)) as Record<string, unknown>;
  if (typeof module.match !== "function") throw new Error(`${path} exports no match function`);
  return module.match as PublicationMatch;
}

async function main(pluginRoot: string): Promise<void> {
  const envelope = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
  // the reminder is for the main agent, which owns publication and staffs the reviewer;
  // Grok Build names no child agent id, only a child's subagent type
  if (envelope.agent_id ?? envelope.agentId ?? envelope.subagentType) return;
  const rawName = String(envelope.tool_name ?? envelope.toolName ?? "");
  const toolName = hookHarness() === "grok" && GROK_MCP_TOOL.test(rawName) ? `mcp__${rawName}` : rawName;
  const toolInput = (envelope.tool_input ?? envelope.toolInput) as Record<string, unknown> | undefined;
  if (!createsPullRequest(toolName, toolInput)) return;
  const cwd = typeof envelope.cwd === "string" && envelope.cwd !== "" ? envelope.cwd : process.cwd();
  const context = await remind(pluginRoot, cwd);
  if (context === undefined) return;
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: context } })}\n`);
}

if (import.meta.main) await main(process.argv[2] ?? "");
