/**
 * PreToolUse payloads the state guard reads, in each harness's real shape.
 *
 * Claude Code: recorded from Claude Code 2.1.339 on 2026-12-14 with a project-scoped PreToolUse hook that appended its stdin to a log, a stdio MCP server that logged each `tools/call`, and one `Agent` call to a general-purpose subagent. The main call carries no `agent_id`; the subagent's carries `agent_id` and `agent_type`; the same `tool_use_id` reached the server as `params._meta["claudecode/toolUseId"]`. Docs: https://code.claude.com/docs/en/hooks (common input fields, PreToolUse input). `transcript_path` is dropped; only the server and tool names are changed to the state tool's.
 *
 * Grok Build 2.0.21: recorded on 2026-12-14 from a plugin PreToolUse hook that dumped its stdin. Every field arrives in both spellings; an MCP tool is named `<server>__<tool>` and its input arrives wrapped as `{ tool_name, tool_input }`; a subagent's call carries its own `session_id` and a non-null `subagentType`, with `agent_id` and `agent_type` null.
 *
 * Codex: built from `PreToolUseCommandInput` in openai/codex `codex-rs/hooks/src/schema.rs` (optional `agent_id`, `agent_type`; `turn_id`, `model`), with shell calls named `Bash` and carrying `{ command }` (`codex-rs/core/src/tools/handlers/unified_exec/exec_command.rs`), patches named `apply_patch` with the patch text as `command` (`handlers/apply_patch.rs`), and MCP tools named `mcp__<server>__<tool>` (`handlers/mcp.rs`). Not recorded from a live run.
 */
import type { HookPayload } from "./state-guard.ts";

const claudeBase = {
  session_id: "97641844-a8d9-42f9-981a-238a3b34572d",
  cwd: "/work/app",
  prompt_id: "ba8c628a-0b15-499a-8c43-30bc24e6ec31",
  permission_mode: "default",
  effort: { level: "medium" },
  hook_event_name: "PreToolUse",
} as const;

const codexBase = {
  session_id: "019a7c3e-0000-7000-8000-000000000001",
  turn_id: "019a7c3e-0000-7000-8000-000000000002",
  transcript_path: null,
  cwd: "/work/app",
  hook_event_name: "PreToolUse",
  model: "gpt-5",
  permission_mode: "default",
} as const;

const grokBase = {
  session_id: "c56e35ee-edc3-4698-9945-9bfa51cf2f76",
  sessionId: "c56e35ee-edc3-4698-9945-9bfa51cf2f76",
  cwd: "/work/app",
  hook_event_name: "PreToolUse",
  hookEventName: "pre_tool_use",
  agent_id: null,
  agent_type: null,
  subagentType: null,
} as const;

/** the subagent fields as Grok Build recorded them: a child names its type, never an agent id */
export const grokSubagent = { session_id: "00708049-f73a-479c-b3f9-5fe9fd3b4670", sessionId: "00708049-f73a-479c-b3f9-5fe9fd3b4670", subagentType: "code-quality-critic" } as const;

/**
 * a Grok Build PreToolUse payload, wrapping an MCP tool's input as Grok does
 * @param tool_name the tool
 * @param tool_input its arguments
 * @param extra subagent fields or overrides
 * @returns the payload
 */
export function grokPayload(tool_name: string, tool_input: unknown, extra: Record<string, unknown> = {}): HookPayload {
  const wrapped = tool_name.includes("__") ? { tool_name, tool_input } : tool_input;

  return { ...grokBase, tool_name, toolName: tool_name, tool_input: wrapped, toolInput: wrapped, ...extra } as HookPayload;
}

/** the subagent fields as Claude Code recorded them */
export const claudeSubagent = { agent_id: "a84bbb453a3775103", agent_type: "general-purpose" } as const;

/**
 * a Claude Code PreToolUse payload
 * @param tool_name the tool
 * @param tool_input its arguments
 * @param extra subagent fields or overrides
 * @returns the payload
 */
export function claudePayload(tool_name: string, tool_input: unknown, extra: Record<string, unknown> = {}): HookPayload {
  return { ...claudeBase, tool_name, tool_input, tool_use_id: "toolu_01Qde1i6DpKJYmuiMaa1LHG5", ...(tool_name.startsWith("mcp__") ? { mcp_server: { name: "plugin:essential:state", source: "plugin" } } : {}), ...extra };
}

/**
 * a Codex PreToolUse payload
 * @param tool_name the tool
 * @param tool_input its arguments
 * @param extra subagent fields or overrides
 * @returns the payload
 */
export function codexPayload(tool_name: string, tool_input: unknown, extra: Record<string, unknown> = {}): HookPayload {
  return { ...codexBase, tool_name, tool_input, tool_use_id: "call_7mT2", ...extra };
}
