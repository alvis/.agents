import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { ENROLLMENT_ARGUMENT } from "../plugins/essential/scripts/domain-context.ts";
import {
  nativeDeliveryCommand,
  nativeDomainPayloadCommand,
} from "./harness_contract.ts";

type Harness = "claude" | "codex";

interface Sandbox {
  /** working directory every hook runs in */
  readonly root: string;
  /** temporary directory the hooks keep their receipts and enrollments under */
  readonly temporary: string;
}

interface HookRun {
  readonly event: string;
  readonly root: string;
  /** a plugin's own payload; without it, the event's delivery command runs exactly as Essential registers it */
  readonly payloadName?: string;
  /** whether the payload runs through the command its plugin registers, which also enrolls the plugin */
  readonly isRegistered?: boolean;
  readonly enroll?: boolean;
  readonly harness?: Harness;
  readonly input?: Readonly<Record<string, unknown>>;
}

interface HookReply {
  readonly context: string;
  readonly stderr: string;
}

const repository = resolve(import.meta.dirname, "..");
const essentialRoot = join(repository, "plugins/essential");
const runtime = join(essentialRoot, "scripts/domain-context.ts");

/** the marketplace's own domain plugins, in the order shared delivery visits them */
const domainRoots = readdirSync(join(repository, "plugins"))
  .map((name) => join(repository, "plugins", name))
  .filter((root) => existsSync(join(root, "hooks/context.json")))
  .sort();

const NEUTRAL_CALL = { tool_name: "Bash", tool_input: { command: "ls" } };

function createSandbox(): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shared context ")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const temporary = join(root, "temporary");
  mkdirSync(temporary);
  return { root, temporary };
}

/** the folder the runtime keeps receipts and enrollments in for this user */
function receiptFolder(sandbox: Sandbox): string {
  return join(
    sandbox.temporary,
    `alvis-domain-context-${process.getuid?.() ?? "user"}`,
  );
}

function createPlugin(sandbox: Sandbox, name: string): string {
  const root = join(sandbox.root, "plugins", name);
  mkdirSync(join(root, "hooks"), { recursive: true });
  writeFileSync(
    join(root, "hooks/context.json"),
    JSON.stringify({
      request_patterns: [`/${name}:`],
      tool_patterns: [`${name}_tool`],
      agent_patterns: [],
    }),
  );
  writeFileSync(join(root, "hooks/ALLAGENT.md"), `${name}-all\n`);
  writeFileSync(join(root, "hooks/MAINAGENT.md"), `${name}-main\n`);
  return root;
}

/** moves every file's time back, as if this many milliseconds had passed since it was written */
function ageFiles(folder: string, elapsed: number): void {
  for (const entry of readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const past = new Date(statSync(path).mtimeMs - elapsed);
    utimesSync(path, past, past);
  }
}

/** starts a session whose plugins all enroll at the same time, as a harness runs one event's hooks */
async function enroll(
  sandbox: Sandbox,
  roots: readonly string[],
  harness?: Harness,
): Promise<void> {
  await Promise.all(
    roots.map((root) =>
      runOwn(sandbox, {
        event: "SessionStart",
        root,
        enroll: true,
        harness,
        input: { source: "startup" },
      }),
    ),
  );
}

/** runs one event's registrations of every marketplace domain plugin, in shared delivery's order */
async function runRegistrations(
  sandbox: Sandbox,
  run: Omit<HookRun, "root" | "payloadName">,
): Promise<readonly string[]> {
  const contexts = await Promise.all(
    domainRoots.map((root) => runOwn(sandbox, { ...run, root })),
  );
  return contexts.flat();
}

/** runs a plugin's own registrations for one event and returns the context of each */
async function runOwn(
  sandbox: Sandbox,
  run: Omit<HookRun, "payloadName">,
): Promise<readonly string[]> {
  const replies = await runOwnReplies(sandbox, run);
  return replies.map(({ context }) => context);
}

async function runOwnReplies(
  sandbox: Sandbox,
  run: Omit<HookRun, "payloadName">,
): Promise<readonly HookReply[]> {
  return Promise.all(
    ["ALLAGENT", "MAINAGENT"]
      .filter((name) => existsSync(join(run.root, "hooks", `${name}.md`)))
      .map((payloadName) => runHook(sandbox, { ...run, payloadName })),
  );
}

/** runs Essential's one PreToolUse delivery registration */
async function runShared(
  sandbox: Sandbox,
  input: Readonly<Record<string, unknown>>,
  harness?: Harness,
): Promise<HookReply> {
  return runHook(sandbox, {
    event: "PreToolUse",
    root: essentialRoot,
    harness,
    input,
  });
}

async function runHook(sandbox: Sandbox, run: HookRun): Promise<HookReply> {
  const { event, root, payloadName, harness = "claude", input = {} } = run;
  const command =
    payloadName === undefined
      ? ["bash", "-c", nativeDeliveryCommand(event)]
      : run.isRegistered
        ? ["bash", "-c", nativeDomainPayloadCommand(event, payloadName)]
        : ["bun", runtime, root, event, payloadName];
  const child = spawn(
    command[0]!,
    [...command.slice(1), ...(run.enroll ? [ENROLLMENT_ARGUMENT] : [])],
    {
      cwd: sandbox.root,
      env: {
        PATH: process.env.PATH,
        HOME: sandbox.root,
        TMPDIR: sandbox.temporary,
        // Codex sets Claude's variable beside its own
        CLAUDE_PLUGIN_ROOT: root,
        ...(harness === "codex" ? { PLUGIN_ROOT: root } : {}),
      },
    },
  );
  const output = { stdout: "", stderr: "" };
  child.stdout
    .setEncoding("utf8")
    .on("data", (text: string) => (output.stdout += text));
  child.stderr
    .setEncoding("utf8")
    .on("data", (text: string) => (output.stderr += text));
  child.stdin.end(
    JSON.stringify({
      session_id: "session",
      cwd: sandbox.root,
      hook_event_name: event,
      ...input,
    }),
  );
  const status = await new Promise((settle) => child.on("close", settle));
  expect(status, output.stderr).toBe(0);
  const context =
    output.stdout === ""
      ? ""
      : (JSON.parse(output.stdout).hookSpecificOutput
          .additionalContext as string);
  return { context, stderr: output.stderr };
}

describe("parity with each plugin's own registrations", () => {
  it.each([
    { harness: "claude", audience: "main" },
    { harness: "claude", audience: "subagent" },
    { harness: "codex", audience: "main" },
    { harness: "codex", audience: "subagent" },
  ] as const)(
    "should deliver the same context on the same call to a $audience agent under $harness",
    async ({ harness, audience }) => {
      const own = createSandbox();
      const shared = { ...own, temporary: createSandbox().temporary };
      const agent =
        audience === "main"
          ? {}
          : { agent_id: "child", agent_type: "explorer" };
      const commit = {
        tool_name: "Bash",
        tool_input: { command: "git commit -m 'fix: x'" },
      };
      const calls = [
        NEUTRAL_CALL,
        commit,
        commit,
        { tool_name: "Edit", tool_input: { file_path: "/x/Button.tsx" } },
        { tool_name: "Read", tool_input: { file_path: "/x/theme.css" } },
        { tool_name: "Skill", tool_input: { skill: "governance:create-agent" } },
        { tool_name: "Skill", tool_input: { skill: "specification:spec-code" } },
        { tool_name: "mcp__notion__notion-fetch", tool_input: { id: "page" } },
        NEUTRAL_CALL,
      ];
      const start = { event: "SessionStart", input: { source: "startup" } };
      const lifecycle =
        audience === "main"
          ? [
              start,
              {
                event: "UserPromptSubmit",
                input: { prompt: "What is 2 plus 2?" },
              },
            ]
          : [start, { event: "SubagentStart", input: agent }];

      for (const { event, input } of lifecycle)
        expect(
          await runRegistrations(shared, { event, harness, isRegistered: true, input }),
        ).toEqual(await runRegistrations(own, { event, harness, input }));

      const delivered: string[] = [];
      for (const call of calls) {
        const input = { ...agent, ...call };
        const separate = await runRegistrations(own, {
          event: "PreToolUse",
          harness,
          input,
        });
        const together = await runShared(shared, input, harness);

        expect(together).toEqual({
          context: separate.filter(Boolean).join("\n\n"),
          stderr: "",
        });
        delivered.push(together.context);
      }

      // the calls activate domains one after another, so an empty comparison cannot pass
      expect(delivered.filter(Boolean).length).toBeGreaterThan(2);
    },
    // each call starts one process per registration on the separate side
    60_000,
  );
});

describe("shared context delivery", () => {
  it.each(["claude", "codex"] as const)(
    "should join the newly applicable payloads of every enrolled plugin once under %s",
    async (harness) => {
      const sandbox = createSandbox();
      const roots = ["alpha", "beta"].map((name) => createPlugin(sandbox, name));
      await enroll(sandbox, roots, harness);
      const input = { tool_name: "alpha_tool beta_tool", tool_input: {} };

      const first = await runShared(sandbox, input, harness);
      const second = await runShared(sandbox, input, harness);

      expect(first).toEqual({
        context: "alpha-all\n\n\nalpha-main\n\n\nbeta-all\n\n\nbeta-main\n",
        stderr: "",
      });
      expect(second).toEqual({ context: "", stderr: "" });
    },
  );

  it("should withhold the main payload from a subagent and keep its delivery apart from the main agent's", async () => {
    const sandbox = createSandbox();
    await enroll(sandbox, [createPlugin(sandbox, "alpha")]);
    const child = {
      tool_name: "alpha_tool",
      agent_id: "child",
      agent_type: "explorer",
    };

    const main = await runShared(sandbox, { tool_name: "alpha_tool" });
    const subagent = await runShared(sandbox, child);
    const repeated = await runShared(sandbox, child);

    expect([main.context, subagent.context, repeated.context]).toEqual([
      "alpha-all\n\n\nalpha-main\n",
      "alpha-all\n",
      "",
    ]);
  });

  it("should not repeat what a prompt already delivered", async () => {
    const sandbox = createSandbox();
    const root = createPlugin(sandbox, "alpha");
    await enroll(sandbox, [root]);
    const prompted = await runOwn(sandbox, {
      event: "UserPromptSubmit",
      root,
      enroll: true,
      input: { prompt: "/alpha:build" },
    });

    const { context } = await runShared(sandbox, { tool_name: "alpha_tool" });

    expect(prompted).toEqual(["alpha-all\n", "alpha-main\n"]);
    expect(context).toBe("");
  });

  it("should keep an activated plugin active on calls that no longer match it", async () => {
    const sandbox = createSandbox();
    const root = createPlugin(sandbox, "alpha");
    await enroll(sandbox, [root]);
    await runShared(sandbox, { tool_name: "alpha_tool" });
    writeFileSync(join(root, "hooks/ALLAGENT.md"), "alpha-revised\n");

    const { context } = await runShared(sandbox, NEUTRAL_CALL);

    expect(context).toBe("alpha-revised\n");
  });

  it("should deliver the other plugins' context when one is missing and one has a malformed policy", async () => {
    const sandbox = createSandbox();
    const alpha = createPlugin(sandbox, "alpha");
    const malformed = createPlugin(sandbox, "malformed");
    const missing = createPlugin(sandbox, "missing");
    const omega = createPlugin(sandbox, "omega");
    await enroll(sandbox, [alpha, malformed, missing, omega]);
    renameSync(missing, `${missing}-moved`);
    writeFileSync(join(malformed, "hooks/context.json"), "{");

    const { context, stderr } = await runShared(sandbox, {
      tool_name: "alpha_tool omega_tool",
    });

    expect(context).toBe(
      "alpha-all\n\n\nalpha-main\n\n\nomega-all\n\n\nomega-main\n",
    );
    expect(stderr).toContain(missing);
    expect(stderr).toContain(malformed);
  });

  it("should leave a plugin that never enrolled to its own registration", async () => {
    const sandbox = createSandbox();
    const root = createPlugin(sandbox, "downstream");
    await runOwn(sandbox, {
      event: "SessionStart",
      root,
      input: { source: "startup" },
    });
    const input = { tool_name: "downstream_tool" };

    const shared = await runShared(sandbox, input);
    const own = await runOwn(sandbox, { event: "PreToolUse", root, input });
    const repeated = await runOwn(sandbox, { event: "PreToolUse", root, input });

    expect(shared).toEqual({ context: "", stderr: "" });
    expect(own).toEqual(["downstream-all\n", "downstream-main\n"]);
    expect(repeated).toEqual(["", ""]);
  });
});

describe("enrollment", () => {
  it("should keep every plugin when all of them enroll at the same time", async () => {
    const sandbox = createSandbox();
    const names = [..."abcdefghijkl"].map((letter) => `plugin${letter}`);

    await enroll(
      sandbox,
      names.map((name) => createPlugin(sandbox, name)),
    );
    const { context } = await runShared(sandbox, {
      tool_name: names.map((name) => `${name}_tool`).join(" "),
    });

    expect(context.match(/plugin\w-all/g)).toEqual(
      names.map((name) => `${name}-all`),
    );
  });

  it("should be restored by the next prompt after the temporary files are purged", async () => {
    const sandbox = createSandbox();
    const root = createPlugin(sandbox, "alpha");
    await enroll(sandbox, [root]);
    rmSync(receiptFolder(sandbox), { recursive: true });

    const purged = await runShared(sandbox, { tool_name: "alpha_tool" });
    await runOwn(sandbox, {
      event: "UserPromptSubmit",
      root,
      enroll: true,
      input: { prompt: "What is 2 plus 2?" },
    });
    const restored = await runShared(sandbox, { tool_name: "alpha_tool" });

    expect(purged).toEqual({ context: "", stderr: "" });
    expect(restored.context).toBe("alpha-all\n\n\nalpha-main\n");
  });

  it("should count only for the session and the harness that made it", async () => {
    const sandbox = createSandbox();
    await enroll(sandbox, [createPlugin(sandbox, "alpha")]);

    const otherSession = await runShared(sandbox, {
      tool_name: "alpha_tool",
      session_id: "other",
    });
    const otherHarness = await runShared(
      sandbox,
      { tool_name: "alpha_tool" },
      "codex",
    );

    expect([otherSession.context, otherHarness.context]).toEqual(["", ""]);
  });

  it.each([
    {
      moment: "once the latest prompt left its plugin out",
      sincePrompt: 60_000,
      expected: ["alpha-all", "alpha-main"],
    },
    {
      moment: "not while the plugins of a prompt are still enrolling",
      // dated ahead, so that a slow machine cannot start the tool call too late
      sincePrompt: -60_000,
      expected: ["alpha-all", "alpha-main", "beta-all", "beta-main"],
    },
  ])("should lapse $moment", async ({ sincePrompt, expected }) => {
    const sandbox = createSandbox();
    const prompted = createPlugin(sandbox, "alpha");
    const leftOut = createPlugin(sandbox, "beta");
    await enroll(sandbox, [prompted, leftOut]);
    ageFiles(receiptFolder(sandbox), 3_600_000);
    await runOwn(sandbox, {
      event: "UserPromptSubmit",
      root: prompted,
      enroll: true,
      input: { prompt: "What is 2 plus 2?" },
    });
    ageFiles(receiptFolder(sandbox), sincePrompt);

    const { context } = await runShared(sandbox, {
      tool_name: "alpha_tool beta_tool",
    });

    expect(context.split(/\n+/).filter(Boolean)).toEqual(expected);
  });

  it("should stay with every plugin when a subagent starts long after the last prompt", async () => {
    const sandbox = createSandbox();
    const starting = createPlugin(sandbox, "alpha");
    const mainOnly = createPlugin(sandbox, "beta");
    rmSync(join(mainOnly, "hooks/ALLAGENT.md"));
    await enroll(sandbox, [starting, mainOnly]);
    ageFiles(receiptFolder(sandbox), 3_600_000);

    const started = await runOwn(sandbox, {
      event: "SubagentStart",
      root: starting,
      enroll: true,
      input: { agent_id: "child", agent_type: "explorer" },
    });
    ageFiles(receiptFolder(sandbox), 60_000);
    const { context } = await runShared(sandbox, { tool_name: "beta_tool" });

    expect(started).toEqual(["", ""]);
    expect(context).toBe("beta-main\n");
  });

  it.each([
    {
      event: "SessionStart",
      input: { source: "startup" },
      expected: ["alpha-all\n", "alpha-main\n"],
    },
    {
      event: "UserPromptSubmit",
      input: { prompt: "What is 2 plus 2?" },
      expected: ["alpha-all\n", "alpha-main\n"],
    },
    {
      event: "SubagentStart",
      input: { agent_id: "child", agent_type: "explorer" },
      expected: ["alpha-all\n", ""],
    },
  ])(
    "should deliver the plugin's context at once on $event when it cannot be recorded",
    async ({ event, input, expected }) => {
      const sandbox = createSandbox();
      const root = createPlugin(sandbox, "alpha");
      mkdirSync(receiptFolder(sandbox), { mode: 0o500 });

      const replies = await runOwnReplies(sandbox, {
        event,
        root,
        enroll: true,
        input,
      });
      chmodSync(receiptFolder(sandbox), 0o700);

      expect(replies.map(({ context }) => context)).toEqual(expected);
      expect(replies[0]?.stderr).not.toBe("");
    },
  );

  it("should deliver at once instead of writing through a linked receipt folder", async () => {
    const sandbox = createSandbox();
    const root = createPlugin(sandbox, "alpha");
    const elsewhere = join(sandbox.root, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, receiptFolder(sandbox));

    const [reply] = await runOwnReplies(sandbox, {
      event: "SessionStart",
      root,
      enroll: true,
      input: { source: "startup" },
    });

    expect(reply?.context).toBe("alpha-all\n");
    expect(reply?.stderr).not.toBe("");
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("should not be read through a linked receipt folder", async () => {
    const sandbox = createSandbox();
    await enroll(sandbox, [createPlugin(sandbox, "alpha")]);
    const elsewhere = join(sandbox.root, "elsewhere");
    renameSync(receiptFolder(sandbox), elsewhere);
    symlinkSync(elsewhere, receiptFolder(sandbox));

    const { context, stderr } = await runShared(sandbox, {
      tool_name: "alpha_tool",
    });

    expect(context).toBe("");
    expect(stderr).not.toBe("");
  });
});
