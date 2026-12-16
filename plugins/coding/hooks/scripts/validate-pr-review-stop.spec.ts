import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { classifyReviewStop, findUnreviewedCreation } from "./validate-pr-review-stop.ts";

import type { SpawnSyncReturns } from "node:child_process";

import type { StopEvent } from "./validate-pr-review-stop.ts";

const pluginRoot = resolve(import.meta.dirname, "../..");
const sessionId = "0f1e2d3c-session";

// Claude records, shaped as real Claude Code transcript lines
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const toolResult = (id: string, isError = false) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, ...(isError ? { is_error: true } : {}), content: "https://github.com/acme/app/pull/7" }] } });
const bash = (id: string, command: string) => toolUse(id, "Bash", { command });
const create = bash("toolu_create", "bun /plugins/coding/scripts/gh-pr-create.ts --draft --title 'fix: x' --body-file /tmp/body.md");
const created = toolResult("toolu_create");
const critic = (id = "toolu_review", name?: string) =>
  toolUse(id, "Agent", { subagent_type: "code-quality-critic", prompt: "review", run_in_background: true, ...(name === undefined ? {} : { name }) });
const dispatched = (id: string, agentId: string) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: `Review done.\nagentId: ${agentId} (use SendMessage to continue)` }] }] } });
const message = (id: string, to: string) => toolUse(id, "SendMessage", { to, message: "Recheck the published fix." });
const userPrompt = (text: string) => ({ type: "user", message: { role: "user", content: text } });

// Codex records, shaped as Codex rollout lines
const codexCall = (callId: string, name: string, args: Record<string, unknown>, namespace?: string) => ({
  type: "response_item",
  payload: { type: "function_call", name, ...(namespace === undefined ? {} : { namespace }), arguments: JSON.stringify(args), call_id: callId },
});
const codexOutput = (callId: string, output: unknown) => ({ type: "response_item", payload: { type: "function_call_output", call_id: callId, output } });
const codexExec = (callId: string, cmd: string) => codexCall(callId, "exec_command", { cmd, workdir: "/work/app" });
const codexExited = (callId: string, code = 0) => codexOutput(callId, `Chunk ID: 4f2a\nWall time: 1.2034 seconds\nProcess exited with code ${code}\nOriginal token count: 9\nOutput:\nhttps://github.com/acme/app/pull/7\n`);
const codexTyped = (text: string) => ({ type: "event_msg", payload: { type: "user_message", message: text, images: [] } });
const codexInjected = (text: string) => ({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
const codexCritic = (callId = "call_review") => codexCall(callId, "spawn_agent", { agent_type: "code-quality-critic", message: "review", task_name: "reviewer" });
const codexCreate = codexExec("call_create", "gh pr create --draft --fill");
const codexCreated = codexExited("call_create");

// the scan's results for a creation whose review has not started, or started without reaching the pull request
const unstarted = (id: string) => ({ id, stage: "unstarted" });
const unpublished = (id: string) => ({ id, stage: "unpublished" });
const publish = bash("toolu_p", "bun run /plugins/coding/skills/pr/scripts/review-publication.ts publish --approval /tmp/a.json");

/**
 * creates a temporary directory that is removed when the current test finishes
 * @returns the directory
 */
function createRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pr-review-stop-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * writes a JSONL transcript
 * @param records the transcript records, in order
 * @returns the transcript path
 */
function transcript(records: readonly unknown[]): string {
  const path = join(createRoot(), "main.jsonl");
  writeFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
  return path;
}

/**
 * builds a Claude Stop event
 * @param overrides the fields under test
 * @returns the event
 */
function stop(overrides: Partial<StopEvent>): StopEvent {
  return { harness: "claude", transcriptPath: undefined, sessionId, isContinuation: false, ...overrides };
}

describe("fn:findUnreviewedCreation", () => {
  it("should report a creation that no review start follows", async () => {
    await expect(findUnreviewedCreation(transcript([create, created]))).resolves.toEqual(unstarted("toolu_create"));
  });

  it.each([
    ["gh pr create", "gh pr create --draft --fill"],
    ["gh's alias behind a repository flag", "gh -R acme/app pr new --draft --fill"],
    ["a stack submission", "gh stack submit --draft"],
  ])("should count %s", async (_label, command) => {
    await expect(findUnreviewedCreation(transcript([bash("toolu_c", command), toolResult("toolu_c")]))).resolves.toEqual(unstarted("toolu_c"));
  });

  it("should count the T3 Code create tool under any server key", async () => {
    const path = transcript([toolUse("toolu_m", "mcp__t3__pull_request_create", { title: "t", draft: true }), toolResult("toolu_m")]);
    await expect(findUnreviewedCreation(path)).resolves.toEqual(unstarted("toolu_m"));
  });

  it.each([
    ["a creation the harness refused", [create, toolResult("toolu_create", true)]],
    ["a creation whose result is not recorded", [create]],
    ["a command that only mentions a creation", [bash("toolu_m", "jj describe -m \"$(cat <<'EOF'\ngh pr create notes\nEOF\n)\""), toolResult("toolu_m")]],
    ["usage of the create command", [bash("toolu_h", "gh pr create --help"), toolResult("toolu_h")]],
    ["a merge", [bash("toolu_g", "gh pr merge 7 --squash"), toolResult("toolu_g")]],
    ["a stack link, which mostly repairs grouping and bases", [bash("toolu_l", "gh stack link --base main --remote origin feat/a feat/b"), toolResult("toolu_l")]],
  ])("should ignore %s", async (_label, records) => {
    await expect(findUnreviewedCreation(transcript(records))).resolves.toBeUndefined();
  });

  it.each([
    ["publishing a review", publish],
    ["updating a published review", bash("toolu_u", "bun run /plugins/coding/skills/pr/scripts/review-publication.ts update --approval /tmp/a.json --review-id 9")],
    ["marking the pull request ready", bash("toolu_r", "bun /plugins/coding/scripts/gh-pr-ready.ts 7 --repo github.com/acme/app")],
    ["posting a direction review's comment", bash("toolu_c", "bun /plugins/coding/scripts/gh-pr-comment.ts 7 --repo github.com/acme/app --body-file /tmp/direction.md")],
  ])("should clear a creation once %s follows it", async (_label, review) => {
    await expect(findUnreviewedCreation(transcript([create, created, review]))).resolves.toBeUndefined();
  });

  it.each([
    ["dispatching the reviewer", critic()],
    ["dispatching the namespaced reviewer", toolUse("toolu_review", "Task", { subagent_type: "coding:code-quality-critic:base", prompt: "review" })],
    ["loading the direction-review skill", toolUse("toolu_s", "Skill", { skill: "coding:review-code", args: "direction-review" })],
    ["approving an assessment", bash("toolu_a", "bun run /plugins/coding/skills/pr/scripts/review-publication.ts approve --assessment /tmp/a.json > /tmp/approval.json")],
    ["a dry run of the publication", bash("toolu_d", "bun run /plugins/coding/skills/pr/scripts/review-publication.ts publish --dry-run --approval /tmp/a.json")],
  ])("should report a creation as unpublished once only %s follows it", async (_label, review) => {
    await expect(findUnreviewedCreation(transcript([create, created, review]))).resolves.toEqual(unpublished("toolu_create"));
  });

  it("should not take returning a pull request to draft for a review", async () => {
    const undo = bash("toolu_u", "bun /plugins/coding/scripts/gh-pr-ready.ts 7 --undo");
    await expect(findUnreviewedCreation(transcript([create, created, undo]))).resolves.toEqual(unstarted("toolu_create"));
  });

  it("should clear a reviewed creation once its review is published", async () => {
    const path = transcript([create, created, critic(), dispatched("toolu_review", "a2d5a1d3aba3"), message("toolu_send", "a2d5a1d3aba3"), publish]);
    await expect(findUnreviewedCreation(path)).resolves.toBeUndefined();
  });

  it("should report a creation that follows a published review", async () => {
    const second = [bash("toolu_second", "gh pr create --draft --fill"), toolResult("toolu_second")];
    await expect(findUnreviewedCreation(transcript([create, created, critic(), publish, ...second]))).resolves.toEqual(unstarted("toolu_second"));
  });

  it("should not take a search that only names a review step for the step", async () => {
    const search = bash("toolu_q", "grep -n 'gh-pr-ready.ts' /plugins/coding/skills/pr/directions/create-update.md");
    await expect(findUnreviewedCreation(transcript([create, created, search, toolResult("toolu_q")]))).resolves.toEqual(unstarted("toolu_create"));
  });

  it("should report a creation that only an earlier review precedes", async () => {
    await expect(findUnreviewedCreation(transcript([critic("toolu_early"), toolResult("toolu_early"), create, created]))).resolves.toEqual(unstarted("toolu_create"));
  });

  it.each([
    ["its name", critic("toolu_early", "eli-critic-pr7"), toolResult("toolu_early"), "eli-critic-pr7"],
    ["its name and reference", critic("toolu_early", "eli-critic-pr7"), toolResult("toolu_early"), "eli-critic-pr7 [3fa9c1]"],
    ["the agent id its dispatch reported", critic("toolu_early"), dispatched("toolu_early", "a2d5a1d3aba3"), "a2d5a1d3aba3"],
  ])("should start a creation's review once an earlier reviewer is continued by %s", async (_label, dispatch, result, to) => {
    await expect(findUnreviewedCreation(transcript([dispatch, result, create, created, message("toolu_send", to)]))).resolves.toEqual(unpublished("toolu_create"));
  });

  it("should not take a message to another agent for a review", async () => {
    const path = transcript([critic("toolu_early", "eli-critic-pr7"), toolResult("toolu_early"), create, created, message("toolu_send", "leo-engineer-pr7")]);
    await expect(findUnreviewedCreation(path)).resolves.toEqual(unstarted("toolu_create"));
  });

  it("should start the review of a creation dispatched beside its reviewer in one message", async () => {
    const both = { type: "assistant", message: { role: "assistant", content: [create.message.content[0], critic().message.content[0]] } };
    await expect(findUnreviewedCreation(transcript([both, created]))).resolves.toEqual(unpublished("toolu_create"));
  });

  it("should report the newest creation when an earlier one is under review", async () => {
    const second = [bash("toolu_second", "gh pr create --draft --fill"), toolResult("toolu_second")];
    await expect(findUnreviewedCreation(transcript([create, created, critic(), ...second]))).resolves.toEqual(unstarted("toolu_second"));
  });

  it("should honour an opt-out the user typed for the creations it precedes", async () => {
    await expect(findUnreviewedCreation(transcript([userPrompt("/coding:pr create --no-review"), create, created, userPrompt("thanks")]))).resolves.toBeUndefined();
  });

  it("should not carry an opt-out past the user's next message", async () => {
    const second = [bash("toolu_second", "gh pr create --draft --fill"), toolResult("toolu_second")];
    const path = transcript([userPrompt("/coding:pr create --no-review"), create, created, userPrompt("now open the next one"), ...second]);
    await expect(findUnreviewedCreation(path)).resolves.toEqual(unstarted("toolu_second"));
  });

  it("should not apply an opt-out to a creation that precedes it", async () => {
    await expect(findUnreviewedCreation(transcript([create, created, userPrompt("leave it with --no-review")]))).resolves.toEqual(unstarted("toolu_create"));
  });

  it("should keep an opt-out across a background task notification", async () => {
    const notification = { type: "user", origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification>done</task-notification>" } };
    const path = transcript([userPrompt("/coding:pr create --no-review"), notification, create, created]);
    await expect(findUnreviewedCreation(path)).resolves.toBeUndefined();
  });

  it.each([
    ["a background task notification", { type: "user", origin: { kind: "task-notification" }, message: { role: "user", content: "<result>ran with --no-review</result>" } }],
    ["a tool result", { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_x", content: "use --no-review" }] } }],
    ["a sidechain prompt", { type: "user", isSidechain: true, message: { role: "user", content: "create it with --no-review" } }],
    ["a loaded skill's text", { type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: "/coding:pr create [--no-review]" }] } }],
    ["a compaction summary", { type: "user", isCompactSummary: true, message: { role: "user", content: "The user never asked for --no-review." } }],
    ["an agent's own call", bash("toolu_n", "echo --no-review")],
  ])("should not take an opt-out from %s", async (_label, record) => {
    await expect(findUnreviewedCreation(transcript([record, create, created]))).resolves.toEqual(unstarted("toolu_create"));
  });

  it("should skip a partly flushed final line", async () => {
    const path = transcript([create, created]);
    writeFileSync(path, `${readFileSync(path, "utf8")}{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Agent","input":{"subagent_type":"code-quality-critic"`, { flag: "w" });
    await expect(findUnreviewedCreation(path)).resolves.toEqual(unstarted("toolu_create"));
  });

  it("should throw when the harness supplies no transcript", async () => {
    await expect(findUnreviewedCreation(undefined)).rejects.toThrow("no transcript path");
  });
});

describe("fn:findUnreviewedCreation for a Codex rollout", () => {
  it("should report a creation that no review start follows", async () => {
    await expect(findUnreviewedCreation(transcript([codexCreate, codexCreated]), "codex")).resolves.toEqual(unstarted("call_create"));
  });

  it.each([
    ["a `shell` login-shell call", [codexCall("call_c", "shell", { command: ["bash", "-lc", "gh pr create --fill"] }), codexOutput("call_c", JSON.stringify({ output: "https://github.com/acme/app/pull/7", metadata: { exit_code: 0, duration_seconds: 1.1 } }))]],
    ["a `shell_command` call", [codexCall("call_c", "shell_command", { command: "gh stack submit" }), codexOutput("call_c", "Exit code: 0\nWall time: 2.1 seconds\nOutput:\nsubmitted\n")]],
    ["the coding drop-in", [codexExec("call_c", "bun /plugins/coding/scripts/gh-pr-create.ts --draft --body-file /tmp/body.md"), codexExited("call_c")]],
    ["T3 Code's tool under a qualified name", [codexCall("call_c", "mcp__t3_code__pull_request_create", { title: "fix: x" }), codexOutput("call_c", "{\"number\":7}")]],
    ["T3 Code's tool under a separate namespace", [codexCall("call_c", "pull_request_create", { title: "fix: x" }, "mcp__t3_code__"), codexOutput("call_c", [{ type: "input_text", text: "{\"number\":7}" }])]],
  ])("should report a creation through %s", async (_label, records) => {
    await expect(findUnreviewedCreation(transcript(records), "codex")).resolves.toEqual(unstarted("call_c"));
  });

  it.each([
    ["a creation that exited with an error", [codexCreate, codexExited("call_create", 1)]],
    ["a creation a hook refused, whose output reports no status", [codexCreate, codexOutput("call_create", "Pull-request publication refused: load coding:pr first.")]],
    ["a creation with no output yet", [codexCreate]],
    ["a tool creation whose result is an error", [codexCall("call_create", "mcp__t3_code__pull_request_create", {}), codexOutput("call_create", "{\"isError\":true}")]],
    ["a search that only names the command", [codexExec("call_create", "grep -rn 'gh pr view' docs"), codexExited("call_create")]],
  ])("should ignore %s", async (_label, records) => {
    await expect(findUnreviewedCreation(transcript(records), "codex")).resolves.toBeUndefined();
  });

  it.each([
    ["spawning the reviewer", [codexCritic()]],
    ["spawning the reviewer in the multi-agent namespace", [codexCall("call_review", "spawn_agent", { agent_type: "code-quality-critic", message: "review" }, "multi_agent_v1")]],
    ["loading the direction-review skill", [codexInjected("<skill>\n<name>coding:review-code</name>\n<path>/plugins/coding/skills/review-code/SKILL.md</path>\n# Review\n</skill>")]],
    ["reading the direction-review skill", [codexExec("call_r", "cat /plugins/coding/skills/review-code/SKILL.md")]],
  ])("should report a creation as unpublished after %s alone", async (_label, records) => {
    await expect(findUnreviewedCreation(transcript([codexCreate, codexCreated, ...records]), "codex")).resolves.toEqual(unpublished("call_create"));
  });

  it.each([
    ["publishing a review", [codexExec("call_r", "bun /plugins/coding/skills/pr/scripts/review-publication.ts publish --approval /tmp/a.json")]],
    ["marking it ready", [codexExec("call_r", "bun /plugins/coding/scripts/gh-pr-ready.ts 7")]],
    ["posting a direction review's comment", [codexExec("call_r", "bun /plugins/coding/scripts/gh-pr-comment.ts 7 --body-file /tmp/direction.md")]],
  ])("should accept %s after the creation", async (_label, records) => {
    await expect(findUnreviewedCreation(transcript([codexCreate, codexCreated, ...records]), "codex")).resolves.toBeUndefined();
  });

  it.each([
    ["the agent id a spawn reported", codexCall("call_m", "send_input", { target: "019a7c2e-agent", message: "recheck" }, "multi_agent_v1")],
    ["its task name", codexCall("call_m", "send_message", { target: "reviewer", message: "recheck" })],
    ["its task name through a follow-up", codexCall("call_m", "followup_task", { target: "reviewer", message: "recheck" })],
    ["the agent path a spawn reported", codexCall("call_m", "send_message", { target: "/root/reviewer-2", message: "recheck" })],
  ])("should start the review by continuing an earlier reviewer by %s", async (_label, continuation) => {
    const spawned = codexOutput("call_review", JSON.stringify({ agent_id: "019a7c2e-agent", task_name: "/root/reviewer-2", nickname: "Marcus" }));
    await expect(findUnreviewedCreation(transcript([codexCritic(), spawned, codexCreate, codexCreated, continuation]), "codex")).resolves.toEqual(unpublished("call_create"));
  });

  it.each([
    ["spawning another agent", codexCall("call_x", "spawn_agent", { agent_type: "explorer", message: "look" })],
    ["messaging an agent that is not a reviewer", codexCall("call_x", "send_input", { target: "019a7c2e-other", message: "go" })],
    ["a search that only names a review script", codexExec("call_x", "grep -rn review-publication.ts plugins")],
  ])("should not take %s as a review start", async (_label, record) => {
    await expect(findUnreviewedCreation(transcript([codexCreate, codexCreated, record]), "codex")).resolves.toEqual(unstarted("call_create"));
  });

  it("should honour an opt-out the user typed for the creations it precedes", async () => {
    await expect(findUnreviewedCreation(transcript([codexTyped("$coding:pr create --no-review"), codexCreate, codexCreated]), "codex")).resolves.toBeUndefined();
  });

  it("should not carry an opt-out past the user's next message", async () => {
    const path = transcript([codexTyped("$coding:pr create --no-review"), codexTyped("now open the next one"), codexCreate, codexCreated]);
    await expect(findUnreviewedCreation(path, "codex")).resolves.toEqual(unstarted("call_create"));
  });

  it.each([
    ["an injected instruction", codexInjected("# AGENTS.md instructions\nCreate with --no-review only when asked.")],
    ["a call's output", codexOutput("call_x", "use --no-review")],
  ])("should not take an opt-out from %s", async (_label, record) => {
    await expect(findUnreviewedCreation(transcript([record, codexCreate, codexCreated]), "codex")).resolves.toEqual(unstarted("call_create"));
  });
});

describe("fn:classifyReviewStop", () => {
  it("should block an unreviewed creation once, then let the turn end", async () => {
    const holdDir = createRoot();
    const event = stop({ transcriptPath: transcript([create, created]) });
    const first = await classifyReviewStop(event, pluginRoot, holdDir);
    expect(first).toEqual({ action: "block", reason: expect.stringContaining(join(pluginRoot, "skills/pr/directions/review-loop.md")) });
    await expect(classifyReviewStop(event, pluginRoot, holdDir)).resolves.toEqual({ action: "allow" });
  });

  it("should block a creation whose started review was never published once, apart from its unstarted hold", async () => {
    const holdDir = createRoot();
    await classifyReviewStop(stop({ transcriptPath: transcript([create, created]) }), pluginRoot, holdDir);
    const event = stop({ transcriptPath: transcript([create, created, critic(), dispatched("toolu_review", "a2d5a1d3aba3")]) });
    const first = await classifyReviewStop(event, pluginRoot, holdDir);
    expect(first).toEqual({ action: "block", reason: expect.stringContaining(join(pluginRoot, "skills/pr/directions/review-publishing.md")) });
    expect((first as { reason: string }).reason).not.toContain("--no-review");
    await expect(classifyReviewStop(event, pluginRoot, holdDir)).resolves.toEqual({ action: "allow" });
  });

  it("should hold each session's creation separately", async () => {
    const holdDir = createRoot();
    const path = transcript([create, created]);
    await classifyReviewStop(stop({ transcriptPath: path }), pluginRoot, holdDir);
    await expect(classifyReviewStop(stop({ transcriptPath: path, sessionId: "other" }), pluginRoot, holdDir)).resolves.toMatchObject({ action: "block" });
  });

  it("should block a Codex session's unreviewed creation", async () => {
    const event = stop({ harness: "codex", transcriptPath: transcript([codexCreate, codexCreated]) });
    await expect(classifyReviewStop(event, pluginRoot, createRoot())).resolves.toMatchObject({ action: "block" });
  });

  it("should never spell the opt-out flag in its reason", async () => {
    const decision = await classifyReviewStop(stop({ transcriptPath: transcript([create, created]) }), pluginRoot, createRoot());
    expect(decision).toMatchObject({ action: "block" });
    expect((decision as { reason: string }).reason).not.toContain("--no-review");
  });

  it("should let a Codex session that keeps no transcript end quietly", async () => {
    await expect(classifyReviewStop(stop({ harness: "codex", transcriptPath: undefined }), pluginRoot, createRoot())).resolves.toEqual({ action: "allow" });
  });

  it.each([
    ["a continuation a Stop hook requested", { isContinuation: true }],
    ["Grok Build", { harness: "grok" as const }],
  ])("should allow %s", async (_label, overrides) => {
    const event = stop({ transcriptPath: transcript([create, created]), ...overrides });
    await expect(classifyReviewStop(event, pluginRoot, createRoot())).resolves.toEqual({ action: "allow" });
  });

  it("should warn without blocking when the transcript cannot be read", async () => {
    const event = stop({ transcriptPath: createRoot() });
    await expect(classifyReviewStop(event, pluginRoot, createRoot())).resolves.toEqual({ action: "warn", message: expect.stringContaining("is not a file") });
  });
});

describe("native hook registration", () => {
  it("should block from its Claude registration, reading camel-case fields", () => {
    const input = { transcriptPath: transcript([create, created]), sessionId: `${sessionId}-${Date.now()}`, stopHookActive: false };
    const result = runNativeHook(JSON.stringify(input), { CLAUDE_PLUGIN_ROOT: pluginRoot, TMPDIR: createRoot() });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ decision: "block", reason: expect.stringContaining("has not started its AI review") });
  });

  it("should block from its Codex registration, reading the rollout", () => {
    const input = { transcript_path: transcript([codexCreate, codexCreated]), session_id: `${sessionId}-${Date.now()}`, turn_id: "turn-1", stop_hook_active: false };
    const result = runNativeHook(JSON.stringify(input), { PLUGIN_ROOT: pluginRoot, CLAUDE_PLUGIN_ROOT: "/stale-claude", TMPDIR: createRoot() });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ decision: "block", reason: expect.stringContaining("has not started its AI review") });
  });

  it("should stay silent under Codex when the session keeps no transcript", () => {
    const input = { transcript_path: null, session_id: sessionId, turn_id: "turn-1", stop_hook_active: false };
    const result = runNativeHook(JSON.stringify(input), { PLUGIN_ROOT: pluginRoot, TMPDIR: createRoot() });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("should stay silent under Grok Build", () => {
    const input = { transcriptPath: transcript([create, created]), sessionId, stopHookActive: false };
    const result = runNativeHook(JSON.stringify(input), { GROK_PLUGIN_ROOT: pluginRoot, CLAUDE_PLUGIN_ROOT: pluginRoot, TMPDIR: createRoot() });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("should show a message rather than block on input that is not JSON", () => {
    const result = runNativeHook("not json", { CLAUDE_PLUGIN_ROOT: pluginRoot, TMPDIR: createRoot() });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ systemMessage: expect.stringContaining("review check is unavailable") });
  });

  it("should exit without blocking when the registration points to an unavailable hook", () => {
    const result = runNativeHook("{}", { CLAUDE_PLUGIN_ROOT: createRoot() });
    // any status but 2 is a non-blocking error to a Stop hook
    expect(result.status).not.toBe(2);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe("");
  });
});

/**
 * runs the Stop command the coding plugin registers natively
 * @param input the hook input
 * @param env the plugin-root variables and temporary directory of the simulated harness
 * @returns the process result
 */
function runNativeHook(input: string, env: Readonly<Record<string, string>>): SpawnSyncReturns<string> {
  const manifest = JSON.parse(readFileSync(join(pluginRoot, "hooks/hooks.json"), "utf8")) as {
    hooks: { Stop: Array<{ hooks: Array<{ command: string }> }> };
  };
  const command = manifest.hooks.Stop.flatMap((group) => group.hooks)
    .map((hook) => hook.command)
    .find((candidate) => candidate.includes("/hooks/scripts/validate-pr-review-stop"));
  if (command === undefined) throw new Error("missing native review-stop command");
  return spawnSync("bash", ["-c", command], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: "", GROK_PLUGIN_ROOT: "", PLUGIN_ROOT: "", ...env },
    input,
  });
}
