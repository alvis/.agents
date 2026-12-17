#!/usr/bin/env bun
/**
 * the state guard, a PreToolUse hook (ADR-4): it refuses raw state access (`state-guard-access.ts`), and before a call to one of the four state tools it writes the caller record the state server takes, from the identity the harness puts in the hook payload, never from the tool's arguments; it refuses a subagent's writing call before the round trip, with the server's own wording, the server staying the authority. Payload shapes: `state-guard-test-support.ts`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join } from "node:path";

import { writeCallerRecord } from "../../scripts/state-tools/caller-record.ts";
import { READ_ONLY, SUBAGENT_ACTIONS, subagentStreamRefusal, subagentWriteRefusal } from "../../scripts/state-tools/caller-rules.ts";
import { decideRawAccess } from "./state-guard-access.ts";

import type { CallerIdentity } from "../../scripts/state-tools/caller-record.ts";

/** the harness the hook runs under, as the plugin-root variable it sets names it */
export type Harness = "claude" | "codex" | "grok";

/** what the guard does with a call */
export type GuardDecision = { readonly decision: "allow" | "deny"; readonly reason: string } | { readonly decision: "ignore" };

/** the PreToolUse payload fields the guard reads; every one is checked before use */
export interface HookPayload {
  readonly session_id?: unknown;
  /** present only when the hook fires inside a subagent */
  readonly agent_id?: unknown;
  readonly agent_type?: unknown;
  /** Grok Build's only mark of a subagent's call: its type, null for the main agent */
  readonly subagentType?: unknown;
  readonly tool_name?: unknown;
  readonly tool_input?: unknown;
  readonly tool_use_id?: unknown;
  readonly cwd?: unknown;
}

/** what the guard is handed rather than reading itself; a test seam */
export interface GuardContext {
  readonly harness: Harness;
  /** the user's home, under which every state root lives */
  readonly home: string;
  /** the slug of the Essential-installed agent definition an agent type names, if any */
  readonly slugOf: (agentType: string) => string | undefined;
  /** writes one caller record, throwing when it cannot */
  readonly record: (toolName: string, toolInput: unknown, caller: CallerIdentity) => void;
}

/** the state tools as each harness names them: Claude Code prefixes a plugin's server `plugin_<plugin>_<server>` (recorded payloads); Codex prefixes `mcp__<server>__` (codex-rs/core/src/tools/handlers/mcp.rs) */
// unverified: whether Codex qualifies a plugin's MCP server name with the plugin; its state server is not registered, so no call reaches this name yet
const STATE_TOOL = /^mcp__(?:plugin_essential_state|state)__(state_find|state_read|state_update|state_stream)$/;

/** the state tools as Grok Build names them, `<server>__<tool>`, with the call's input wrapped as `{ tool_name, tool_input }` */
const GROK_STATE_TOOL = /^state__(state_find|state_read|state_update|state_stream)$/;

/** the shape of an agent slug */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** where the guard's refusals send the agent */
const GUIDE = "Usage: essential:references/state-tools.md.";

/**
 * decides one call to a state tool
 * @param payload the hook payload
 * @param context the harness, the agent lookup, and the record writer
 * @returns allow after recording the caller, deny with the reason, or ignore when the call is not a state tool's
 */
export function decideStateTool(payload: HookPayload, context: GuardContext): GuardDecision {
  const name = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const grok = context.harness === "grok";
  const tool = (STATE_TOOL.exec(name) ?? (grok ? GROK_STATE_TOOL.exec(name) : null))?.[1];

  if (tool === undefined) return { decision: "ignore" };

  const arguments_ = grok ? unwrapGrokInput(payload) : payload.tool_input;
  const input = (typeof arguments_ === "object" && arguments_ !== null ? arguments_ : {}) as Readonly<Record<string, unknown>>;
  const writes = tool === "state_update" || (tool === "state_stream" && !READ_ONLY.has(String(input.action)));

  // Grok Build reads state through the tools and writes none of it, whoever the caller, so every Grok write is refused
  if (grok && writes) return deny(`refused · Grok Build reads state through the state tools but writes none; ask the user to make this change from Claude Code or Codex. ${GUIDE}`);

  const session = payload.session_id;

  if (typeof session !== "string" || session === "") return writes ? deny(`refused · the hook payload names no session, so the caller cannot be recorded. ${GUIDE}`) : { decision: "ignore" };

  // Grok Build names a child by its type alone, and gives the child its own session
  const agentType = grok ? payload.subagentType : payload.agent_type;
  const subagent = grok ? typeof agentType === "string" && agentType !== "" : typeof payload.agent_id === "string" && payload.agent_id !== "";
  const agent = subagent && typeof agentType === "string" ? context.slugOf(agentType) : undefined;
  const early = subagent ? subagentRefusal(tool, input, agent) : undefined;

  if (early !== undefined) return deny(`refused · ${early}. ${GUIDE}`);

  const id = {
    ...(typeof payload.tool_use_id === "string" && payload.tool_use_id !== "" ? { toolUseId: payload.tool_use_id } : {}),
    ...(typeof payload.cwd === "string" && isAbsolute(payload.cwd) ? { cwd: payload.cwd } : {}),
  };
  const caller: CallerIdentity = subagent ? { role: "subagent", session, ...(agent === undefined ? {} : { agent }), ...id } : { role: "main", session, ...id };

  try {
    context.record(name, arguments_ ?? {}, caller);
  } catch (exception) {
    // a read needs no record, so it goes on to the harness's own decision; a write without one would be refused by the server anyway
    return writes ? deny(`refused · the state guard could not record this call's caller (${(exception as Error).message}). ${GUIDE}`) : { decision: "ignore" };
  }

  // Claude Code honours a bare allow, so no permission prompt waits between the record and the call (RECORD_TTL_MS); Codex rejects an allow without updatedInput (codex-rs/hooks/src/engine/output_parser.rs), so there `.codex-mcp.json` approves the state tools instead
  return context.harness === "claude" ? { decision: "allow", reason: "state guard: caller recorded" } : { decision: "ignore" };
}

/**
 * the arguments Grok Build wraps an MCP call's input in, `{ tool_name, tool_input }`, as the server receives them
 * @param payload the hook payload
 * @returns the inner arguments, or the payload's input when it is not wrapped
 */
function unwrapGrokInput(payload: HookPayload): unknown {
  const outer = payload.tool_input as { readonly tool_name?: unknown; readonly tool_input?: unknown } | null | undefined;

  return typeof outer === "object" && outer !== null && outer.tool_name === payload.tool_name && typeof outer.tool_input === "object" && outer.tool_input !== null ? outer.tool_input : payload.tool_input;
}

/**
 * the server's refusal of a subagent's call, given before the round trip; a call the server might still allow is left to it
 * @param tool the state tool's short name
 * @param input the call's arguments
 * @param agent the subagent's slug, when its type has an installed definition
 * @returns the refusal, or undefined
 */
function subagentRefusal(tool: string, input: Readonly<Record<string, unknown>>, agent: string | undefined): string | undefined {
  if (tool === "state_stream") return SUBAGENT_ACTIONS.has(String(input.action)) ? undefined : subagentStreamRefusal(String(input.action));

  if (tool !== "state_update") return undefined;

  // its own memory, named by `agent` with no stream, is the one thing a subagent writes; the server checks every op
  if (input.stream === undefined && agent !== undefined && input.agent === agent) return undefined;

  return subagentWriteRefusal(input.stream === undefined && typeof input.agent === "string" ? `agent ${input.agent}'s memory` : "work-stream state");
}

/**
 * the slug of an agent type, when Essential installed a definition for it: `coding:code-quality-critic:base` and `code-quality-critic` both name `code-quality-critic`
 * @param agentType the payload's `agent_type`
 * @param agentsDirectory the harness's agent directory, which holds Essential's installation receipt
 * @returns the slug, or undefined for a type with no installed definition
 */
export function installedSlug(agentType: string, agentsDirectory: string): string | undefined {
  const parts = agentType.split(":");

  if (parts.length > 1 && parts.at(-1) === "base") parts.pop();

  const slug = parts.at(-1) ?? "";

  if (!SLUG.test(slug)) return undefined;

  try {
    const receipt = JSON.parse(readFileSync(join(agentsDirectory, ".essential", "installation.json"), "utf8")) as { readonly files?: readonly { readonly path?: unknown; readonly kind?: unknown }[] };
    const installed = (receipt.files ?? []).some(({ path, kind }) => kind === "agent" && typeof path === "string" && !path.includes("/") && basename(path, extname(path)) === slug);

    return installed ? slug : undefined;
  } catch {
    return undefined;
  }
}

/**
 * the harness, from the plugin-root variable it sets: Codex sets `PLUGIN_ROOT` and Grok `GROK_PLUGIN_ROOT`, each beside a Claude alias (docs/architecture/harness-projections.md)
 * @param env the environment
 * @returns the harness
 */
export function harnessOf(env: NodeJS.ProcessEnv): Harness {
  if (env.PLUGIN_ROOT) return "codex";

  if (env.GROK_PLUGIN_ROOT) return "grok";

  return "claude";
}

/**
 * the decision in the harness's PreToolUse envelope: Grok Build honours only a top-level decision
 * @param decision an allow or a deny
 * @param harness the harness that reads it
 * @returns the JSON line
 */
export function envelope(decision: Exclude<GuardDecision, { readonly decision: "ignore" }>, harness: Harness = "claude"): string {
  if (harness === "grok") return `${JSON.stringify({ decision: decision.decision, reason: decision.reason })}\n`;

  return `${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision.decision, permissionDecisionReason: decision.reason } })}\n`;
}

/**
 * a refusal
 * @param reason why
 * @returns the decision
 */
function deny(reason: string): GuardDecision {
  return { decision: "deny", reason };
}

/**
 * the agent directories whose Essential installation names an agent type, in lookup order: Grok Build's own, then
 * Claude Code's, which Grok Build also imports
 * @param harness the harness
 * @param env the environment
 * @returns the directories
 */
export function agentDirectories(harness: Harness, env: NodeJS.ProcessEnv): readonly string[] {
  const claude = join(env.HOME || homedir(), ".claude", "agents");

  if (harness === "codex") return [join(env.CODEX_HOME || join(env.HOME || homedir(), ".codex"), "agents")];

  return harness === "grok" ? [join(env.GROK_HOME || join(env.HOME || homedir(), ".grok"), "agents"), claude] : [claude];
}

/**
 * the context of a live hook run
 * @param harness the harness
 * @param env the environment
 * @returns the context
 */
function liveContext(harness: Harness, env: NodeJS.ProcessEnv): GuardContext {
  const agents = agentDirectories(harness, env);
  // the variable is a test seam the harness never sets; the default base is the one the server reads
  const base = env.ESSENTIAL_STATE_CALLER_BASE;

  return {
    harness,
    home: env.HOME || homedir(),
    slugOf: (agentType) => agents.map((directory) => installedSlug(agentType, directory)).find((slug) => slug !== undefined),
    record: (toolName, toolInput, caller) => void writeCallerRecord(toolName, toolInput, caller, base === undefined || base === "" ? {} : { base }),
  };
}

/**
 * reads the payload and prints the decision
 * @param decide the decision rule
 */
export function runGuard(decide: (payload: HookPayload, context: GuardContext) => GuardDecision): void {
  const harness = harnessOf(process.env);

  let payload: HookPayload;

  try {
    payload = JSON.parse(readFileSync(0, "utf8")) as HookPayload;

    if (typeof payload !== "object" || payload === null) throw new Error("the payload is not a JSON object");
  } catch (exception) {
    process.stdout.write(envelope({ decision: "deny", reason: `refused · the state guard could not read the hook payload (${(exception as Error).message}). ${GUIDE}` }, harness));

    return;
  }

  const decision = decide(payload, liveContext(harness, process.env));

  if (decision.decision !== "ignore") process.stdout.write(envelope(decision, harness));
}

/**
 * the whole guard: a state tool's call is recorded or refused, any other call is checked for raw state access
 * @param payload the hook payload
 * @param context the harness, home, agent lookup, and record writer
 * @returns the decision
 */
export function decideCall(payload: HookPayload, context: GuardContext): GuardDecision {
  const decision = decideStateTool(payload, context);

  return decision.decision === "ignore" ? decideRawAccess(payload, context) : decision;
}

if (import.meta.main) runGuard(decideCall);
