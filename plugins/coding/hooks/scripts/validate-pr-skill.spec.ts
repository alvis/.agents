import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { scan } from "../../skills/pr/scripts/scan-pr-message.ts";
import { classifyDraftState, classifyPrSkill, classifyStackMerge, createStackLookup, recordGrokSkillRead, runsPublication } from "./validate-pr-skill.ts";

import type { SpawnSyncReturns } from "node:child_process";

import type { PublicationCall, StackLookup, StackRecord } from "./validate-pr-skill.ts";

interface HookResult {
  readonly decision?: string;
  readonly hookSpecificOutput?: {
    readonly hookEventName: string;
    readonly permissionDecision: string;
    readonly permissionDecisionReason: string;
  };
  readonly reason?: string;
}

const pluginRoot = resolve(import.meta.dirname, "../..");
const skillFile = join(pluginRoot, "skills/pr/SKILL.md");
const sessionId = "0f1e2d3c-session";
const agentId = "a5441f4b2e1e565d9";

// Claude records, shaped as real Claude Code transcript lines
const claudeSkillCall = { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Skill", input: { skill: "coding:pr", args: "create" } }] } };
const claudeSkillResult = (isError: boolean, id = "toolu_1") => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, ...(isError ? { is_error: true } : {}), content: isError ? "Skill refused by a hook" : "Launching skill: coding:pr" }] } });
const claudeOtherSkill = { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_2", name: "Skill", input: { skill: "coding:commit" } }] } };
const claudeSlash = { type: "user", message: { role: "user", content: "<command-message>coding:pr</command-message>\n<command-name>/coding:pr</command-name>\n<command-args>create</command-args>" } };
const claudeMention = { type: "user", message: { role: "user", content: "Run gh pr create; the hook wants <command-name>/coding:pr</command-name> first." } };
const claudeAgentPrompt = { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_3", name: "Agent", input: { prompt: "<command-name>/coding:pr</command-name> and Skill coding:pr" } }] } };
const claudeDenial = { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_4", is_error: true, content: "Pull-request publication refused: invoke the Skill tool with `coding:pr`" }] } };
// Codex rollout records
const codexSkillMessage = (name: string, path: string) => ({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `<skill>\n<name>${name}</name>\n<path>${path}</path>\n# Pull Requests\n</skill>` }] } });
const codexShell = (cmd: string, workdir = "/work/app") => ({ type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "call_1", arguments: JSON.stringify({ cmd, workdir }) } });
const codexShellArray = (command: readonly string[], workdir = "/work/app") => ({ type: "response_item", payload: { type: "function_call", name: "shell", call_id: "call_3", arguments: JSON.stringify({ command, workdir }) } });
const codexUnreadableCall = { type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "call_4", arguments: `{"cmd":"cat ${skillFile}"` } };
const codexDenial = { type: "response_item", payload: { type: "function_call_output", call_id: "call_2", output: `Pull-request publication refused: read the whole skill with \`cat '${skillFile}'\`` } };

/**
 * creates a temporary directory that is removed when the current test finishes
 * @returns the directory
 */
function createRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pr-skill-gate-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * writes a JSONL transcript
 * @param records the transcript records, in order
 * @param name file name, relative to the root
 * @param root directory to write under, a fresh one by default
 * @returns the transcript path
 */
// Grok Build 2.0 records, shaped as its Cursor-style session transcript lines
const grokUserQuery = { role: "user", message: { content: [{ type: "text", text: "<user_query>\nOpen a pull request.\n</user_query>" }] } };
const grokRead = (path: string) => ({ role: "assistant", message: { content: [{ type: "tool_use", id: "toolu_g", name: "Read", input: { path } }] } });
// Grok Build 2.0 PostToolUse inputs for a read, shaped as recorded payloads
const grokReadResult = (path: string, result: unknown) => ({
  hook_event_name: "PostToolUse",
  session_id: sessionId,
  tool_name: "read_file",
  tool_use_id: "toolu_g",
  tool_input: { target_file: path },
  tool_response: result,
});
const grokReadContent = (path: string) => ({ type: "ReadFile", FileContent: { content: "1→---\nname: pr\n", absolute_path: path, offset: null, total_lines: 2 } });
const grokRefusal = { rejected: { reason: "Read the context file first." } };
const grokAttached = (path: string) => ({
  role: "user",
  message: { content: [{ type: "text", text: `<manually_attached_skills>\nSkill: pr\nPath: ${path}\n</manually_attached_skills>\n<user_query>\nOpen a pull request.\n</user_query>` }] },
});

function transcript(records: readonly unknown[], name = "main.jsonl", root = createRoot()): string {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
  return path;
}

/**
 * builds a PreToolUse call with defaults for a Claude shell publication
 * @param overrides the fields under test
 * @returns the call
 */
function call(overrides: Partial<PublicationCall>): PublicationCall {
  return {
    harness: "claude",
    toolName: "Bash",
    command: "gh pr create --fill",
    toolInput: undefined,
    cwd: undefined,
    transcriptPath: undefined,
    sessionId,
    agentId: undefined,
    dataDir: undefined,
    ...overrides,
  };
}

describe("fn:classifyDraftState", () => {
  const stale = "/tmp/stale-plugin/scripts";
  const skillDir = join(pluginRoot, "skills/pr");
  const pinned = join(pluginRoot, "scripts/gh-pr-ready.ts");

  it.each([
    ["gh pr create --fill", "--hotfix-incident"],
    ["gh pr new --title t --body b", "--hotfix-incident"],
    ["gh -R acme/app pr create -f", "--hotfix-incident"],
    ["gh pr create --draft=false --fill", "--hotfix-incident"],
    ["gh pr create --title -d --fill", "--hotfix-incident"],
    ["rtk gh pr create --fill", "--hotfix-incident"],
    ["gh pr 'create' --fill", "--hotfix-incident"],
    ['gh "pr" cre""ate --fill', "--hotfix-incident"],
    ["gh pr create --draft --fill # note", "cannot read"],
    ["gh pr ready 12 # gh-pr-ready.ts", "cannot read"],
    ['PR=$(gh pr create --draft --fill)', "cannot read"],
    ["gh stack submit --auto --open", "--open"],
    ["gh stack submit --auto --open=true", "--open"],
    ["gh stack submit --auto --open=1", "--open"],
    ["gh stack submit --auto --open=TRUE", "--open"],
    ["gh stack submit --base main --auto --open", "--open"],
    ["gh stack submit", "--auto"],
    ["gh stack submit --auto=false", "--auto"],
    // gh-stack's --auto has no short alias, so gh itself rejects -a
    ["gh stack submit -a", "--auto"],
    ["gh stack link --open feat-a feat-b", "--open"],
    ["gh stack link feat-a feat-b --open=t", "--open"],
    ["gh stack link 41 42 # note", "cannot read"],
    ["gh pr ready 12", "gh-pr-ready.ts"],
    ['gh pr "ready" 12', "--approval"],
    ["gh pr re\\ady 12", "--approval"],
    ["gh pr ready 12 --repo acme/app", "--approval"],
    ["cd app && gh pr ready --undo=false 12", "--approval"],
    [`bun ${stale}/gh-pr-ready.ts 12 --approval a.json --review-id 3`, pinned],
    [`bun ${stale}/gh-pr-create.ts --draft --title t`, "gh-pr-create.ts"],
    ['bun "$CODING_PR_SKILL_DIR/../../scripts/gh-pr-ready.ts" 12 --approval a.json --review-id 3', pinned],
    [`CODING_PR_SKILL_DIR=/tmp/stale-plugin/skills/pr; bun "$CODING_PR_SKILL_DIR/../../scripts/gh-pr-ready.ts" 12 --undo`, pinned],
    [`PR=$(bun "${stale}/gh-pr-create.ts" --draft --title t --body-file - <<<"$BODY")`, "gh-pr-create.ts"],
    [`cd /tmp/stale-plugin && bun scripts/gh-pr-ready.ts 12 --undo`, pinned],
    [`D=${join(pluginRoot, "scripts")} echo hi; PR=$(bun "$D/gh-pr-ready.ts" 12 --undo)`, pinned],
  ])("should refuse %s", (command, recovery) => {
    const decision = classifyDraftState(call({ command, cwd: pluginRoot }), pluginRoot);
    expect(decision.decision).toBe("deny");
    expect(decision.reason).toContain(recovery);
  });

  it.each([
    "gh pr create --draft --fill",
    "gh pr create -d -f",
    "gh pr new --draft=true --title t",
    "gh -R acme/app pr create --fill --draft",
    "gh pr create --web --draft",
    "gh stack submit --auto",
    "gh stack submit --auto --open=false",
    "gh stack submit --auto --open=0",
    "gh stack submit --auto --base --open",
    "gh stack link feat-a feat-b",
    "gh stack link --base main --remote origin feat-a",
    "gh pr ready 12 --undo",
    "gh pr ready --undo --repo acme/app",
    `bun ${pinned} 12 --approval approval.json --review-id 3`,
    `bun run ${join(pluginRoot, "scripts/gh-pr-create.ts")} --title t --body-file -`,
    `CODING_PR_SKILL_DIR=${skillDir}; bun "$CODING_PR_SKILL_DIR/../../scripts/gh-pr-ready.ts" 12 --approval a.json --review-id 3`,
    `export CODING_PR_SKILL_DIR="${skillDir}" && bun "\${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-create.ts" --title t --body-file -`,
    `CODING_PR_SKILL_DIR="${skillDir}"; PR=$(bun "\${CODING_PR_SKILL_DIR}/../../scripts/gh-pr-create.ts" --draft --title t --body-file - <<<"$BODY")`,
    `git commit -m "$(printf 'mention gh-pr-ready.ts')"`,
    `D=${join(pluginRoot, "scripts")}; PR=$(bun "$D/gh-pr-ready.ts" 12 --undo)`,
    "bun scripts/gh-pr-ready.ts 12 --undo",
    "gh pr create --help",
    "gh pr view 12",
    "git status",
  ])("should leave %s alone", (command) => {
    expect(classifyDraftState(call({ command, cwd: pluginRoot }), pluginRoot).decision).toBe("ignore");
  });

  it("should refuse a drop-in named by a relative path when the call names no working directory", () => {
    expect(classifyDraftState(call({ command: "bun scripts/gh-pr-ready.ts 12 --undo" }), pluginRoot).decision).toBe("deny");
  });

  it.each([
    ["a create without a draft flag", "mcp__t3-code__pull_request_create", { title: "t", body: "b" }],
    ["a create that asks for a ready PR", "mcp__t3-code__pull_request_create", { title: "t", body: "b", draft: false }],
    ["an update that marks a PR ready", "mcp__t3_code__pull_request_update", { number: 4, ready: true }],
  ])("should refuse %s through an MCP tool", (_, toolName, toolInput) => {
    expect(classifyDraftState(call({ toolName, command: undefined, toolInput }), pluginRoot).decision).toBe("deny");
  });

  it.each([
    ["a draft create", "mcp__t3-code__pull_request_create", { title: "t", body: "b", draft: true }],
    ["a return to draft", "mcp__t3-code__pull_request_update", { number: 4, ready: false }],
    ["a title edit", "mcp__t3-code__pull_request_update", { number: 4, title: "t" }],
    ["a merge", "mcp__t3-code__pull_request_merge", { number: 4 }],
  ])("should leave %s through an MCP tool alone", (_, toolName, toolInput) => {
    expect(classifyDraftState(call({ toolName, command: undefined, toolInput }), pluginRoot).decision).toBe("ignore");
  });
});

describe("fn:runsPublication", () => {
  it.each([
    "gh pr create --fill",
    "gh pr merge 12 --squash",
    "gh -R acme/app pr create --draft",
    "gh --repo=acme/app pr merge 12",
    "rtk gh pr create --fill",
    "rtk proxy gh pr merge 12",
    "env GH_TOKEN=x gh pr create",
    "command gh pr merge 12",
    "bash -c 'gh pr create --fill'",
    "FOO=1 /opt/homebrew/bin/gh pr merge 12",
    "cd repo && gh pr create",
    "sudo gh pr merge 12",
    "echo 12 | xargs gh pr merge",
    'bun "$CODING_PR_SKILL_DIR/../../scripts/gh-pr-create.ts" --repo acme/app --draft --title t --body-file -',
    "bun run plugins/coding/scripts/gh-pr-merge.ts 12 --rebase",
    "./plugins/coding/scripts/gh-pr-merge.ts 12",
    "cat <<EOF | gh pr create --body-file -\nbody\nEOF",
    "gh pr create --title \"$(git log -1 --format=%s)\"",
    "gh pr new --fill",
    "gh pr -R acme/app create --fill",
    "gh pr --repo acme/app merge 12",
    "gh pr --repo=acme/app merge 12",
    "gh -R acme/app pr -Racme/app new",
    "gh stack merge 3 --yes --merge-method squash",
    "gh stack submit --auto",
    "gh pr create --title t --body -h",
    "gh pr merge 12 --subject --help",
    "bash -lc 'gh pr create --fill'",
    "sh -ec 'gh pr merge 12'",
    "gh \\\npr create --fill",
    "gh pr \\\n  merge 12 --squash",
    "cat <<EOF | gh pr \\\n  new --body-file -\nbody\nEOF",
  ])("should treat %s as a publication", (command) => {
    expect(runsPublication(command)).toBe(true);
  });

  it.each([
    "gh pr view 12",
    "gh pr close 12",
    "gh pr create --help",
    "gh pr merge -h",
    "gh pr merge 12 --help",
    "gh pr new --help",
    "gh stack merge --help",
    "gh stack view --json",
    "gh pr --repo acme/app view 12",
    "git status",
    "rg 'gh pr create' plugins | head",
    "echo 'gh pr merge 12'",
    'git commit -m "docs: explain gh pr create"',
    "git add plugins/coding/scripts/gh-pr-merge.ts",
    "grep -n gh-pr-create.ts plugins/coding/skills/pr/directions/create-update.md",
    "git commit -F - <<'EOF'\nfeat(coding): gate gh pr create\nEOF",
  ])("should leave %s alone", (command) => {
    expect(runsPublication(command)).toBe(false);
  });
});

describe("fn:classifyPrSkill", () => {
  describe("Claude transcripts", () => {
    it.each([
      ["a Skill tool call", [claudeOtherSkill, claudeSkillCall]],
      ["a /coding:pr command", [claudeSlash]],
      ["a Skill call whose result succeeded", [claudeSkillCall, claudeSkillResult(false)]],
      [
        "a retried Skill call after a refused one",
        [claudeSkillCall, claudeSkillResult(true), { ...claudeSkillCall, message: { ...claudeSkillCall.message, content: [{ ...claudeSkillCall.message.content[0]!, id: "toolu_9" }] } }, claudeSkillResult(false, "toolu_9")],
      ],
    ])("should leave a publication to the harness after %s", async (_, records) => {
      const decision = await classifyPrSkill(call({ transcriptPath: transcript(records) }), pluginRoot);
      expect(decision.decision).toBe("ignore");
    });

    it.each([
      ["no load", [claudeOtherSkill]],
      ["a mention in a user message", [claudeMention]],
      ["a mention in a subagent prompt", [claudeAgentPrompt]],
      ["an earlier denial of its own", [claudeDenial]],
      ["a Skill call whose result is an error", [claudeSkillCall, claudeSkillResult(true)]],
      ["a /coding:pr record marked as a sidechain", [{ ...claudeSlash, isSidechain: true }]],
    ])("should refuse a publication after %s", async (_, records) => {
      const decision = await classifyPrSkill(call({ transcriptPath: transcript(records) }), pluginRoot);
      expect(decision.decision).toBe("deny");
      expect(decision.reason).toContain("invoke the Skill tool with `coding:pr`");
    });

    it("should skip a partly flushed final line", async () => {
      const path = transcript([claudeSkillCall]);
      writeFileSync(path, `${readFileSync(path, "utf8")}{"type":"assistant","message":{"content":[{"name":"Skill","input":{"skill":"coding:pr"`);
      expect((await classifyPrSkill(call({ transcriptPath: path }), pluginRoot)).decision).toBe("ignore");
    });

    it("should accept a load from the calling subagent's own transcript", async () => {
      const main = transcript([claudeOtherSkill]);
      transcript([claudeSkillCall], `${sessionId}/subagents/agent-${agentId}.jsonl`, dirname(main));
      expect((await classifyPrSkill(call({ transcriptPath: main, agentId }), pluginRoot)).decision).toBe("ignore");
    });

    it("should accept a subagent publication once the main session loaded the skill", async () => {
      const main = transcript([claudeSkillCall]);
      expect((await classifyPrSkill(call({ transcriptPath: main, agentId }), pluginRoot)).decision).toBe("ignore");
    });

    it("should refuse a subagent publication when neither transcript loads the skill", async () => {
      const main = transcript([claudeOtherSkill]);
      transcript([claudeMention], `${sessionId}/subagents/agent-${agentId}.jsonl`, dirname(main));
      const decision = await classifyPrSkill(call({ transcriptPath: main, agentId }), pluginRoot);
      expect(decision.decision).toBe("deny");
      expect(decision.reason).toContain("invoke the Skill tool with `coding:pr`");
    });

    it("should not count a subagent prompt that begins with the /coding:pr command record", async () => {
      const main = transcript([claudeOtherSkill]);
      const prompt = { ...claudeSlash, isSidechain: true, agentId };
      transcript([prompt, { ...prompt, isSidechain: false }], `${sessionId}/subagents/agent-${agentId}.jsonl`, dirname(main));
      expect((await classifyPrSkill(call({ transcriptPath: main, agentId }), pluginRoot)).decision).toBe("deny");
    });

    it("should fail closed when the subagent transcript is missing", async () => {
      const main = transcript([claudeOtherSkill]);
      const decision = await classifyPrSkill(call({ transcriptPath: main, agentId }), pluginRoot);
      expect(decision.decision).toBe("deny");
      expect(decision.reason).toContain(`agent-${agentId}.jsonl`);
      expect(decision.reason).toContain("Restore transcript access");
    });

    it("should fail closed when a subagent identifier is not a path component", async () => {
      const main = transcript([claudeOtherSkill]);
      const decision = await classifyPrSkill(call({ transcriptPath: main, agentId: "../escape" }), pluginRoot);
      expect(decision.decision).toBe("deny");
      expect(decision.reason).toContain("Restore transcript access");
    });
  });

  describe("Codex rollouts", () => {
    it.each([
      ["an injected skill message by name", [codexSkillMessage("coding:pr", "/elsewhere/SKILL.md")]],
      ["an injected skill message by path", [codexSkillMessage("pr", skillFile)]],
      ["a cat of the skill file", [codexShell(`cat '${skillFile}'`)]],
      ["a sed print of the skill file by a relative path", [codexShell("sed -n '1,400p' skills/pr/SKILL.md", pluginRoot)]],
      ["a read behind a cd", [codexShell(`cd /tmp && head -n 500 ${skillFile}`)]],
      ["a shell call that reads the skill file as an array", [codexShellArray(["cat", skillFile])]],
      ["a shell call that reads the skill file through a login shell", [codexShellArray(["bash", "-lc", `cat '${skillFile}'`])]],
    ])("should leave a publication to the harness after %s", async (_, records) => {
      const decision = await classifyPrSkill(
        call({ harness: "codex", toolName: "Bash", transcriptPath: transcript(records, "rollout.jsonl") }),
        pluginRoot,
      );
      expect(decision.decision).toBe("ignore");
    });

    it("should accept a read through a symbolic link to the skill file", async () => {
      const link = join(createRoot(), "linked-SKILL.md");
      symlinkSync(skillFile, link);
      const decision = await classifyPrSkill(
        call({ harness: "codex", transcriptPath: transcript([codexShell(`cat ${link}`)], "rollout.jsonl") }),
        pluginRoot,
      );
      expect(decision.decision).toBe("ignore");
    });

    it.each([
      ["no load", [codexShell("git status")]],
      ["an echo of the skill path", [codexShell(`echo ${skillFile}`)]],
      ["an in-place sed edit", [codexShell(`sed -i '' s/a/b/ ${skillFile}`)]],
      ["a long-form in-place sed edit", [codexShell(`sed --in-place s/a/b/ ${skillFile}`)]],
      ["a shell call whose arguments are not JSON", [codexUnreadableCall]],
      ["a read inside a command the splitter cannot read", [codexShell(`cat ${skillFile} # skill`)]],
      ["another skill", [codexSkillMessage("coding:commit", "/x/skills/commit/SKILL.md")]],
      ["an earlier denial of its own", [codexDenial]],
    ])("should refuse a publication after %s", async (_, records) => {
      const decision = await classifyPrSkill(
        call({ harness: "codex", toolName: "Bash", transcriptPath: transcript(records, "rollout.jsonl") }),
        pluginRoot,
      );
      expect(decision.decision).toBe("deny");
      expect(decision.reason).toContain(`cat '${skillFile}'`);
    });

    it("should read only the rollout Codex supplies for a subagent", async () => {
      const rollout = transcript([codexShell(`cat ${skillFile}`)], "rollout.jsonl");
      expect((await classifyPrSkill(call({ harness: "codex", transcriptPath: rollout, agentId }), pluginRoot)).decision).toBe(
        "ignore",
      );
    });
  });

  it.each(["mcp__t3-code__pull_request_create", "mcp__t3-code__pull_request_merge", "mcp__t3_code__pull_request_merge"])(
    "should gate the %s tool",
    async (toolName) => {
      const refused = await classifyPrSkill(
        call({ toolName, command: undefined, transcriptPath: transcript([claudeOtherSkill]) }),
        pluginRoot,
      );
      const allowed = await classifyPrSkill(
        call({ toolName, command: undefined, transcriptPath: transcript([claudeSkillCall]) }),
        pluginRoot,
      );
      expect([refused.decision, allowed.decision]).toEqual(["deny", "ignore"]);
    },
  );

  it.each([
    ["the harness supplied no transcript", undefined],
    ["the transcript is missing", "/nonexistent/session.jsonl"],
  ])("should fail closed when %s", async (_, transcriptPath) => {
    for (const harness of ["claude", "codex"] as const) {
      const decision = await classifyPrSkill(call({ harness, transcriptPath }), pluginRoot);
      expect(decision.decision).toBe("deny");
      expect(decision.reason).toContain("Restore transcript access");
    }
  });

  it.each([
    ["a model read with no receipt, which may have been refused", [grokUserQuery, grokRead(skillFile)], "deny"],
    ["a skill the user attached", [grokAttached(skillFile)], "ignore"],
    ["a read of another skill", [grokUserQuery, grokRead(join(pluginRoot, "skills/commit/SKILL.md"))], "deny"],
    ["an assistant that only quotes the attachment", [{ role: "assistant", message: { content: [{ type: "text", text: `<manually_attached_skills>\nPath: ${skillFile}` }] } }], "deny"],
  ])("should read a Grok load from %s", async (_, records, expected) => {
    const decision = await classifyPrSkill(
      call({ harness: "grok", toolName: "run_terminal_command", transcriptPath: transcript(records) }),
      pluginRoot,
    );

    expect(decision.decision).toBe(expected);
  });

  it("should accept a Grok session's receipt of a read that returned the skill", async () => {
    const dataDir = createRoot();
    recordGrokSkillRead(grokReadResult(skillFile, grokReadContent(skillFile)), pluginRoot, dataDir);

    const decision = await classifyPrSkill(
      call({ harness: "grok", toolName: "run_terminal_command", dataDir, transcriptPath: transcript([grokUserQuery]) }),
      pluginRoot,
    );

    expect(decision.decision).toBe("ignore");
  });

  it("should keep refusing a Grok publication after its first skill read was refused", async () => {
    const dataDir = createRoot();
    recordGrokSkillRead(grokReadResult(skillFile, grokRefusal), pluginRoot, dataDir);

    const decision = await classifyPrSkill(
      call({ harness: "grok", toolName: "run_terminal_command", dataDir, transcriptPath: transcript([grokUserQuery, grokRead(skillFile)]) }),
      pluginRoot,
    );

    expect(decision.decision).toBe("deny");
  });

  it.each([
    ["another file", grokReadResult(join(pluginRoot, "skills/commit/SKILL.md"), grokReadContent(join(pluginRoot, "skills/commit/SKILL.md")))],
    ["another tool", { ...grokReadResult(skillFile, grokReadContent(skillFile)), tool_name: "run_terminal_command" }],
    ["another session", { ...grokReadResult(skillFile, grokReadContent(skillFile)), session_id: "other-session" }],
    ["a session id that is not one path component", { ...grokReadResult(skillFile, grokReadContent(skillFile)), session_id: "../escape" }],
  ])("should not take a Grok read from %s as this session's load", async (_, envelope) => {
    const dataDir = createRoot();
    recordGrokSkillRead(envelope, pluginRoot, dataDir);

    const decision = await classifyPrSkill(
      call({ harness: "grok", toolName: "run_terminal_command", dataDir, transcriptPath: transcript([grokUserQuery]) }),
      pluginRoot,
    );

    expect(decision.decision).toBe("deny");
  });

  it("should fail closed when the transcript is a directory", async () => {
    const decision = await classifyPrSkill(call({ transcriptPath: createRoot() }), pluginRoot);
    expect(decision.decision).toBe("deny");
    expect(decision.reason).toContain("Restore transcript access");
  });

  it.each([
    ["a command that publishes nothing", call({ command: "gh pr view 12" })],
    ["an MCP tool that publishes nothing", call({ toolName: "mcp__t3-code__pull_request_read", command: undefined })],
    ["a lookalike MCP tool", call({ toolName: "mcp__t3-code__pull_request_create_draft", command: undefined })],
  ])("should pass %s through without reading a transcript", async (_, input) => {
    expect((await classifyPrSkill({ ...input, transcriptPath: "/nonexistent/session.jsonl" }, pluginRoot)).decision).toBe(
      "ignore",
    );
  });

  it("should refuse a shell call that carries no command", async () => {
    const decision = await classifyPrSkill(call({ command: undefined }), pluginRoot);
    expect(decision.decision).toBe("deny");
  });
});

describe("fn:classifyStackMerge", () => {
  const mcpMerge = "mcp__t3-code__pull_request_merge";
  // stack #12 holds merged #537 below open #538 and #539; stack #3 is merged and closed but still lists #540
  const stacks: readonly StackRecord[] = [
    { number: 12, open: true, pullRequests: [{ number: 537, open: false }, { number: 538, open: true }, { number: 539, open: true }] },
    { number: 3, open: false, pullRequests: [{ number: 540, open: false }] },
  ];

  /**
   * builds a lookup over fixed stacks that records every read, resolving the current branch to #539
   * @param failures errors the pull-request or stack read throws instead of answering
   * @returns the lookup and its recorded reads
   */
  function fakeLookup(failures: { readonly pull?: Error; readonly stacks?: Error } = {}): StackLookup & { readonly reads: unknown[][] } {
    const reads: unknown[][] = [];
    return {
      reads,
      resolvePull: (selector, repo, cwd) => {
        reads.push(["pull", selector, repo, cwd]);
        if (failures.pull) throw failures.pull;
        const url = /\/([^/]+\/[^/]+)\/pull\/(\d+)$/u.exec(selector ?? "");
        return { host: "github.com", repository: url?.[1] ?? repo ?? "acme/app", number: Number(url?.[2] ?? selector ?? 539) };
      },
      listStacks: (target) => {
        reads.push(["stacks", target.host, target.repository]);
        if (failures.stacks) throw failures.stacks;
        return stacks;
      },
    };
  }

  /**
   * builds one merge form's call for a pull request
   * @param number the pull request the merge names
   * @returns the call overrides for T3's merge tool, gh pr merge, and the drop-in
   */
  const forms = (number: number): ReadonlyArray<readonly [string, Partial<PublicationCall>]> => [
    ["T3's merge tool", { toolName: mcpMerge, command: undefined, toolInput: { repository: "acme/app", number, method: "squash", expectedHeadSha: "1".repeat(40) } }],
    ["gh pr merge", { command: `gh pr merge ${number} --squash --repo acme/app` }],
    ["the gh-pr-merge.ts drop-in", { command: `bun /opt/coding/scripts/gh-pr-merge.ts ${number} --squash -R acme/app` }],
  ];

  describe.each(forms(539).map(([form, member], index) => [form, member, forms(540)[index]![1]] as const))("%s", (_, overrides, outsider) => {
    it("should refuse a stack member, naming the stack, its lowest open layer, and where to choose the target", () => {
      const decision = classifyStackMerge(call({ ...overrides, cwd: "/work/app" }), fakeLookup());

      expect(decision).toEqual({
        decision: "deny",
        reason: expect.stringContaining("open GitHub stack #12 in acme/app, whose lowest open layer is #538."),
      });
      expect(decision.reason).toContain("coding:skills/pr/directions/landing.md#land-a-stack");
      // the refusal hands over no command, so it cannot widen the merge to layers below
      expect(decision.reason).not.toMatch(/gh stack merge \d/u);
    });

    it("should leave a pull request outside every open stack to the harness", () => {
      const lookup = fakeLookup();

      const decision = classifyStackMerge(call({ ...outsider, cwd: "/work/app" }), lookup);

      expect(decision.decision).toBe("ignore");
      expect(lookup.reads).toEqual([
        ["pull", "540", "acme/app", "/work/app"],
        ["stacks", "github.com", "acme/app"],
      ]);
    });

    it("should refuse when the pull request cannot be read", () => {
      const lookup = fakeLookup({ pull: new Error("HTTP 502") });

      const decision = classifyStackMerge(call({ ...overrides, cwd: "/work/app" }), lookup);

      expect(decision).toEqual({ decision: "deny", reason: expect.stringContaining("(HTTP 502)") });
      expect(lookup.reads).toEqual([["pull", "539", "acme/app", "/work/app"]]);
    });

    it("should refuse when the stack inventory fails after the pull request resolves", () => {
      const lookup = fakeLookup({ stacks: new Error("HTTP 502") });

      const decision = classifyStackMerge(call({ ...overrides, cwd: "/work/app" }), lookup);

      expect(decision).toEqual({ decision: "deny", reason: expect.stringContaining("(HTTP 502)") });
      expect(lookup.reads).toEqual([
        ["pull", "539", "acme/app", "/work/app"],
        ["stacks", "github.com", "acme/app"],
      ]);
    });
  });

  it("should resolve T3's default target from the current branch's pull request", () => {
    const lookup = fakeLookup();

    const decision = classifyStackMerge(call({ toolName: mcpMerge, command: undefined, toolInput: { expectedHeadSha: "1".repeat(40) }, cwd: "/work/app" }), lookup);

    expect(decision.reason).toContain("pull request #539 belongs to open GitHub stack #12");
    expect(lookup.reads[0]).toEqual(["pull", undefined, undefined, "/work/app"]);
  });

  it("should refuse T3's own stack mode for a stack member, since it is not verified to be GitHub's stack merge", () => {
    const decision = classifyStackMerge(call({ toolName: mcpMerge, command: undefined, toolInput: { repository: "acme/app", number: 539, stack: true }, cwd: "/work/app" }), fakeLookup());

    expect(decision).toEqual({ decision: "deny", reason: expect.stringContaining("T3's `stack` mode counts as a per-PR merge here: it is not verified to run GitHub's atomic stack merge") });
  });

  it("should leave T3's stack mode alone for a pull request outside every open stack", () => {
    const decision = classifyStackMerge(call({ toolName: mcpMerge, command: undefined, toolInput: { repository: "acme/app", number: 540, stack: true }, cwd: "/work/app" }), fakeLookup());

    expect(decision.decision).toBe("ignore");
  });

  it("should check a T3 merge in another environment that names both its pull request and repository", () => {
    const lookup = fakeLookup();

    const decision = classifyStackMerge(call({ toolName: mcpMerge, command: undefined, toolInput: { environmentId: "env-2", repository: "acme/app", number: 540 }, cwd: "/work/app" }), lookup);

    expect(decision.decision).toBe("ignore");
    expect(lookup.reads[0]).toEqual(["pull", "540", "acme/app", "/work/app"]);
  });

  it.each([
    ["number", { environmentId: "env-2", repository: "acme/app" }],
    ["repository", { environmentId: "env-2", number: 540 }],
  ])("should refuse a T3 merge in another environment without its %s, without reading GitHub", (_, toolInput) => {
    const lookup = fakeLookup();

    const decision = classifyStackMerge(call({ toolName: mcpMerge, command: undefined, toolInput, cwd: "/work/app" }), lookup);

    expect(decision).toEqual({ decision: "deny", reason: expect.stringContaining('T3 environment "env-2" without both `number` and `repository`') });
    expect(lookup.reads).toEqual([]);
  });

  it.each([
    ["a directory a cd enters", "cd repo && gh pr merge --rebase", ["pull", undefined, undefined, "/work/repo"]],
    ["an auto-merge request", "gh pr merge 539 --auto --squash --repo acme/app", ["pull", "539", "acme/app", "/work"]],
    ["a URL selector", "gh pr merge https://github.com/acme/app/pull/539 --merge", ["pull", "https://github.com/acme/app/pull/539", undefined, "/work"]],
    ["a repository flag before the command group", "gh -R acme/app pr merge 539 --squash", ["pull", "539", "acme/app", "/work"]],
  ])("should refuse a stack member merged through %s", (_, command, read) => {
    const lookup = fakeLookup();

    const decision = classifyStackMerge(call({ command, cwd: "/work" }), lookup);

    expect(decision).toEqual({ decision: "deny", reason: expect.stringContaining("pull request #539 belongs to open GitHub stack #12") });
    expect(lookup.reads[0]).toEqual(read);
  });

  it("should read one repository's stacks once for every merge a command runs", () => {
    const lookup = fakeLookup();

    const decision = classifyStackMerge(call({ command: "gh pr merge 540 -R acme/app && gh pr merge 541 -R acme/app", cwd: "/work" }), lookup);

    expect(decision.decision).toBe("ignore");
    expect(lookup.reads).toEqual([
      ["pull", "540", "acme/app", "/work"],
      ["stacks", "github.com", "acme/app"],
      ["pull", "541", "acme/app", "/work"],
    ]);
  });

  it.each([
    ["a pull-request number that is not a positive integer", { toolName: mcpMerge, command: undefined, toolInput: { number: "539" } }, "`number`"],
    ["an empty repository", { toolName: mcpMerge, command: undefined, toolInput: { repository: "", number: 539 } }, "`repository`"],
    ["a pull request spelled as a shell expression", { command: 'gh pr merge "$PR" --squash' }, "shell expression"],
    ["a repository switched by GH_REPO", { command: "GH_REPO=acme/app gh pr merge 539" }, "GH_REPO"],
    ["a merge inside another command", { command: "echo 539 | xargs gh pr merge" }, "inside another command"],
    ["a directory the hook cannot follow", { command: 'cd "$DIR" && gh pr merge 539' }, "cannot follow"],
    ["a command the splitter cannot read", { command: "gh pr merge 539 # land it" }, "could not be read"],
    ["a flag gh pr merge does not take", { command: "gh pr merge 539 --stack" }, "arguments could not be read"],
  ])("should refuse %s without reading GitHub", (_, overrides, reason) => {
    const lookup = fakeLookup();

    const decision = classifyStackMerge(call({ ...overrides, cwd: "/work/app" }), lookup);

    expect(decision).toEqual({ decision: "deny", reason: expect.stringContaining(reason) });
    expect(lookup.reads).toEqual([]);
  });

  it.each([
    ["gh stack merge", "gh stack merge 539 --yes --merge-method squash"],
    ["a help request", "gh pr merge 539 --help"],
    ["turning auto-merge off", "gh pr merge 539 --disable-auto"],
    ["an unrelated command", "git status"],
  ])("should leave %s alone without reading GitHub", (_, command) => {
    const lookup = fakeLookup();

    expect(classifyStackMerge(call({ command, cwd: "/work/app" }), lookup).decision).toBe("ignore");
    expect(lookup.reads).toEqual([]);
  });

  it("should leave a T3 tool that merges nothing alone", () => {
    const lookup = fakeLookup();

    expect(classifyStackMerge(call({ toolName: "mcp__t3-code__pull_request_read", command: undefined, toolInput: { number: 539 } }), lookup).decision).toBe("ignore");
    expect(lookup.reads).toEqual([]);
  });
});

describe("fn:createStackLookup", () => {
  /**
   * puts fake `bun` and `gh` executables first on PATH for the current test
   * @param bun the fake `gh pr view` drop-in's output
   * @param gh the fake `gh api`'s output, and the exit status and standard error it ends with
   * @returns the file each fake appends its arguments to
   */
  function fakeTools(
    bun: { readonly output: string },
    gh: { readonly output: string; readonly status?: number; readonly stderr?: string },
  ): string {
    const root = createRoot();
    const log = join(root, "calls.log");
    writeFileSync(join(root, "bun"), `#!/bin/sh\necho "bun $*" >>'${log}'\ncat <<'EOF'\n${bun.output}\nEOF\n`, { mode: 0o755 });
    writeFileSync(
      join(root, "gh"),
      `#!/bin/sh\necho "gh $*" >>'${log}'\ncat <<'EOF'\n${gh.output}\nEOF\necho '${gh.stderr ?? ""}' >&2\nexit ${gh.status ?? 0}\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${root}:${process.env.PATH ?? ""}`);
    return log;
  }

  const pull539 = JSON.stringify({ number: 539, url: "https://ghe.example/acme/app/pull/539" });
  const soon = (): number => Date.now() + 20_000;

  it("should read the pull request through the drop-in and every page of the stacks inventory", () => {
    const log = fakeTools(
      { output: pull539 },
      {
        output: JSON.stringify([
          [{ number: 12, open: true, pull_requests: [{ number: 538, state: "closed" }, { number: 539, state: "open" }] }],
          [{ number: 3, open: false, pull_requests: [] }],
        ]),
      },
    );
    const lookup = createStackLookup("/opt/coding", soon());

    const target = lookup.resolvePull("539", undefined, createRoot());
    const stacks = lookup.listStacks(target);

    expect(target).toEqual({ host: "ghe.example", repository: "acme/app", number: 539 });
    expect(stacks).toEqual([
      { number: 12, open: true, pullRequests: [{ number: 538, open: false }, { number: 539, open: true }] },
      { number: 3, open: false, pullRequests: [] },
    ]);
    expect(readFileSync(log, "utf8")).toBe(
      "bun /opt/coding/scripts/gh-pr-view.ts 539 --json number,url\n" +
        "gh api --hostname ghe.example --paginate --slurp -H Accept: application/vnd.github+json repos/acme/app/stacks?per_page=100\n",
    );
  });

  it("should read a 404 from a host other than github.com as holding no stacks", () => {
    fakeTools({ output: "{}" }, { output: JSON.stringify([{ message: "Not Found" }]), status: 1, stderr: "gh: Not Found (HTTP 404)" });

    expect(createStackLookup("/opt/coding", soon()).listStacks({ host: "ghe.example", repository: "acme/app" })).toEqual([]);
  });

  it("should throw on a 404 from github.com, which answers an empty list for a repository without stacks", () => {
    fakeTools({ output: "{}" }, { output: JSON.stringify([{ message: "Not Found" }]), status: 1, stderr: "gh: Not Found (HTTP 404)" });

    expect(() => createStackLookup("/opt/coding", soon()).listStacks({ host: "github.com", repository: "acme/app" })).toThrow("HTTP 404");
  });

  it("should throw on any other failed stacks read", () => {
    fakeTools({ output: "{}" }, { output: "", status: 1, stderr: "gh: Bad Gateway (HTTP 502)" });

    expect(() => createStackLookup("/opt/coding", soon()).listStacks({ host: "github.com", repository: "acme/app" })).toThrow("HTTP 502");
  });

  it.each([
    ["a page that is not a list", JSON.stringify({ message: "Not Found" }), "not a list of pages"],
    ["a stack without its open flag", JSON.stringify([[{ number: 12, pull_requests: [] }]]), "cannot read"],
    ["a member without its state", JSON.stringify([[{ number: 12, open: true, pull_requests: [{ number: 539 }] }]]), "cannot read"],
  ])("should throw on %s", (_, output, message) => {
    fakeTools({ output: "{}" }, { output });

    expect(() => createStackLookup("/opt/coding", soon()).listStacks({ host: "github.com", repository: "acme/app" })).toThrow(message);
  });

  it("should throw when the drop-in returns no pull-request identity", () => {
    fakeTools({ output: JSON.stringify({ number: 539, url: "https://github.com/acme/app/pull/540" }) }, { output: "[]" });

    expect(() => createStackLookup("/opt/coding", soon()).resolvePull("539", undefined, createRoot())).toThrow("no pull-request identity");
  });

  it("should refuse the later of two merges once their reads pass the shared deadline", () => {
    const log = fakeTools({ output: JSON.stringify({ number: 540, url: "https://github.com/acme/app/pull/540" }) }, { output: "[[]]" });
    // each read sees the clock 30 seconds later, so the first merge's two reads fit a 45-second budget and the second merge's read does not
    let clock = 0;
    const lookup = createStackLookup(pluginRoot, 45_000, () => (clock += 30_000) - 30_000);

    const decision = classifyStackMerge(call({ command: "gh pr merge 540 -R acme/app && gh pr merge 541 -R acme/app", cwd: createRoot() }), lookup);

    expect(decision).toEqual({ decision: "deny", reason: expect.stringContaining("gh pr view gave no answer before the stack check's deadline") });
    expect(readFileSync(log, "utf8").match(/^(?:bun|gh api) /gmu)).toEqual(["bun ", "gh api "]);
  });

  it("should end a timed-out read's whole process group, so a stuck child cannot outlive the deadline", async () => {
    const root = createRoot();
    const pidFile = join(root, "sleeper.pid");
    writeFileSync(join(root, "bun"), `#!/bin/sh\nsleep 10 &\necho $! >'${pidFile}'\nwait\n`, { mode: 0o755 });
    vi.stubEnv("PATH", `${root}:${process.env.PATH ?? ""}`);
    const started = Date.now();

    const decision = classifyStackMerge(call({ command: "gh pr merge 539 -R acme/app", cwd: root }), createStackLookup("/opt/coding", started + 1000));

    expect(Date.now() - started).toBeLessThan(2000);
    expect(decision).toEqual({ decision: "deny", reason: expect.stringContaining("before the stack check's deadline") });
    const sleeper = Number(readFileSync(pidFile, "utf8"));
    await expect.poll(() => isRunning(sleeper), { timeout: 1000 }).toBe(false);
  });

  it("should refuse without running a read once the deadline has passed", () => {
    const log = fakeTools({ output: pull539 }, { output: "[[]]" });

    expect(() => createStackLookup("/opt/coding", Date.now() - 1).resolvePull("539", undefined, createRoot())).toThrow("before the stack check's deadline");
    expect(existsSync(log)).toBe(false);
  });
});

describe("native hook registration", () => {
  const harnessCases = [
    {
      harness: "claude",
      tool: "Bash",
      field: "command",
      roots: { CLAUDE_PLUGIN_ROOT: pluginRoot },
      recovery: "invoke the Skill tool with `coding:pr`",
    },
    {
      harness: "codex",
      tool: "Bash",
      field: "command",
      roots: { PLUGIN_ROOT: pluginRoot, GROK_PLUGIN_ROOT: "/stale-grok", CLAUDE_PLUGIN_ROOT: "/stale-claude" },
      recovery: `cat '${skillFile}'`,
    },
  ] as const;

  it.each(harnessCases)("should emit the $harness denial from its native registration", ({ tool, field, roots, recovery }) => {
    const path = transcript([claudeOtherSkill]);
    const input = { tool_name: tool, tool_input: { [field]: "gh pr merge 12 --squash" }, transcript_path: path };
    const result = runNativeHook(JSON.stringify(input), roots);
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining(recovery),
    });
  });

  it("should stay silent once the skill is loaded, reading camel-case Claude fields", () => {
    const path = transcript([claudeSkillCall]);
    const input = { toolName: "Bash", toolInput: { command: "gh pr create --draft --fill" }, transcriptPath: path };
    const result = runNativeHook(JSON.stringify(input), { CLAUDE_PLUGIN_ROOT: pluginRoot });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
  });

  // Codex dispatches a Code Mode child as its own MCP call, with an exec-prefixed ID and the resolved arguments.
  describe.each(["call_direct", "exec-746dce67-bd0b-4928-a15e-c29ff7f26f10"])("Codex create %s", (toolUseId) => {
    it.each([
      ["missing", {}, "deny"],
      ["false", { draft: false }, "deny"],
      ["string", { draft: "true" }, "deny"],
      ["true", { draft: true }, "ignore"],
    ] as const)("should enforce draft publication with draft %s", (_, flags, expected) => {
      const input = {
        hook_event_name: "PreToolUse",
        tool_use_id: toolUseId,
        tool_name: "mcp__t3_code__pull_request_create",
        tool_input: { title: "Fix outage", body: "Details", ...flags },
        transcript_path: transcript([codexSkillMessage("coding:pr", skillFile)]),
      };
      const result = runNativeHook(JSON.stringify(input), { PLUGIN_ROOT: pluginRoot }, input.tool_name);
      expect(result.status, result.stderr).toBe(0);
      if (expected === "ignore") expect(result.stdout).toBe("");
      else expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput?.permissionDecision).toBe("deny");
    });
  });

  it.each([
    ["functions.exec", { code: "await tools.mcp__t3_code__pull_request_create({title: 't', body: 'b'})" }],
    ["mcp__t3_code__pull_request_read", { number: 4 }],
  ])("should leave %s alone without a structured create", (toolName, toolInput) => {
    const input = { tool_name: toolName, tool_input: toolInput };
    const result = runNativeHook(JSON.stringify(input), { PLUGIN_ROOT: pluginRoot }, "mcp__");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("should gate the T3 pull-request tools through the MCP registration", () => {
    const input = { tool_name: "mcp__t3-code__pull_request_create", tool_input: { title: "t", draft: true }, session_id: sessionId };
    const result = runNativeHook(JSON.stringify(input), { CLAUDE_PLUGIN_ROOT: pluginRoot }, "mcp__");
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput?.permissionDecisionReason).toContain(
      "Restore transcript access",
    );
  });

  const updateTool = "mcp__t3_code__pull_request_update";
  const summary = "📌\n\nRestrict record access.";
  const description = [
    summary,
    "## 🎯 Goal\n\nProtect private records.",
    "## ✅ Requirements\n\n- Only owners can read their records.",
    "## 🧵 Context\n\nRecords used to be public.",
    "## 🧪 Verification\n\n- [x] Confirm a non-owner receives a denial.",
    "## 📋 Additional Notes\n\nPublish reviews separately from the PR description.",
  ].join("\n\n");
  const security = "## 🔐 Security";
  const custom = `${description.replace(summary, "📌\n\n{{summary}}")}\n\n${security}\n\n{{security}}`;
  const bundled = readFileSync(join(pluginRoot, "skills/pr/templates/message.md"), "utf8");

  it.each([
    ["an incomplete description", summary, bundled, false],
    ["a valid description", description, bundled, true],
    ["a missing repository section", description, custom, false],
    ["a valid repository description", `${description}\n\n${security}\n\nCheck ownership before reading.`, custom, true],
  ] as const)("should require the validated update path for %s even after skill load", (_, body, template, isValid) => {
    const input = { tool_name: updateTool, tool_input: { number: 4, body }, transcript_path: transcript([codexShell(`cat ${skillFile}`)]) };

    const violations = scan({
      body, template, zone: "green", archetype: "mechanical-refactor", generatedFiles: [],
      forbidComments: template === bundled, headOid: "1".repeat(40), baseOid: "2".repeat(40),
    });
    const result = runNativeHook(JSON.stringify(input), { PLUGIN_ROOT: pluginRoot }, "mcp__");

    expect(violations.length === 0, JSON.stringify(violations)).toBe(isValid);
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("coding:pr update"),
    });
  });

  it.each([
    ["an empty body", { body: "" }],
    ["a direction draft", { title: "wip: restrict record access", body: `${description}\n\n## 📐 Why This Size\n\nPeel off ownership checks, then reader changes.`, ready: false }],
  ])("should refuse an unverified replacement for %s", (_, toolInput) => {
    const result = runNativeHook(JSON.stringify({ tool_name: updateTool, tool_input: toolInput }), { PLUGIN_ROOT: pluginRoot }, "mcp__");

    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput?.permissionDecision).toBe("deny");
  });

  it.each([{ title: "fix: restrict access", addLabels: ["security"] }, { ready: false }])("should allow a body-free update %j", (toolInput) => {
    const result = runNativeHook(JSON.stringify({ tool_name: updateTool, tool_input: toolInput }), { PLUGIN_ROOT: pluginRoot }, "mcp__");

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
  });

  /**
   * puts a fake `gh` that answers the pull-request read and the stacks inventory first on PATH
   * @returns the PATH value
   */
  function fakeStackGh(): string {
    const bin = createRoot();
    const stacksJson = JSON.stringify([[{ number: 12, open: true, pull_requests: [{ number: 538, state: "open" }, { number: 539, state: "open" }] }]]);
    const pullJson = JSON.stringify({ number: 539, url: "https://github.com/acme/app/pull/539" });
    writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$1" in api) echo '${stacksJson}' ;; pr) echo '${pullJson}' ;; *) exit 9 ;; esac\n`, { mode: 0o755 });
    return `${bin}:${process.env.PATH}`;
  }

  it("should refuse a T3 merge of a stack member once the skill is loaded", () => {
    const input = {
      tool_name: "mcp__t3-code__pull_request_merge",
      tool_input: { repository: "acme/app", number: 539, method: "merge", expectedHeadSha: "1".repeat(40) },
      transcript_path: transcript([claudeSkillCall]),
    };

    const result = runNativeHook(JSON.stringify(input), { CLAUDE_PLUGIN_ROOT: pluginRoot, GH_ROUTE: "native", PATH: fakeStackGh() }, "mcp__");

    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput?.permissionDecisionReason).toContain(
      "open GitHub stack #12 in acme/app, whose lowest open layer is #538",
    );
  });

  it("should refuse a stack member's merge under Grok's MCP name and wrapped input once a read returns the skill", () => {
    const grokRoots = { GROK_PLUGIN_ROOT: pluginRoot, CLAUDE_PLUGIN_ROOT: pluginRoot, GROK_PLUGIN_DATA: createRoot(), GH_ROUTE: "native", PATH: fakeStackGh() };
    const name = "t3-code__pull_request_merge";
    const input = { session_id: sessionId, tool_name: name, tool_input: { tool_name: name, tool_input: { repository: "acme/app", number: 539, expectedHeadSha: "1".repeat(40) } }, transcriptPath: transcript([grokUserQuery]) };

    const read = runNativeHook(JSON.stringify(grokReadResult(skillFile, grokReadContent(skillFile))), grokRoots, "read_file", "PostToolUse");
    const result = runNativeHook(JSON.stringify(input), grokRoots, "mcp__");

    expect(read).toMatchObject({ status: 0, stdout: "" });
    expect(JSON.parse(result.stdout)).toEqual({ decision: "deny", reason: expect.stringContaining("pull request #539 belongs to open GitHub stack #12") });
  });

  it("should refuse a ready transition through the MCP registration", () => {
    const input = { tool_name: "mcp__t3-code__pull_request_update", tool_input: { ready: true }, session_id: sessionId };
    const result = runNativeHook(JSON.stringify(input), { CLAUDE_PLUGIN_ROOT: pluginRoot }, "mcp__");
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput?.permissionDecisionReason).toContain("gh-pr-ready.ts");
  });

  it.each([
    ["a create that is not a draft", "gh pr create --fill", "--hotfix-incident"],
    ["a raw ready transition", "gh pr ready 12", "--approval"],
    ["a drop-in outside this plugin", "bun /tmp/stale-plugin/scripts/gh-pr-ready.ts 12 --approval a.json --review-id 3", "gh-pr-ready.ts"],
  ])("should refuse %s even once the skill is loaded", (_, command, recovery) => {
    const input = { tool_name: "Bash", tool_input: { command }, transcript_path: transcript([claudeSkillCall]) };
    const result = runNativeHook(JSON.stringify(input), { CLAUDE_PLUGIN_ROOT: pluginRoot });
    expect(result.status, result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining(recovery),
    });
  });

  it("should refuse a Grok publication in Grok's top-level envelope until a read returns the skill", () => {
    const grokRoots = { GROK_PLUGIN_ROOT: pluginRoot, CLAUDE_PLUGIN_ROOT: pluginRoot, GROK_PLUGIN_DATA: createRoot() };
    const publication = JSON.stringify({
      session_id: sessionId,
      tool_name: "run_terminal_command",
      tool_input: { command: "gh pr create --draft --fill" },
      transcriptPath: transcript([grokUserQuery, grokRead(skillFile)]),
    });

    const refusedRead = runNativeHook(JSON.stringify(grokReadResult(skillFile, grokRefusal)), grokRoots, "read_file", "PostToolUse");
    const refused = runNativeHook(publication, grokRoots);
    const read = runNativeHook(JSON.stringify(grokReadResult(skillFile, grokReadContent(skillFile))), grokRoots, "read_file", "PostToolUse");
    const loaded = runNativeHook(publication, grokRoots);

    expect(refusedRead).toMatchObject({ status: 0, stdout: "" });
    expect(JSON.parse(refused.stdout)).toEqual({ decision: "deny", reason: expect.stringContaining(skillFile) });
    expect(read).toMatchObject({ status: 0, stdout: "" });
    expect(loaded).toMatchObject({ status: 0, stdout: "" });
  });

  it("should record nothing from a read outside Grok", () => {
    const dataDir = createRoot();

    const result = runNativeHook(
      JSON.stringify(grokReadResult(skillFile, grokReadContent(skillFile))),
      { CLAUDE_PLUGIN_ROOT: pluginRoot, GROK_PLUGIN_DATA: dataDir },
      "read_file",
      "PostToolUse",
    );

    expect(result).toMatchObject({ status: 0, stdout: "" });
    expect(existsSync(join(dataDir, "pr-skill-reads"))).toBe(false);
  });

  it.each([
    ["a create that is not a draft", "t3-code__pull_request_create", { title: "t", draft: false }, "--hotfix-incident"],
    ["a ready transition", "t3-code__pull_request_update", { number: 4, ready: true }, "gh-pr-ready.ts"],
    ["a draft create before the skill is read", "t3-code__pull_request_create", { title: "t", draft: true }, "coding:pr"],
  ])("should gate %s under Grok's MCP name and wrapped input", (_, name, arguments_, recovery) => {
    const input = { session_id: sessionId, tool_name: name, tool_input: { tool_name: name, tool_input: arguments_ }, transcriptPath: transcript([grokUserQuery]) };

    const result = runNativeHook(JSON.stringify(input), { GROK_PLUGIN_ROOT: pluginRoot, CLAUDE_PLUGIN_ROOT: pluginRoot, GROK_PLUGIN_DATA: createRoot() }, "mcp__");

    expect(JSON.parse(result.stdout)).toEqual({ decision: "deny", reason: expect.stringContaining(recovery) });
  });

  it("should leave a Grok MCP tool that publishes nothing alone", () => {
    const input = { session_id: sessionId, tool_name: "t3-code__pull_request_read", tool_input: { tool_name: "t3-code__pull_request_read", tool_input: { number: 4 } } };

    const result = runNativeHook(JSON.stringify(input), { GROK_PLUGIN_ROOT: pluginRoot, CLAUDE_PLUGIN_ROOT: pluginRoot }, "mcp__");

    expect(result).toMatchObject({ status: 0, stdout: "" });
  });

  it("should refuse a Grok draft-state change in Grok's top-level envelope", () => {
    const input = { tool_name: "run_terminal_command", tool_input: { command: "gh pr ready 12" } };

    const result = runNativeHook(JSON.stringify(input), { GROK_PLUGIN_ROOT: pluginRoot, CLAUDE_PLUGIN_ROOT: pluginRoot });

    expect(JSON.parse(result.stdout)).toEqual({ decision: "deny", reason: expect.any(String) });
  });

  it("should stay silent on an unrelated command", () => {
    const result = runNativeHook(JSON.stringify({ tool_name: "Bash", tool_input: { command: "git status" } }), {
      CLAUDE_PLUGIN_ROOT: pluginRoot,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("should deny input that is not JSON", () => {
    const result = runNativeHook("not json", { CLAUDE_PLUGIN_ROOT: pluginRoot });
    expect((JSON.parse(result.stdout) as HookResult).hookSpecificOutput?.permissionDecision).toBe("deny");
  });

  it("should block when the native registration points to an unavailable hook", () => {
    const input = JSON.stringify({ tool_name: "Bash", tool_input: { command: "gh pr create" } });
    expect(runNativeHook(input, { PLUGIN_ROOT: createRoot() }).status).toBe(2);
    expect(runNativeHook(input, {}).status).toBe(2);
  });
});

/**
 * tells whether a process still runs
 * @param pid the process id
 * @returns false once signal 0 can no longer reach it
 */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * runs the coding plugin's registered skill-gate command with only the given harness roots
 * @param input hook input JSON
 * @param roots plugin-root variables of the harness under test
 * @param matcherPrefix selects a registration by prefix or full tool name
 * @param event the hook event whose registrations are searched
 * @returns the hook process result
 */
function runNativeHook(
  input: string,
  roots: Readonly<Record<string, string>>,
  matcherPrefix = "Bash",
  event: "PreToolUse" | "PostToolUse" = "PreToolUse",
): SpawnSyncReturns<string> {
  const manifest = JSON.parse(readFileSync(join(pluginRoot, "hooks/hooks.json"), "utf8")) as {
    hooks: Record<string, Array<{ matcher: string; hooks: Array<{ command: string }> }> | undefined>;
  };
  const command = (manifest.hooks[event] ?? []).filter((group) => group.matcher.startsWith(matcherPrefix) || (group.matcher !== "*" && new RegExp(group.matcher, "u").test(matcherPrefix)))
    .flatMap((group) => group.hooks)
    .map((hook) => hook.command)
    .find((candidate) => candidate.includes("/hooks/scripts/validate-pr-skill"));
  if (command === undefined) throw new Error(`missing native skill-gate command for ${matcherPrefix}`);
  return spawnSync("bash", ["-c", command], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: "", GROK_PLUGIN_ROOT: "", GROK_PLUGIN_DATA: "", PLUGIN_ROOT: "", ...roots },
    input,
  });
}
