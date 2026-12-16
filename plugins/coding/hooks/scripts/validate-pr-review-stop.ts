#!/usr/bin/env bun
/**
 * Stop guard that keeps a turn from ending once the session has created a pull
 * request without starting that pull request's AI review, or after starting it
 * without publishing a review to the pull request: `coding:pr` create continues
 * from publication into its review loop, which ends with the reviewer's approved
 * review posted, so neither publication, a native pull-request watch, nor a
 * verdict kept in the session hands the work back. It reads the creation, the
 * review's start, and its publication from the transcript the harness supplies
 * and holds each creation for one continuation per stage at most, so an opt-out
 * stated in prose, or a wait on a reviewer still running, costs one reply.
 * Claude Code and Codex are enforced, each through its own transcript format;
 * Grok Build is not: its transcript records no tool outcomes, so a creation it
 * refused reads the same as one that succeeded
 */

import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { ghCommandText, hookHarness, runsGhCommand, SHELL_COMMAND_FLAG } from "../../scripts/gh/guard.ts";

import type { GhCommandSet, Harness } from "../../scripts/gh/guard.ts";

/** one Stop event, as the guard reads it from the hook input */
export interface StopEvent {
  readonly harness: Harness;
  readonly transcriptPath: string | undefined;
  readonly sessionId: string | undefined;
  /** whether this Stop ends a continuation a Stop hook already requested */
  readonly isContinuation: boolean;
}

/** what the guard asks of the harness at this Stop */
export type StopDecision =
  | { readonly action: "allow" }
  | { readonly action: "block"; readonly reason: string }
  | { readonly action: "warn"; readonly message: string };

// `gh pr` subcommands that open a pull request, with gh's alias, and `gh stack submit`, which opens a stack's; `gh stack link` is left out because the workflow runs it mostly to repair grouping, bases, and membership after review
const CREATE: readonly GhCommandSet[] = [
  { group: "pr", subcommands: ["create", "new"] },
  { group: "stack", subcommands: ["submit"] },
];
// matches every shell spelling of a creation, so any other transcript line skips JSON parsing
const CREATE_TEXT = CREATE.map(({ group, subcommands }) => ghCommandText(group, subcommands));
// T3 Code's create tool under any MCP server key, which is user-chosen per harness configuration
const MCP_CREATE = /^mcp__.+__pull_request_create$/u;
// the review's own steps run at a command position, publishing a review, posting a direction review's comment, or marking a pull request ready, so a search that only names them is no step
const REVIEW_SCRIPT = /(?:^|[\n;&|(`]|\$\()\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:bun\s+(?:run\s+)?)?["']?\S*(?<script>review-publication|gh-pr-ready|gh-pr-comment)\.ts\b["']?(?<args>[^\n;&|]*)/gu;
// the publication subcommands that post or revise a review on the pull request; approve, validate, and a dry run post nothing
const POSTING = /^\s+(?:publish|update)\b/u;
const DRY_RUN = /(?:^|\s)--dry-run\b/u;
// returning a pull request to draft is a step of a later update, not evidence of a review
const UNDO = /(?:^|\s)--undo\b/u;
// the independent reviewer the review loop dispatches, bare or under its plugin namespace
const REVIEWER = /(?:^|:)code-quality-critic(?::|$)/u;
// a direction-review draft takes its one review through this skill, whose verdict the main agent then posts as a PR comment
const DIRECTION_REVIEW_SKILL = "coding:review-code";
// the only opt-out the create workflow accepts, and only in the user's own words
const OPT_OUT = "--no-review";
// Claude's tool that continues a dispatched subagent, as the review loop continues its retained reviewer
const CONTINUE_TOOL = "SendMessage";
// Codex's subagent tools, bare or under the multi-agent namespace a configuration selects
const CODEX_DISPATCH = /^(?:.+(?:\.|__))?spawn_agent$/u;
const CODEX_CONTINUE = /^(?:.+(?:\.|__))?(?:send_input|send_message|followup_task)$/u;
// Codex's injected skill message, which opens with the skill's name
const CODEX_SKILL = /^<skill>\n<name>([^<]*)<\/name>/u;
// Codex reads a skill by printing its file, so a reader at a command position loads the direction-review skill
const CODEX_REVIEW_SKILL_READ = /(?:^|[\n;&|(`]|\$\()\s*(?:cat|sed|head|nl|bat|less)\b[^\n;&|]*\/review-code\/SKILL\.md\b/u;
// the exit status Codex's shell tools report in their output, as unified exec, `shell_command`, and `shell` spell it
const CODEX_EXIT = /^(?:Process exited with code|Exit code:) (-?\d+)$/mu;
// literal tokens of every record the scan reads, so most transcript lines skip JSON parsing
const TOKENS = [
  "pull_request_create",
  "code-quality-critic",
  DIRECTION_REVIEW_SKILL,
  "review-code/SKILL.md",
  "review-publication",
  "gh-pr-ready",
  "gh-pr-comment",
  CONTINUE_TOOL,
  "send_input",
  "send_message",
  "followup_task",
  '"user_message"',
];
// a Claude user record's marker, and the marker of a tool result, which no typed message carries unescaped
const USER_RECORD = '"type":"user"';
const TOOL_RESULT = '"type":"tool_result"';
// tools whose input carries a shell command
const SHELL_TOOLS = new Set(["Bash", "exec_command", "shell_command", "shell"]);
// Claude's tools that dispatch a subagent
const DISPATCH_TOOLS = new Set(["Agent", "Task"]);
// the agent id a Claude dispatch's result reports, which a continuation may address instead of the agent's name
const AGENT_ID = /agentId: (\w+)/u;
// the reference a Claude continuation may append to an agent's name to disambiguate it
const AGENT_REF = /\s*\[[^\]]*\]$/u;

/** what one transcript record means to the scan, in either harness's format */
type Step =
  /** a message the user typed */
  | { readonly kind: "typed"; readonly text: string }
  /** a call that opens a pull request; a shell call succeeds only when its output reports a zero exit status */
  | { readonly kind: "create"; readonly id: string; readonly isShell: boolean }
  /** a reviewer dispatch, whose result may name the address a continuation uses */
  | { readonly kind: "dispatch"; readonly id: string; readonly address: string | undefined }
  /** any other start of the review: a reviewer's continuation, the direction-review skill, or a publication step that posts nothing */
  | { readonly kind: "review" }
  /** the review reaching the pull request: a posted review, a direction review's comment, or readiness */
  | { readonly kind: "published" }
  /** a call's result, with the addresses it reports */
  | { readonly kind: "result"; readonly id: string; readonly outcome: Outcome; readonly addresses: readonly string[] };

/** whether a result shows its call succeeded; unknown when the output reports no status */
type Outcome = "succeeded" | "failed" | "unknown";

/** reads one parsed transcript record into the steps it holds */
type StepReader = (record: unknown, reviewers: ReadonlySet<string>) => readonly Step[];

/**
 * decides whether the turn may end
 * @param event the Stop event
 * @param pluginRoot resolved coding plugin root, which holds the review-loop direction the reason names
 * @param holdDir directory that records which creations already held a Stop
 * @returns allow, block with the reason the agent reads, or warn with a message the user reads
 */
export async function classifyReviewStop(event: StopEvent, pluginRoot: string, holdDir: string): Promise<StopDecision> {
  // a session that keeps no transcript, as Codex allows, has no creation to hold, and a Grok
  // transcript records no tool outcomes, so it cannot tell a refused creation from a successful one
  if (event.harness === "grok" || event.isContinuation || event.transcriptPath === undefined) return { action: "allow" };
  let creation: UnreviewedCreation | undefined;
  try {
    creation = await findUnreviewedCreation(event.transcriptPath, event.harness);
  } catch (error) {
    return {
      action: "warn",
      message: `The pull-request review check is unavailable for this turn: the session transcript could not be read (${(error as Error).message}).`,
    };
  }
  if (creation === undefined) return { action: "allow" };
  const hold = join(holdDir, `coding-pr-review-stop-${createHash("sha256").update(`${event.sessionId ?? ""}\0${creation.id}\0${creation.stage}`).digest("hex").slice(0, 32)}`);
  if (existsSync(hold)) return { action: "allow" };
  writeFileSync(hold, "");
  const optOut = "Only an opt-out the user typed skips review; if they asked for that, say so and quote their words.";
  // the reasons never spell the opt-out flag, so a harness that records them as a user message cannot read one as an opt-out
  if (creation.stage === "unstarted") {
    const loop = join(pluginRoot, "skills/pr/directions/review-loop.md");
    return {
      action: "block",
      reason: `This session created a pull request and has not started its AI review. \`coding:pr\` create continues from publication into the review loop in the same run: publication, a check skipped on a draft, and a native pull-request watch do not hand the work back. Follow ${loop} now. ${optOut}`,
    };
  }
  const publishing = join(pluginRoot, "skills/pr/directions/review-publishing.md");
  return {
    action: "block",
    reason: `This session started the AI review of a pull request it created but has published no review to it. The review loop ends on the pull request: the independent reviewer approves its assessment with \`review-publication.ts approve\`, this agent posts that approval with \`publish\`, and a passing review with green CI marks the pull request ready through \`gh-pr-ready.ts\`. A verdict kept in this session does not count. Follow ${publishing} now; if the reviewer is still running, say so and end the turn. ${optOut}`,
  };
}

/** a creation whose review the guard holds the turn for, and the stage that review stopped at */
export interface UnreviewedCreation {
  /** the creating tool call's id */
  readonly id: string;
  /** `unstarted` when no review followed the creation, `unpublished` when one started but posted nothing to the pull request */
  readonly stage: "unstarted" | "unpublished";
}

/**
 * streams a transcript for the newest pull-request creation whose review has not started, else the newest whose started review has not been published
 * @param path the transcript, or undefined when the harness supplied none
 * @param harness the harness that wrote it: a Claude Code transcript or a Codex rollout
 * @returns that creation and its stage, or undefined when every creation's review is published, none succeeded, or the user opted out of it
 */
export async function findUnreviewedCreation(path: string | undefined, harness: Exclude<Harness, "grok"> = "claude"): Promise<UnreviewedCreation | undefined> {
  if (path === undefined) throw new Error("the harness supplied no transcript path");
  if (!statSync(path).isFile()) throw new Error(`${path} is not a file`);
  const read: StepReader = harness === "codex" ? readCodexSteps : readClaudeSteps;
  // creating calls whose result is not yet seen, each marked by whether it runs in a shell and whether a review started beside it
  const pending = new Map<string, { readonly isShell: boolean; isStarted: boolean }>();
  // reviewer dispatches whose result, which names the agent's address, is not yet seen
  const dispatching = new Set<string>();
  // names and ids of dispatched reviewers, which a continuation addresses
  const reviewers = new Set<string>();
  let unstarted: string | undefined;
  let unpublished: string | undefined;
  // whether the newest typed user message opts out, which covers only the creations that follow it in that turn
  let isOptedOut = false;
  const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) {
    const isRelevant =
      TOKENS.some((token) => line.includes(token)) ||
      CREATE_TEXT.some((pattern) => pattern.test(line)) ||
      (line.includes(USER_RECORD) && !line.includes(TOOL_RESULT)) ||
      [...pending.keys(), ...dispatching].some((id) => line.includes(id));
    if (!isRelevant) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      // a partly flushed final line holds no complete record
      continue;
    }
    for (const step of read(record, reviewers)) {
      if (step.kind === "typed") isOptedOut = step.text.includes(OPT_OUT);
      if (step.kind === "dispatch") {
        dispatching.add(step.id);
        if (step.address !== undefined) reviewers.add(step.address);
      }
      if (step.kind === "dispatch" || step.kind === "review") {
        // a review started beside a creation in one message starts it too
        for (const creating of pending.values()) creating.isStarted = true;
        if (unstarted !== undefined) unpublished = unstarted;
        unstarted = undefined;
      }
      if (step.kind === "published") {
        pending.clear();
        unstarted = undefined;
        unpublished = undefined;
      }
      if (step.kind === "create" && !isOptedOut) pending.set(step.id, { isShell: step.isShell, isStarted: false });
      if (step.kind !== "result") continue;
      if (dispatching.delete(step.id)) for (const address of step.addresses) reviewers.add(address);
      const creating = pending.get(step.id);
      if (creating === undefined) continue;
      pending.delete(step.id);
      // a shell call succeeded only when its status says so, while a tool call fails only when its result says so
      if (step.outcome !== "succeeded" && (step.outcome !== "unknown" || creating.isShell)) continue;
      if (creating.isStarted) unpublished = step.id;
      else unstarted = step.id;
    }
  }
  if (unstarted !== undefined) return { id: unstarted, stage: "unstarted" };
  return unpublished === undefined ? undefined : { id: unpublished, stage: "unpublished" };
}

/**
 * reads the review-loop step a shell command runs
 * @param command the command
 * @returns `published` when it posts a review or a PR comment or marks a pull request ready, `review` for a publication step that posts nothing, or undefined when it runs none of those scripts or only returns a pull request to draft
 */
function reviewScriptStep(command: string): Step | undefined {
  const steps = [...command.matchAll(REVIEW_SCRIPT)].flatMap(({ groups }) => {
    const args = groups?.args ?? "";
    if (groups?.script === "review-publication") return [POSTING.test(args) && !DRY_RUN.test(args) ? "published" : "review"];
    return groups?.script === "gh-pr-ready" && UNDO.test(args) ? [] : ["published"];
  });
  if (steps.length === 0) return undefined;
  return { kind: steps.includes("published") ? "published" : "review" };
}

/**
 * reads one Claude Code transcript record
 * @param record the parsed record
 * @param reviewers names and ids of the reviewers dispatched so far
 * @returns the steps it holds
 */
function readClaudeSteps(record: unknown, reviewers: ReadonlySet<string>): Step[] {
  const { type, isSidechain, isMeta, isCompactSummary, origin, message } = (record ?? {}) as {
    type?: unknown;
    isSidechain?: unknown;
    isMeta?: unknown;
    isCompactSummary?: unknown;
    origin?: { kind?: unknown } | null;
    message?: { content?: unknown };
  };
  const content = message?.content;
  const steps: Step[] = [];
  // a loaded skill's text, a compaction summary and a harness-delivered record such as a background
  // task notification are user records the user never typed
  const isTyped = type === "user" && isSidechain !== true && isMeta !== true && isCompactSummary !== true && origin?.kind === undefined;
  const text = isTyped ? typedText(content) : undefined;
  if (text !== undefined) steps.push({ kind: "typed", text });
  if (!Array.isArray(content)) return steps;
  for (const block of content as Array<Record<string, unknown> | null>) {
    if (type === "assistant" && block?.type === "tool_use" && typeof block.id === "string") {
      const name = String(block.name);
      const input = (block.input ?? {}) as Record<string, unknown>;
      const command = SHELL_TOOLS.has(name) && typeof input.command === "string" ? input.command : undefined;
      const scriptStep = command === undefined ? undefined : reviewScriptStep(command);
      if (DISPATCH_TOOLS.has(name) && typeof input.subagent_type === "string" && REVIEWER.test(input.subagent_type))
        steps.push({ kind: "dispatch", id: block.id, address: typeof input.name === "string" ? input.name : undefined });
      else if (name === CONTINUE_TOOL && typeof input.to === "string" && reviewers.has(input.to.replace(AGENT_REF, ""))) steps.push({ kind: "review" });
      else if (name === "Skill" && input.skill === DIRECTION_REVIEW_SKILL) steps.push({ kind: "review" });
      else if (scriptStep !== undefined) steps.push(scriptStep);
      else if (MCP_CREATE.test(name)) steps.push({ kind: "create", id: block.id, isShell: false });
      else if (command !== undefined && runsGhCommand(command, CREATE)) steps.push({ kind: "create", id: block.id, isShell: true });
    }
    if (type === "user" && block?.type === "tool_result") {
      const texts = typeof block.content === "string" ? [block.content] : Array.isArray(block.content) ? block.content.map((item: { text?: unknown } | null) => item?.text) : [];
      const addresses = texts.flatMap((item) => (typeof item === "string" ? [...item.matchAll(new RegExp(AGENT_ID, "gu"))].map(([, id]) => id!) : []));
      // Claude flags a failed call itself, so a shell call's result needs no status of its own
      steps.push({ kind: "result", id: String(block.tool_use_id), outcome: block.is_error === true ? "failed" : "succeeded", addresses });
    }
  }
  return steps;
}

/**
 * reads the text of a message the user typed
 * @param content the message content
 * @returns its text, or undefined when it carries a tool result rather than typed text
 */
function typedText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.some((block: { type?: unknown } | null) => block?.type === "tool_result")) return undefined;
  const texts = content.flatMap((block: { type?: unknown; text?: unknown } | null) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : []));
  return texts.length > 0 ? texts.join("\n") : undefined;
}

/**
 * reads one Codex rollout record
 * @param record the parsed record
 * @param reviewers ids and task names of the reviewers spawned so far
 * @returns the steps it holds
 */
function readCodexSteps(record: unknown, reviewers: ReadonlySet<string>): Step[] {
  const { type, payload } = (record ?? {}) as { type?: unknown; payload?: Record<string, unknown> | null };
  if (payload === undefined || payload === null) return [];
  // the user's own input is an event of its own, apart from the instructions and skills Codex injects as user messages
  if (type === "event_msg") return payload.type === "user_message" && typeof payload.message === "string" ? [{ kind: "typed", text: payload.message }] : [];
  if (type !== "response_item") return [];
  if (payload.type === "message" && payload.role === "user" && Array.isArray(payload.content)) {
    const loadsReviewSkill = payload.content.some(
      (item: { type?: unknown; text?: unknown } | null) => item?.type === "input_text" && typeof item.text === "string" && CODEX_SKILL.exec(item.text)?.[1] === DIRECTION_REVIEW_SKILL,
    );
    return loadsReviewSkill ? [{ kind: "review" }] : [];
  }
  if (payload.type === "function_call_output" && typeof payload.call_id === "string") return [readCodexResult(payload.call_id, payload.output)];
  if (payload.type !== "function_call" || typeof payload.call_id !== "string" || typeof payload.arguments !== "string") return [];
  const name = String(payload.name);
  let input: Record<string, unknown>;
  try {
    input = (JSON.parse(payload.arguments) ?? {}) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (CODEX_DISPATCH.test(name))
    return typeof input.agent_type === "string" && REVIEWER.test(input.agent_type)
      ? [{ kind: "dispatch", id: payload.call_id, address: typeof input.task_name === "string" ? input.task_name : undefined }]
      : [];
  if (CODEX_CONTINUE.test(name)) return typeof input.target === "string" && reviewers.has(input.target) ? [{ kind: "review" }] : [];
  // an MCP tool's name may already carry its namespace, or the record may hold the namespace apart
  const namespace = typeof payload.namespace === "string" ? payload.namespace : "";
  if (MCP_CREATE.test(name) || MCP_CREATE.test(`${namespace}${namespace.endsWith("__") ? "" : "__"}${name}`))
    return [{ kind: "create", id: payload.call_id, isShell: false }];
  const command = SHELL_TOOLS.has(name) ? codexCommand(input) : undefined;
  if (command === undefined) return [];
  if (CODEX_REVIEW_SKILL_READ.test(command)) return [{ kind: "review" }];
  const scriptStep = reviewScriptStep(command);
  if (scriptStep !== undefined) return [scriptStep];
  return runsGhCommand(command, CREATE) ? [{ kind: "create", id: payload.call_id, isShell: true }] : [];
}

/**
 * reads the script a Codex shell call runs
 * @param input the call's parsed arguments
 * @returns the script, or undefined when the call names none
 */
function codexCommand(input: Record<string, unknown>): string | undefined {
  const command = input.cmd ?? input.command;
  if (typeof command === "string") return command;
  if (!Array.isArray(command)) return undefined;
  const words = command.filter((word): word is string => typeof word === "string");
  // the `shell` tool spells a login shell as `bash -lc <script>`
  return words.length === 3 && SHELL_COMMAND_FLAG.test(words[1]!) ? words[2] : words.join(" ");
}

/**
 * reads a Codex call's output
 * @param id the call's id
 * @param output the output as the rollout records it: text, content items, or an object carrying them
 * @returns the result step, with the outcome its exit status or error flag shows and the agent addresses a spawn reports
 */
function readCodexResult(id: string, output: unknown): Step {
  const { content, success } = (typeof output === "object" && output !== null && !Array.isArray(output) ? output : { content: output }) as { content?: unknown; success?: unknown };
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.flatMap((item: { text?: unknown } | null) => (typeof item?.text === "string" ? [item.text] : [])).join("\n")
        : "";
  let parsed: { agent_id?: unknown; task_name?: unknown; isError?: unknown; metadata?: { exit_code?: unknown } } = {};
  try {
    parsed = (JSON.parse(text) ?? {}) as typeof parsed;
  } catch {
    // most outputs are plain text
  }
  const status = CODEX_EXIT.exec(text)?.[1] ?? (typeof parsed.metadata?.exit_code === "number" ? String(parsed.metadata.exit_code) : undefined);
  const outcome: Outcome =
    success === false || parsed.isError === true || (status !== undefined && status !== "0") ? "failed" : status === "0" ? "succeeded" : "unknown";
  const addresses = [parsed.agent_id, parsed.task_name].filter((address): address is string => typeof address === "string");
  return { kind: "result", id, outcome, addresses };
}

/**
 * reads the Stop event and prints the harness's decision envelope
 * @param pluginRoot coding plugin root the entry script resolved from the harness
 */
async function main(pluginRoot: string): Promise<void> {
  let event: StopEvent;
  try {
    const envelope = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
    const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
    event = {
      harness: hookHarness(),
      transcriptPath: text(envelope.transcript_path ?? envelope.transcriptPath),
      sessionId: text(envelope.session_id ?? envelope.sessionId),
      isContinuation: (envelope.stop_hook_active ?? envelope.stopHookActive) === true,
    };
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ systemMessage: `The pull-request review check is unavailable: ${(error as Error).message}` })}\n`);
    return;
  }
  const decision = await classifyReviewStop(event, pluginRoot, tmpdir());
  if (decision.action === "block") process.stdout.write(`${JSON.stringify({ decision: "block", reason: decision.reason })}\n`);
  if (decision.action === "warn") process.stdout.write(`${JSON.stringify({ systemMessage: decision.message })}\n`);
}

if (import.meta.main) await main(process.argv[2] ?? join(import.meta.dirname, "../.."));
