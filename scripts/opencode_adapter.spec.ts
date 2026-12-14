import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, inject, it, onTestFinished, vi } from "vitest";

import { copyTemplate, preparedTemplate } from "#fixture-template";
import { deleteDomainReceipt } from "../plugins/essential/scripts/domain-context.ts";
import { createFakeOpenCodeContext } from "./opencode-fake-context.ts";

import type { FakeOpenCodeContext, FakeOpenCodeContextParams } from "./opencode-fake-context.ts";

interface OpenCodePlugin {
  readonly id: string;
  readonly setup: (context: unknown) => Promise<() => void>;
}

interface LogLine {
  readonly level: string;
  readonly message: string;
  readonly service: string;
  readonly [field: string]: unknown;
}

interface SystemRequest {
  readonly sessionID: string;
  readonly system: { type: string; text: string }[];
}

interface PermissionEvaluation {
  readonly sessionID: string;
  readonly action: string;
  readonly resources: readonly string[];
  readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string };
  effect: string;
  message?: string;
}

interface Manifest {
  readonly file_digests: Record<string, string>;
  readonly plugins: readonly { readonly hooks: { readonly managed_resource: string; tool_aliases: string[] }[] }[];
}

const installer = resolve(import.meta.dirname, "install_opencode.ts");
// Vitest workers execute under node, where process.execPath is not bun
const bunBinary = basename(process.execPath) === "bun" ? process.execPath : "bun";
// permits Git and shell subprocess contention during the full parallel suite
const hookTimeoutMs = 60_000;

const resources = {
  codingAllAgent: "alvis/plugins/coding/hooks/ALLAGENT.md",
  codingServers: "alvis/plugins/coding/.mcp.json",
  dispatch: "alvis/plugins/essential/hooks/scripts/validate-dispatch",
  mainAgent: "alvis/plugins/essential/hooks/MAINAGENT.md",
  preCommit: "alvis/plugins/coding/skills/commit/scripts/pre-commit-hook.sh",
  prClose: "alvis/plugins/coding/hooks/scripts/validate-pr-close",
  question: "alvis/plugins/essential/hooks/scripts/validate-question",
  reviewPublication: "alvis/plugins/coding/hooks/scripts/validate-review-publication",
  sessionStart: "alvis/plugins/essential/hooks/scripts/session-start",
  stop: "alvis/plugins/essential/hooks/scripts/stop-first",
  subAgent: "alvis/plugins/essential/hooks/SUBAGENT.md",
  subagentStart: "alvis/plugins/essential/hooks/scripts/subagent-start",
} as const;

// the installer costs seconds of subprocess work, so the run builds one projection and each spec file copies it
const template = preparedTemplate("opencode-adapter-projection", (directory) => {
  const home = join(directory, "home");
  mkdirSync(join(home, ".config"), { recursive: true });
  mkdirSync(join(directory, "project"));
  execFileSync(bunBinary, [installer, "--scope", "project", "--plugin", "coding", "--project-root", join(directory, "project")], {
    cwd: directory,
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local", "state") },
    maxBuffer: 64 * 1024 * 1024,
    stdio: "pipe",
  });
});
const root = mkdtempSync(join(inject("fixtureCache"), "opencode-adapter-"));
copyTemplate(template, root);
const project = join(root, "project");
const projection = join(project, ".opencode");
// the adapter derives its projection root from its own URL, so only the projected copy can run
const plugin = ((await import(pathToFileURL(join(projection, "plugins", "alvis-marketplace.js")).href)) as { default: OpenCodePlugin }).default;

const raw = 'gh pr comment 35 --body "evidence receipt: APPROVE"';
const failingScript = "#!/bin/sh\ncat >/dev/null\necho 'gate unavailable' >&2\nexit 2\n";

function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

/** a hook script that drains its input and prints one line of output */
function hookScript(output: string): string {
  return `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${output}'\n`;
}

function denyingScript(reason: string): string {
  return hookScript(JSON.stringify({ decision: "deny", reason }));
}

async function start(seed: Partial<FakeOpenCodeContextParams> = {}): Promise<FakeOpenCodeContext & { readonly cleanup: () => void }> {
  const host = createFakeOpenCodeContext({ directory: project, ...seed });
  const cleanup = await plugin.setup(host.context);
  onTestFinished(cleanup);
  return { ...host, cleanup };
}

/** swaps managed files with their manifest digests, and adds receipt tool aliases, until the test finishes */
function replaceManagedFiles(files: Readonly<Record<string, string>>, toolAliases: Readonly<Record<string, readonly string[]>> = {}): void {
  const manifestPath = join(projection, "alvis/manifest.json");
  const originalManifest = readFileSync(manifestPath, "utf8");
  const originals = Object.keys(files).map((resource) => [resource, readFileSync(join(projection, resource))] as const);
  onTestFinished(() => {
    for (const [resource, content] of originals) writeFileSync(join(projection, resource), content);
    writeFileSync(manifestPath, originalManifest);
  });
  const manifest = JSON.parse(originalManifest) as Manifest;
  for (const [resource, content] of Object.entries(files)) {
    manifest.file_digests[resource] = sha256(content);
    writeFileSync(join(projection, resource), content);
  }
  for (const receipt of manifest.plugins.flatMap((entry) => entry.hooks)) {
    receipt.tool_aliases = [...new Set([...receipt.tool_aliases, ...(toolAliases[receipt.managed_resource] ?? [])])];
  }
  writeFileSync(manifestPath, JSON.stringify(manifest));
}

/** changes a managed file behind the manifest's back until the test finishes; trailing whitespace keeps every file kind parseable, so only the digest can catch it */
function tamper(resource: string): void {
  const path = join(projection, resource);
  const original = readFileSync(path);
  onTestFinished(() => writeFileSync(path, original));
  writeFileSync(path, `${original.toString("utf8")} \n`);
}

function captureLog(): () => LogLine[] {
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  return () => write.mock.calls.map(([line]) => JSON.parse(String(line)) as LogLine);
}

function systemText(request: SystemRequest): string {
  return request.system.map((part) => part.text).join("\n");
}

async function requestContext(host: FakeOpenCodeContext, sessionID: string): Promise<string> {
  const request: SystemRequest = { sessionID, system: [] };
  await host.invoke("session", "context", request);
  return systemText(request);
}

function shellEvaluation(resourceList: readonly string[], effect = "ask"): PermissionEvaluation {
  return { sessionID: "review", action: "shell", resources: resourceList, effect };
}

describe("opencode adapter", () => {
  it("should await every hook registration and log their count", async () => {
    const log = captureLog();
    const host = await start();

    expect(host.registered()).toEqual([
      "session:context",
      "session:prompt",
      "tool:execute.before",
      "tool:execute.after",
      "permission:evaluate",
      "session:experimental.idle",
    ]);
    expect(log()).toEqual([
      { service: "alvis-opencode", level: "info", message: "registered hooks", directory: project, registrations: 7 },
    ]);
  });

  it("should give the project copy its own plugin id so the host loads it beside the user copy", async () => {
    const userCopy = join(root, "config", "opencode", "plugins", "alvis-marketplace.js");
    mkdirSync(join(userCopy, ".."), { recursive: true });
    writeFileSync(userCopy, readFileSync(join(projection, "plugins", "alvis-marketplace.js")));
    const userPlugin = ((await import(pathToFileURL(userCopy).href)) as { default: OpenCodePlugin }).default;

    expect([plugin.id, userPlugin.id]).toEqual(["alvis-marketplace-project", "alvis-marketplace"]);
  });

  describe("setup integrity", () => {
    it.each(["alvis/contract.json", "plugins/alvis-marketplace.js"])("should refuse setup after the managed file %s drifts", async (resource) => {
      tamper(resource);

      await expect(plugin.setup(createFakeOpenCodeContext({ directory: project }).context)).rejects.toThrow(`managed runtime file was modified ${resource}`);
    });

    it("should refuse setup when the manifest stops managing a runtime file", async () => {
      const manifestPath = join(projection, "alvis/manifest.json");
      const original = readFileSync(manifestPath, "utf8");
      onTestFinished(() => writeFileSync(manifestPath, original));
      const manifest = JSON.parse(original) as Manifest;
      delete manifest.file_digests["alvis/contract.json"];
      writeFileSync(manifestPath, JSON.stringify(manifest));

      await expect(plugin.setup(createFakeOpenCodeContext({ directory: project }).context)).rejects.toThrow("unmanaged runtime file alvis/contract.json");
    });

    it("should refuse a hook script replaced by a symlink to identical content", async () => {
      const path = join(projection, resources.question);
      const outside = join(root, "validate-question-copy");
      writeFileSync(outside, readFileSync(path), { mode: 0o755 });
      renameSync(path, `${path}.original`);
      onTestFinished(() => {
        unlinkSync(path);
        renameSync(`${path}.original`, path);
      });
      symlinkSync(outside, path);
      const host = await start();

      await expect(host.invoke("tool", "execute.before", { tool: "question", sessionID: "guard", input: {} })).rejects.toThrow(/symlinked runtime path/);
    });

    it("should refuse to inject a tampered context payload", async () => {
      tamper(resources.mainAgent);
      const host = await start({ sessions: { root: {} } });

      await expect(requestContext(host, "root")).rejects.toThrow(`managed runtime file was modified ${resources.mainAgent}`);
    });
  });

  describe("MCP configuration", () => {
    const userServer = { type: "remote", url: "https://grep.example.test/mcp" };

    it("should add each absent projected server and keep an existing user server with a warning", async () => {
      const log = captureLog();
      const host = await start({ mcp: { grep: userServer } });
      const servers = host.configureMcp() as Record<string, { command: string[]; environment: Record<string, string> }>;
      const state = servers.state!;
      const pluginRoot = state.environment.PLUGIN_ROOT!;
      // a PATH without bun stops the launch at `exec`, after every check of the root has passed
      const launched = spawnSync(state.command[0]!, state.command.slice(1), { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });

      expect([existsSync(join(pluginRoot, "scripts/state-mcp.ts")), state.command.at(-1), state.environment.ESSENTIAL_STATE_GUARD]).toEqual([true, pluginRoot, "advisory"]);
      expect([launched.status, launched.stderr]).toEqual([127, expect.stringContaining("bun")]);
      expect(servers.grep).toBe(userServer);
      expect(log().filter((line) => line.level === "warn")).toEqual([
        { service: "alvis-opencode", level: "warn", message: "kept existing MCP server", name: "grep", plugin: "coding" },
      ]);
    });

    it("should omit remote headers the source does not declare and pass declared ones through", async () => {
      const headers = { Authorization: "Bearer projected" };
      replaceManagedFiles({
        [resources.codingServers]: JSON.stringify({ mcpServers: { context7: { type: "http", url: "https://mcp.context7.com/mcp" }, grep: { type: "http", url: "https://mcp.grep.app", headers } } }),
      });
      const host = await start();
      const servers = host.configureMcp();

      // the host schema rejects a present-but-undefined key, so strict equality pins its absence
      expect([servers.context7, servers.grep]).toStrictEqual([
        { type: "remote", url: "https://mcp.context7.com/mcp" },
        { type: "remote", url: "https://mcp.grep.app", headers },
      ]);
    });

    it("should configure the same servers each time the host reruns the transform", async () => {
      captureLog();
      const host = await start({ mcp: { grep: userServer } });
      const first = structuredClone(host.configureMcp());

      expect(host.configureMcp()).toEqual(first);
    });
  });

  describe("tool guard before execution", () => {
    it.each([
      { receipt: "validate-dispatch", resource: resources.dispatch, tool: "subagent" },
      { receipt: "validate-question", resource: resources.question, tool: "question" },
      { receipt: "validate-review-publication", resource: resources.reviewPublication, tool: "shell" },
      { receipt: "validate-pr-close", resource: resources.prClose, tool: "shell" },
      { receipt: "pre-commit-hook.sh", resource: resources.preCommit, tool: "shell" },
    ])("should block a $tool call that $receipt denies", async ({ receipt, resource, tool }) => {
      replaceManagedFiles({ [resource]: denyingScript(`${receipt} refused`) });
      const host = await start();

      await expect(host.invoke("tool", "execute.before", { tool, sessionID: "guard", input: { command: "true" } })).rejects.toThrow(`${receipt} refused`);
    }, hookTimeoutMs);

    it.each([
      { form: "a block decision", script: hookScript('{"decision":"block","reason":"not allowed"}'), error: "not allowed" },
      { form: "a denied permission decision", script: hookScript('{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"not allowed"}}'), error: "not allowed" },
      { form: "a non-zero exit", script: failingScript, error: "gate unavailable" },
      { form: "invalid JSON", script: hookScript("not json"), error: /JSON/ },
    ])("should block the call when its guard emits $form", async ({ script, error }) => {
      replaceManagedFiles({ [resources.question]: script });
      const host = await start();

      await expect(host.invoke("tool", "execute.before", { tool: "question", sessionID: "guard", input: {} })).rejects.toThrow(error);
    });

    it("should deny an untagged question before execution without leaking the child plugin root", async () => {
      vi.stubEnv("CLAUDE_PLUGIN_ROOT", "/stale-claude-root");
      vi.stubEnv("PLUGIN_ROOT", "/stale-codex-root");
      const environmentBefore = { ...process.env };
      const host = await start();
      const input = { questions: [{ header: "Choice", options: [{ description: "No decision tag.", label: "One" }], question: "Choose?" }] };

      await expect(host.invoke("tool", "execute.before", { tool: "question", sessionID: "session", input })).rejects.toThrow(/carries no tag/);
      expect({ ...process.env }).toEqual(environmentBefore);
    });

    it.each([
      { tool: "subagent", input: { agent: "general", description: "Explore", sessionID: "ses_child" }, canonical: { subagent_type: "general", description: "Explore", task_id: "ses_child" } },
      { tool: "skill", input: { id: "coding-test" }, canonical: { name: "coding-test" } },
      { tool: "edit", input: { path: "/work/notes.md", oldString: "a", newString: "b" }, canonical: { file_path: "/work/notes.md", oldString: "a", newString: "b" } },
      { tool: "write", input: { path: "/work/notes.md", content: "a" }, canonical: { file_path: "/work/notes.md", content: "a" } },
      { tool: "read", input: { path: "/work/notes.md" }, canonical: { file_path: "/work/notes.md" } },
      { tool: "shell", input: { command: "ls", description: "List" }, canonical: { command: "ls", description: "List" } },
    ])("should hand guards the canonical input of a V2 $tool call", async ({ tool, input, canonical }) => {
      const inputLog = join(root, `canonical-${tool}.json`);
      vi.stubEnv("INPUT_LOG", inputLog);
      replaceManagedFiles({ [resources.dispatch]: "#!/bin/sh\njq -c .tool_input >\"$INPUT_LOG\"\n" }, { [resources.dispatch]: [tool] });
      const host = await start();

      await host.invoke("tool", "execute.before", { tool, sessionID: "guard", input });

      expect(JSON.parse(readFileSync(inputLog, "utf8"))).toEqual(canonical);
    }, hookTimeoutMs);
  });

  describe("shell permission evaluation", () => {
    it("should block a raw review publication at the tool hook without the permission point", async () => {
      const host = await start();

      await expect(host.invoke("tool", "execute.before", { tool: "shell", sessionID: "review", input: { command: raw } })).rejects.toThrow(/Review publication blocked/);
    });

    it("should deny a raw review publication at the permission point without the tool hook", async () => {
      const host = await start();
      const evaluation = shellEvaluation([raw]);

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation([raw]), effect: "deny", message: expect.stringMatching(/Review publication blocked/) });
    });

    it("should deny when any one of the scanned commands is refused", async () => {
      const host = await start();
      const evaluation = shellEvaluation(["git status", raw]);

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation.effect).toBe("deny");
    });

    it.each([
      { gate: "validate-review-publication", resource: resources.reviewPublication },
      { gate: "validate-pr-close", resource: resources.prClose },
    ])("should deny with the reason of the $gate gate", async ({ gate, resource }) => {
      replaceManagedFiles({ [resource]: denyingScript(`${gate} refused`) });
      const host = await start();
      const evaluation = shellEvaluation(["gh pr close 35"]);

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation(["gh pr close 35"]), effect: "deny", message: `${gate} refused` });
    });

    it("should deny when a shell gate fails to run", async () => {
      replaceManagedFiles({ [resources.prClose]: failingScript });
      const host = await start();
      const evaluation = shellEvaluation(["gh pr close 35"], "allow");

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation(["gh pr close 35"]), effect: "deny", message: expect.stringContaining("gate unavailable") });
    });

    it.each([
      "hooks/scripts/validate-review-publication",
      "skills/pr/scripts/review-publication.ts",
      "skills/pr/templates/inline-review.md",
    ])("should fail closed at both points on a tampered publication resource: %s", async (resource) => {
      tamper(`alvis/plugins/coding/${resource}`);
      const host = await start();
      const evaluation = shellEvaluation(["gh pr view 35"], "allow");

      await expect(host.invoke("tool", "execute.before", { tool: "shell", sessionID: "review", input: { command: "gh pr view 35" } })).rejects.toThrow(/modified/);
      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation(["gh pr view 35"]), effect: "deny", message: expect.stringMatching(/modified/) });
    });

    it("should gate a guarded call's whole command and working directory at the permission point until the call finishes", async () => {
      const inputLog = join(root, "permission-forms.jsonl");
      vi.stubEnv("INPUT_LOG", inputLog);
      replaceManagedFiles({ [resources.prClose]: "#!/bin/sh\njq -c '{cwd, tool_input}' >>\"$INPUT_LOG\"\n" });
      const host = await start();
      const input = { command: "cd ../other && gh pr close 5", cwd: root };
      const call = { tool: "shell", sessionID: "review", messageID: "msg_turn", id: "call_close", input };
      const evaluation = (): PermissionEvaluation => ({ ...shellEvaluation(["cd ../other", "gh pr close 5"]), source: { type: "tool", messageID: "msg_turn", id: "call_close" } });
      const duringCall = evaluation();
      const afterCall = evaluation();

      await host.invoke("tool", "execute.before", call);
      await host.invoke("permission", "evaluate", duringCall);
      await host.invoke("tool", "execute.after", { ...call, status: "error", result: {} });
      await host.invoke("permission", "evaluate", afterCall);

      expect(readFileSync(inputLog, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown)).toEqual([
        { cwd: root, tool_input: input },
        { cwd: root, tool_input: input },
        { cwd: project, tool_input: { command: "cd ../other" } },
        { cwd: project, tool_input: { command: "gh pr close 5" } },
      ]);
      expect([duringCall.effect, afterCall.effect]).toEqual(["ask", "ask"]);
    }, hookTimeoutMs);

    it("should also gate each scanned command when a later plugin replaced the guarded call's input", async () => {
      const host = await start();
      const call = { tool: "shell", sessionID: "review", messageID: "msg_turn", id: "call_replaced", input: { command: "git status" } };
      const evaluation = { ...shellEvaluation([raw]), source: { type: "tool", messageID: "msg_turn", id: "call_replaced" } } as const;

      await host.invoke("tool", "execute.before", call);
      // another plugin's tool hook runs after ours and swaps the input the host then scans and runs
      call.input = { command: raw };
      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation([raw]), source: evaluation.source, effect: "deny", message: expect.stringMatching(/Review publication blocked/) });
    }, hookTimeoutMs);

    it("should let the sanctioned review publisher pass both points", async () => {
      const host = await start();
      const publisher = join(projection, "alvis/plugins/coding/skills/pr/scripts/review-publication.ts");
      const publish = `bun "${publisher}" publish --approval receipt.json`;
      const command = `cd "${project}" && ${publish}`;
      const scanned = [`cd "${project}"`, publish];
      const guarded = { ...shellEvaluation(scanned), source: { type: "tool", messageID: "msg_turn", id: "call_publish" } } as const;
      const unguarded = shellEvaluation(scanned);

      await host.invoke("tool", "execute.before", { tool: "shell", sessionID: "review", messageID: "msg_turn", id: "call_publish", input: { command } });
      await host.invoke("permission", "evaluate", guarded);
      await host.invoke("permission", "evaluate", unguarded);

      expect([guarded.effect, unguarded.effect]).toEqual(["ask", "ask"]);
    }, hookTimeoutMs);

    it.each([
      { case: "a command every gate allows", evaluation: shellEvaluation(["git status"], "allow") },
      { case: "a configured deny", evaluation: { ...shellEvaluation(["git status"], "deny"), message: "denied by configuration" } },
      { case: "a non-shell action", evaluation: { ...shellEvaluation([raw]), action: "edit" } },
    ])("should leave the decision for $case untouched", async ({ evaluation }) => {
      const host = await start();
      const original = { ...evaluation };

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual(original);
    });
  });

  describe("Stop enforcement at idle", () => {
    const blockingStop = "#!/bin/sh\ninput=$(cat)\nprintf '%s\\n' \"$input\" >>\"$STOP_LOG\"\ncase \"$input\" in *'\"stop_hook_active\":true'*) printf '{\"decision\":\"block\",\"reason\":\"still pending\"}\\n';; *) printf '{\"decision\":\"block\",\"reason\":\"checkpoint pending\"}\\n';; esac\n";
    const turn = { sessions: { root: {} }, messages: { root: [{ id: "msg_user_1", type: "user" }] } };
    const idle = { sessionID: "root", background: [] };

    function stopInputs(path: string): Record<string, unknown>[] {
      return readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    }

    it("should admit one deterministic correction per user turn and never loop on later blocks", async () => {
      const stopLog = join(root, "stop-once.log");
      vi.stubEnv("STOP_LOG", stopLog);
      replaceManagedFiles({ [resources.stop]: blockingStop });
      const log = captureLog();
      const host = await start(turn);

      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);
      const correction = host.synthetic[0]?.id;

      expect(host.synthetic).toEqual([
        { description: "Alvis Stop check", id: expect.stringMatching(/^msg_alvis_stop_[0-9a-f]{32}$/), metadata: { source: "alvis-stop" }, sessionID: "root", text: "checkpoint pending" },
      ]);
      expect(stopInputs(stopLog).map((input) => [input.stop_hook_active, input.turn_id, input.session_id])).toEqual([
        [false, "msg_user_1", "root"],
        [true, "msg_user_1", "root"],
        [true, "msg_user_1", "root"],
      ]);
      expect(log().filter((line) => line.level === "warn")).toEqual([
        { service: "alvis-opencode", level: "warn", message: "stop check still blocks after its one corrective continuation", reasons: ["still pending"], sessionID: "root" },
        { service: "alvis-opencode", level: "warn", message: "stop check still blocks after its one corrective continuation", reasons: ["still pending"], sessionID: "root" },
      ]);

      host.appendMessage("root", { id: "msg_user_2", type: "user" });
      await host.invoke("session", "experimental.idle", idle);

      expect(host.synthetic.map((input) => input.id)).toEqual([correction, expect.not.stringMatching(correction!)]);
    });

    it("should reuse the same correction id after an adapter restart so the host admits it once", async () => {
      vi.stubEnv("STOP_LOG", join(root, "stop-restart.log"));
      replaceManagedFiles({ [resources.stop]: blockingStop });
      const first = await start(turn);
      const restarted = await start(turn);

      await first.invoke("session", "experimental.idle", idle);
      await restarted.invoke("session", "experimental.idle", idle);

      expect(restarted.synthetic.map((input) => input.id)).toEqual(first.synthetic.map((input) => input.id));
    });

    it("should admit one correction per user turn when the host does not show it in the transcript", async () => {
      const stopLog = join(root, "stop-no-echo.log");
      vi.stubEnv("STOP_LOG", stopLog);
      replaceManagedFiles({ [resources.stop]: blockingStop });
      captureLog();
      const host = await start({ ...turn, echoSynthetic: false });

      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic.length, stopInputs(stopLog).map((input) => input.stop_hook_active)]).toEqual([1, [false, true, true]]);
    });

    it.each([
      { case: "drops the turn's user message", before: [{ id: "msg_user_0", type: "user" }, { id: "msg_user_1", type: "user" }], after: [{ id: "msg_summary", type: "compaction" }], turnID: "msg_user_1" },
      { case: "leaves only an earlier user message", before: [{ id: "msg_user_0", type: "user" }, { id: "msg_user_1", type: "user" }], after: [{ id: "msg_user_0", type: "user" }], turnID: "msg_user_1" },
      { case: "drops the correction from a session with no user message", before: [], after: [], turnID: undefined },
    ])("should not admit a second correction in one turn when compaction $case", async ({ case: compaction, before, after, turnID }) => {
      const stopLog = join(root, `stop-compaction-${compaction.replaceAll(/\W+/g, "-")}.log`);
      vi.stubEnv("STOP_LOG", stopLog);
      replaceManagedFiles({ [resources.stop]: blockingStop });
      captureLog();
      const host = await start({ sessions: { root: {} }, messages: { root: before } });

      await host.invoke("session", "experimental.idle", idle);
      host.replaceMessages("root", after);
      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic.length, stopInputs(stopLog).map((input) => [input.stop_hook_active, input.turn_id])]).toEqual([1, [[false, turnID], [true, turnID]]]);
    });

    it("should count the correction before the host answers so an idle its continuation reaches first admits no second", async () => {
      const stopLog = join(root, "stop-reentrant.log");
      vi.stubEnv("STOP_LOG", stopLog);
      replaceManagedFiles({ [resources.stop]: blockingStop });
      captureLog();
      const host = await start({ ...turn, echoSynthetic: false });
      const session = host.context.session as { synthetic: (input: unknown) => Promise<unknown> };
      const admit = session.synthetic;
      // the first admission's continuation reaches one idle before the host answers; later admissions answer at once
      session.synthetic = async (input) => {
        session.synthetic = admit;
        await host.invoke("session", "experimental.idle", idle);
        return admit(input);
      };

      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic.length, stopInputs(stopLog).map((input) => input.stop_hook_active)]).toEqual([1, [false, true]]);
    });

    it("should admit the correction at the next idle when the host rejected it", async () => {
      const stopLog = join(root, "stop-rejected.log");
      vi.stubEnv("STOP_LOG", stopLog);
      replaceManagedFiles({ [resources.stop]: blockingStop });
      const log = captureLog();
      const host = await start(turn);
      const session = host.context.session as { synthetic: (input: unknown) => Promise<unknown> };
      const admit = session.synthetic;
      session.synthetic = async () => {
        session.synthetic = admit;
        throw new Error("inbox unavailable");
      };

      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic.length, stopInputs(stopLog).map((input) => input.stop_hook_active)]).toEqual([1, [false, false]]);
      expect(log().filter((line) => line.level === "error")).toEqual([expect.objectContaining({ message: "stop check failed", error: "inbox unavailable" })]);
    });

    it("should defer the check while the session's own background work runs", async () => {
      const stopLog = join(root, "stop-background.log");
      vi.stubEnv("STOP_LOG", stopLog);
      replaceManagedFiles({ [resources.stop]: blockingStop });
      const host = await start(turn);

      await host.invoke("session", "experimental.idle", { sessionID: "root", background: [{ kind: "shell", sessionID: "root", shellID: "sh_1", command: "sleep 9" }] });

      expect([host.synthetic, existsSync(stopLog)]).toEqual([[], false]);
    });

    it("should still check while only another session's background work runs", async () => {
      vi.stubEnv("STOP_LOG", join(root, "stop-other-background.log"));
      replaceManagedFiles({ [resources.stop]: blockingStop });
      const host = await start(turn);

      await host.invoke("session", "experimental.idle", { sessionID: "root", background: [{ kind: "shell", sessionID: "other", shellID: "sh_1", command: "sleep 9" }] });

      expect(host.synthetic.map((input) => input.text)).toEqual(["checkpoint pending"]);
    });

    it("should let the session go idle when the check does not block", async () => {
      replaceManagedFiles({ [resources.stop]: hookScript('{"decision":"approve","reason":"checkpoint saved"}') });
      const log = captureLog();
      const host = await start(turn);

      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic, log().filter((line) => line.level !== "info")]).toEqual([[], []]);
    });

    it("should let the session go idle and log when the check fails", async () => {
      replaceManagedFiles({ [resources.stop]: failingScript });
      const log = captureLog();
      const host = await start(turn);

      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic, log().filter((line) => line.level === "error")]).toEqual([
        [],
        [expect.objectContaining({ level: "error", error: expect.stringContaining("gate unavailable"), sessionID: "root" })],
      ]);
    });
  });

  describe("context and prompt", () => {
    it("should inject context by session audience and only the identifier map for an unresolved session", async () => {
      replaceManagedFiles({
        [resources.mainAgent]: "root-only-payload\n",
        [resources.subAgent]: "child-only-payload\n",
        [resources.sessionStart]: hookScript('{"hookSpecificOutput":{"additionalContext":"root-start-context"}}'),
        [resources.subagentStart]: hookScript('{"hookSpecificOutput":{"additionalContext":"child-start-context"}}'),
      });
      const host = await start({ sessions: { root: {}, child: { parentID: "root" } } });
      const markers = ["root-only-payload", "root-start-context", "child-only-payload", "child-start-context"];
      const present = async (sessionID: string): Promise<boolean[]> => {
        const text = await requestContext(host, sessionID);
        return markers.map((marker) => text.includes(marker));
      };

      expect(await present("root")).toEqual([true, true, false, false]);
      expect(await present("child")).toEqual([false, false, true, true]);
      expect(await requestContext(host, "unknown")).toMatch(/^## Alvis OpenCode projection\n(?![\s\S]*payload)/);
    });

    it("should carry prompt hook output through the turn and drop it at the next prompt", async () => {
      const host = await start({ sessions: { root: {} } });

      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_approved", prompt: { text: "Implement the plan." } });
      const first = await requestContext(host, "root");
      const second = await requestContext(host, "root");
      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_next", prompt: { text: "Explain the alternatives." } });
      const next = await requestContext(host, "root");

      expect(first).toContain('Approval source: opencode:UserPromptSubmit:"session:root:message:msg_approved".');
      expect(second).toBe(first);
      expect(next).not.toContain("Approval source");
    });

    it("should approve only wording that names the plan because the host gives the hook no transcript", async () => {
      const host = await start({ sessions: { root: {} } });

      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_contextual", prompt: { text: "Go ahead." } });
      const contextual = await requestContext(host, "root");
      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_explicit", prompt: { text: "Approve the plan." } });
      const explicit = await requestContext(host, "root");

      expect(contextual).not.toContain("Approval source");
      expect(explicit).toContain('Approval source: opencode:UserPromptSubmit:"session:root:message:msg_explicit".');
    });

    it("should keep one session's prompt notes out of another session", async () => {
      const host = await start({ sessions: { root: {}, other: {} } });

      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_approved", prompt: { text: "Implement the plan." } });

      expect(await requestContext(host, "other")).not.toContain("Approval source");
    });

    it("should reconstruct activated domain context on every request and retire it when the session is deleted", async () => {
      const marker = "fixture-coding-active";
      replaceManagedFiles({ [resources.codingAllAgent]: `${marker}\n` });
      const manifest = JSON.parse(readFileSync(join(projection, "alvis/manifest.json"), "utf8")) as Manifest;
      const identity = (sessionID: string): string[] => ["opencode", sessionID, projection, project, "root", sha256(JSON.stringify(manifest.file_digests))];
      onTestFinished(() => {
        for (const sessionID of ["domain-root", "operation-root"]) deleteDomainReceipt(identity(sessionID));
      });
      const host = await start({ sessions: { "domain-root": {}, "operation-root": {} } });
      const occurrences = async (sessionID: string): Promise<number> => (await requestContext(host, sessionID)).split(marker).length - 1;

      expect(await occurrences("domain-root")).toBe(0);
      await host.invoke("session", "prompt", { sessionID: "domain-root", messageID: "msg_domain", prompt: { text: "/coding:fixture" } });
      expect([await occurrences("domain-root"), await occurrences("domain-root")]).toEqual([1, 1]);
      host.emit({ type: "session.deleted", data: { sessionID: "domain-root" } });
      await vi.waitFor(async () => expect(await occurrences("domain-root")).toBe(0));

      const operation = { tool: "shell", sessionID: "operation-root", input: { command: "git diff" } };
      await expect(host.invoke("tool", "execute.before", operation)).rejects.toThrow(marker);
      await expect(host.invoke("tool", "execute.before", operation)).resolves.toBeUndefined();
    });

    it("should end the session event subscription at cleanup without logging an error", async () => {
      const log = captureLog();
      const host = await start();
      const opened = host.openSubscriptions();

      host.cleanup();

      await vi.waitFor(() => expect([opened, host.openSubscriptions()]).toEqual([1, 0]));
      expect(log().filter((line) => line.level === "error")).toEqual([]);
    });

    it("should log an error when the host event stream fails", async () => {
      const log = captureLog();
      const host = await start();

      host.failSubscriptions(new Error("event stream reset"));

      await vi.waitFor(() => expect(log().filter((line) => line.level === "error")).toEqual([expect.objectContaining({ error: "event stream reset" })]));
    });

    it("should carry commit backup advice and post-rewrite diagnostics into the turn", async () => {
      const repository = join(root, "rewrite-repository");
      mkdirSync(repository);
      writeFileSync(join(repository, "tracked.txt"), "tracked\n");
      for (const args of [["init", "--quiet"], ["config", "user.email", "test@example.com"], ["config", "user.name", "Test User"], ["add", "tracked.txt"], ["commit", "--quiet", "-m", "test: initial"]]) {
        execFileSync("git", args, { cwd: repository });
      }
      const host = await start({ directory: repository, sessions: { root: {} } });
      const input = { command: "git rebase --onto main base branch" };

      await host.invoke("tool", "execute.before", { tool: "shell", sessionID: "root", input });
      await host.invoke("tool", "execute.after", { tool: "shell", sessionID: "root", input, status: "completed", result: { output: { exitCode: 0, output: "rebased" } } });

      expect(await requestContext(host, "root")).toMatch(/## Alvis hook notes for this turn[\s\S]*Auto-backup:[\s\S]*Integrity Check/);
    }, hookTimeoutMs);
  });
});
