import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { callerDirectory, takeCallerRecord } from "../../scripts/state-tools/caller-record.ts";
import { agentDirectories, decideStateTool, installedSlug } from "./state-guard.ts";
import { claudePayload, claudeSubagent, codexPayload, grokPayload, grokSubagent } from "./state-guard-test-support.ts";

import type { CallerIdentity } from "../../scripts/state-tools/caller-record.ts";
import type { GuardContext, HookPayload } from "./state-guard.ts";

const plugin = resolve(import.meta.dirname, "../..");
const UPDATE = "mcp__plugin_essential_state__state_update";
const STREAM = "mcp__plugin_essential_state__state_stream";
const READ = "mcp__plugin_essential_state__state_read";
const streamWrite = { stream: "demo", ops: [{ set: "@phase", to: "working" }] };
const memoryWrite = { agent: "code-quality-critic", ops: [{ set: "fact-a.lastVerified", to: "2026-12-14" }] };

/**
 * makes a folder removed when the calling test finishes
 * @param name starts the folder's name
 * @returns its path
 */
function temporary(name: string): string {
  const path = mkdtempSync(join(tmpdir(), `${name}-`));

  onTestFinished(() => rmSync(path, { recursive: true, force: true }));

  return path;
}

/**
 * decides one payload against a recorder that keeps what it was asked to write
 * @param payload the hook payload
 * @param harness the harness
 * @param fail makes the recorder throw
 * @returns the decision and the records
 */
function decide(payload: HookPayload, harness: GuardContext["harness"] = "claude", fail = false) {
  const records: Array<{ tool: string; input: unknown; caller: CallerIdentity }> = [];
  const decision = decideStateTool(payload, {
    harness,
    home: "/Users/dev",
    slugOf: (type) => (type.replace(/:base$/, "").split(":").at(-1) === "code-quality-critic" ? "code-quality-critic" : undefined),
    record: (tool, input, caller) => {
      if (fail) throw new Error("directory is open to other users");
      records.push({ tool, input, caller });
    },
  });

  return { decision, records };
}

describe("fn:agentDirectories", () => {
  it("should look up a Grok child's type in Grok's agents before the Claude agents Grok imports", () => {
    expect(agentDirectories("grok", { HOME: "/Users/dev", GROK_HOME: "/opt/grok" })).toEqual(["/opt/grok/agents", "/Users/dev/.claude/agents"]);
  });
});

describe("fn:decideStateTool", () => {
  it("should record Grok's main agent for a prefixed state tool with its unwrapped input", () => {
    const { decision, records } = decide(grokPayload("state__state_read", { doc: "x" }), "grok");

    expect(decision).toEqual({ decision: "ignore" });
    expect(records).toEqual([{ tool: "state__state_read", input: { doc: "x" }, caller: { role: "main", session: "c56e35ee-edc3-4698-9945-9bfa51cf2f76", cwd: "/work/app" } }]);
  });

  it("should record a Grok child by its own session and subagent type", () => {
    const { records } = decide(grokPayload("state__state_read", { doc: "x" }, grokSubagent), "grok");

    expect(records[0]?.caller).toEqual({ role: "subagent", agent: "code-quality-critic", session: "00708049-f73a-479c-b3f9-5fe9fd3b4670", cwd: "/work/app" });
  });

  it("should refuse a Grok write through the state tools before recording it", () => {
    const { decision, records } = decide(grokPayload("state__state_update", streamWrite), "grok");

    expect(decision).toMatchObject({ decision: "deny", reason: expect.stringContaining("Grok Build") });
    expect(records).toEqual([]);
  });

  it("should not read Grok's bare prefix under another harness", () => {
    expect(decide(grokPayload("state__state_read", { doc: "x" }), "claude").decision).toEqual({ decision: "ignore" });
  });

  it("should record the main agent from a payload without agent_id and allow the call", () => {
    const { decision, records } = decide(claudePayload(UPDATE, streamWrite));

    expect(decision).toEqual({ decision: "allow", reason: "state guard: caller recorded" });
    expect(records).toEqual([{ tool: UPDATE, input: streamWrite, caller: { role: "main", session: "97641844-a8d9-42f9-981a-238a3b34572d", toolUseId: "toolu_01Qde1i6DpKJYmuiMaa1LHG5", cwd: "/work/app" } }]);
  });

  it("should record a subagent with its installed slug from agent_type, ignoring identity in the arguments", () => {
    const { decision, records } = decide(claudePayload(UPDATE, { ...memoryWrite, role: "main" }, { agent_id: "a1", agent_type: "coding:code-quality-critic:base" }));

    expect([decision.decision, records[0]?.caller]).toEqual(["allow", { role: "subagent", agent: "code-quality-critic", session: "97641844-a8d9-42f9-981a-238a3b34572d", toolUseId: "toolu_01Qde1i6DpKJYmuiMaa1LHG5", cwd: "/work/app" }]);
  });

  it("should record a subagent whose type has no installed definition without a slug, for a read", () => {
    const { decision, records } = decide(claudePayload(READ, { stream: "demo" }, claudeSubagent));

    expect([decision.decision, records[0]?.caller]).toEqual(["allow", { role: "subagent", session: "97641844-a8d9-42f9-981a-238a3b34572d", toolUseId: "toolu_01Qde1i6DpKJYmuiMaa1LHG5", cwd: "/work/app" }]);
  });

  it.each([
    ["a stream update", UPDATE, streamWrite, "agent-a", "refused · only the main agent writes work-stream state; return the result to the main agent."],
    ["another agent's memory", UPDATE, { ...memoryWrite, agent: "tech-lead" }, "code-quality-critic", "refused · only the main agent writes agent tech-lead's memory; return the result to the main agent."],
    ["its memory without an installed definition", UPDATE, { ...memoryWrite, agent: "general-purpose" }, "general-purpose", "refused · only the main agent writes agent general-purpose's memory; return the result to the main agent."],
    ["a plan preview", STREAM, { action: "check-plan", stream: "demo" }, "code-quality-critic", "refused · only the main agent may preview a plan."],
    ["a lease action", STREAM, { action: "lease", stream: "demo" }, "code-quality-critic", "refused · 'lease' writes state, which only the main agent's session may do; return the result to the main agent."],
    ["a publication", STREAM, { action: "publish", stream: "demo" }, "code-quality-critic", "refused · 'publish' writes state, which only the main agent's session may do; return the result to the main agent."],
  ])("should refuse a subagent's %s before the round trip and write no record", (_, tool, input, type, reason) => {
    const { decision, records } = decide(claudePayload(tool, input, { agent_id: "a1", agent_type: type }));

    expect([decision, records]).toEqual([{ decision: "deny", reason: `${reason} Usage: essential:references/state-tools.md.` }, []]);
  });

  it.each([
    ["its own memory", UPDATE, memoryWrite],
    ["status", STREAM, { action: "status", stream: "demo" }],
    ["check", STREAM, { action: "check", stream: "demo" }],
    ["a state-wide check", STREAM, { action: "check", scope: "state" }],
  ])("should let a subagent send %s", (_, tool, input) => {
    expect(decide(claudePayload(tool, input, { agent_id: "a1", agent_type: "code-quality-critic" })).decision.decision).toBe("allow");
  });

  it("should refuse a write when the record cannot be written, and leave a read to the harness", () => {
    expect([decide(claudePayload(UPDATE, streamWrite), "claude", true).decision.decision, decide(claudePayload(READ, {}), "claude", true).decision]).toEqual(["deny", { decision: "ignore" }]);
  });

  it("should refuse a write whose payload names no session", () => {
    expect(decide(claudePayload(UPDATE, streamWrite, { session_id: "" })).decision.decision).toBe("deny");
  });

  it("should record under Codex but leave the decision to Codex, which rejects a bare allow", () => {
    const { decision, records } = decide(codexPayload("mcp__state__state_update", streamWrite), "codex");

    expect([decision, records[0]?.caller]).toEqual([{ decision: "ignore" }, { role: "main", session: "019a7c3e-0000-7000-8000-000000000001", toolUseId: "call_7mT2", cwd: "/work/app" }]);
  });

  it("should refuse a Codex subagent's stream write from its agent_id", () => {
    expect(decide(codexPayload("mcp__state__state_update", streamWrite, { agent_id: "019a7c3e-0000-7000-8000-000000000003", agent_type: "worker" }), "codex").decision.decision).toBe("deny");
  });

  it.each(["mcp__other_state__state_update", "mcp__plugin_essential_state__state_delete", "Read"])("should ignore %s", (tool) => {
    expect(decide(claudePayload(tool, streamWrite))).toEqual({ decision: { decision: "ignore" }, records: [] });
  });
});

describe("fn:installedSlug", () => {
  it.each([
    ["coding:code-quality-critic:base", "code-quality-critic"],
    ["code-quality-critic", "code-quality-critic"],
    ["essential:code-quality-critic", "code-quality-critic"],
    ["general-purpose", undefined],
    ["../code-quality-critic", undefined],
  ])("should map %s to %s", (type, slug) => {
    const agents = temporary("state-guard-agents");

    mkdirSync(join(agents, ".essential"));
    writeFileSync(join(agents, ".essential/installation.json"), JSON.stringify({ version: 1, files: [{ path: "code-quality-critic.md", kind: "agent" }, { path: ".essential/references/general-purpose.md", kind: "support" }] }));

    expect(installedSlug(type, agents)).toBe(slug);
  });

  it("should name no slug without a receipt", () => {
    expect(installedSlug("code-quality-critic", join(tmpdir(), "state-guard-absent"))).toBeUndefined();
  });
});

describe("cmd:state-guard", () => {
  /**
   * runs the hook as the harness does
   * @param payload stdin
   * @param env the harness's root variables and seams
   * @returns stdout, parsed when present, and the exit status
   */
  function run(payload: unknown, env: NodeJS.ProcessEnv) {
    const result = spawnSync(join(plugin, "hooks/scripts/state-guard"), { input: typeof payload === "string" ? payload : JSON.stringify(payload), encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });

    return { status: result.status, output: result.stdout === "" ? undefined : (JSON.parse(result.stdout) as { readonly decision?: string; readonly reason?: string; readonly hookSpecificOutput?: { readonly permissionDecision?: string } }) };
  }

  it("should write the record the server takes by tool-use id though the two sides' TMPDIR differ", () => {
    const base = temporary("state-guard-base");
    const { status, output } = run(claudePayload(UPDATE, streamWrite), { CLAUDE_PLUGIN_ROOT: plugin, ESSENTIAL_STATE_CALLER_BASE: base, TMPDIR: join(base, "guard-tmp") });

    expect([status, output?.hookSpecificOutput?.permissionDecision]).toEqual([0, "allow"]);
    expect(takeCallerRecord("state_update", streamWrite, { base, toolUseId: "toolu_01Qde1i6DpKJYmuiMaa1LHG5" })?.role).toBe("main");
    expect(readdirSync(callerDirectory(base))).toEqual([]);
  });

  it("should refuse an unreadable payload", () => {
    expect(run("{", { CLAUDE_PLUGIN_ROOT: plugin }).output?.hookSpecificOutput?.permissionDecision).toBe("deny");
  });

  it("should refuse a Codex shell read of a state document through the hook", () => {
    const { output } = run(codexPayload("Bash", { command: `cat ${process.env.HOME}/.agents/states/github.com/acme/app/overview.mdcx` }), { PLUGIN_ROOT: plugin, CLAUDE_PLUGIN_ROOT: plugin });

    expect(output?.hookSpecificOutput?.permissionDecision).toBe("deny");
  });

  it("should refuse a Grok write in Grok's top-level envelope", () => {
    const { status, output } = run(grokPayload("state__state_update", streamWrite), { GROK_PLUGIN_ROOT: plugin, CLAUDE_PLUGIN_ROOT: plugin });

    expect(status).toBe(0);
    expect(output).toEqual({ decision: "deny", reason: expect.stringContaining("Grok Build") });
  });

  it("should be registered for the state tools, file tools, searches, shells, and qmd of both harnesses", () => {
    const hooks = JSON.parse(readFileSync(join(plugin, "hooks/hooks.json"), "utf8")) as { hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> } };
    const entry = hooks.hooks.PreToolUse.find(({ hooks: [hook] }) => hook?.command.includes("hooks/scripts/state-guard\""));
    const matcher = new RegExp(`^(?:${entry?.matcher ?? "(?!)"})$`);

    // Codex names shell calls Bash and patches apply_patch (codex-rs/core/src/tools/hook_names.rs) and MCP tools mcp__<server>__<tool> (handlers/mcp.rs)
    const governed = [UPDATE, "mcp__state__state_stream", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep", "Bash", "exec_command", "shell_command", "apply_patch", "mcp__qmd__query"];

    expect(governed.filter((tool) => !matcher.test(tool))).toEqual([]);
  });
});
