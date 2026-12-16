#!/usr/bin/env bun
/**
 * PreToolUse guard that keeps every pull request draft until review passes,
 * and refuses to create or merge a pull request until the session has loaded
 * the `coding:pr` skill, so publication always runs under that skill's
 * directions. It reads the load from the transcript the harness
 * supplies, never from the agent's own claim, and refuses when that transcript
 * cannot be read. Grok Build records no tool results in its transcript, so on
 * Grok the same script also runs at PostToolUse and leaves a session receipt
 * for a read of the skill file that returned its content; only that receipt,
 * or a user-attached skill, counts there. Raw REST or GraphQL publication is
 * outside its reach
 */

import { existsSync, mkdirSync, realpathSync, statSync, createReadStream, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";

import {
  ASSIGNMENT,
  SHELL_COMMAND_FLAG,
  asksForHelp,
  findGhInvocation,
  ghCommandAtPosition,
  ghCommandText,
  hookEnvelope,
  hookHarness,
  parseShellWords,
  runsGhCommand,
  splitShellSegments,
  unwrapCommand,
} from "../../scripts/gh/guard.ts";
import { CREATE_FLAGS, READY_FLAGS, parseArgs } from "../../scripts/gh/args.ts";

import type { FlagSpec } from "../../scripts/gh/args.ts";
import type { GhCommandSet, GuardDecision, Harness } from "../../scripts/gh/guard.ts";

/** one PreToolUse call, as the guard reads it from the hook input */
export interface PublicationCall {
  readonly harness: Harness;
  readonly toolName: string;
  /** the shell command, or undefined for a tool that takes none */
  readonly command: string | undefined;
  /** the tool's input, which an MCP tool's publication request is read from */
  readonly toolInput: Readonly<Record<string, unknown>> | undefined;
  /** the directory the harness runs the command in, which a relative drop-in path resolves from */
  readonly cwd: string | undefined;
  readonly transcriptPath: string | undefined;
  readonly sessionId: string | undefined;
  /** the subagent making the call, when the harness names one */
  readonly agentId: string | undefined;
  /** the plugin's data directory, where Grok Build skill-read receipts live */
  readonly dataDir: string | undefined;
}

/** what one Claude transcript record says about `coding:pr` `Skill` calls */
interface ClaudeSkillEvents {
  /** ids of `Skill` calls for `coding:pr` the record makes */
  readonly calls: readonly string[];
  /** results the record carries, by the id of the call they answer */
  readonly results: ReadonlyMap<string, { readonly isError: boolean }>;
  /** whether the record is the user running `/coding:pr` */
  readonly isSlashCommand: boolean;
}

const SKILL = "coding:pr";
// `gh pr` subcommands that publish, with `new` as gh's alias of `create`; `gh stack submit` opens a stack's pull requests and `gh stack merge` lands them
const PUBLISH: readonly GhCommandSet[] = [
  { group: "pr", subcommands: ["create", "new", "merge"] },
  { group: "stack", subcommands: ["submit", "merge"] },
];
// T3 Code's pull-request tools under any MCP server key: the key is user-chosen per harness configuration, while the tool names are T3's own
const MCP_PUBLISH = /^mcp__.+__pull_request_(?:create|merge)$/u;
// T3 Code's create tool, which must ask for a draft, and its update tool, which carries no readiness or body-validation evidence
const MCP_CREATE = /^mcp__.+__pull_request_create$/u;
const MCP_UPDATE = /^mcp__.+__pull_request_update$/u;
// `gh pr` create subcommands, with gh's alias
const CREATE = ["create", "new"];
// `gh stack` subcommands that open pull requests: `submit` and `link` both create missing ones, and `--open` makes them ready
const STACK_CREATE = ["submit", "link"];
// matches every shell spelling the draft-state check governs, so any other command skips parsing
const DRAFT_STATE_TEXT = [ghCommandText("pr", [...CREATE, "ready"]), ghCommandText("stack", STACK_CREATE)];
// gh-stack flags that take a value, so the word after one is never read as a flag
const STACK_VALUE_FLAGS = new Set(["--base", "--remote"]);
// pflag's spellings of false; gh refuses any other value it cannot read as true
const FALSE_VALUES = new Set(["0", "f", "F", "false", "FALSE", "False"]);
// commands that move the directory a later relative path resolves from
const DIRECTORY_CHANGES = new Set(["cd", "pushd", "popd"]);
const DIRECTORY_CHANGE_TEXT = /(?:^|[\s;&|(])(?:cd|pushd|popd)\b/u;
// a plain or exported assignment standing alone as a whole simple command in text the splitter cannot read, with a
// double-quoted, single-quoted, or bare value; one that only prefixes another command sets nothing for later commands
const ASSIGNMENT_TEXT =
  /(?:^|[\n;&|(])\s*(?:export\s+)?([A-Za-z_]\w*)=(?:"([^"`\\]*)"|'([^']*)'|([^\s;&|()<>"'`\\]+))(?=\s*(?:[\n;&|)]|$))/gu;
// a create or ready drop-in path in text the splitter cannot read, without the quotes around it
const DROP_IN_TEXT = /(?:^|[\s;&|(=`])["']?([^\s;&|()<>"'`]*gh-pr-(create|new|ready)\.ts)\b/gu;
const DRAFT_CREATE =
  "Pull-request creation refused: every pull request opens as a draft (pass `--draft`, or `draft: true` to an MCP tool) and becomes ready only after the review loop passes. The single exception is a hotfix a documented incident authorizes: run this plugin's `gh-pr-create.ts` drop-in with `--hotfix-incident <incident-url> --user-words <quote>`.";
const READY_WITHOUT_EVIDENCE =
  "Ready transition refused: a pull request leaves draft only through the coding `gh-pr-ready.ts` drop-in with `--approval <receipt> --review-id <id>` of its posted passing review for the current head and base (plus `--accept-trust-cap <cap> --user-words <quote>` for a cap the user accepted), or `--unreviewed --user-words <quote>` when the user asked for readiness without review. Returning to draft with `--undo` stays free.";
const STACK_OPEN =
  "Stack publication refused: `--open` marks pull requests ready; run `gh stack submit --auto` or `gh stack link` without it so every member opens as a draft, then let the review loop make each ready.";
const STACK_EDITOR =
  "Stack submission refused: without `--auto`, `gh stack submit` may open its editor, where new pull requests default to ready; pass `--auto` so they open as drafts.";
const UNREADABLE =
  "Pull-request command refused: it creates a pull request, marks one ready, or publishes a stack in a form this guard cannot read (a comment, heredoc, subshell, or command substitution), so its draft state cannot be checked. Run it as a plain command.";
// shell tools whose input carries a command; anything else reaching this guard is an MCP tool it does not govern
const SHELL_TOOLS = new Set(["Bash", "exec_command", "shell_command", "run_terminal_command"]);

// Grok Build's file-reading tools as its hooks name them
const GROK_READS = new Set(["read_file", "hashline_read"]);
// Grok Build names an MCP tool `<server>__<tool>` where Claude Code and Codex name it `mcp__<server>__<tool>`
const GROK_MCP_TOOL = /^(?!mcp__)[^_].*__/u;
// where a Grok session's successful read of the skill file is recorded, one file per session
const GROK_RECEIPTS = "pr-skill-reads";

// a skill the user attached with a slash command, as Grok Build writes it into the user turn
const GROK_ATTACHED_SKILL = /<manually_attached_skills>[\s\S]*?^Path: (.+)$/mu;
// a host-supplied identifier that is safe as one path component
const IDENTIFIER = /^[\w-]+$/u;
// Claude's record of a user running `/coding:pr`, which begins the user message
const SLASH_COMMAND = /^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>\/coding:pr<\/command-name>/u;
// Codex's record of an explicitly mentioned skill, injected as a user message
const CODEX_SKILL = /^<skill>\n<name>([^<]*)<\/name>\n<path>([^<]*)<\/path>/u;
// Codex shell tools whose calls can read a skill file
const CODEX_SHELL_CALLS = new Set(["exec_command", "shell_command", "shell"]);
// commands that print a file, mirroring the reads Codex itself counts as an implicit skill invocation
const READERS = new Set(["cat", "bat", "batcat", "head", "tail", "less", "more", "nl", "sed"]);

/** what earlier simple commands of one shell command leave behind for a later drop-in path */
interface ShellState {
  /** variables the command assigned, with the value each expands to */
  readonly variables: Map<string, string>;
  /** whether a `cd`, `pushd`, or `popd` may have moved the directory a relative path resolves from */
  changedDirectory: boolean;
}

/** where a drop-in's path is checked against this plugin's own copy */
interface DropInContext {
  readonly pluginRoot: string;
  /** the directory the harness ran the command in, when it names one */
  readonly cwd: string | undefined;
  readonly state: ShellState;
}

/**
 * enforces draft creation and verified readiness and refuses direct MCP body
 * edits because they carry no proof of a revision-bound message scan
 * @param call the PreToolUse call
 * @param pluginRoot resolved coding plugin root, which holds the only trusted drop-ins
 * @returns deny with the reason, or ignore to leave the call to the next check
 */
export function classifyDraftState(call: PublicationCall, pluginRoot: string): GuardDecision {
  const ignore: GuardDecision = { decision: "ignore", reason: "no pull request leaves draft" };
  if (MCP_CREATE.test(call.toolName)) return call.toolInput?.draft === true ? ignore : { decision: "deny", reason: DRAFT_CREATE };
  if (MCP_UPDATE.test(call.toolName)) {
    if (call.toolInput?.ready === true) return { decision: "deny", reason: READY_WITHOUT_EVIDENCE };
    if (call.toolInput != null && Object.hasOwn(call.toolInput, "body"))
      return {
        decision: "deny",
        reason: "Direct PR body replacement refused. Use `coding:pr update` to scan the exact body with `scan-pr-message.ts` against the applicable template, zone, archetype and current head/base OIDs before editing. Omit `body` for metadata changes or a return to draft.",
      };
    return ignore;
  }
  if (!SHELL_TOOLS.has(call.toolName) || call.command === undefined) return ignore;
  const command = call.command;
  if (!DRAFT_STATE_TEXT.some((pattern) => pattern.test(command))) return ignore;
  const context: DropInContext = { pluginRoot, cwd: call.cwd, state: { variables: new Map(), changedDirectory: false } };
  let segments: ReturnType<typeof splitShellSegments>;
  try {
    segments = splitShellSegments(command);
  } catch {
    return refuseUnreadable(command, context);
  }
  for (const segment of segments) {
    let raw: readonly string[];
    let words: readonly string[];
    try {
      raw = parseShellWords(segment.text);
      words = unwrapCommand(raw);
    } catch {
      const refusal = refuseUnreadable(segment.text, context);
      if (refusal.decision === "deny") return refusal;
      continue;
    }
    const reason = draftStateViolation(words, context);
    if (reason !== undefined) return { decision: "deny", reason };
    recordShellState(raw, context.state);
  }
  return ignore;
}

/**
 * finds a raw create without a draft request, a raw ready transition, a stack that opens ready, or a drop-in that is not this plugin's own
 * @param words one unwrapped simple command
 * @param context where a drop-in's path is checked
 * @returns the denial reason, or undefined when the command keeps every pull request draft
 */
function draftStateViolation(words: readonly string[], context: DropInContext): string | undefined {
  for (const [subcommand, flag, reason] of [
    ["create", "draft", DRAFT_CREATE],
    ["ready", "undo", READY_WITHOUT_EVIDENCE],
  ] as const) {
    const invocation = findGhInvocation(words, "pr", subcommand === "create" ? CREATE : ["ready"]);
    if (invocation === null || asksForHelp(invocation.argv)) continue;
    // a drop-in enforces draft state itself, with the evidence its own flags carry, only when it is this plugin's copy
    if (invocation.script !== undefined) {
      if (!isPinnedDropIn(invocation.script, subcommand, context)) return foreignDropIn(invocation.script, subcommand, context.pluginRoot);
    } else if (!requests(invocation.argv, subcommand === "create" ? CREATE_FLAGS : READY_FLAGS, flag)) return reason;
  }
  for (const subcommand of STACK_CREATE) {
    const invocation = findGhInvocation(words, "stack", [subcommand]);
    if (invocation === null || asksForHelp(invocation.argv)) continue;
    if (turnsOn(invocation.argv, "open")) return STACK_OPEN;
    if (subcommand === "submit" && !turnsOn(invocation.argv, "auto")) return STACK_EDITOR;
  }
  return undefined;
}

/**
 * tells whether gh arguments turn a boolean flag on, reading values as gh does so a flag's value never counts
 * @param argv the arguments after the subcommand
 * @param spec the subcommand's flags
 * @param flag the boolean flag's long name
 * @returns false when it is off or the arguments cannot be read
 */
function requests(argv: readonly string[], spec: FlagSpec, flag: string): boolean {
  try {
    return parseArgs(argv, spec).booleans.has(flag);
  } catch {
    return false;
  }
}

/**
 * tells whether gh-stack arguments turn a boolean flag on: its last spelling wins, and any value but pflag's false counts as on, since gh refuses any other value
 * @param argv the arguments after the subcommand
 * @param flag the boolean flag's long name
 * @returns whether the flag is on
 */
function turnsOn(argv: readonly string[], flag: string): boolean {
  let isOn = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === "--") break;
    // a value flag takes the next word as its value, whatever it looks like
    if (STACK_VALUE_FLAGS.has(argument)) index += 1;
    else if (argument === `--${flag}`) isOn = true;
    else if (argument.startsWith(`--${flag}=`)) isOn = !FALSE_VALUES.has(argument.slice(flag.length + 3));
  }
  return isOn;
}

/**
 * records the variables a plain assignment sets and any directory change, which later drop-in paths in the same command depend on
 * @param words one simple command's words, before unwrapping
 * @param state the state to update
 */
function recordShellState(words: readonly string[], state: ShellState): void {
  if (DIRECTORY_CHANGES.has(words[0] ?? "")) state.changedDirectory = true;
  const assignments = words[0] === "export" ? words.slice(1) : words;
  if (assignments.length === 0 || !assignments.every((word) => ASSIGNMENT.test(word))) return;
  for (const assignment of assignments) {
    const [name, value] = assignment.split(/=(.*)/su, 2) as [string, string];
    assign(state.variables, name, value);
  }
}

/**
 * stores a variable's expanded value, or forgets it when the value cannot be expanded
 * @param variables the variables assigned so far
 * @param name the variable
 * @param value its value as written
 */
function assign(variables: Map<string, string>, name: string, value: string): void {
  const expanded = expandVariables(value, variables);
  if (expanded === undefined) variables.delete(name);
  else variables.set(name, expanded);
}

/**
 * expands `$NAME` and `${NAME}` from variables the same command assigned
 * @param text a word
 * @param variables the variables assigned so far
 * @returns the expanded word, or undefined when it names a variable the command did not assign or any other expansion
 */
function expandVariables(text: string, variables: ReadonlyMap<string, string>): string | undefined {
  let isResolved = true;
  const expanded = text.replace(/\$\{(\w+)\}|\$(\w+)/gu, (_, braced: string | undefined, bare: string | undefined) => {
    const value = variables.get((braced ?? bare)!);
    if (value === undefined) isResolved = false;
    return value ?? "";
  });
  return isResolved && !expanded.includes("$") && !expanded.includes("`") ? expanded : undefined;
}

/**
 * tells whether a drop-in path is this plugin's own copy, so a stale or stray copy cannot stand in for it
 * @param script the drop-in path as the command spells it
 * @param subcommand the drop-in's subcommand
 * @param context the plugin root, working directory, and the command's earlier assignments
 * @returns whether the path resolves to the plugin's drop-in
 */
function isPinnedDropIn(script: string, subcommand: string, context: DropInContext): boolean {
  const path = expandVariables(script, context.state.variables);
  if (path === undefined) return false;
  // a relative path is pinned only from the directory the harness reports and nothing has moved away from
  if (!isAbsolute(path) && (context.cwd === undefined || context.state.changedDirectory)) return false;
  return resolveRealPath(resolve(context.cwd ?? "/", path)) === resolveRealPath(pinnedDropIn(context.pluginRoot, subcommand));
}

/**
 * locates this plugin's own drop-in
 * @param pluginRoot the coding plugin root
 * @param subcommand the drop-in's subcommand
 * @returns its absolute path
 */
function pinnedDropIn(pluginRoot: string, subcommand: string): string {
  return join(pluginRoot, "scripts", `gh-pr-${subcommand}.ts`);
}

/**
 * explains a refusal of a drop-in this guard cannot pin to the plugin's own copy
 * @param script the drop-in path as the command spells it
 * @param subcommand the drop-in's subcommand
 * @param pluginRoot the coding plugin root
 * @returns the denial reason
 */
function foreignDropIn(script: string, subcommand: string, pluginRoot: string): string {
  return `Drop-in refused: \`${script}\` is not this coding plugin's own \`gh-pr-${subcommand}.ts\`, so it may not keep pull requests draft. Run \`bun "${pinnedDropIn(pluginRoot, subcommand)}"\` with the same arguments; a variable in the path counts only when the same command assigns it.`;
}

/**
 * refuses a raw create, ready, or stack publication at a command position in text the splitter cannot read, and any create or ready drop-in there that is not the plugin's own
 * @param text the unreadable command or segment
 * @param context where a drop-in's path is checked
 * @returns deny when such a command runs there, otherwise ignore
 */
function refuseUnreadable(text: string, context: DropInContext): GuardDecision {
  if (ghCommandAtPosition("pr", [...CREATE, "ready"], "gh").test(text) || ghCommandAtPosition("stack", STACK_CREATE, "gh").test(text))
    return { decision: "deny", reason: UNREADABLE };
  if (!ghCommandAtPosition("pr", [...CREATE, "ready"], "drop-in").test(text)) return { decision: "ignore", reason: "no pull request leaves draft" };
  const state: ShellState = { variables: new Map(context.state.variables), changedDirectory: context.state.changedDirectory || DIRECTORY_CHANGE_TEXT.test(text) };
  for (const [, name, doubleQuoted, singleQuoted, bare] of text.matchAll(ASSIGNMENT_TEXT)) {
    if (singleQuoted !== undefined) state.variables.set(name!, singleQuoted);
    else assign(state.variables, name!, doubleQuoted ?? bare!);
  }
  for (const [, script, subcommand] of text.matchAll(DROP_IN_TEXT))
    if (!isPinnedDropIn(script!, subcommand === "new" ? "create" : subcommand!, { ...context, state }))
      return { decision: "deny", reason: foreignDropIn(script!, subcommand!, context.pluginRoot) };
  return { decision: "ignore", reason: "every drop-in it runs is the plugin's own" };
}

/**
 * decides whether a tool call may create or merge a pull request
 * @param call the PreToolUse call
 * @param pluginRoot resolved coding plugin root, which holds the `coding:pr` skill file
 * @returns deny with the reason, or ignore to leave the call to the harness
 */
export async function classifyPrSkill(call: PublicationCall, pluginRoot: string): Promise<GuardDecision> {
  const ignore: GuardDecision = { decision: "ignore", reason: `no pull-request publication, or ${SKILL} is loaded` };
  // an MCP publication carries no shell command to parse
  if (!MCP_PUBLISH.test(call.toolName)) {
    if (!SHELL_TOOLS.has(call.toolName)) return ignore;
    if (call.command === undefined)
      return { decision: "deny", reason: "Pull-request skill validation is unavailable: shell command is missing" };
    if (!runsPublication(call.command)) return ignore;
  }
  const skillFile = join(pluginRoot, "skills/pr/SKILL.md");
  if (call.harness === "grok" && hasGrokReceipt(call)) return ignore;
  const sources = [call.transcriptPath];
  if (call.harness === "claude" && call.agentId !== undefined) sources.push(locateSubagentTranscript(call));
  for (const source of sources) {
    let isLoaded: boolean;
    try {
      isLoaded = await transcriptLoadsSkill(source, call.harness, skillFile, source === call.transcriptPath);
    } catch (error) {
      return {
        decision: "deny",
        reason: `Pull-request publication refused: the session transcript could not be read (${(error as Error).message}), so whether ${SKILL} was loaded cannot be checked. Restore transcript access, or ask the user to publish the pull request.`,
      };
    }
    if (isLoaded) return ignore;
  }
  return { decision: "deny", reason: explainMissingLoad(call.harness, skillFile) };
}

/**
 * tells whether a shell command creates or merges a pull request through gh or a coding drop-in
 * @param command exact command string supplied to the shell tool
 * @returns true when any part of it may publish, including a part this guard cannot read
 */
export function runsPublication(command: string): boolean {
  return runsGhCommand(command, PUBLISH);
}

/**
 * locates the receipt of a Grok session's successful read of the skill file
 * @param dataDir the plugin's data directory, or undefined when the harness set none
 * @param sessionId the session, or undefined when the harness named none
 * @returns the receipt path, or undefined when either is unusable
 */
function grokReceipt(dataDir: string | undefined, sessionId: string | undefined): string | undefined {
  if (dataDir === undefined || !isAbsolute(dataDir) || !IDENTIFIER.test(sessionId ?? "")) return undefined;
  return join(dataDir, GROK_RECEIPTS, sessionId!);
}

/**
 * tells whether this Grok session has read the skill file and got its content back
 * @param call the PreToolUse call
 * @returns whether its receipt exists
 */
function hasGrokReceipt(call: PublicationCall): boolean {
  const receipt = grokReceipt(call.dataDir, call.sessionId);
  return receipt !== undefined && existsSync(receipt);
}

/**
 * records a Grok PostToolUse that shows a read of the skill file returning its content; a refused or failed read carries no content, so it records nothing
 * @param envelope the PostToolUse hook input
 * @param pluginRoot the coding plugin root, which holds the skill file
 * @param dataDir the plugin's data directory
 */
export function recordGrokSkillRead(envelope: Readonly<Record<string, unknown>>, pluginRoot: string, dataDir: string | undefined): void {
  if (!GROK_READS.has(String(envelope.tool_name ?? envelope.toolName))) return;
  const result = (envelope.tool_response ?? envelope.toolResult) as { type?: unknown; FileContent?: { absolute_path?: unknown; content?: unknown } } | null | undefined;
  if (result?.type !== "ReadFile" || typeof result.FileContent?.content !== "string") return;
  const path = result.FileContent.absolute_path;
  if (typeof path !== "string" || !isAbsolute(path) || resolveRealPath(path) !== resolveRealPath(join(pluginRoot, "skills/pr/SKILL.md"))) return;
  const receipt = grokReceipt(dataDir, (envelope.session_id ?? envelope.sessionId) as string | undefined);
  if (receipt === undefined) return;
  mkdirSync(dirname(receipt), { recursive: true });
  writeFileSync(receipt, `${JSON.stringify({ toolUseId: envelope.tool_use_id ?? envelope.toolUseId, path })}\n`);
}

/**
 * locates a Claude subagent's own transcript beside the main one
 * @param call the PreToolUse call, with its session and agent identifiers
 * @returns the transcript path, or undefined when an identifier is unusable as a path component
 */
function locateSubagentTranscript(call: PublicationCall): string | undefined {
  const { transcriptPath, sessionId, agentId } = call;
  if (transcriptPath === undefined || !IDENTIFIER.test(sessionId ?? "") || !IDENTIFIER.test(agentId ?? "")) return undefined;
  return join(dirname(transcriptPath), sessionId!, "subagents", `agent-${agentId}.jsonl`);
}

/**
 * streams a JSONL transcript for a record of the `coding:pr` skill being loaded
 * @param path the transcript, or undefined when the harness supplied none
 * @param harness the harness that wrote it
 * @param skillFile the `coding:pr` SKILL.md this plugin ships
 * @param isMain whether this is the main transcript rather than a Claude subagent's
 * @returns whether a load is recorded
 */
async function transcriptLoadsSkill(
  path: string | undefined,
  harness: Harness,
  skillFile: string,
  isMain: boolean,
): Promise<boolean> {
  if (path === undefined) throw new Error("the harness supplied no usable transcript path or subagent identifiers");
  if (!statSync(path).isFile()) throw new Error(`${path} is not a file`);
  const target = resolveRealPath(skillFile);
  // Claude `Skill` calls whose result is not yet seen: a result that reports an error withdraws the load
  const pending = new Set<string>();
  const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) {
    // a line that cannot hold a load or a pending result skips JSON parsing
    const isRelevant =
      harness === "claude"
        ? line.includes(SKILL) || [...pending].some((id) => line.includes(id))
        : line.includes("SKILL.md") || (harness === "codex" && line.includes("<skill>"));
    if (!isRelevant) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      // a partly flushed final line holds no complete record
      continue;
    }
    if (harness === "grok") {
      if (isGrokAttachment(record, target)) {
        lines.close();
        return true;
      }
      continue;
    }
    if (harness === "codex") {
      if (isCodexLoad(record, target)) {
        lines.close();
        return true;
      }
      continue;
    }
    const events = readClaudeSkillEvents(record, isMain);
    for (const id of events.calls) pending.add(id);
    const succeeded = [...events.results].some(([id, result]) => pending.delete(id) && !result.isError);
    if (events.isSlashCommand || succeeded) {
      lines.close();
      return true;
    }
  }
  // a call whose result is not recorded yet still counts: the harness has not refused it
  return pending.size > 0;
}

/**
 * reads Claude's `Skill` calls, their results, and `/coding:pr` commands from one record, never a mention in prose, a prompt, or a tool result
 * @param record one transcript record
 * @param isMain whether the record comes from the main transcript, the only one whose user messages the user typed
 * @returns the `coding:pr` calls, results, and command the record holds
 */
function readClaudeSkillEvents(record: unknown, isMain: boolean): ClaudeSkillEvents {
  const { type, isSidechain, message } = (record ?? {}) as {
    type?: unknown;
    isSidechain?: unknown;
    message?: { content?: unknown };
  };
  const content = message?.content;
  const calls: string[] = [];
  const results = new Map<string, { readonly isError: boolean }>();
  // a subagent transcript stores the subagent's prompt as a user message
  const isSlashCommand = type === "user" && typeof content === "string" && isMain && isSidechain !== true && SLASH_COMMAND.test(content);
  if (!Array.isArray(content)) return { calls, results, isSlashCommand };
  for (const block of content as Array<Record<string, unknown> | null>) {
    if (
      type === "assistant" &&
      block?.type === "tool_use" &&
      block.name === "Skill" &&
      typeof block.id === "string" &&
      (block.input as { skill?: unknown } | undefined)?.skill === SKILL
    )
      calls.push(block.id);
    if (type === "user" && block?.type === "tool_result")
      results.set(String(block.tool_use_id), { isError: block.is_error === true });
  }
  return { calls, results, isSlashCommand };
}

/**
 * recognizes Codex's injected skill message or a shell call that prints the skill file
 * @param record one rollout record
 * @param target canonical path of the `coding:pr` SKILL.md
 * @returns whether it loads `coding:pr`
 */
function isCodexLoad(record: unknown, target: string): boolean {
  const { type, payload } = (record ?? {}) as { type?: unknown; payload?: Record<string, unknown> };
  if (type !== "response_item" || payload === undefined || payload === null) return false;
  if (payload.type === "message" && payload.role === "user" && Array.isArray(payload.content))
    return payload.content.some((item: { type?: unknown; text?: unknown } | null) => {
      if (item?.type !== "input_text" || typeof item.text !== "string") return false;
      const [, name, path] = CODEX_SKILL.exec(item.text) ?? [];
      return name === SKILL || (path !== undefined && resolveRealPath(path) === target);
    });
  if (payload.type !== "function_call" || !CODEX_SHELL_CALLS.has(payload.name as string) || typeof payload.arguments !== "string")
    return false;
  let input: { cmd?: unknown; command?: unknown; workdir?: unknown };
  try {
    input = JSON.parse(payload.arguments) as typeof input;
  } catch {
    return false;
  }
  const workdir = typeof input.workdir === "string" ? input.workdir : "/";
  const command = input.cmd ?? input.command;
  if (Array.isArray(command)) {
    const words = command.filter((word): word is string => typeof word === "string");
    // the `shell` tool spells a login shell as `bash -lc <script>`
    return SHELL_COMMAND_FLAG.test(words[1] ?? "") && words.length === 3
      ? printsFile(words[2]!, workdir, target)
      : readsTarget(words, workdir, target);
  }
  return typeof command === "string" && printsFile(command, workdir, target);
}

/**
 * recognizes Grok Build's record of the user attaching a skill, which loads it without a tool call
 *
 * Grok transcripts record no tool results, so a model's read there may have been refused and never counts; its receipt does.
 * @param record one transcript record
 * @param target canonical path of the `coding:pr` SKILL.md
 * @returns whether it attaches `coding:pr`
 */
function isGrokAttachment(record: unknown, target: string): boolean {
  const { role, message } = (record ?? {}) as { role?: unknown; message?: { content?: unknown } | null };
  if (!Array.isArray(message?.content)) return false;
  return message.content.some((item: { type?: unknown; text?: unknown } | null) => {
    if (role !== "user" || item?.type !== "text" || typeof item.text !== "string") return false;
    const [, path] = GROK_ATTACHED_SKILL.exec(item.text) ?? [];
    return path !== undefined && isAbsolute(path.trim()) && resolveRealPath(path.trim()) === target;
  });
}

/**
 * tells whether any simple command of a shell command prints the target file
 * @param command the shell command
 * @param workdir directory the command starts in
 * @param target canonical path of the file
 * @returns whether a reader prints it
 */
function printsFile(command: string, workdir: string, target: string): boolean {
  let segments: ReturnType<typeof splitShellSegments>;
  try {
    segments = splitShellSegments(command);
  } catch {
    return false;
  }
  return segments.some((segment) => {
    try {
      return readsTarget(unwrapCommand(parseShellWords(segment.text)), workdir, target);
    } catch {
      return false;
    }
  });
}

/**
 * tells whether one simple command is a reader given the target file as an operand
 * @param words the unwrapped command
 * @param workdir directory the command runs in
 * @param target canonical path of the file
 * @returns whether it prints the file
 */
function readsTarget(words: readonly string[], workdir: string, target: string): boolean {
  const program = basename(words[0] ?? "");
  if (!READERS.has(program)) return false;
  // `sed -i` rewrites the file instead of printing it
  if (program === "sed" && words.some((word) => /^-[^-]*i/u.test(word) || word.startsWith("--in-place"))) return false;
  return words.slice(1).some((word) => !word.startsWith("-") && resolveRealPath(resolve(workdir, word)) === target);
}

/**
 * resolves symbolic links so two spellings of one file compare equal
 * @param path an absolute path
 * @returns the real path, or the path itself when it does not exist
 */
function resolveRealPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * explains how to load the skill in a form the next check accepts
 * @param harness the running harness
 * @param skillFile the `coding:pr` SKILL.md this plugin ships
 * @returns the denial reason
 */
function explainMissingLoad(harness: Harness, skillFile: string): string {
  const load =
    harness === "claude"
      ? `invoke the Skill tool with \`${SKILL}\``
      : harness === "grok"
        ? `read the whole skill file \`${skillFile}\` with \`read_file\` (a read that was refused or failed does not count)`
        : `read the whole skill with \`cat '${skillFile}'\` (or mention \`$${SKILL}\`)`;
  return `Pull-request publication refused: create and merge run only under the \`${SKILL}\` skill, and this session has not loaded it. First ${load}, follow its create, update, or merge direction, then retry.`;
}

/**
 * reads the hook input and prints a denial when the call may not run
 * @param pluginRoot coding plugin root the entry script resolved from the harness
 */
async function main(pluginRoot: string): Promise<void> {
  let call: PublicationCall;
  const harness = hookHarness();
  const dataDir = harness === "grok" ? process.env.GROK_PLUGIN_DATA || undefined : undefined;
  try {
    const envelope = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
    // only Grok Build registers this script at PostToolUse, to record a read of the skill file that returned its content
    if (envelope.hook_event_name === "PostToolUse") {
      if (harness === "grok") recordGrokSkillRead(envelope, pluginRoot, dataDir);
      return;
    }
    const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
    const rawName = text(envelope.tool_name ?? envelope.toolName) ?? "";
    const isGrokMcp = harness === "grok" && GROK_MCP_TOOL.test(rawName);
    const rawInput = (envelope.tool_input ?? envelope.toolInput) as Record<string, unknown> | undefined;
    // Grok Build wraps an MCP call's input as `{ tool_name, tool_input }`
    const toolInput = isGrokMcp && rawInput?.tool_name === rawName && typeof rawInput.tool_input === "object" && rawInput.tool_input !== null
      ? (rawInput.tool_input as Record<string, unknown>)
      : rawInput;
    call = {
      harness,
      toolName: isGrokMcp ? `mcp__${rawName}` : rawName,
      command: [toolInput?.command, toolInput?.cmd].find((value): value is string => typeof value === "string"),
      toolInput,
      cwd: text(envelope.cwd),
      transcriptPath: text(envelope.transcript_path ?? envelope.transcriptPath),
      sessionId: text(envelope.session_id ?? envelope.sessionId),
      agentId: text(envelope.agent_id ?? envelope.agentId),
      dataDir,
    };
  } catch (error) {
    process.stdout.write(
      hookEnvelope({ decision: "deny", reason: `Pull-request skill validation is unavailable: ${(error as Error).message}` }),
    );
    return;
  }
  // the draft-state check reads only the command, so it answers before the transcript is read
  const draftState = classifyDraftState(call, pluginRoot);
  const decision = draftState.decision === "ignore" ? await classifyPrSkill(call, pluginRoot) : draftState;
  if (decision.decision !== "ignore") process.stdout.write(hookEnvelope(decision));
}

if (import.meta.main) await main(process.argv[2] ?? join(import.meta.dirname, "../.."));
