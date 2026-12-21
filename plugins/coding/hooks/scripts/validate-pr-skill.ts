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
 * or a user-attached skill, counts there. Once the skill is loaded, it also
 * refuses a per-PR merge of a pull request an open GitHub stack holds, so a
 * stack lands only through `gh stack merge`. Raw REST or GraphQL publication is
 * outside its reach
 */

import { existsSync, mkdirSync, realpathSync, statSync, createReadStream, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";

import {
  ASSIGNMENT,
  SHELL_COMMAND_FLAG,
  UNEXPANDED,
  asksForHelp,
  findGhInvocation,
  ghCommandAtPosition,
  ghCommandText,
  hookEnvelope,
  hookHarness,
  parseShellWords,
  runsGhCommand,
  scanGhInvocations,
  splitShellSegments,
  unwrapCommand,
} from "../../scripts/gh/guard.ts";
import { CREATE_FLAGS, MERGE_FLAGS, READY_FLAGS, parseArgs, value } from "../../scripts/gh/args.ts";
import { readCommand } from "../../scripts/gh/read.ts";

import type { FlagSpec } from "../../scripts/gh/args.ts";
import type { GhCommandSet, GhInvocation, GuardDecision, Harness } from "../../scripts/gh/guard.ts";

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

/** the pull request a merge lands, in the repository that holds it */
export interface MergeTarget {
  /** the GitHub host, such as `github.com` */
  readonly host: string;
  /** `owner/repo` */
  readonly repository: string;
  /** the pull request's number, as the merge lands it */
  readonly number: number;
}

/** one GitHub stack as the paginated Stacks REST inventory reports it */
export interface StackRecord {
  /** the stack's own number, which `gh stack` commands take */
  readonly number: number;
  /** whether the stack still has layers to land; a merged or closed stack holds no merge back */
  readonly open: boolean;
  /** the stack's pull requests, bottom to top */
  readonly pullRequests: readonly StackMember[];
}

/** one pull request a stack lists */
export interface StackMember {
  /** the pull request's number */
  readonly number: number;
  /** whether the pull request is still open, so it is a layer a stack merge can still land */
  readonly open: boolean;
}

/** one per-PR merge, as the stack-merge check reads it */
interface MergeRequest {
  /** the pull request as the merge names it, or undefined for the current branch's */
  readonly selector: string | undefined;
  /** the repository the merge names, or undefined for the directory's */
  readonly repo: string | undefined;
  /** the directory the merge runs in */
  readonly cwd: string;
  /** whether it asks T3's merge tool for its own `stack` mode */
  readonly hostStackMode: boolean;
}

/** the network reads the stack-merge check needs, injected so a spec never touches the network */
export interface StackLookup {
  /**
   * resolves a merge's pull request as `gh pr view` does, throwing with the reason when it cannot
   * @param selector a number, URL, or branch, or undefined for the current branch's pull request
   * @param repo the `[HOST/]OWNER/REPO` the merge names, or undefined for the directory's repository
   * @param cwd the directory the merge runs in
   */
  readonly resolvePull: (selector: string | undefined, repo: string | undefined, cwd: string) => MergeTarget;
  /**
   * reads every page of the repository's stacks, throwing with the reason when it cannot
   * @param target the repository, by host and `owner/repo`
   */
  readonly listStacks: (target: Pick<MergeTarget, "host" | "repository">) => readonly StackRecord[];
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
// T3 Code's per-PR merge tool, which lands one stack layer outside GitHub's atomic stack merge
const MCP_MERGE = /^mcp__.+__pull_request_merge$/u;
// `gh pr merge` and its drop-in, the shell's per-PR merges
const PR_MERGE = ["merge"];
// a pull request's web URL, which names its host and repository
const PULL_URL = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/(\d+)$/u;
// the stack check ends 45 seconds after the hook starts: Claude Code stops a hook at 60 seconds and then runs the call unchecked, so the transcript read before the check spends from the same budget, and the last 15 seconds cover Bun's start before the clock, writing the decision after it, and a loaded machine
const STACK_CHECK_BUDGET_MS = 45_000;
// gh's message for a 404 response, which the stacks endpoint returns on a host without GitHub stacks, such as GitHub Enterprise Server
const NOT_FOUND = /\(HTTP 404\)/u;
// the host whose stacks endpoint answers 200 with an empty list for a repository without stacks, so a 404 there is a real failure, such as a token scoped too narrowly
const STACKS_HOST = "github.com";
const MERGE_REFUSED = "Merge refused:";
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
 * refuses a per-PR merge of a pull request an open GitHub stack holds, so a stack lands only through `gh stack merge`;
 * a merge whose pull request or stacks cannot be read is refused too, since the merge itself needs GitHub access
 * @param call the PreToolUse call
 * @param lookup the pull-request and stack reads
 * @returns deny with the reason, or ignore when no merge the call runs lands a stack member
 */
export function classifyStackMerge(call: PublicationCall, lookup: StackLookup): GuardDecision {
  const ignore: GuardDecision = { decision: "ignore", reason: "no per-PR merge of a stack member" };
  const deny = (reason: string | undefined): GuardDecision => (reason === undefined ? ignore : { decision: "deny", reason });
  const cwd = call.cwd ?? process.cwd();
  // one hook call reads each repository's stacks once, however many merges it checks
  const inventories = new Map<string, readonly StackRecord[]>();
  const reads: StackLookup = {
    resolvePull: lookup.resolvePull,
    listStacks: (target) => {
      const key = `${target.host}/${target.repository}`;
      const stacks = inventories.get(key) ?? lookup.listStacks(target);
      inventories.set(key, stacks);
      return stacks;
    },
  };
  if (MCP_MERGE.test(call.toolName)) return deny(checkHostMerge(call.toolInput ?? {}, cwd, reads));
  if (!SHELL_TOOLS.has(call.toolName) || call.command === undefined) return ignore;
  const scan = scanGhInvocations(call.command, "pr", PR_MERGE, cwd);
  if (scan.status === "unreadable")
    return deny(`${MERGE_REFUSED} this command could not be read safely (${scan.error.message}), so whether the pull request it merges belongs to a GitHub stack cannot be checked. Run the merge as one plain command.`);
  if (scan.status === "nested")
    return deny(`${MERGE_REFUSED} the merge runs inside another command, so the pull request it merges cannot be checked. Run it as one plain command.`);
  if (scan.status === "retargeted")
    return deny(`${MERGE_REFUSED} GH_REPO or GH_HOST changes which repository gh merges in. Name it with --repo [HOST/]OWNER/REPO instead.`);
  for (const pinned of scan.invocations) {
    const refusal = checkShellMerge(pinned.invocation, pinned.cwd, reads);
    if (refusal !== undefined) return deny(refusal);
  }
  return ignore;
}

/**
 * checks one T3 Code `pull_request_merge` call
 * @param input the tool's input
 * @param cwd the directory the harness runs the call in
 * @param lookup the pull-request and stack reads
 * @returns the refusal, or undefined when the merge may run
 */
function checkHostMerge(input: Readonly<Record<string, unknown>>, cwd: string, lookup: StackLookup): string | undefined {
  const { repository, number, environmentId, stack } = input;
  if (repository !== undefined && (typeof repository !== "string" || repository === ""))
    return `${MERGE_REFUSED} its \`repository\` is not a repository name, so whether the pull request belongs to a GitHub stack cannot be checked.`;
  if (number !== undefined && !(typeof number === "number" && Number.isInteger(number) && number > 0))
    return `${MERGE_REFUSED} its \`number\` is not a pull-request number, so whether the pull request belongs to a GitHub stack cannot be checked.`;
  // T3 resolves an omitted number or repository in the environment the call names, a checkout this hook cannot see
  if (environmentId !== undefined && (number === undefined || repository === undefined))
    return `${MERGE_REFUSED} it names T3 environment ${JSON.stringify(environmentId)} without both \`number\` and \`repository\`, so its default pull request lives in a checkout this hook cannot see. Name both.`;
  return checkMerge(
    { selector: number === undefined ? undefined : String(number), repo: repository as string | undefined, cwd, hostStackMode: stack === true },
    lookup,
  );
}

/**
 * checks one `gh pr merge` or drop-in run
 * @param invocation the merge
 * @param cwd the directory it runs in, or null when a `cd` or `env -C` left it unknown
 * @param lookup the pull-request and stack reads
 * @returns the refusal, or undefined when the merge may run
 */
function checkShellMerge(invocation: GhInvocation, cwd: string | null, lookup: StackLookup): string | undefined {
  if (asksForHelp(invocation.argv)) return undefined;
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs(invocation.argv, MERGE_FLAGS);
  } catch (error) {
    return `${MERGE_REFUSED} its arguments could not be read (${(error as Error).message}), so whether the pull request belongs to a GitHub stack cannot be checked.`;
  }
  // turning auto-merge off merges nothing
  if (parsed.booleans.has("disable-auto")) return undefined;
  const selector = parsed.positionals[0];
  const repo = value(parsed, "repo");
  if ([selector, repo].some((target) => target !== undefined && UNEXPANDED.test(target)))
    return `${MERGE_REFUSED} the pull request or repository is a shell expression, which this hook reads before the shell expands it. Spell both literally.`;
  if (repo === undefined && cwd === null)
    return `${MERGE_REFUSED} the merge runs in a directory this hook cannot follow, so its repository is unknown. Name it with --repo.`;
  return checkMerge({ selector, repo, cwd: cwd ?? ".", hostStackMode: false }, lookup);
}

/**
 * refuses a merge whose pull request an open GitHub stack holds, or whose pull request or stacks cannot be read
 * @param request the merge
 * @param lookup the pull-request and stack reads
 * @returns the refusal, or undefined when the pull request belongs to no open stack
 */
function checkMerge(request: MergeRequest, lookup: StackLookup): string | undefined {
  let target: MergeTarget;
  let stacks: readonly StackRecord[];
  try {
    target = lookup.resolvePull(request.selector, request.repo, request.cwd);
    stacks = lookup.listStacks(target);
  } catch (error) {
    return `${MERGE_REFUSED} whether the pull request belongs to an open GitHub stack could not be read (${(error as Error).message}). The merge needs GitHub access anyway: restore it and retry.`;
  }
  const stack = stacks.find((candidate) => candidate.open && candidate.pullRequests.some((member) => member.number === target.number));
  if (stack === undefined) return undefined;
  const repository = target.host === "github.com" ? target.repository : `${target.host}/${target.repository}`;
  const lowest = stack.pullRequests.find((member) => member.open);
  const layer = lowest === undefined ? "" : `, whose lowest open layer is #${lowest.number}`;
  const hostStackMode = request.hostStackMode
    ? " T3's `stack` mode counts as a per-PR merge here: it is not verified to run GitHub's atomic stack merge, and `gh stack merge` is the documented operator."
    : "";
  return `${MERGE_REFUSED} pull request #${target.number} belongs to open GitHub stack #${stack.number} in ${repository}${layer}. A stack lands only through GitHub's atomic stack merge, \`gh stack merge\`, because a per-PR merge lands one layer outside the stack and leaves the layers above it to be restacked by hand.${hostStackMode} \`gh stack merge\` merges its target and every unmerged layer below it, so choose the target as coding:skills/pr/directions/landing.md#land-a-stack directs, then run it from a checkout of ${repository}.`;
}

/**
 * reads a merge's pull request through the coding `gh pr view` drop-in, so the read also works where GitHub's GraphQL
 * endpoint is blocked, and the repository's stacks through the paginated Stacks REST inventory
 * @param pluginRoot resolved coding plugin root
 * @param deadline the epoch millisecond by which every read must answer, after which a read counts as unreadable
 * @param now reads the current epoch millisecond, which a spec replaces to step past the deadline
 * @returns the lookup
 */
export function createStackLookup(pluginRoot: string, deadline: number, now: () => number = Date.now): StackLookup {
  const read = (program: string, args: readonly string[], label: string, cwd?: string): string =>
    readCommand(program, args, { cwd, label, timeoutMs: deadline - now(), timeoutReason: "gave no answer before the stack check's deadline" });
  return {
    resolvePull: (selector, repo, cwd) => {
      const output = read(
        "bun",
        [join(pluginRoot, "scripts/gh-pr-view.ts"), ...(selector === undefined ? [] : [selector]), ...(repo === undefined ? [] : ["--repo", repo]), "--json", "number,url"],
        "gh pr view",
        cwd,
      );
      const { number, url } = JSON.parse(output) as { number?: unknown; url?: unknown };
      const [, host, repository, urlNumber] = PULL_URL.exec(typeof url === "string" ? url : "") ?? [];
      if (!Number.isInteger(number) || String(number) !== urlNumber) throw new Error(`gh pr view returned no pull-request identity: ${output.trim()}`);
      return { host: host!, repository: repository!, number: number as number };
    },
    listStacks: ({ host, repository }) => {
      let output: string;
      try {
        // GitHub's largest REST page, so the inventory takes the fewest requests
        output = read("gh", ["api", "--hostname", host, "--paginate", "--slurp", "-H", "Accept: application/vnd.github+json", `repos/${repository}/stacks?per_page=100`], "gh api");
      } catch (error) {
        // the pull request already resolved in this repository, so a 404 elsewhere means the host has no stacks endpoint, and so no stacks
        if (host !== STACKS_HOST && NOT_FOUND.test((error as Error).message)) return [];
        throw error;
      }
      return readStackPages(JSON.parse(output) as unknown);
    },
  };
}

/**
 * projects the slurped pages of the Stacks REST inventory, refusing any shape it cannot read
 * @param pages the `gh api --paginate --slurp` output
 * @returns every stack with its open flag and members bottom to top
 */
function readStackPages(pages: unknown): readonly StackRecord[] {
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw new Error("the stacks inventory is not a list of pages");
  return (pages as unknown[][]).flat().map((stack) => {
    const { number, open, pull_requests: members } = (stack ?? {}) as { number?: unknown; open?: unknown; pull_requests?: unknown };
    const pullRequests = (Array.isArray(members) ? members : []).map((member) => {
      const { number: memberNumber, state } = (member ?? {}) as { number?: unknown; state?: unknown };
      return Number.isInteger(memberNumber) && typeof state === "string" ? { number: memberNumber as number, open: state.toLowerCase() === "open" } : undefined;
    });
    if (!Number.isInteger(number) || typeof open !== "boolean" || !Array.isArray(members) || pullRequests.includes(undefined))
      throw new Error(`the stacks inventory holds a stack it cannot read: ${JSON.stringify(stack)}`);
    return { number: number as number, open, pullRequests: pullRequests as StackMember[] };
  });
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
  const started = Date.now();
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
  const skill = draftState.decision === "ignore" ? await classifyPrSkill(call, pluginRoot) : draftState;
  // the stack-merge check reads GitHub, so it runs only once the cheaper local checks pass
  const decision = skill.decision === "ignore" ? classifyStackMerge(call, createStackLookup(pluginRoot, started + STACK_CHECK_BUDGET_MS)) : skill;
  if (decision.decision !== "ignore") process.stdout.write(hookEnvelope(decision));
}

if (import.meta.main) await main(process.argv[2] ?? join(import.meta.dirname, "../.."));
