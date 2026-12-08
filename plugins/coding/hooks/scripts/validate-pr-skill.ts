#!/usr/bin/env bun
/**
 * PreToolUse guard that refuses to create or merge a pull request until the
 * session has loaded the `coding:pr` skill, so publication always runs under
 * that skill's directions. It reads the load from the transcript the harness
 * supplies, never from the agent's own claim, and refuses when that transcript
 * cannot be read. Grok Build is not enforced because its transcript record of a
 * loaded skill is unverified; raw REST or GraphQL publication is outside its reach
 */

import { realpathSync, statSync, createReadStream, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

import {
  SHELL_COMMAND_FLAG,
  findGhInvocation,
  ghCommandAtPosition,
  ghCommandText,
  hookEnvelope,
  hookHarness,
  parseShellWords,
  splitShellSegments,
  unwrapCommand,
} from "../../scripts/gh/guard.ts";

import type { GuardDecision, Harness } from "../../scripts/gh/guard.ts";

/** one PreToolUse call, as the guard reads it from the hook input */
export interface PublicationCall {
  readonly harness: Harness;
  readonly toolName: string;
  /** the shell command, or undefined for a tool that takes none */
  readonly command: string | undefined;
  readonly transcriptPath: string | undefined;
  readonly sessionId: string | undefined;
  /** the subagent making the call, when the harness names one */
  readonly agentId: string | undefined;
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
// `gh pr` subcommands that publish; `new` is gh's alias of `create`
const PUBLISH = ["create", "new", "merge"];
// `gh stack` subcommands that publish: `submit` opens the stack's pull requests and `merge` lands them
const STACK_PUBLISH = ["submit", "merge"];
// matches every shell spelling this guard governs, so any other command skips parsing
const PUBLISH_TEXT = [ghCommandText("pr", PUBLISH), ghCommandText("stack", STACK_PUBLISH)];
// a publication at a command position, for a command the segment splitter cannot read
const PUBLISH_AT_COMMAND = [ghCommandAtPosition("pr", PUBLISH), ghCommandAtPosition("stack", STACK_PUBLISH)];
// a help flag, which prints usage and publishes nothing
const HELP = /^(?:-h|--help)$/u;
// T3 Code's pull-request tools under any MCP server key: the key is user-chosen per harness configuration, while the tool names are T3's own
const MCP_PUBLISH = /^mcp__.+__pull_request_(?:create|merge)$/u;
// shell tools whose input carries a command; anything else reaching this guard is an MCP tool it does not govern
const SHELL_TOOLS = new Set(["Bash", "exec_command", "shell_command"]);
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

/**
 * decides whether a tool call may create or merge a pull request
 * @param call the PreToolUse call
 * @param pluginRoot resolved coding plugin root, which holds the `coding:pr` skill file
 * @returns deny with the reason, or ignore to leave the call to the harness
 */
export async function classifyPrSkill(call: PublicationCall, pluginRoot: string): Promise<GuardDecision> {
  const ignore: GuardDecision = { decision: "ignore", reason: `no pull-request publication, or ${SKILL} is loaded` };
  if (call.harness === "grok") return ignore;
  // an MCP publication carries no shell command to parse
  if (!MCP_PUBLISH.test(call.toolName)) {
    if (!SHELL_TOOLS.has(call.toolName)) return ignore;
    if (call.command === undefined)
      return { decision: "deny", reason: "Pull-request skill validation is unavailable: shell command is missing" };
    if (!runsPublication(call.command)) return ignore;
  }
  const skillFile = join(pluginRoot, "skills/pr/SKILL.md");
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
  const matches = (patterns: readonly RegExp[], text: string): boolean => patterns.some((pattern) => pattern.test(text));
  if (!matches(PUBLISH_TEXT, command)) return false;
  let segments: ReturnType<typeof splitShellSegments>;
  try {
    segments = splitShellSegments(command);
  } catch {
    // a heredoc or substitution that only mentions a publication, such as a commit message, runs nothing
    return matches(PUBLISH_AT_COMMAND, command);
  }
  for (const segment of segments) {
    let words: readonly string[];
    try {
      words = unwrapCommand(parseShellWords(segment.text));
    } catch {
      if (matches(PUBLISH_AT_COMMAND, segment.text)) return true;
      continue;
    }
    const invocation = findGhInvocation(words, "pr", PUBLISH) ?? findGhInvocation(words, "stack", STACK_PUBLISH);
    if (invocation !== null && !asksForHelp(invocation.argv)) return true;
  }
  return false;
}

/**
 * tells whether arguments only ask for usage: a help flag that no flag before it could take as its value
 * @param argv the arguments after the subcommand
 * @returns true when the command prints help and publishes nothing
 */
function asksForHelp(argv: readonly string[]): boolean {
  const help = argv.findIndex((argument) => HELP.test(argument));
  // flags are not modelled per subcommand, so any earlier flag without an inline value may consume the help flag
  return help !== -1 && argv.slice(0, help).every((argument) => !argument.startsWith("-") || argument.includes("="));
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
        : line.includes("SKILL.md") || line.includes("<skill>");
    if (!isRelevant) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      // a partly flushed final line holds no complete record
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
      : `read the whole skill with \`cat '${skillFile}'\` (or mention \`$${SKILL}\`)`;
  return `Pull-request publication refused: create and merge run only under the \`${SKILL}\` skill, and this session has not loaded it. First ${load}, follow its create, update, or merge direction, then retry.`;
}

/**
 * reads the hook input and prints a denial when the call may not run
 * @param pluginRoot coding plugin root the entry script resolved from the harness
 */
async function main(pluginRoot: string): Promise<void> {
  let call: PublicationCall;
  try {
    const envelope = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
    const toolInput = (envelope.tool_input ?? envelope.toolInput) as Record<string, unknown> | undefined;
    const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
    call = {
      harness: hookHarness(),
      toolName: text(envelope.tool_name ?? envelope.toolName) ?? "",
      command: [toolInput?.command, toolInput?.cmd].find((value): value is string => typeof value === "string"),
      transcriptPath: text(envelope.transcript_path ?? envelope.transcriptPath),
      sessionId: text(envelope.session_id ?? envelope.sessionId),
      agentId: text(envelope.agent_id ?? envelope.agentId),
    };
  } catch (error) {
    process.stdout.write(
      hookEnvelope({ decision: "deny", reason: `Pull-request skill validation is unavailable: ${(error as Error).message}` }),
    );
    return;
  }
  const decision = await classifyPrSkill(call, pluginRoot);
  if (decision.decision !== "ignore") process.stdout.write(hookEnvelope(decision));
}

if (import.meta.main) await main(process.argv[2] ?? join(import.meta.dirname, "../.."));
