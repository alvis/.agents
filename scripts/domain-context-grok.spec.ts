import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { GROK_DELIVERY } from "../plugins/essential/scripts/domain-context.ts";
import { nativeDeliveryCommand } from "./harness_contract.ts";

type Discovery = "registry" | "cli" | "none";

interface Sandbox {
  readonly root: string;
  readonly grokHome: string;
  readonly essentialRoot: string;
  readonly fixtureRoot: string;
  readonly data: string;
  readonly discovery: Discovery;
}

interface Reply {
  readonly decision?: string;
  readonly reason?: string;
  readonly hookSpecificOutput?: {
    readonly hookEventName?: string;
    readonly additionalContext?: string;
  };
}

const sandboxes: string[] = [];
const contextPath = /(\/\S+\.md)/;

afterEach(() => {
  for (const root of sandboxes.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const INLINE_REASON =
  "Your installed plugins' instructions for this session arrive with your next tool call; retry this call.";

describe("Grok context delivery on the call after a single hold", () => {
  it("should refuse the first call once with a reason that names no file", () => {
    const sandbox = createSandbox();

    const first = runDelivery(sandbox, shellCall(sandbox));

    expect(first).toEqual({ decision: "deny", reason: INLINE_REASON });
  });

  it("should attach the full context to the next call, then stay silent", () => {
    const sandbox = createSandbox();
    runDelivery(sandbox, shellCall(sandbox));

    const second = runDelivery(sandbox, shellCall(sandbox));
    const ran = runDelivery(sandbox, shellCall(sandbox), { event: "PostToolUse" });
    const third = runDelivery(sandbox, shellCall(sandbox));
    const context = second?.hookSpecificOutput?.additionalContext ?? "";

    expect(second?.decision).toBeUndefined();
    expect(second?.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
    expect(context).toContain("essential-all");
    expect(context).toContain("essential-main");
    expect(context).not.toContain("essential-child");
    expect(context).not.toContain("fixture-all");
    expect(ran).toBeUndefined();
    expect(third).toBeUndefined();
  });

  it("should attach the context again when the call that carried it did not run", () => {
    const sandbox = createSandbox();
    runDelivery(sandbox, shellCall(sandbox));
    runDelivery(sandbox, shellCall(sandbox));

    const again = runDelivery(sandbox, shellCall(sandbox));

    expect(again?.decision).toBeUndefined();
    expect(again?.hookSpecificOutput?.additionalContext).toContain("essential-all");
  });

  it("should hold a subagent's own first call and attach the subagent payloads to its next", () => {
    const sandbox = createSandbox();
    deliver(sandbox, "main-session");
    const child = { ...shellCall(sandbox), session_id: "child-session", subagentType: "explore" };

    const first = runDelivery(sandbox, child);
    const context = runDelivery(sandbox, child)?.hookSpecificOutput?.additionalContext ?? "";

    expect(first?.reason).toBe(INLINE_REASON);
    expect(context).toContain("essential-child");
    expect(context).not.toContain("essential-main");
  });

  it("should deliver a later applicable domain as additional context after the call runs", () => {
    const sandbox = createSandbox();
    deliver(sandbox, "main-session");
    const call = { session_id: "main-session", toolName: "fixture_tool", toolInput: {} };

    const before = runDelivery(sandbox, call);
    const matched = runDelivery(sandbox, call, { event: "PostToolUse" });
    const repeated = runDelivery(sandbox, call, { event: "PostToolUse" });

    expect(before).toBeUndefined();
    expect(matched?.hookSpecificOutput?.hookEventName).toBe("PostToolUse");
    expect(matched?.hookSpecificOutput?.additionalContext).toContain("fixture-all");
    expect(matched?.hookSpecificOutput?.additionalContext).not.toContain("essential-all");
    expect(repeated).toBeUndefined();
  });

  it("should point an addition over the context cap at a file instead", () => {
    const sandbox = createSandbox();
    writeFileSync(join(sandbox.fixtureRoot, "hooks/ALLAGENT.md"), `fixture-all ${"x".repeat(12_000)}\n`);
    deliver(sandbox, "main-session");

    const matched = runDelivery(sandbox, { session_id: "main-session", toolName: "fixture_tool", toolInput: {} }, { event: "PostToolUse" });
    const note = matched?.hookSpecificOutput?.additionalContext ?? "";

    expect(note.length).toBeLessThan(10_000);
    expect(readFileSync(note.match(contextPath)![1]!, "utf8")).toContain("fixture-all");
  });

  it("should hold the next call until an addition over the context cap is read", () => {
    const sandbox = createSandbox();
    writeFileSync(join(sandbox.fixtureRoot, "hooks/ALLAGENT.md"), `fixture-all ${"x".repeat(12_000)}\n`);
    deliver(sandbox, "main-session");
    const call = { session_id: "main-session", toolName: "fixture_tool", toolInput: {} };
    const note = runDelivery(sandbox, call, { event: "PostToolUse" })?.hookSpecificOutput?.additionalContext ?? "";
    const file = note.match(contextPath)![1]!;

    const held = runDelivery(sandbox, call);
    runDelivery(sandbox, { ...readCall(sandbox, file), toolResult: readResult(file) }, { event: "PostToolUse" });
    const released = runDelivery(sandbox, call);
    const repeated = runDelivery(sandbox, call, { event: "PostToolUse" });

    expect(held?.decision).toBe("deny");
    expect(pointedFile(held)).toBe(file);
    expect(released).toBeUndefined();
    expect(repeated).toBeUndefined();
  });

  it("should hold once again and re-attach the context after compaction", () => {
    const sandbox = createSandbox();
    deliver(sandbox, "main-session");

    runDelivery(sandbox, { session_id: "main-session", trigger: "auto" }, { event: "PostCompact" });
    const held = runDelivery(sandbox, shellCall(sandbox));
    const attached = runDelivery(sandbox, shellCall(sandbox));

    expect(held?.reason).toBe(INLINE_REASON);
    expect(attached?.hookSpecificOutput?.additionalContext).toContain("essential-all");
  });

  it("should discover plugins through the Grok CLI when Essential is not a Grok install", () => {
    const sandbox = createSandbox("cli");
    runDelivery(sandbox, shellCall(sandbox));

    const attached = runDelivery(sandbox, shellCall(sandbox));

    expect(attached?.hookSpecificOutput?.additionalContext).toContain("essential-all");
  });

  it("should not hold a call it cannot record as held", () => {
    const sandbox = createSandbox();
    const blocked = join(sandbox.root, "not-a-folder");
    writeFileSync(blocked, "");

    const replies = [1, 2, 3, 4, 5].map(() => runDelivery(sandbox, shellCall(sandbox), { data: join(blocked, "essential") }));

    expect(replies).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("should refuse once, visibly, when plugin discovery is unavailable", () => {
    const sandbox = createSandbox("none");

    const first = runDelivery(sandbox, shellCall(sandbox));
    const second = runDelivery(sandbox, shellCall(sandbox));

    expect(first?.decision).toBe("deny");
    expect(first!.reason!.length).toBeLessThan(230);
    expect(first?.reason).toMatch(/plugin context is unavailable/i);
    expect(first?.reason).toMatch(/grok/i);
    expect(second).toBeUndefined();
  });

  it("should keep a domain plugin's own registration silent under Grok", () => {
    const sandbox = createSandbox();

    const reply = runDelivery(sandbox, shellCall(sandbox), { root: sandbox.fixtureRoot, payload: "ALLAGENT" });

    expect(reply).toBeUndefined();
  });

  it("should stay silent without plugin data to record delivery in", () => {
    const sandbox = createSandbox();

    const reply = runDelivery(sandbox, shellCall(sandbox), { data: "" });

    expect(reply).toBeUndefined();
  });

  it("should keep the Grok registration silent under Claude Code", () => {
    const sandbox = createSandbox();

    const reply = runDelivery(
      sandbox,
      { session_id: "main-session", tool_name: "Read", tool_input: {} },
      { rootVariable: "CLAUDE_PLUGIN_ROOT", payload: GROK_DELIVERY },
    );

    expect(reply).toBeUndefined();
  });
});

describe("Grok context delivery through a file when the context is over the cap", () => {
  it("should hold the first call with a short pointer to the user's plugin instructions", () => {
    const sandbox = createSandbox("registry", true);
    // as long as `/Users/<32-character name>/.grok/plugin-data/user/<id>/essential`, the longest realistic data folder
    const data = join(sandbox.root, "d".repeat(Math.max(1, 80 - sandbox.root.length)));

    const first = runDelivery(sandbox, readCall(sandbox, "README.md"), { data });
    const file = pointedFile(first);

    expect(data.length).toBeGreaterThanOrEqual(81);
    expect(first?.decision).toBe("deny");
    expect(first!.reason!.length).toBeLessThan(230);
    expect(first?.reason).toMatch(/^Your installed plugins' instructions for this session are in \/.+\. Read it with your file-reading tool, then retry\.$/);
    expect(readFileSync(file, "utf8")).toContain("essential-all");
    expect(readFileSync(file, "utf8")).toContain("essential-main");
  });

  it("should allow reading the context file while it is pending", () => {
    const sandbox = createSandbox("registry", true);
    const file = pointedFile(runDelivery(sandbox, readCall(sandbox, "README.md")));

    const read = runDelivery(sandbox, readCall(sandbox, file));

    expect(read).toBeUndefined();
  });

  it("should keep other calls held until the read of the context file has run", () => {
    const sandbox = createSandbox("registry", true);
    const first = runDelivery(sandbox, readCall(sandbox, "README.md"));
    const file = pointedFile(first);

    const stillHeld = runDelivery(sandbox, shellCall(sandbox));
    runDelivery(sandbox, { ...readCall(sandbox, file), toolResult: readResult(file) }, { event: "PostToolUse" });
    const released = runDelivery(sandbox, shellCall(sandbox));

    expect(stillHeld?.decision).toBe("deny");
    expect(stillHeld?.reason).toBe(first?.reason);
    expect(released).toBeUndefined();
  });

  it("should not count a failed read or a read of another file as delivery", () => {
    const sandbox = createSandbox("registry", true);
    const file = pointedFile(runDelivery(sandbox, readCall(sandbox, "README.md")));
    const other = join(sandbox.root, "README.md");
    writeFileSync(other, "readme\n");

    runDelivery(sandbox, { ...readCall(sandbox, file), toolResult: { type: "Error", message: "permission denied" } }, { event: "PostToolUse" });
    runDelivery(sandbox, { ...readCall(sandbox, other), toolResult: readResult(other) }, { event: "PostToolUse" });
    const after = runDelivery(sandbox, shellCall(sandbox));

    expect(after?.decision).toBe("deny");
  });

  it("should release a session whose read of the context file is declined or fails", () => {
    const sandbox = createSandbox("registry", true);
    const first = runDelivery(sandbox, readCall(sandbox, "README.md"));
    const file = pointedFile(first);
    const failedRead = { ...readCall(sandbox, file), toolResult: { type: "Error", message: "permission denied" } };

    const held = [first];
    for (const _ of [1, 2]) {
      runDelivery(sandbox, failedRead, { event: "PostToolUse" });
      held.push(runDelivery(sandbox, shellCall(sandbox)));
    }
    const released = runDelivery(sandbox, shellCall(sandbox));
    const ran = runDelivery(sandbox, shellCall(sandbox), { event: "PostToolUse" });
    const later = runDelivery(sandbox, shellCall(sandbox));
    const laterRan = runDelivery(sandbox, shellCall(sandbox), { event: "PostToolUse" });

    expect(held.map((reply) => reply?.decision)).toEqual(["deny", "deny", "deny"]);
    expect(released).toBeUndefined();
    expect(ran?.hookSpecificOutput?.additionalContext).toBe(
      `Your installed plugins' instructions for this session are in ${file}. Read it with your file-reading tool before you continue.`,
    );
    expect(later).toBeUndefined();
    expect(laterRan).toBeUndefined();
  });
});

function createSandbox(discovery: Discovery = "registry", overCap = false): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "grok-delivery-")));
  sandboxes.push(root);
  const grokHome = join(root, "grok-home");
  const installed = join(grokHome, "installed-plugins");
  const essentialRoot =
    discovery === "registry"
      ? join(installed, "essential-4e4123f1")
      : join(root, "cache/marketplace/essential/1.0.0");
  const fixtureRoot =
    discovery === "registry"
      ? join(installed, "fixture-8b1d4019")
      : join(root, "cache/marketplace/fixture/1.0.0");
  mkdirSync(join(essentialRoot, "scripts"), { recursive: true });
  mkdirSync(join(essentialRoot, "hooks/scripts"), { recursive: true });
  mkdirSync(join(fixtureRoot, "hooks"), { recursive: true });
  for (const script of ["domain-context.ts", "grok.ts"])
    copyFileSync(
      resolve(import.meta.dirname, "../plugins/essential/scripts", script),
      join(essentialRoot, "scripts", script),
    );
  for (const script of ["scripts/plugin-root", "hooks/scripts/grok-delivery"])
    // keeps the executable mode, which the registered command needs
    cpSync(
      resolve(import.meta.dirname, "../plugins/essential", script),
      join(essentialRoot, script),
    );
  mkdirSync(join(essentialRoot, ".claude-plugin"));
  writeFileSync(join(essentialRoot, ".claude-plugin/plugin.json"), JSON.stringify({ name: "essential" }));
  writeFileSync(join(essentialRoot, "hooks/ALLAGENT.md"), `essential-all${overCap ? ` ${"x".repeat(12_000)}` : ""}\n`);
  writeFileSync(join(essentialRoot, "hooks/MAINAGENT.md"), "essential-main\n");
  writeFileSync(join(essentialRoot, "hooks/SUBAGENT.md"), "essential-child\n");
  writeFileSync(
    join(fixtureRoot, "hooks/context.json"),
    JSON.stringify({ request_patterns: [], tool_patterns: ["fixture_tool"], agent_patterns: [] }),
  );
  writeFileSync(join(fixtureRoot, "hooks/ALLAGENT.md"), "fixture-all\n");
  mkdirSync(installed, { recursive: true });
  const source = join(root, "marketplace");
  const entry = (name: string, path: string) => ({
    kind: { type: "Local", source_path: join(source, "plugins", name) },
    path,
    plugins: { [name]: { version: "1.0.0" } },
    marketplace: { source_url_or_path: source, source_display_name: "marketplace", plugin_subdir: `plugins/${name}` },
  });
  const foreign = join(installed, "fixture-0f0f0f0f");
  mkdirSync(join(foreign, "hooks"), { recursive: true });
  writeFileSync(join(foreign, "hooks/ALLAGENT.md"), "foreign-all\n");
  writeFileSync(
    join(installed, "registry.json"),
    JSON.stringify({
      version: 1,
      repos: {
        ...(discovery === "registry"
          ? {
              "essential-4e4123f1": entry("essential", essentialRoot),
              "fixture-8b1d4019": entry("fixture", fixtureRoot),
            }
          : {}),
        "fixture-0f0f0f0f": { ...entry("fixture", foreign), marketplace: { source_url_or_path: join(root, "other") } },
      },
    }),
  );
  writeFileSync(join(grokHome, "config.toml"), '[plugins]\nenabled = [\n    "essential",\n    "fixture",\n]\n');
  mkdirSync(join(root, "bin"));
  // the hooks need these two, and no other tool of this machine, least of all an installed grok
  for (const tool of ["bun", "jq"]) symlinkSync(Bun.which(tool)!, join(root, "bin", tool));
  if (discovery === "cli") {
    writeFileSync(
      join(root, "inspect.json"),
      JSON.stringify({
        plugins: [
          { name: "essential", scope: "user", path: essentialRoot, enabled: true, trusted: true },
          { name: "fixture", scope: "user", path: fixtureRoot, enabled: true, trusted: true },
        ],
      }),
    );
    writeFileSync(join(root, "bin/grok"), '#!/bin/sh\n[ "$*" = "inspect --json" ] || exit 64\ncat "$GROK_TEST_INSPECTION"\n');
    chmodSync(join(root, "bin/grok"), 0o755);
  }

  return {
    root,
    grokHome,
    essentialRoot,
    fixtureRoot,
    // a realistic, long plugin data path keeps the reason-length check honest
    data: join(grokHome, "plugin-data", "user", "54e964c2", "essential"),
    discovery,
  };
}

function readCall(sandbox: Sandbox, path: string): Record<string, unknown> {
  return { session_id: "main-session", toolName: "read_file", toolInput: { target_file: path } };
}

function shellCall(_sandbox: Sandbox): Record<string, unknown> {
  return { session_id: "main-session", toolName: "run_terminal_command", toolInput: { command: "ls" } };
}

function readResult(path: string): Record<string, unknown> {
  return {
    type: "ReadFile",
    FileContent: { content: "1→context\n", absolute_path: path, offset: null, total_lines: 1 },
  };
}

function pointedFile(reply: Reply | undefined): string {
  const match = reply?.reason?.match(contextPath);
  expect(match, reply?.reason).not.toBeNull();

  return match![1]!;
}

/** completes the first-call hold and the inline delivery that follows it for a session */
function deliver(sandbox: Sandbox, session: string): void {
  const call = { ...shellCall(sandbox), session_id: session };
  expect(runDelivery(sandbox, call)?.decision).toBe("deny");
  expect(runDelivery(sandbox, call)?.hookSpecificOutput?.additionalContext).toBeTruthy();
  runDelivery(sandbox, call, { event: "PostToolUse" });
}

function runDelivery(
  sandbox: Sandbox,
  input: Record<string, unknown>,
  options: {
    readonly event?: string;
    readonly root?: string;
    readonly payload?: string;
    readonly data?: string;
    readonly rootVariable?: string;
  } = {},
): Reply | undefined {
  const root = options.root ?? sandbox.essentialRoot;
  const event = options.event ?? "PreToolUse";
  // Essential's own delivery runs exactly as registered; a payload names another registration of the same runtime
  const [program, words] =
    options.payload === undefined
      ? ["bash", ["-c", nativeDeliveryCommand(event)]]
      : ["bun", [join(sandbox.essentialRoot, "scripts/domain-context.ts"), root, event, options.payload]];
  const result = spawnSync(
    program,
    words,
    {
      cwd: sandbox.root,
      encoding: "utf8",
      input: JSON.stringify({ cwd: sandbox.root, ...input }),
      env: {
        PATH: `${join(sandbox.root, "bin")}${delimiter}/usr/bin${delimiter}/bin`,
        HOME: sandbox.root,
        GROK_HOME: sandbox.grokHome,
        [options.rootVariable ?? "GROK_PLUGIN_ROOT"]: root,
        CLAUDE_PLUGIN_ROOT: root,
        GROK_PLUGIN_DATA: options.data ?? sandbox.data,
        GROK_TEST_INSPECTION: join(sandbox.root, "inspect.json"),
      },
    },
  );
  expect(result.status, result.stderr).toBe(0);

  return result.stdout.trim() === "" ? undefined : (JSON.parse(result.stdout) as Reply);
}
