import { spawn } from "node:child_process";
import { cpSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { HARNESS_ROOT_VARIABLES } from "../../../scripts/harness_contract.ts";
import { createTemporaryDirectory, removeTemporaryDirectory } from "../../../scripts/test-support.ts";
import { APPLE_DOUBLE, example } from "./state-codec/test-support.ts";
import { createHarness, journal, plugin, stream } from "./state-checkpoint/test-support.ts";

import type { SpawnSyncReturns } from "node:child_process";

// each case runs up to ~20 hook subprocesses; single cases exceeded 5s on macOS CI
// (18 cases took 33-36s), so 30s allows over 5x headroom per case
describe("cmd:state-checkpoint", { timeout: 30_000 }, () => {
  it("should checkpoint material global writes without treating global paths as work-relative files", async (context) => {
    const harness = await createHarness(context);
    const args = [
      "--work-dir",
      harness.work,
      "--token",
      harness.token,
      "--state-target",
      "journals.mdcx",
    ];
    expect(
      harness.run(join(plugin, "scripts/state-write"), args, example("journals"))
        .status,
    ).toBe(0);
    harness.track();
    expect(
      harness.run(join(plugin, "scripts/state-write"), args, example("journals"))
        .status,
    ).toBe(0);
    expect(harness.readReceipt().generation).toBe(0);

    expect(
      harness.run(
        join(plugin, "scripts/state-write"),
        args,
        example("journals").replace(
          "Added the work-stream lease.",
          "Added and released the work-stream lease.",
        ),
      ).status,
    ).toBe(0);

    expect(harness.readReceipt()).toMatchObject({
      generation: 1,
      checkpoint: { generation: 0 },
    });
    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
    harness.write("state/journal.mdcx", journal("Recorded the history"));
    harness.write("state.mdcx", stream("Reconcile the completion"));
    const acknowledged = harness.checkpoint("complete", "--generation", "3");
    expect(
      acknowledged.status,
      acknowledged.stdout || acknowledged.stderr,
    ).toBe(0);
    expect(harness.readReceipt().checkpoint.generation).toBe(3);
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
  });

  // -h without an action and --help after one cover both operands of the help check
  for (const [flag, action] of [["-h", ""], ["--help", "stop"]] as const) {
      it(`should handle ${flag} after '${action}' without stdin or state changes`, async (context) => {
        const root = realpathSync(
          await createTemporaryDirectory("checkpoint-help-"),
        );
        context.onTestFinished(() => removeTemporaryDirectory(root));
        const work = join(root, "state/works/demo");
        mkdirSync(work, { recursive: true });
        writeFileSync(join(work, "lease.json"), "{}");
        writeFileSync(join(work, "state.mdcx"), "original state\n");
        const before = snapshotHelpDirectory(root);
        const child = spawn(
          join(plugin, "scripts/state-checkpoint.ts"),
          [...(action ? [action] : []), flag, "--work-dir", work],
          {
            cwd: root,
            env: { ...process.env, TMPDIR: root },
            stdio: "pipe",
            timeout: 2000,
            killSignal: "SIGKILL",
          },
        );
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
        child.once("exit", () => child.stdin.destroy());
        const result = await new Promise((resolveResult, reject) => {
          child.once("error", reject);
          child.once("close", (status, signal) => {
            resolveResult({ status, signal });
          });
        });

        expect(result).toEqual({ status: 0, signal: null });
        expect(Buffer.concat(stdout).length).toBe(0);
        expect(Buffer.concat(stderr).length).toBeGreaterThan(0);
        expect(snapshotHelpDirectory(root)).toEqual(before);
      });
  }

  it("should request one repair per turn under each isolated plugin root variable containing spaces", async (context) => {
    const temporary = await createTemporaryDirectory("installed plugin-");
    context.onTestFinished(() => removeTemporaryDirectory(temporary));
    const installed = join(temporary, "with space", "essential");
    cpSync(plugin, installed, { recursive: true });
    const harness = await createHarness(context, installed);
    const stop = (variable: string, fields: Record<string, unknown>, alias?: string): SpawnSyncReturns<string> => {
      for (const name of HARNESS_ROOT_VARIABLES) delete harness.environment[name];
      harness.environment[variable] = installed;
      // Grok Build sets its compatibility alias to the same root
      if (variable === "GROK_PLUGIN_ROOT") harness.environment.CLAUDE_PLUGIN_ROOT = installed;
      if (alias !== undefined) harness.environment.CLAUDE_PLUGIN_ROOT = alias;
      return harness.hook("Stop", fields);
    };
    harness.track();
    expect(stop("PLUGIN_ROOT", {})).toMatchObject({ status: 0, stdout: "" });
    harness.dirty();

    expect(stop("PLUGIN_ROOT", { turn_id: "first", stop_hook_active: true })).toMatchObject({ status: 0, stdout: "" });
    const first = stop("PLUGIN_ROOT", { turn_id: "first" });
    expect(first.status, first.stderr).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ decision: "block" });
    harness.write("state.mdcx", stream("Repair in progress"));
    expect(stop("PLUGIN_ROOT", { turn_id: "first" })).toMatchObject({ status: 0, stdout: "" });
    for (const variable of HARNESS_ROOT_VARIABLES)
      expect(JSON.parse(stop(variable, { turn_id: `alone-${variable}` }).stdout), variable).toMatchObject({ decision: "block" });
    for (const variable of HARNESS_ROOT_VARIABLES.filter((name) => name === "PLUGIN_ROOT"))
      expect(JSON.parse(stop(variable, { turn_id: `native-${variable}` }, join(temporary, "unusable alias")).stdout), variable).toMatchObject({ decision: "block" });
  });

  it("should not block Grok Build's shutdown Stop", async (context) => {
    const harness = await createHarness(context, plugin);
    for (const name of HARNESS_ROOT_VARIABLES) delete harness.environment[name];
    harness.environment.GROK_PLUGIN_ROOT = plugin;
    harness.environment.CLAUDE_PLUGIN_ROOT = plugin;
    harness.track();
    harness.dirty();

    expect(harness.hook("Stop", { turn_id: "exit", reason: "shutdown" })).toMatchObject({ status: 0, stdout: "" });
    expect(JSON.parse(harness.hook("Stop", { turn_id: "exit" }).stdout)).toMatchObject({ decision: "block" });
  });

  it("should request the repair when ~/.agents is a symlink", async (context) => {
    const harness = await createHarness(context, plugin, true);
    harness.track();
    harness.dirty();

    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
  });

  it("should request the repair beside AppleDouble sidecars of the works folder and its streams", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();
    const works = dirname(harness.work);
    writeFileSync(join(dirname(works), "._works"), APPLE_DOUBLE);
    writeFileSync(join(works, `._${basename(harness.work)}`), APPLE_DOUBLE);

    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
  });

  it("should use prompt nonces when Stop has no turn ID", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();
    expect(harness.hook("UserPromptSubmit")).toMatchObject({ status: 0 });

    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
    expect(harness.hook("UserPromptSubmit")).toMatchObject({ status: 0 });
    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
  });

  it("should preserve one repair per pending episode without any turn signal and isolate exact sessions", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();

    expect(
      harness.hook("Stop", { session_id: "runtime-session" }),
    ).toMatchObject({ status: 0, stdout: "" });
    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
    harness.write("state.mdcx", stream("Repair started"));
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
    harness.write("state/journal.mdcx", journal("Repaired"));
    expect(harness.checkpoint("complete", "--generation", "3")).toMatchObject({
      status: 0,
    });
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
    harness.dirty();
    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
  });

  it("should ignore unregistered, unchanged, artifact, and failed writes while recording actual canonical changes", async (context) => {
    const harness = await createHarness(context);
    harness.write("state.mdcx", stream("Unregistered state"));
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
    harness.track();
    harness.write("state.mdcx", stream("Unregistered state"));
    harness.write("artifacts/result.txt", "raw evidence\n");
    const failed = harness.run(
      join(plugin, "scripts/state-write"),
      [
        "--work-dir",
        harness.work,
        "--token",
        "foreign",
        "--target",
        "state.mdcx",
      ],
      stream("Must not publish"),
    );
    expect(failed.status).not.toBe(0);
    expect(harness.readReceipt().generation).toBe(0);
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });

    harness.write("state.mdcx", stream("Actual change"));

    expect(harness.readReceipt().generation).toBe(1);
    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
  });
});

function snapshotHelpDirectory(root: string): unknown[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const path = join(root, name);
      const stat = lstatSync(path);
      return [
        name,
        stat.mode,
        stat.mtimeMs,
        stat.isFile() ? readFileSync(path) : null,
      ];
    });
}
