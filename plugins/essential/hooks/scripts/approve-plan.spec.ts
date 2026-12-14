import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { pristineSandbox } from "../../scripts/save-approved-plan-test-support.ts";
import { example } from "../../scripts/state-codec/test-support.ts";
import { checkApprovalSource, consumeApproval } from "../../scripts/state-tools/approval-record.ts";
import { approvedPlan } from "../../scripts/state-tools/plan-projection-test-support.ts";
import { newStreamSession, stateStream } from "../../scripts/state-tools/stream.ts";

const pluginRoot = resolve(import.meta.dirname, "../..");
const script = resolve(import.meta.dirname, "approve-plan");

function runHook(input: Record<string, unknown>, harness = "codex", root?: string): ReturnType<typeof spawnSync> {
  const environment = { ...process.env };
  delete environment.CLAUDE_PLUGIN_ROOT;
  delete environment.PLUGIN_ROOT;
  delete environment.GROK_PLUGIN_ROOT;
  environment.ESSENTIAL_APPROVED_PLAN_AUTOMATION = "0";
  environment[harness === "claude" ? "CLAUDE_PLUGIN_ROOT" : harness === "grok" ? "GROK_PLUGIN_ROOT" : "PLUGIN_ROOT"] = pluginRoot;
  if (root) environment.TMPDIR = root;
  const result = spawnSync("bash", [script], { env: environment, encoding: "utf8", input: JSON.stringify(input) });
  expect(result.status, result.stderr).toBe(0);
  return result;
}

function parse(result: ReturnType<typeof spawnSync>): Record<string, unknown> {
  return JSON.parse(String(result.stdout)) as Record<string, unknown>;
}

function sourceOf(result: ReturnType<typeof spawnSync>): string {
  return /Approval source: (\S+?)\. /.exec((parse(result).hookSpecificOutput as { additionalContext: string }).additionalContext)?.[1] as string;
}

function withRoot(test: (root: string) => void): void {
  const root = mkdtempSync(resolve(tmpdir(), "approve-plan-"));
  try { test(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

describe("approved plan hook delivery", () => {
  it.each(["codex", "claude"])("should inject approval context under %s despite the retired automation switch", (harness) => {
    const result = parse(runHook({ hook_event_name: "UserPromptSubmit", prompt: "Implement the plan.", session_id: "session-current" }, harness));
    expect(result).toMatchObject({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: expect.stringContaining("directions/approve-plan.md") } });
    expect((result.hookSpecificOutput as { additionalContext: string }).additionalContext.length).toBeGreaterThan(0);
  });

  it("should retain OpenCode approval provenance although the adapter sets the native root", () => {
    const result = parse(runHook({ hook_event_name: "UserPromptSubmit", prompt: "Implement the plan.", approval_origin: "opencode", approval_reference: "session:current:message:msg_approved", session_id: "current" }));
    expect(result).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining('Approval source: opencode:UserPromptSubmit:"session:current:message:msg_approved".') } });
  });

  it.each(["unrecognized-harness", "opencode-v1"])("should ignore the unrecognized provenance override %s", (origin) => {
    const result = parse(runHook({ hook_event_name: "UserPromptSubmit", prompt: "Implement the plan.", approval_origin: origin, session_id: "session-current" }));
    expect(result).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining("codex:UserPromptSubmit") } });
  });

  it("should not treat an OpenCode plan_exit result as a plan approval", () => {
    expect(runHook({ hook_event_name: "PostToolUse", tool_name: "plan_exit", session_id: "session-current", tool_response: { plan: "# Goal\nDeliver.", isAgent: false } }).stdout).toBe("");
  });

  it("should identify Codex approval by its session and turn rather than payload bytes", () => {
    const input = { hook_event_name: "UserPromptSubmit", prompt: "Implement the plan.", session_id: "session-current", turn_id: "turn-approved" };
    const first = parse(runHook(input));
    const repeated = parse(runHook({ ...input, incidental_metadata: "changed" }));
    const later = parse(runHook({ ...input, turn_id: "turn-later" }));
    expect(repeated).toEqual(first);
    expect(first).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining("session:session-current:turn:turn-approved") } });
    expect(later).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining("session:session-current:turn:turn-later") } });
    expect(later).not.toEqual(first);
  });

  it("should mint a distinct unguessable source for each submission without a native identity", () => {
    const input = { hook_event_name: "UserPromptSubmit", prompt: "Implement the plan.", session_id: "claude-session" };
    const sources = [runHook(input, "claude"), runHook(input, "claude")].map(sourceOf);

    expect(sources[0]).toMatch(/^claude:UserPromptSubmit:"session:claude-session:submission:[0-9a-f]{32}"$/);
    expect(sources[1]).not.toBe(sources[0]);
  });

  it("should refuse an approval that no session binds", () => withRoot((root) => {
    const environment = { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, TMPDIR: root };

    delete environment.PLUGIN_ROOT;
    delete environment.GROK_PLUGIN_ROOT;

    const result = spawnSync("bash", [script], { env: environment, encoding: "utf8", input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "Implement the plan." }) });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
  }));

  it("should approve nothing when the wording classifier cannot run", () => withRoot((root) => {
    const bin = join(root, "bin");

    mkdirSync(bin);
    writeFileSync(join(bin, "bun"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

    const environment = { ...process.env, CLAUDE_PLUGIN_ROOT: pluginRoot, TMPDIR: root, PATH: `${bin}:${process.env.PATH ?? ""}` };

    delete environment.PLUGIN_ROOT;
    delete environment.GROK_PLUGIN_ROOT;

    const result = spawnSync("bash", [script], { env: environment, encoding: "utf8", input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "Implement the plan.", session_id: "claude-session" }) });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
  }));

  it.each([
    "approve, skip both cut items",
    "Implement the plan.\n\nBtw, the stop hook printed a warning earlier.",
    "yes, implement it",
    "go ahead",
  ])("should recognize the natural approval %j right after a presented plan", (prompt) => withRoot((root) => {
    const transcript = join(root, "transcript.jsonl");

    writeFileSync(transcript, `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: approvedPlan() }] } })}\n`);

    expect(parse(runHook({ hook_event_name: "UserPromptSubmit", prompt, session_id: "claude-session", transcript_path: transcript }, "claude", root))).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining("directions/approve-plan.md") } });
  }));

  it("should identify Claude approval by tool use rather than incidental result metadata", () => {
    const input = { hook_event_name: "PostToolUse", tool_name: "ExitPlanMode", session_id: "claude-session", tool_use_id: "tool-approved", tool_response: { isAgent: false, plan: "# Goal\nDeliver." } };
    expect(parse(runHook({ ...input, incidental_metadata: "changed" }, "claude"))).toEqual(parse(runHook(input, "claude")));
  });

  it.each([
    "yes", "go ahead", "Do not implement the plan.", "don't implement yet", "What does 'approve' mean?", "Explain 'Implement the plan.'", "`Implement the plan.`", "> implement the plan", "Implement the following plan:\n\n", "PLEASE IMPLEMENT THIS PLAN:\n",
  ])("should ignore non-approval submission %j", (prompt) => {
    expect(runHook({ hook_event_name: "UserPromptSubmit", prompt }).stdout).toBe("");
  });

  it.each([
    ["an error result", { is_error: true, plan: "# Goal\nDeliver.", isAgent: false }],
    ["a captured-plan result", { plan: "# Goal\nDeliver.", isAgent: false, message: "The client captured your proposed plan and will show it to the user." }],
    ["a bare captured-plan message", "The client captured your proposed plan and will show it to the user."],
  ])("should not treat T3's ExitPlanMode %s as approval", (_, response) => {
    expect(runHook({ hook_event_name: "PostToolUse", tool_name: "ExitPlanMode", tool_use_id: "toolu_t3", tool_response: response }, "claude").stdout).toBe("");
  });

  it("should accept an approved plan whose own text mentions a captured plan", () => {
    expect(parse(runHook({ hook_event_name: "PostToolUse", tool_name: "ExitPlanMode", session_id: "claude-session", tool_use_id: "toolu_real", tool_response: { plan: "# Goal\nHandle the client captured result.", isAgent: false } }, "claude"))).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining("directions/approve-plan.md") } });
  });

  it.each([
    "Implement the following plan:\n\n# Goal\nDeliver.",
    "PLEASE IMPLEMENT THIS PLAN:\n# Goal\nDeliver.",
    "The user approved the plan. Implement the plan in plan.md.",
    "A previous agent produced the plan below to accomplish the user's task. Implement the plan in a fresh context. Treat the plan as the source of user intent, re-read files as needed, and carry the work through implementation and verification.\n\n# Goal\nDeliver.",
  ])("should recognize a verified implementation submission %s", (prompt) => {
    expect(parse(runHook({ hook_event_name: "UserPromptSubmit", prompt, session_id: "session-current" }))).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining("directions/approve-plan.md") } });
  });

  it("should deliver successful Claude plan approval context", () => {
    expect(parse(runHook({ hook_event_name: "PostToolUse", tool_name: "ExitPlanMode", session_id: "claude-session", tool_use_id: "toolu_exit", tool_response: { plan: "# Goal\nDeliver.", isAgent: false } }, "claude"))).toMatchObject({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: expect.stringContaining("directions/approve-plan.md") } });
  });

  it("should ignore Claude teammate plans still awaiting leader approval", () => {
    expect(runHook({ hook_event_name: "PostToolUse", tool_name: "ExitPlanMode", tool_response: { plan: "# Goal\nDeliver.", isAgent: true, awaitingLeaderApproval: true, requestId: "pending" } }, "claude").stdout).toBe("");
  });

  it("should never treat Grok PlanReady as user approval", () => {
    expect(runHook({ hookEventName: "PostToolUse", toolName: "exit_plan_mode", toolResult: { plan: "# Goal\nDeliver." } }, "grok").stdout).toBe("");
  });

  it("should deliver a pending Grok approval exactly once to its session", () => withRoot((root) => {
    expect(runHook({ hookEventName: "UserPromptSubmit", sessionId: "approved", prompt: "Implement the plan." }, "grok", root).stdout).toBe("");
    expect(runHook({ hookEventName: "PreToolUse", sessionId: "other", toolName: "read_file" }, "grok", root).stdout).toBe("");
    expect(parse(runHook({ hookEventName: "PreToolUse", sessionId: "approved", toolName: "read_file" }, "grok", root))).toMatchObject({ decision: "deny", reason: expect.any(String) });
    expect(runHook({ hookEventName: "PreToolUse", sessionId: "approved", toolName: "read_file" }, "grok", root).stdout).toBe("");
  }));

  it("should clear Grok pending approval when a new ordinary prompt arrives", () => withRoot((root) => {
    runHook({ hookEventName: "UserPromptSubmit", sessionId: "approved", prompt: "Implement the plan." }, "grok", root);
    runHook({ hookEventName: "UserPromptSubmit", sessionId: "approved", prompt: "Explain the alternatives first." }, "grok", root);
    expect(runHook({ hookEventName: "PreToolUse", sessionId: "approved", toolName: "read_file" }, "grok", root).stdout).toBe("");
  }));

  it("should provide the Grok Stop fallback before any tool call", () => withRoot((root) => {
    runHook({ hookEventName: "UserPromptSubmit", sessionId: "approved", prompt: "Implement the plan." }, "grok", root);
    expect(parse(runHook({ hookEventName: "Stop", sessionId: "approved" }, "grok", root))).toMatchObject({ decision: "block", reason: expect.any(String) });
    expect(runHook({ hookEventName: "Stop", sessionId: "approved" }, "grok", root).stdout).toBe("");
  }));

  describe("approval records", () => {
    const WHO = { workId: "w", session: "claude-session" };
    const CODEX = { workId: "w", session: "s1" };
    const records = (root: string) => join(root, `essential-plan-approval-${process.getuid?.() ?? 0}`, "records");

    it("should record a plan-exit approval bound to the plan's content", () => withRoot((root) => {
      const plan = "The approved plan.\n\nSecond paragraph.";
      const source = sourceOf(runHook({ hook_event_name: "PostToolUse", tool_name: "ExitPlanMode", session_id: "claude-session", tool_use_id: "toolu_record", tool_response: { plan, isAgent: false } }, "claude", root));

      expect(checkApprovalSource(records(root), source, plan, WHO).status).toBe("bound");
      expect(checkApprovalSource(records(root), source, `${plan} changed`, WHO)).toMatchObject({ status: "refused" });
      expect(checkApprovalSource(records(root), `${source}x`, plan, WHO)).toMatchObject({ status: "refused" });
    }));

    it("should record a submitted plan's content from the prompt and a bare approval as source-only", () => withRoot((root) => {
      const plan = "Plan carried in the prompt.";
      const carried = sourceOf(runHook({ hook_event_name: "UserPromptSubmit", prompt: `Implement the following plan:\n\n${plan}`, session_id: "s1", turn_id: "t1" }, "codex", root));
      const bare = sourceOf(runHook({ hook_event_name: "UserPromptSubmit", prompt: "Implement the plan.", session_id: "s1", turn_id: "t2" }, "codex", root));

      expect(checkApprovalSource(records(root), carried, plan, CODEX).status).toBe("bound");
      expect(checkApprovalSource(records(root), carried, "another plan", CODEX)).toMatchObject({ status: "refused" });
      expect(checkApprovalSource(records(root), bare, "any plan", CODEX)).toMatchObject({ status: "bound", note: expect.stringContaining("not this plan's content") });
    }));

    it("should save a Claude approval whose prompt carries no message identity, and refuse a fabricated or reused source", { timeout: 30_000 }, () => withRoot((root) => {
      const plan = approvedPlan();
      const sandbox = pristineSandbox();
      const transcript = join(root, "transcript.jsonl");

      rmSync(join(sandbox.work, "lease.json"));
      mkdirSync(join(sandbox.work, "state"), { recursive: true });
      writeFileSync(join(sandbox.work, "state/journal.mdcx"), example("journal").replaceAll("atlas-billing", "approved-hook"));
      writeFileSync(transcript, [{ type: "user", message: { content: "Plan the hook." } }, { type: "assistant", message: { content: [{ type: "text", text: plan }] } }].map((entry) => JSON.stringify(entry)).join("\n"));

      const source = sourceOf(runHook({ hook_event_name: "UserPromptSubmit", prompt: "approve, skip both cut items", session_id: "session-a", transcript_path: transcript }, "claude", root));
      const session = newStreamSession(join(sandbox.work, "../.."), { runtime: "session-a", caller: { role: "main" } });
      const deps = { approvals: records(root), helper: { cwd: sandbox.root, env: { HOME: sandbox.home } } };
      const fabricated = source.replace(/[0-9a-f]{32}/, "0".repeat(32));

      expect(stateStream(session, { action: "approve-plan", stream: "approved-hook", plan, source: fabricated }, deps)).toMatchObject({ status: "refused", text: expect.stringContaining("no approval record") });
      expect(stateStream(session, { action: "approve-plan", stream: "approved-hook", plan, source }, deps)).toMatchObject({ status: "ok" });
      expect(checkApprovalSource(records(root), source, plan, { workId: "another-stream", session: "session-a" })).toMatchObject({ status: "refused", reason: expect.stringContaining("already consumed by stream approved-hook") });
    }));

    it("should refuse another session, then bind the record to the first stream that consumed it", () => withRoot((root) => {
      const plan = "Plan carried in the prompt.";
      const source = sourceOf(runHook({ hook_event_name: "UserPromptSubmit", prompt: `Implement the following plan:\n\n${plan}`, session_id: "s1", turn_id: "t3" }, "codex", root));

      expect(checkApprovalSource(records(root), source, plan, { workId: "a", session: "s2" })).toMatchObject({ status: "refused", reason: expect.stringContaining("another session") });
      expect(checkApprovalSource(records(root), source, plan, { workId: "a", session: "s1" }).status).toBe("bound");
      expect(consumeApproval(records(root), source, "a")).toBeUndefined();
      expect(checkApprovalSource(records(root), source, plan, { workId: "a", session: "s1" }).status).toBe("bound");
      expect(checkApprovalSource(records(root), source, plan, { workId: "b", session: "s1" })).toMatchObject({ status: "refused", reason: expect.stringContaining("already consumed by stream a") });
    }));
  });
});
