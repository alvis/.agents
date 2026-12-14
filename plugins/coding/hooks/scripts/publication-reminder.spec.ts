import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { listChangedFiles, createsPullRequest, remind } from "./publication-reminder.ts";

const SCRIPT = join(import.meta.dirname, "publication-reminder.ts");
// governs `.tsx` files under one scan and declares a second group that never matches
const MATCHER = `export function match(files) {
  return [
    { files: files.filter((file) => file.endsWith(".tsx")), scans: ["standards/ui/scan.md"] },
    { files: [], scans: ["standards/unused/scan.md"] },
  ];
}
`;

function createTemporaryDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "publication-reminder-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root: string, path: string, content = ""): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), content);
}

function createPlugin(matcher = MATCHER): string {
  const root = createTemporaryDirectory();
  write(root, "hooks/scripts/publication-match.ts", matcher);
  write(root, "hooks/PUBLICATION.md", "Review against {{PLUGIN_DIR}}/directions/WORKFLOW.md.");
  return root;
}

function runGit(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
}

/** a clone whose branch adds the given files on top of origin's default branch */
function createRepository(files: readonly string[]): string {
  const root = createTemporaryDirectory();
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  const clone = join(root, "clone");
  runGit(root, "init", "--bare", "-b", "main", origin);
  runGit(root, "clone", origin, seed);
  write(seed, "README.md", "seed");
  runGit(seed, "add", ".");
  runGit(seed, "commit", "-m", "seed");
  runGit(seed, "push", "origin", "main");
  runGit(root, "clone", origin, clone);
  runGit(clone, "checkout", "-b", "feature");
  for (const file of files) write(clone, file, "change");
  runGit(clone, "add", ".");
  runGit(clone, "commit", "-m", "change");
  return clone;
}

function run(envelope: Record<string, unknown>, pluginRoot: string, env: Record<string, string> = {}): string {
  const result = spawnSync("bun", [SCRIPT, pluginRoot], {
    input: JSON.stringify(envelope),
    encoding: "utf8",
    env: { ...process.env, PLUGIN_ROOT: "", GROK_PLUGIN_ROOT: "", CLAUDE_PLUGIN_ROOT: pluginRoot, ...env },
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

describe("fn:createsPullRequest", () => {
  it.each([
    ["Bash", { command: "gh pr create --draft --fill" }],
    ["Bash", { command: "rtk gh -R acme/app pr new --draft" }],
    ["exec_command", { cmd: "gh stack submit --auto" }],
    ["Bash", { command: "bun /p/coding/scripts/gh-pr-create.ts --title x" }],
    ["Bash", { command: "bash /p/coding/skills/pr/scripts/sync-pr-stack.sh 12" }],
    ["Skill", { skill: "coding:pr", args: "create --stack" }],
    ["Skill", { skill: "coding:pr", args: "update 12" }],
    ["mcp__t3-code__pull_request_create", { draft: true }],
    ["run_terminal_command", { command: "gh pr create --draft --fill" }],
  ])("should detect pull-request creation through %s %j", (toolName, toolInput) => {
    expect(createsPullRequest(toolName, toolInput)).toBe(true);
  });

  it.each([
    ["Bash", { command: "gh pr view 12" }],
    ["Bash", { command: "gh pr create --help" }],
    ["Bash", { command: "jj commit -m 'gh pr create later'" }],
    ["Skill", { skill: "coding:pr", args: "review 12" }],
    ["Skill", { skill: "coding:commit", args: "create" }],
    ["mcp__t3-code__pull_request_merge", {}],
    ["Read", { file_path: "gh pr create" }],
  ])("should ignore %s %j", (toolName, toolInput) => {
    expect(createsPullRequest(toolName, toolInput)).toBe(false);
  });
});

describe("cmd:publication-reminder", () => {
  it("should remind the main agent with the scans for each governed file group", () => {
    const pluginRoot = createPlugin();
    const cwd = createRepository(["src/Card.tsx", "src/math.ts"]);

    const output = JSON.parse(run({ tool_name: "Bash", tool_input: { command: "gh pr create --draft" }, cwd }, pluginRoot));

    expect(output.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(output.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(output.hookSpecificOutput.additionalContext).toContain(`${pluginRoot}/directions/WORKFLOW.md`);
    expect(output.hookSpecificOutput.additionalContext).toContain(`\`${pluginRoot}/standards/ui/scan.md\`: src/Card.tsx`);
    expect(output.hookSpecificOutput.additionalContext).not.toContain("src/math.ts");
    expect(output.hookSpecificOutput.additionalContext).not.toContain("standards/unused/scan.md");
  });

  it("should remind Grok's main agent, which names no subagent type", () => {
    const pluginRoot = createPlugin();
    const cwd = createRepository(["src/Card.tsx"]);
    const envelope = { tool_name: "run_terminal_command", tool_input: { command: "gh pr create --draft" }, subagentType: null, agent_id: null, cwd };

    const output = JSON.parse(run(envelope, pluginRoot, { GROK_PLUGIN_ROOT: pluginRoot }));

    expect(output.hookSpecificOutput.additionalContext).toContain(`\`${pluginRoot}/standards/ui/scan.md\`: src/Card.tsx`);
  });

  it("should remind Grok's main agent at an MCP create, which Grok names without the mcp__ prefix", () => {
    const pluginRoot = createPlugin();
    const cwd = createRepository(["src/Card.tsx"]);
    const envelope = { tool_name: "t3-code__pull_request_create", tool_input: { tool_name: "t3-code__pull_request_create", tool_input: { draft: true } }, cwd };

    const grok = JSON.parse(run(envelope, pluginRoot, { GROK_PLUGIN_ROOT: pluginRoot }));
    const claude = run(envelope, pluginRoot);

    expect(grok.hookSpecificOutput.additionalContext).toContain(`\`${pluginRoot}/standards/ui/scan.md\`: src/Card.tsx`);
    expect(claude).toBe("");
  });

  it("should stay silent for a pull request that changes no governed file", () => {
    const cwd = createRepository(["src/math.ts"]);

    expect(run({ tool_name: "Bash", tool_input: { command: "gh pr create --draft" }, cwd }, createPlugin())).toBe("");
  });

  it.each([
    [{ tool_name: "Bash", tool_input: { command: "gh pr view" } }, {}],
    [{ tool_name: "Bash", tool_input: { command: "gh pr create" }, agent_id: "a1" }, {}],
    [{ tool_name: "run_terminal_command", tool_input: { command: "gh pr create" }, subagentType: "code-quality-critic", agent_id: null }, { GROK_PLUGIN_ROOT: "/g" }],
  ])("should stay silent for a non-publication, a subagent, or a Grok child %#", (envelope, env) => {
    expect(run({ ...envelope, cwd: createTemporaryDirectory() }, createPlugin(), env)).toBe("");
  });

  it("should fail open with the reminder when the changed files cannot be derived", () => {
    const output = JSON.parse(run({ tool_name: "Skill", tool_input: { skill: "coding:pr", args: "create" }, cwd: createTemporaryDirectory() }, createPlugin()));

    expect(output.hookSpecificOutput.additionalContext).toContain("could not be derived");
  });
});

describe("fn:listChangedFiles", () => {
  it("should list the change from its jj fork point with trunk, without the Git fallback", () => {
    const clone = createRepository(["src/Card.tsx"]);
    const home = createTemporaryDirectory();
    write(home, "jj.toml", 'user.name = "t"\nuser.email = "t@t"\n');
    vi.stubEnv("JJ_CONFIG", join(home, "jj.toml"));
    const initialized = spawnSync("jj", ["git", "init", "--colocate"], { cwd: clone, encoding: "utf8" });
    expect(initialized.status, initialized.stderr).toBe(0);
    // without origin/HEAD the Git fallback throws, so only the jj derivation can list the change
    runGit(clone, "remote", "set-head", "origin", "--delete");
    write(clone, "src/Draft.tsx", "an uncommitted edit");

    const change = listChangedFiles(clone);

    expect(change.files.toSorted()).toEqual([join(change.root, "src/Card.tsx"), join(change.root, "src/Draft.tsx")]);
  });
});

describe("fn:remind", () => {
  it("should fail open when the file lister throws", async () => {
    const context = await remind(createPlugin(), "/repo", () => {
      throw new Error("no repository");
    });

    expect(context).toContain("no repository");
  });

  it("should fail open when the plugin's matcher exports no match function", async () => {
    const pluginRoot = createPlugin("export const governs = [];\n");

    const context = await remind(pluginRoot, "/repo", () => ({ root: "/repo", files: ["/repo/src/Card.tsx"] }));

    expect(context).toContain(`${pluginRoot}/hooks/scripts/publication-match.ts exports no match function`);
  });

  it("should list the first governed files of a large group and count the rest", async () => {
    const files = Array.from({ length: 25 }, (_, index) => `/repo/src/Card${index}.tsx`);

    const context = await remind(createPlugin(), "/repo", () => ({ root: "/repo", files }));

    expect(context).toContain("src/Card19.tsx, and 5 more");
    expect(context).not.toContain("src/Card20.tsx");
  });
});
