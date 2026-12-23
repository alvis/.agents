import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  createGateRepo,
  failingScript,
  forgetDomainReceipts,
  hookScript,
  makeDirectory,
  replaceWithLink,
  repoRoot,
  requestContext,
  startAdapter,
  writeText,
} from "./fixture-repo.ts";

const payloads = {
  mainAgent: "essential/hooks/MAINAGENT.md",
  subAgent: "essential/hooks/SUBAGENT.md",
  sessionStart: "essential/hooks/scripts/session-start",
  subagentStart: "essential/hooks/scripts/subagent-start",
  approvePlan: "essential/hooks/scripts/approve-plan",
  codingAllAgent: "coding/hooks/ALLAGENT.md",
  codingMainAgent: "coding/hooks/MAINAGENT.md",
  codingSubAgent: "coding/hooks/SUBAGENT.md",
  domainRuntime: "essential/scripts/domain-context.ts",
} as const;

const sessions = { root: {}, child: { parentID: "root" } };

/** a hook script that answers with context for the model */
function contextScript(context: string): string {
  return hookScript(JSON.stringify({ hookSpecificOutput: { additionalContext: context } }));
}

function replacePayload(repo: string, resource: string, text: string): void {
  writeText(repo, `plugins/${resource}`, text, !resource.endsWith(".md"));
}

/** points the domain runtime's receipt folder at a link, so it cannot store delivery evidence until the link is removed */
function blockReceiptFolder(): { readonly folder: string; readonly unblock: () => void } {
  const temporary = makeDirectory("opencode-tmp-");
  const folder = join(temporary, `alvis-domain-context-${process.getuid?.() ?? "user"}`);
  symlinkSync(makeDirectory("opencode-elsewhere-"), folder);
  vi.stubEnv("TMPDIR", temporary);
  return { folder, unblock: () => rmSync(folder) };
}

/** a file outside every checkout, for a payload link to point at */
function outsidePayload(): string {
  return writeText(makeDirectory("opencode-outside-"), "payload.md", "outside payload\n");
}

describe("opencode adapter context and prompt", () => {
  describe("context injection", () => {
    it("should inject each payload and hook context only into the audience it serves", async () => {
      const repo = createGateRepo();
      replacePayload(repo, payloads.mainAgent, "root-only-payload\n");
      replacePayload(repo, payloads.subAgent, "child-only-payload\n");
      replacePayload(repo, payloads.sessionStart, contextScript("root-start-context"));
      replacePayload(repo, payloads.subagentStart, contextScript("child-start-context"));
      const host = await startAdapter({ repo, seed: { sessions } });
      const markers = ["root-only-payload", "root-start-context", "child-only-payload", "child-start-context"];
      const present = async (sessionID: string): Promise<boolean[]> => {
        const text = await requestContext(host, sessionID);
        return markers.map((marker) => text.includes(marker));
      };

      expect(await present("root")).toEqual([true, true, false, false]);
      expect(await present("child")).toEqual([false, false, true, true]);
    });

    it("should give a session it cannot resolve only the identifier map and log the failure", async () => {
      const repo = createGateRepo();
      replacePayload(repo, payloads.mainAgent, "root-only-payload\n");
      const host = await startAdapter({ repo, seed: { sessions } });

      expect(await requestContext(host, "unknown")).toMatch(/^## Alvis OpenCode projection\n(?![\s\S]*payload)/);
      expect(host.log().filter((line) => line.message === "could not resolve session audience")).toEqual([
        { service: "alvis-opencode", level: "warn", message: "could not resolve session audience", sessionID: "unknown", error: "Session not found: unknown" },
      ]);
    });

    it.each([
      { case: "the request names no session", sessionID: "", seed: { root: {} }, error: "request has no session ID" },
      { case: "the host answers with another session", sessionID: "root", seed: { root: { id: "other" } }, error: "session lookup returned no session" },
    ])("should give only the identifier map and log the failure when $case", async ({ sessionID, seed, error }) => {
      const host = await startAdapter({ repo: createGateRepo(), seed: { sessions: seed } });

      expect(await requestContext(host, sessionID)).toMatch(/^## Alvis OpenCode projection\n(?![\s\S]*payload)/);
      expect(host.log().filter((line) => line.message === "could not resolve session audience")).toEqual([
        { service: "alvis-opencode", level: "warn", message: "could not resolve session audience", sessionID, error },
      ]);
    });

    it("should expand the plugin directory marker in a payload to the plugin's root in the checkout", async () => {
      const repo = createGateRepo();
      replacePayload(repo, payloads.mainAgent, "see {{PLUGIN_DIR}}/references\n");
      const host = await startAdapter({ repo, seed: { sessions } });
      const text = await requestContext(host, "root");

      expect(text).toContain(`see ${join(repo, "plugins/essential")}/references`);
      expect(text).not.toContain("{{PLUGIN_DIR}}");
    });

    it("should end with the identifier map that points plugin paths into the checkout and names no projected skill", async () => {
      const host = await startAdapter({ repo: repoRoot, seed: { sessions } });
      const text = await requestContext(host, "root");

      expect(text.endsWith(`- \`@plugin:path\` maps to \`${join(repoRoot, "plugins")}/<plugin>/<path>\`.\n- OpenCode child sessions are subagent-tool sessions; persistent teammate identities and direct peer messaging are unavailable.`)).toBe(true);
      expect(text).not.toContain("plugin-skill");
    });

    it("should refuse the request when a context hook fails", async () => {
      const repo = createGateRepo();
      replacePayload(repo, payloads.sessionStart, failingScript);
      const host = await startAdapter({ repo, seed: { sessions } });

      await expect(requestContext(host, "root")).rejects.toThrow("gate unavailable");
    });
  });

  describe("prompt hooks", () => {
    it("should hand the prompt hook the session, the message and the prompt text", async () => {
      const log = join(makeDirectory("opencode-log-"), "input.jsonl");
      vi.stubEnv("INPUT_LOG", log);
      const repo = createGateRepo();
      replacePayload(repo, payloads.approvePlan, "#!/bin/sh\njq -c '{approval_origin, approval_reference, hook_event_name, prompt, session_id}' >>\"$INPUT_LOG\"\n");
      const host = await startAdapter({ repo, seed: { sessions } });

      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_1", prompt: { text: "Implement the plan." } });

      expect(readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown)).toEqual([
        { approval_origin: "opencode", approval_reference: "session:root:message:msg_1", hook_event_name: "UserPromptSubmit", prompt: "Implement the plan.", session_id: "root" },
      ]);
    });

    it("should carry a prompt hook's note through the turn, drop it at the next prompt and keep it out of other sessions", async () => {
      const repo = createGateRepo();
      replacePayload(repo, payloads.approvePlan, contextScript("note for this turn"));
      const host = await startAdapter({ repo, seed: { sessions: { root: {}, other: {} } } });

      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_1", prompt: { text: "one" } });
      const first = await requestContext(host, "root");
      const second = await requestContext(host, "root");
      replacePayload(repo, payloads.approvePlan, hookScript(""));
      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_2", prompt: { text: "two" } });

      expect([first.match(/note for this turn/g)?.length, second, (await requestContext(host, "root")).includes("note for this turn"), (await requestContext(host, "other")).includes("note for this turn")]).toEqual([1, first, false, false]);
    });

    it("should carry the approval source of an approving prompt with the real gate and drop it at the next prompt", async () => {
      const host = await startAdapter({ repo: repoRoot, seed: { sessions: { root: {} } } });

      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_approved", prompt: { text: "Implement the plan." } });
      const first = await requestContext(host, "root");
      const second = await requestContext(host, "root");
      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_next", prompt: { text: "Explain the alternatives." } });
      const next = await requestContext(host, "root");

      expect(first).toContain("Approval source: `opencode:UserPromptSubmit:session:root:message:msg_approved`.");
      expect(second).toBe(first);
      expect(next).not.toContain("Approval source");
    });

    it("should approve only wording that names the plan because the host gives the hook no transcript", async () => {
      const host = await startAdapter({ repo: repoRoot, seed: { sessions: { root: {} } } });

      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_contextual", prompt: { text: "Go ahead." } });
      const contextual = await requestContext(host, "root");
      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_explicit", prompt: { text: "Approve the plan." } });
      const explicit = await requestContext(host, "root");

      expect(contextual).not.toContain("Approval source");
      expect(explicit).toContain("Approval source: `opencode:UserPromptSubmit:session:root:message:msg_explicit`.");
    });

    it("should carry commit backup advice and post-rewrite diagnostics into the turn", async () => {
      const repository = makeDirectory("opencode-rewrite-");
      writeFileSync(join(repository, "tracked.txt"), "tracked\n");
      for (const args of [["init", "--quiet"], ["config", "user.email", "test@example.com"], ["config", "user.name", "Test User"], ["add", "tracked.txt"], ["-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "test: initial"]]) {
        execFileSync("git", args, { cwd: repository });
      }
      const host = await startAdapter({ repo: repoRoot, directory: repository, seed: { sessions: { root: {} } } });
      const input = { command: "git rebase --onto main base branch" };

      await host.invoke("tool", "execute.before", { tool: "shell", sessionID: "root", input });
      await host.invoke("tool", "execute.after", { tool: "shell", sessionID: "root", input, status: "completed", result: { output: { exitCode: 0, output: "rebased" } } });

      expect(await requestContext(host, "root")).toMatch(/## Alvis hook notes for this turn[\s\S]*Auto-backup:[\s\S]*Integrity Check/);
    }, 60_000);
  });

  describe("domain context", () => {
    const marker = "fixture-coding-active";
    const trigger = { messageID: "msg_domain", prompt: { text: "/coding:fixture" } };

    /** a gate checkout whose Coding domain payload is the marker, with the sessions it will use cleaned up afterwards */
    async function domainAdapter(sessionIDs: readonly string[], seed: Record<string, { parentID?: string }> = Object.fromEntries(sessionIDs.map((id) => [id, {}]))) {
      const repo = createGateRepo();
      replacePayload(repo, payloads.codingAllAgent, `${marker} {{PLUGIN_DIR}}\n`);
      const directory = makeDirectory("opencode-project-");
      forgetDomainReceipts(repo, directory, sessionIDs);
      return { repo, host: await startAdapter({ repo, directory, seed: { sessions: seed } }) };
    }

    it("should reconstruct activated domain context on every request and retire it when the session is deleted", async () => {
      const { host } = await domainAdapter(["domain-root", "operation-root"]);
      const occurrences = async (sessionID: string): Promise<number> => (await requestContext(host, sessionID)).split(marker).length - 1;

      expect(await occurrences("domain-root")).toBe(0);
      await host.invoke("session", "prompt", { ...trigger, sessionID: "domain-root" });
      expect([await occurrences("domain-root"), await occurrences("domain-root")]).toEqual([1, 1]);
      host.emit({ type: "session.deleted", data: { sessionID: "domain-root" } });
      await vi.waitFor(async () => expect(await occurrences("domain-root")).toBe(0));

      const operation = { tool: "shell", sessionID: "operation-root", input: { command: "git diff" } };
      await expect(host.invoke("tool", "execute.before", operation)).rejects.toThrow(`${marker}`);
      await expect(host.invoke("tool", "execute.before", operation)).resolves.toBeUndefined();
    });

    it("should deliver the plugin's root for the directory marker and the edited payload after an edit", async () => {
      const { host, repo } = await domainAdapter(["root"]);
      await host.invoke("session", "prompt", { ...trigger, sessionID: "root" });
      replacePayload(repo, payloads.codingAllAgent, "payload two {{PLUGIN_DIR}}\n");
      await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_unrelated", prompt: { text: "unrelated" } });
      const text = await requestContext(host, "root");

      expect(text).toContain(`payload two ${join(repo, "plugins/coding")}`);
      expect(text).not.toContain(marker);
    });

    it("should give the root audience both domain payloads and the child audience only the shared one", async () => {
      const repo = createGateRepo();
      replacePayload(repo, payloads.codingAllAgent, "all-audience-domain\n");
      replacePayload(repo, payloads.codingMainAgent, "root-audience-domain\n");
      const directory = makeDirectory("opencode-project-");
      forgetDomainReceipts(repo, directory, ["root", "child"]);
      const host = await startAdapter({ repo, directory, seed: { sessions } });
      await host.invoke("session", "prompt", { ...trigger, sessionID: "root" });
      await host.invoke("session", "prompt", { ...trigger, sessionID: "child", messageID: "msg_child" });
      const present = async (sessionID: string): Promise<boolean[]> => {
        const text = await requestContext(host, sessionID);
        return ["all-audience-domain", "root-audience-domain"].map((text_) => text.includes(text_));
      };

      expect([await present("root"), await present("child")]).toEqual([[true, true], [true, false]]);
    });

    it("should deliver no domain context to a session it cannot resolve and log it", async () => {
      const { host } = await domainAdapter(["ghost"], { root: {} });

      await host.invoke("session", "prompt", { ...trigger, sessionID: "ghost" });

      expect(host.log().filter((line) => line.message === "could not resolve domain audience")).toEqual([
        { service: "alvis-opencode", level: "warn", message: "could not resolve domain audience", sessionID: "ghost", error: "Session not found: ghost" },
      ]);
    });

    it("should log each failed retirement and keep listening for the next deleted session", async () => {
      const { host, repo } = await domainAdapter(["one", "two"]);
      rmSync(join(repo, "plugins", payloads.domainRuntime));

      host.emit({ type: "session.deleted", data: { sessionID: "one" } });
      host.emit({ type: "session.deleted", data: { sessionID: "two" } });

      await expect.poll(() => host.log().filter((line) => line.message === "could not retire domain receipts").map((line) => line.sessionID)).toEqual(["one", "two"]);
      expect(host.openSubscriptions()).toBe(1);
    });

    describe("without a domain plugin", () => {
      it("should give a session only the identifier map and forget its turn note when it is deleted", async () => {
        const repo = createGateRepo();
        replacePayload(repo, payloads.approvePlan, contextScript("note for this turn"));
        const host = await startAdapter({ repo, options: { plugins: ["essential"] }, seed: { sessions } });
        await host.invoke("session", "prompt", { sessionID: "root", messageID: "msg_1", prompt: { text: "one" } });
        const noted = (await requestContext(host, "root")).includes("note for this turn");

        host.emit({ type: "session.deleted", data: { sessionID: "root" } });

        await vi.waitFor(async () => expect([noted, (await requestContext(host, "root")).includes("note for this turn")]).toEqual([true, false]));

        expect(host.log().filter((line) => line.level === "error")).toEqual([]);
      });
    });

    describe("when the receipt folder cannot store delivery evidence", () => {
      const operation = { tool: "shell", sessionID: "root", input: { command: "git diff" } };

      it("should keep the evidence in memory and not deliver the context again", async () => {
        blockReceiptFolder();
        const { host } = await domainAdapter(["root"]);

        await expect(host.invoke("tool", "execute.before", operation)).rejects.toThrow(marker);
        await expect(host.invoke("tool", "execute.before", operation)).resolves.toBeUndefined();
      });

      it("should store the held evidence once the folder is usable again", async () => {
        const { folder, unblock } = blockReceiptFolder();
        const { host } = await domainAdapter(["root"]);

        await expect(host.invoke("tool", "execute.before", operation)).rejects.toThrow(marker);
        unblock();

        const text = await requestContext(host, "root");

        expect([text.includes(marker), readdirSync(folder).length]).toEqual([true, 1]);
      });
    });

    describe("a payload no receipt names", () => {
      it("should refuse setup when a domain plugin ships it as a link out of plugins", async () => {
        const repo = createGateRepo();
        replaceWithLink(repo, `plugins/${payloads.codingSubAgent}`, outsidePayload());

        await expect(startAdapter({ repo })).rejects.toThrow(`plugin path escapes plugins ${payloads.codingSubAgent}`);
      });

      it("should refuse the turn when it is replaced by such a link after setup", async () => {
        const { host, repo } = await domainAdapter(["root", "child"], sessions);
        replaceWithLink(repo, `plugins/${payloads.codingSubAgent}`, outsidePayload());

        await expect(host.invoke("session", "prompt", { ...trigger, sessionID: "child", messageID: "msg_child" })).rejects.toThrow(`plugin path escapes plugins ${payloads.codingSubAgent}`);
      });
    });

    it("should refuse setup when a payload a domain plugin ships is a directory", async () => {
      const repo = createGateRepo();
      rmSync(join(repo, "plugins", payloads.codingMainAgent));
      mkdirSync(join(repo, "plugins", payloads.codingMainAgent));

      await expect(startAdapter({ repo })).rejects.toThrow(`hook resource is not in its plugin: ${payloads.codingMainAgent}`);
    });
  });
});
