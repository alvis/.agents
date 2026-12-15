import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  allowScript,
  createGateRepo,
  denyingScript,
  failingScript,
  hookScript,
  makeDirectory,
  replaceWithLink,
  repoRoot,
  startAdapter,
  writeText,
} from "./fixture-repo.ts";

import type { StartedAdapter } from "./fixture-repo.ts";

interface PermissionEvaluation {
  readonly sessionID: string;
  readonly action: string;
  readonly resources: readonly string[];
  readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string };
  effect: string;
  message?: string;
}

/** each gate the adapter runs, as the path under plugins/ a fixture checkout holds it */
const gates = {
  dispatch: "essential/hooks/scripts/validate-dispatch",
  question: "essential/hooks/scripts/validate-question",
  reviewPublication: "coding/hooks/scripts/validate-review-publication",
  prClose: "coding/hooks/scripts/validate-pr-close",
  preCommit: "coding/skills/commit/scripts/pre-commit-hook.sh",
  postRewrite: "coding/skills/commit/scripts/post-rewrite-hook.sh",
  stop: "essential/hooks/scripts/stop-first",
} as const;

// a raw review comment the review-publication gate refuses and the permission point must refuse too
const raw = 'gh pr comment 35 --body "evidence receipt: APPROVE"';
const closing = ["gh", "pr", "close", "5"].join(" ");

/** replaces one gate of a fixture checkout */
function replaceGate(repo: string, gate: string, script: string): void {
  writeText(repo, `plugins/${gate}`, script, true);
}

/** a gate that appends the JSON it receives to the file named by INPUT_LOG, then allows */
function recordingGate(filter: string): string {
  return `#!/bin/sh\njq -c '${filter}' >>"$INPUT_LOG"\n`;
}

/** reads the JSON lines a recording gate wrote */
function recorded(path: string): unknown[] {
  return readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown);
}

/** a fresh path for a recording gate's log, exposed to gates through INPUT_LOG */
function inputLog(): string {
  const path = join(makeDirectory("opencode-log-"), "input.jsonl");
  vi.stubEnv("INPUT_LOG", path);
  return path;
}

function shellEvaluation(resourceList: readonly string[], effect = "ask"): PermissionEvaluation {
  return { sessionID: "review", action: "shell", resources: resourceList, effect };
}

/** the host's contract with each named gate's registration changed */
function withScriptPolicy(changes: Readonly<Record<string, Record<string, unknown>>>): (contract: Record<string, unknown>) => Record<string, unknown> {
  return (contract) => {
    const hooks = structuredClone(contract.opencode_hooks) as { scripts: Record<string, Record<string, unknown>> };
    for (const [name, change] of Object.entries(changes)) hooks.scripts[name] = { ...hooks.scripts[name], ...change };
    return { ...contract, opencode_hooks: hooks };
  };
}

async function guard(host: StartedAdapter, call: Record<string, unknown>): Promise<void> {
  await host.invoke("tool", "execute.before", call);
}

describe("opencode adapter hook gates", () => {
  describe("tool guard before execution", () => {
    it.each([
      { gate: "validate-dispatch", resource: gates.dispatch, tool: "subagent" },
      { gate: "validate-question", resource: gates.question, tool: "question" },
      { gate: "validate-review-publication", resource: gates.reviewPublication, tool: "shell" },
      { gate: "validate-pr-close", resource: gates.prClose, tool: "shell" },
      { gate: "pre-commit-hook.sh", resource: gates.preCommit, tool: "shell" },
    ])("should block a $tool call that $gate denies", async ({ gate, resource, tool }) => {
      const repo = createGateRepo();
      replaceGate(repo, resource, denyingScript(`${gate} refused`));
      const host = await startAdapter({ repo });

      await expect(guard(host, { tool, sessionID: "guard", input: { command: "true" } })).rejects.toThrow(`${gate} refused`);
    });

    it.each([
      { form: "a block decision", script: hookScript('{"decision":"block","reason":"not allowed"}'), error: "not allowed" },
      { form: "a denied permission decision", script: hookScript('{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"not allowed"}}'), error: "not allowed" },
      { form: "a denial with no reason", script: hookScript('{"decision":"deny"}'), error: "question denied" },
      { form: "a non-zero exit", script: failingScript, error: "gate unavailable" },
      { form: "a non-zero exit with no message", script: "#!/bin/sh\ncat >/dev/null\nexit 3\n", error: "exit 3" },
      { form: "invalid JSON", script: hookScript("not json"), error: "question hook emitted invalid JSON" },
    ])("should block the call when its guard emits $form", async ({ script, error }) => {
      const repo = createGateRepo();
      replaceGate(repo, gates.question, script);
      const host = await startAdapter({ repo });

      await expect(guard(host, { tool: "question", sessionID: "guard", input: {} })).rejects.toThrow(error);
    });

    it.each([
      { form: "an allow decision with a reason", output: '{"decision":"allow","reason":"checked"}', note: "checked" },
      { form: "extra context", output: '{"hookSpecificOutput":{"additionalContext":"read the plan first"}}', note: "read the plan first" },
    ])("should let the call run and carry the note when its guard emits $form", async ({ output, note }) => {
      const repo = createGateRepo();
      replaceGate(repo, gates.question, hookScript(output));
      const host = await startAdapter({ repo, seed: { sessions: { root: {} } } });

      await guard(host, { tool: "question", sessionID: "root", input: {} });
      const request = { sessionID: "root", system: [] as { text: string }[] };
      await host.invoke("session", "context", request);

      expect(request.system.map((part) => part.text).join("\n")).toMatch(new RegExp(`## Alvis hook notes for this turn\\s+${note}`));
    });

    it("should hand a gate its own plugin root and no other harness's root variable", async () => {
      vi.stubEnv("CLAUDE_PLUGIN_ROOT", "/stale-claude-root");
      vi.stubEnv("GROK_PLUGIN_ROOT", "/stale-grok-root");
      vi.stubEnv("PLUGIN_ROOT", "/stale-codex-root");
      const log = inputLog();
      const repo = createGateRepo();
      replaceGate(repo, gates.question, `#!/bin/sh\ncat >/dev/null\nprintf '%s|%s|%s\\n' "$PLUGIN_ROOT" "\${CLAUDE_PLUGIN_ROOT-unset}" "\${GROK_PLUGIN_ROOT-unset}" >>"$INPUT_LOG"\n`);
      const host = await startAdapter({ repo });
      const environmentBefore = { ...process.env };

      await guard(host, { tool: "question", sessionID: "guard", input: {} });

      expect(readFileSync(log, "utf8")).toBe(`${join(repo, "plugins/essential")}|unset|unset\n`);
      expect({ ...process.env }).toEqual(environmentBefore);
    });

    it.each([
      { tool: "subagent", input: { agent: "general", description: "Explore", sessionID: "ses_child" }, canonical: { subagent_type: "general", description: "Explore", task_id: "ses_child" } },
      { tool: "skill", input: { id: "coding:test" }, canonical: { name: "coding:test" } },
      { tool: "edit", input: { path: "/work/notes.md", oldString: "a", newString: "b" }, canonical: { file_path: "/work/notes.md", oldString: "a", newString: "b" } },
      { tool: "write", input: { path: "/work/notes.md", content: "a" }, canonical: { file_path: "/work/notes.md", content: "a" } },
      { tool: "read", input: { path: "/work/notes.md" }, canonical: { file_path: "/work/notes.md" } },
      { tool: "shell", input: { command: "ls", description: "List" }, canonical: { command: "ls", description: "List" } },
    ])("should hand guards the canonical input of a V2 $tool call", async ({ tool, input, canonical }) => {
      const log = inputLog();
      const repo = createGateRepo(withScriptPolicy({ "validate-dispatch": { opencode_aliases: ["subagent", "skill", "edit", "write", "read", "shell"] } }));
      replaceGate(repo, gates.dispatch, recordingGate(".tool_input"));
      const host = await startAdapter({ repo });

      await guard(host, { tool, sessionID: "guard", input });

      expect(recorded(log)).toEqual([canonical]);
    });

    it("should run no gate for a tool no receipt names", async () => {
      const log = inputLog();
      const repo = createGateRepo();
      replaceGate(repo, gates.question, recordingGate("."));
      const host = await startAdapter({ repo });

      await guard(host, { tool: "unrelated", sessionID: "guard", input: {} });

      expect(existsSync(log)).toBe(false);
    });

    it("should deny an untagged question with the real gate", async () => {
      const host = await startAdapter({ repo: repoRoot });
      const input = { questions: [{ header: "Choice", options: [{ description: "No decision tag.", label: "One" }], question: "Choose?" }] };

      await expect(guard(host, { tool: "question", sessionID: "session", input })).rejects.toThrow(/carries no tag/);
    });

    it("should block a raw review publication at the tool hook with the real gate", async () => {
      const host = await startAdapter({ repo: repoRoot });

      await expect(guard(host, { tool: "shell", sessionID: "review", input: { command: raw } })).rejects.toThrow(/Review publication blocked/);
    });
  });

  describe("gate audiences", () => {
    const policy = withScriptPolicy({ "validate-question": { audiences: ["root"] } });
    const sessions = { root: {}, child: { parentID: "root" } };

    it.each([
      { session: "root", outcome: "deny" },
      { session: "child", outcome: "allow" },
    ])("should $outcome a $session session's call when the gate serves the root audience only", async ({ session, outcome }) => {
      const repo = createGateRepo(policy);
      replaceGate(repo, gates.question, denyingScript("root gate refused"));
      const host = await startAdapter({ repo, seed: { sessions } });
      const call = guard(host, { tool: "question", sessionID: session, input: {} });

      if (outcome === "deny") await expect(call).rejects.toThrow("root gate refused");
      else await expect(call).resolves.toBeUndefined();
    });

    it("should skip a gate for one audience and still run a gate for both when the session cannot be found", async () => {
      const repo = createGateRepo(policy);
      replaceGate(repo, gates.question, denyingScript("root gate refused"));
      replaceGate(repo, gates.dispatch, denyingScript("both-audience gate refused"));
      const host = await startAdapter({ repo, seed: { sessions } });

      await expect(guard(host, { tool: "question", sessionID: "ghost", input: {} })).resolves.toBeUndefined();
      await expect(guard(host, { tool: "subagent", sessionID: "ghost", input: {} })).rejects.toThrow("both-audience gate refused");
      expect(host.log().filter((line) => line.message === "could not resolve hook audience")).toEqual([
        { service: "alvis-opencode", level: "warn", message: "could not resolve hook audience", sessionID: "ghost", error: "Session not found: ghost" },
      ]);
    });
  });

  describe("tool result review after execution", () => {
    const completed = (input: Record<string, unknown>, output: Record<string, unknown>): Record<string, unknown> => ({
      tool: "shell",
      sessionID: "root",
      id: "call_1",
      input,
      status: "completed",
      result: { output },
    });

    it("should hand the review gate the call, its exit code and its output", async () => {
      const log = inputLog();
      const repo = createGateRepo();
      replaceGate(repo, gates.postRewrite, recordingGate("{hook_event_name, tool_name, tool_input, exit_code, tool_output}"));
      const host = await startAdapter({ repo });

      await host.invoke("tool", "execute.after", completed({ command: "git status" }, { exitCode: 3, output: "text" }));

      expect(recorded(log)).toEqual([
        { hook_event_name: "PostToolUse", tool_name: "shell", tool_input: { command: "git status" }, exit_code: 3, tool_output: { exitCode: 3, output: "text", exit_code: 3 } },
      ]);
    });

    it("should resolve a relative working directory in the call against the location", async () => {
      const log = inputLog();
      const repo = createGateRepo();
      replaceGate(repo, gates.postRewrite, recordingGate(".cwd"));
      const host = await startAdapter({ repo });

      await host.invoke("tool", "execute.after", completed({ command: "ls", cwd: "sub" }, {}));

      expect(recorded(log)).toEqual([join(host.directory, "sub")]);
    });

    it("should not review a call that did not complete", async () => {
      const log = inputLog();
      const repo = createGateRepo();
      replaceGate(repo, gates.postRewrite, recordingGate("."));
      const host = await startAdapter({ repo });

      await host.invoke("tool", "execute.after", { ...completed({ command: "ls" }, {}), status: "error" });

      expect(existsSync(log)).toBe(false);
    });

    it("should review a call whose result carries no structured output", async () => {
      const log = inputLog();
      const repo = createGateRepo();
      replaceGate(repo, gates.postRewrite, recordingGate(".tool_output"));
      const host = await startAdapter({ repo });

      await host.invoke("tool", "execute.after", { ...completed({ command: "ls" }, {}), result: { output: "plain text" } });

      expect(recorded(log)).toEqual([{}]);
    });
  });

  describe("shell permission evaluation", () => {
    it("should deny a raw review publication at the permission point without the tool hook", async () => {
      const host = await startAdapter({ repo: repoRoot });
      const evaluation = shellEvaluation([raw]);

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation([raw]), effect: "deny", message: expect.stringMatching(/Review publication blocked/) });
    });

    it("should deny when any one of the scanned commands is refused", async () => {
      const host = await startAdapter({ repo: repoRoot });
      const evaluation = shellEvaluation(["git status", raw]);

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation.effect).toBe("deny");
    });

    it("should let the sanctioned review publisher pass the tool hook and the permission point", async () => {
      const host = await startAdapter({ repo: repoRoot });
      const publisher = join(repoRoot, "plugins/coding/skills/pr/scripts/review-publication.ts");
      const publish = `bun "${publisher}" publish --approval receipt.json`;
      const scanned = [`cd "${host.directory}"`, publish];
      const guarded = { ...shellEvaluation(scanned), source: { type: "tool", messageID: "msg_turn", id: "call_publish" } } as const;
      const unguarded = shellEvaluation(scanned);

      await guard(host, { tool: "shell", sessionID: "review", messageID: "msg_turn", id: "call_publish", input: { command: `cd "${host.directory}" && ${publish}` } });
      await host.invoke("permission", "evaluate", guarded);
      await host.invoke("permission", "evaluate", unguarded);

      expect([guarded.effect, unguarded.effect]).toEqual(["ask", "ask"]);
    });

    it.each([
      { gate: "validate-review-publication", resource: gates.reviewPublication },
      { gate: "validate-pr-close", resource: gates.prClose },
    ])("should deny with the reason of the $gate gate", async ({ gate, resource }) => {
      const repo = createGateRepo();
      replaceGate(repo, resource, denyingScript(`${gate} refused`));
      const host = await startAdapter({ repo });
      const evaluation = shellEvaluation([closing]);

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation([closing]), effect: "deny", message: `${gate} refused` });
    });

    it("should deny when a shell gate fails to run", async () => {
      const repo = createGateRepo();
      replaceGate(repo, gates.prClose, failingScript);
      const host = await startAdapter({ repo });
      const evaluation = shellEvaluation([closing], "allow");

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation([closing]), effect: "deny", message: expect.stringContaining("gate unavailable") });
    });

    describe("a file the publication gate reads", () => {
      const gateFiles = [
        { file: "the gate script", resource: gates.reviewPublication },
        { file: "the gate's runtime", resource: "coding/skills/pr/scripts/review-publication.ts" },
        { file: "a template it lists", resource: "coding/skills/pr/templates/inline-review.md" },
      ];
      const tamperings = [
        { form: "disappears", tamper: (repo: string, resource: string) => rmSync(join(repo, "plugins", resource)), failure: (resource: string) => `missing plugin file ${resource}` },
        {
          form: "is replaced by a link out of plugins",
          tamper: (repo: string, resource: string) => replaceWithLink(repo, `plugins/${resource}`, writeText(makeDirectory("opencode-outside-"), "outside.txt", "outside\n", true)),
          failure: (resource: string) => `plugin path escapes plugins ${resource}`,
        },
      ];

      it.each(gateFiles.flatMap((gateFile) => tamperings.map((tampering) => ({ ...gateFile, ...tampering }))))("should fail closed at both points when $file $form after setup", async ({ resource, tamper, failure }) => {
        const repo = createGateRepo();
        const host = await startAdapter({ repo });
        tamper(repo, resource);
        const evaluation = shellEvaluation(["gh pr view 35"], "allow");

        await expect(guard(host, { tool: "shell", sessionID: "review", input: { command: "gh pr view 35" } })).rejects.toThrow(failure(resource));
        await host.invoke("permission", "evaluate", evaluation);

        expect(evaluation).toEqual({ ...shellEvaluation(["gh pr view 35"]), effect: "deny", message: failure(resource) });
      });
    });

    it("should gate a guarded call's whole command and working directory at the permission point until the call finishes", async () => {
      const log = inputLog();
      const repo = createGateRepo();
      replaceGate(repo, gates.prClose, recordingGate("{cwd, tool_input}"));
      const host = await startAdapter({ repo });
      const elsewhere = makeDirectory("opencode-elsewhere-");
      const input = { command: `cd ../other && ${closing}`, cwd: elsewhere };
      const call = { tool: "shell", sessionID: "review", messageID: "msg_turn", id: "call_close", input };
      const evaluation = (): PermissionEvaluation => ({ ...shellEvaluation(["cd ../other", closing]), source: { type: "tool", messageID: "msg_turn", id: "call_close" } });
      const duringCall = evaluation();
      const afterCall = evaluation();

      await guard(host, call);
      await host.invoke("permission", "evaluate", duringCall);
      await host.invoke("tool", "execute.after", { ...call, status: "error", result: {} });
      await host.invoke("permission", "evaluate", afterCall);

      expect(recorded(log)).toEqual([
        { cwd: elsewhere, tool_input: input },
        { cwd: elsewhere, tool_input: input },
        { cwd: host.directory, tool_input: { command: "cd ../other" } },
        { cwd: host.directory, tool_input: { command: closing } },
      ]);
      expect([duringCall.effect, afterCall.effect]).toEqual(["ask", "ask"]);
    });

    it("should also gate each scanned command when a later plugin replaced the guarded call's input", async () => {
      const host = await startAdapter({ repo: repoRoot });
      const call = { tool: "shell", sessionID: "review", messageID: "msg_turn", id: "call_replaced", input: { command: "git status" } };
      const evaluation = { ...shellEvaluation([raw]), source: { type: "tool", messageID: "msg_turn", id: "call_replaced" } } as const;

      await guard(host, call);
      // another plugin's tool hook runs after ours and swaps the input the host then scans and runs
      call.input = { command: raw };
      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual({ ...shellEvaluation([raw]), source: evaluation.source, effect: "deny", message: expect.stringMatching(/Review publication blocked/) });
    });

    it("should gate each scanned command alone when the guarded call was for another tool", async () => {
      const log = inputLog();
      const repo = createGateRepo(withScriptPolicy({ "validate-pr-close": { opencode_permission_actions: ["shell", "question"] } }));
      replaceGate(repo, gates.prClose, recordingGate(".tool_input"));
      const host = await startAdapter({ repo });
      const evaluation = { ...shellEvaluation(["ls"]), source: { type: "tool", messageID: "msg_turn", id: "call_q" } } as const;

      await guard(host, { tool: "question", sessionID: "review", messageID: "msg_turn", id: "call_q", input: { command: "ls -la" } });
      await host.invoke("permission", "evaluate", evaluation);

      expect(recorded(log)).toEqual([{ command: "ls" }]);
    });

    it.each([
      { case: "a command every gate allows", evaluation: shellEvaluation(["git status"], "allow") },
      { case: "a configured deny", evaluation: { ...shellEvaluation(["git status"], "deny"), message: "denied by configuration" } },
      { case: "a non-shell action", evaluation: { ...shellEvaluation([raw]), action: "edit" } },
    ])("should leave the decision for $case untouched", async ({ evaluation }) => {
      const repo = createGateRepo();
      const host = await startAdapter({ repo });
      const original = { ...evaluation };

      await host.invoke("permission", "evaluate", evaluation);

      expect(evaluation).toEqual(original);
    });
  });

  describe("Stop enforcement at idle", () => {
    const blockingStop = "#!/bin/sh\ninput=$(cat)\nprintf '%s\\n' \"$input\" >>\"$INPUT_LOG\"\ncase \"$input\" in *'\"stop_hook_active\":true'*) printf '{\"decision\":\"block\",\"reason\":\"still pending\"}\\n';; *) printf '{\"decision\":\"block\",\"reason\":\"checkpoint pending\"}\\n';; esac\n";
    const turn = { sessions: { root: {} }, messages: { root: [{ id: "msg_user_1", type: "user" }] } };
    const idle = { sessionID: "root", background: [] };

    /** a fixture checkout whose Stop gate blocks, and where its inputs are logged */
    async function blockedAdapter(seed: Parameters<typeof startAdapter>[0]["seed"] = turn): Promise<{ readonly host: StartedAdapter; readonly log: string; readonly repo: string }> {
      const log = inputLog();
      const repo = createGateRepo();
      replaceGate(repo, gates.stop, blockingStop);
      return { host: await startAdapter({ repo, seed }), log, repo };
    }

    function stopInputs(path: string): Record<string, unknown>[] {
      return recorded(path) as Record<string, unknown>[];
    }

    it("should admit one deterministic correction per user turn and never loop on later blocks", async () => {
      const { host, log } = await blockedAdapter();

      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);
      const correction = host.synthetic[0]?.id;

      expect(host.synthetic).toEqual([
        { description: "Alvis Stop check", id: expect.stringMatching(/^msg_alvis_stop_[0-9a-f]{32}$/), metadata: { source: "alvis-stop" }, sessionID: "root", text: "checkpoint pending" },
      ]);
      expect(stopInputs(log).map((input) => [input.stop_hook_active, input.turn_id, input.session_id])).toEqual([
        [false, "msg_user_1", "root"],
        [true, "msg_user_1", "root"],
        [true, "msg_user_1", "root"],
      ]);
      expect(host.log().filter((line) => line.level === "warn")).toEqual([
        { service: "alvis-opencode", level: "warn", message: "stop check still blocks after its one corrective continuation", reasons: ["still pending"], sessionID: "root" },
        { service: "alvis-opencode", level: "warn", message: "stop check still blocks after its one corrective continuation", reasons: ["still pending"], sessionID: "root" },
      ]);

      host.appendMessage("root", { id: "msg_user_2", type: "user" });
      await host.invoke("session", "experimental.idle", idle);

      expect(host.synthetic.map((input) => input.id)).toEqual([correction, expect.not.stringMatching(correction!)]);
    });

    it("should reuse the same correction id after an adapter restart so the host admits it once", async () => {
      const { host: first, repo } = await blockedAdapter();
      const restarted = await startAdapter({ repo, seed: turn });

      await first.invoke("session", "experimental.idle", idle);
      await restarted.invoke("session", "experimental.idle", idle);

      expect(restarted.synthetic.map((input) => input.id)).toEqual(first.synthetic.map((input) => input.id));
    });

    it("should admit one correction per user turn when the host does not show it in the transcript", async () => {
      const { host, log } = await blockedAdapter({ ...turn, echoSynthetic: false });

      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic.length, stopInputs(log).map((input) => input.stop_hook_active)]).toEqual([1, [false, true, true]]);
    });

    it.each([
      { case: "drops the turn's user message", before: [{ id: "msg_user_0", type: "user" }, { id: "msg_user_1", type: "user" }], after: [{ id: "msg_summary", type: "compaction" }], turnID: "msg_user_1" },
      { case: "leaves only an earlier user message", before: [{ id: "msg_user_0", type: "user" }, { id: "msg_user_1", type: "user" }], after: [{ id: "msg_user_0", type: "user" }], turnID: "msg_user_1" },
      { case: "drops the correction from a session with no user message", before: [], after: [], turnID: undefined },
    ])("should not admit a second correction in one turn when compaction $case", async ({ before, after, turnID }) => {
      const { host, log } = await blockedAdapter({ sessions: { root: {} }, messages: { root: before } });

      await host.invoke("session", "experimental.idle", idle);
      host.replaceMessages("root", after);
      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic.length, stopInputs(log).map((input) => [input.stop_hook_active, input.turn_id])]).toEqual([1, [[false, turnID], [true, turnID]]]);
    });

    it("should count the correction before the host answers so an idle its continuation reaches first admits no second", async () => {
      const { host, log } = await blockedAdapter({ ...turn, echoSynthetic: false });
      const session = host.context.session as { synthetic: (input: unknown) => Promise<unknown> };
      const admit = session.synthetic;
      // the first admission's continuation reaches one idle before the host answers; later admissions answer at once
      session.synthetic = async (input) => {
        session.synthetic = admit;
        await host.invoke("session", "experimental.idle", idle);
        return admit(input);
      };

      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic.length, stopInputs(log).map((input) => input.stop_hook_active)]).toEqual([1, [false, true]]);
    });

    it("should admit the correction at the next idle when the host rejected it", async () => {
      const { host, log } = await blockedAdapter();
      const session = host.context.session as { synthetic: (input: unknown) => Promise<unknown> };
      const admit = session.synthetic;
      session.synthetic = async () => {
        session.synthetic = admit;
        throw new Error("inbox unavailable");
      };

      await host.invoke("session", "experimental.idle", idle);
      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic.length, stopInputs(log).map((input) => input.stop_hook_active)]).toEqual([1, [false, false]]);
      expect(host.log().filter((line) => line.level === "error")).toEqual([
        { service: "alvis-opencode", level: "error", message: "stop check failed", error: "inbox unavailable", sessionID: "root" },
      ]);
    });

    it("should defer the check while the session's own background work runs", async () => {
      const { host, log } = await blockedAdapter();

      await host.invoke("session", "experimental.idle", { sessionID: "root", background: [{ kind: "shell", sessionID: "root", shellID: "sh_1", command: "sleep 9" }] });

      expect([host.synthetic, existsSync(log)]).toEqual([[], false]);
    });

    it("should still check while only another session's background work runs", async () => {
      const { host } = await blockedAdapter();

      await host.invoke("session", "experimental.idle", { sessionID: "root", background: [{ kind: "shell", sessionID: "other", shellID: "sh_1", command: "sleep 9" }] });

      expect(host.synthetic.map((input) => input.text)).toEqual(["checkpoint pending"]);
    });

    it("should let the session go idle when the check does not block", async () => {
      const repo = createGateRepo();
      replaceGate(repo, gates.stop, hookScript('{"decision":"approve","reason":"checkpoint saved"}'));
      const host = await startAdapter({ repo, seed: turn });

      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic, host.log().filter((line) => line.level !== "info")]).toEqual([[], []]);
    });

    it.each([
      { case: "a block with no reason", output: '{"decision":"block"}' },
      { case: "a block with a blank reason", output: '{"decision":"block","reason":"  "}' },
      { case: "no output", output: "" },
    ])("should let the session go idle when the check gives $case", async ({ output }) => {
      const repo = createGateRepo();
      replaceGate(repo, gates.stop, output === "" ? allowScript : hookScript(output));
      const host = await startAdapter({ repo, seed: turn });

      await host.invoke("session", "experimental.idle", idle);

      expect(host.synthetic).toEqual([]);
    });

    it("should let the session go idle and log when the check fails", async () => {
      const repo = createGateRepo();
      replaceGate(repo, gates.stop, failingScript);
      const host = await startAdapter({ repo, seed: turn });

      await host.invoke("session", "experimental.idle", idle);

      expect([host.synthetic, host.log().filter((line) => line.level === "error")]).toEqual([
        [],
        [{ service: "alvis-opencode", level: "error", message: "stop check failed", error: expect.stringContaining("gate unavailable"), sessionID: "root" }],
      ]);
    });

    it("should forget a session's Stop episode when the session is deleted", async () => {
      const { host } = await blockedAdapter({ ...turn, echoSynthetic: false });
      await host.invoke("session", "experimental.idle", idle);

      host.emit({ type: "session.deleted", data: { sessionID: "root" } });
      await vi.waitFor(async () => {
        await host.invoke("session", "experimental.idle", idle);
        expect(host.synthetic).toHaveLength(2);
      });
    });
  });
});
