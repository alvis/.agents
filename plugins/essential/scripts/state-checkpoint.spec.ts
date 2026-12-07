import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { HARNESS_ROOT_VARIABLES } from "../../../scripts/harness_contract.ts";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory,
} from "../../../scripts/test-support.ts";
import { example } from "./state-codec/test-support.ts";

import type { SpawnSyncReturns } from "node:child_process";
import type { TestContext } from "vitest";

interface Receipt {
  generation: number;
  checkpoint: {
    generation: number;
    files: Record<string, string>;
    overview_row_sha256: string;
  };
}

interface CheckpointHarnessParams {
  root: string;
  installed?: string;
  /** keep ~/.agents in a dotfiles folder behind a symlink */
  linkedAgents?: boolean;
}

const plugin = resolve(import.meta.dirname, "..");

/**
 * a codec-valid journal of the demo stream
 * @param summaries one event per summary, in order
 * @returns MDCX source
 */
function journal(...summaries: string[]): string {
  const events = summaries.map(
    (summary, index) =>
      `\n:: state:event {at: 2026-09-12T00:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-FIX, summary: ${summary}} #event-1-${index + 1}\n`,
  );
  return `---\nkind: state\ntype: journal\nschema: essential.state/v1\nworkId: demo\n---\n# Journal\n${events.join("")}`;
}

/**
 * a codec-valid root state of the demo stream
 * @param nextAction distinguishes revisions
 * @returns MDCX source
 */
function stream(nextAction: string): string {
  return example("stream")
    .replaceAll("atlas-billing", "demo")
    .replace(
      "nextAction: Publish the contract pull request.",
      `nextAction: ${nextAction}`,
    );
}

/**
 * a codec-valid overview listing one stream row per Work ID
 * @param ids streams to list; the example's awaiting question links into the first
 * @returns MDCX source
 */
function overview(...ids: string[]): string {
  const source = example("overview");
  const row = /:: state:stream-row .*\n.*\n/.exec(source)![0];
  return source
    .replace(row, ids.map((id) => row.replaceAll("atlas-billing", id)).join("\n"))
    .replaceAll("atlas-billing", ids[0] ?? "demo");
}

class CheckpointHarness {
  readonly #root: string;
  readonly #installed: string;
  readonly work: string;
  readonly stateRoot: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly token: string;
  readonly session = "runtime/session";

  constructor({ root, installed = plugin, linkedAgents = false }: CheckpointHarnessParams) {
    this.#root = root;
    this.#installed = installed;
    if (linkedAgents) {
      mkdirSync(join(root, "dotfiles/agents"), { recursive: true });
      mkdirSync(join(root, "home"));
      symlinkSync(join(root, "dotfiles/agents"), join(root, "home/.agents"));
    }
    this.stateRoot = join(root, "home/.agents/states/github.com/test/repo");
    this.work = join(this.stateRoot, "works/demo");
    mkdirSync(join(this.work, "state"), { recursive: true });
    mkdirSync(join(root, "tmp"));
    this.environment = {
      ...process.env,
      HOME: join(root, "home"),
      TMPDIR: join(root, "tmp"),
    };
    for (const variable of HARNESS_ROOT_VARIABLES)
      delete this.environment[variable];
    this.environment.PLUGIN_ROOT = installed;
    expect(this.run("git", ["init", "--quiet"]).status).toBe(0);
    expect(
      this.run("git", [
        "remote",
        "add",
        "origin",
        "git@github.com:Test/Repo.git",
      ]).status,
    ).toBe(0);
    writeFileSync(join(this.work, "state/journal.mdcx"), journal());
    writeFileSync(join(this.work, "state.mdcx"), stream("Start the work"));
    this.writeOverview(overview("demo"));
    const lease = this.run(join(installed, "scripts/state-lease"), [
      "acquire",
      "--work-dir",
      this.work,
      "--capability",
      "pm",
      "--session",
      "owner",
    ]);
    expect(lease.status, lease.stderr).toBe(0);
    this.token = (JSON.parse(lease.stdout) as { token: string }).token;
  }

  checkpoint(action: string, ...args: string[]): SpawnSyncReturns<string> {
    return this.run(join(this.#installed, "scripts/state-checkpoint.ts"), [
      action,
      "--work-dir",
      this.work,
      "--token",
      this.token,
      "--session",
      this.session,
      ...args,
    ]);
  }

  write(target: string, content: string, ...args: string[]): void {
    const result = this.run(
      join(this.#installed, "scripts/state-write"),
      [
        "--work-dir",
        this.work,
        "--token",
        this.token,
        "--target",
        target,
        ...args,
      ],
      content,
    );
    expect(result.status, result.stderr || result.stdout).toBe(0);
  }

  hook(
    eventName: "Stop" | "UserPromptSubmit",
    fields: Record<string, unknown> = {},
  ): SpawnSyncReturns<string> {
    const hooks = JSON.parse(
      readFileSync(join(this.#installed, "hooks/hooks.json"), "utf8"),
    ) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    const command = (hooks.hooks[eventName] ?? [])
      .flatMap((entry) => entry.hooks)
      .find((entry) =>
        entry.command.includes(
          eventName === "Stop" ? "stop-first" : "state-turn",
        ),
      )!.command;
    return this.run(
      "/bin/sh",
      ["-c", command],
      JSON.stringify({
        hook_event_name: eventName,
        session_id: this.session,
        cwd: this.#root,
        ...fields,
      }),
    );
  }

  track(): void {
    const result = this.checkpoint("track");
    expect(result.status, result.stderr).toBe(0);
  }

  dirty(): number {
    const result = this.checkpoint(
      "dirty",
      "--reason",
      "verified material work",
    );
    expect(result.status, result.stderr).toBe(0);
    return (JSON.parse(result.stdout) as { generation: number }).generation;
  }

  readReceipt(): Receipt {
    const key = createHash("sha256").update(this.session).digest("hex");
    return JSON.parse(
      readFileSync(join(this.work, "state/checkpoints", `${key}.json`), "utf8"),
    ) as Receipt;
  }

  writeOverview(source: string): void {
    writeFileSync(join(this.stateRoot, "overview.mdcx"), source);
  }

  run(command: string, args: string[], input = ""): SpawnSyncReturns<string> {
    return spawnSync(command, args, {
      cwd: this.#root,
      env: this.environment,
      encoding: "utf8",
      input,
    });
  }
}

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

  for (const flag of ["-h", "--help"]) {
    for (const action of ["", "stop"]) {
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
  }

  for (const variable of HARNESS_ROOT_VARIABLES) {
    it(`should request one repair per turn under isolated ${variable} roots containing spaces`, async (context) => {
      const temporary = await createTemporaryDirectory("installed plugin-");
      context.onTestFinished(() => removeTemporaryDirectory(temporary));
      const installed = join(temporary, "with space", "essential");
      cpSync(plugin, installed, { recursive: true });
      const harness = await createHarness(context, installed);
      for (const name of HARNESS_ROOT_VARIABLES)
        delete harness.environment[name];
      harness.environment[variable] = installed;
      harness.track();
      expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
      harness.dirty();

      expect(
        harness.hook("Stop", { turn_id: "first", stop_hook_active: true }),
      ).toMatchObject({ status: 0, stdout: "" });
      const first = harness.hook("Stop", { turn_id: "first" });
      expect(first.status, first.stderr).toBe(0);
      expect(JSON.parse(first.stdout)).toMatchObject({ decision: "block" });
      harness.write("state.mdcx", stream("Repair in progress"));
      expect(harness.hook("Stop", { turn_id: "first" })).toMatchObject({
        status: 0,
        stdout: "",
      });
      expect(
        JSON.parse(harness.hook("Stop", { turn_id: "second" }).stdout),
      ).toMatchObject({ decision: "block" });

      if (variable !== "CLAUDE_PLUGIN_ROOT") {
        harness.environment.CLAUDE_PLUGIN_ROOT = join(
          temporary,
          "unusable alias",
        );
        expect(
          JSON.parse(harness.hook("Stop", { turn_id: "native-wins" }).stdout),
        ).toMatchObject({ decision: "block" });
      }
    });
  }

  it("should request the repair when ~/.agents is a symlink", async (context) => {
    const harness = await createHarness(context, plugin, true);
    harness.track();
    harness.dirty();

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

  it("should require persisted journal, task table, and overview before acknowledgement", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    const generation = harness.dirty();
    expect(
      harness.checkpoint("complete", "--generation", String(generation)).status,
    ).not.toBe(0);
    harness.write("state/journal.mdcx", journal("Verified"));
    unlinkSync(join(harness.work, "state.mdcx"));
    expect(harness.checkpoint("complete", "--generation", "2").status).not.toBe(
      0,
    );
    harness.write("state.mdcx", stream("Reconcile the task table"));
    harness.writeOverview(overview("another-stream"));

    expect(harness.checkpoint("complete", "--generation", "3").status).not.toBe(
      0,
    );
    expect(harness.readReceipt().checkpoint.generation).toBe(0);
    harness.writeOverview(overview("demo"));
    expect(harness.checkpoint("complete", "--generation", "3")).toMatchObject({
      status: 0,
    });
    expect(harness.readReceipt().checkpoint.files["state.mdcx"]).toBe(
      createHash("sha256")
        .update(stream("Reconcile the task table"))
        .digest("hex"),
    );
  });

  it("should reject malformed and outdated generation acknowledgements without clearing pending work", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));

    for (const generation of ["-1", "1.5", "1"]) {
      expect(
        harness.checkpoint("complete", "--generation", generation).status,
      ).not.toBe(0);
    }
    expect(harness.readReceipt()).toMatchObject({
      generation: 2,
      checkpoint: { generation: 0 },
    });
    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
  });

  it("should reject a foreign lease token without altering the pending generation", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();

    const result = harness.run(join(plugin, "scripts/state-checkpoint.ts"), [
      "dirty",
      "--work-dir",
      harness.work,
      "--token",
      "foreign",
      "--session",
      harness.session,
      "--reason",
      "unauthorized",
    ]);

    expect(result.status).not.toBe(0);
    expect(harness.readReceipt()).toMatchObject({
      generation: 1,
      checkpoint: { generation: 0 },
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

  it("should record a write beside a macOS AppleDouble sidecar of a checkpoint record", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    const key = createHash("sha256").update(harness.session).digest("hex");
    // AppleDouble metadata: a binary header, never a JSON record
    writeFileSync(join(harness.work, "state/checkpoints", `._${key}.json`), Buffer.from([0, 5, 22, 7, 0, 2, 0, 0]));

    harness.write("state.mdcx", stream("Beside a sidecar"));

    expect(harness.readReceipt().generation).toBe(1);
  });

  it("should bind only the owned stream row, ignoring other streams and other entities linking into the work", async (context) => {
    const harness = await createHarness(context);
    harness.writeOverview(overview("demo", "other"));
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));
    const first = harness.checkpoint("complete", "--generation", "2");
    expect(first.status, first.stderr).toBe(0);
    const owned = harness.readReceipt().checkpoint.overview_row_sha256;

    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified", "Revised"));
    harness.writeOverview(
      overview("demo", "other").replace(
        "nextAction: Write the per-kind fixtures, state: works/other/",
        "nextAction: Another stream moved on, state: works/other/",
      ),
    );
    expect(harness.checkpoint("complete", "--generation", "4").status).toBe(0);
    expect(harness.readReceipt().checkpoint.overview_row_sha256).toBe(owned);

    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified", "Revised", "Moved"));
    harness.writeOverview(
      overview("demo", "other").replace(
        "nextAction: Write the per-kind fixtures, state: works/demo/",
        "nextAction: Owned stream moved on, state: works/demo/",
      ),
    );
    expect(harness.checkpoint("complete", "--generation", "6").status).toBe(0);
    expect(harness.readReceipt().checkpoint.overview_row_sha256).not.toBe(
      owned,
    );
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
  });

  it("should refuse an ambiguous owned overview row", async (context) => {
    const harness = await createHarness(context);
    const source = overview("demo", "other").replace(
      "state: works/other/state.mdcx",
      "state: works/demo/state.mdcx",
    );
    harness.writeOverview(source);
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));

    expect(harness.checkpoint("complete", "--generation", "2").status).not.toBe(
      0,
    );
    expect(harness.readReceipt().checkpoint.generation).toBe(0);
  });

  it("should refuse acknowledgement over a codec-invalid state document", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));
    writeFileSync(
      join(harness.work, "state.mdcx"),
      stream("Reconcile").replace("phase: completed", "phase: unknown"),
    );

    const result = harness.checkpoint("complete", "--generation", "2");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("schema_violation");
    expect(harness.readReceipt().checkpoint.generation).toBe(0);
  });

  for (const [legacy, current, successor] of [
    ["state.md", "state.mdcx", "missing"],
    ["state/journal.md", "state/journal.mdcx", "missing"],
    ["state.md", "state.mdcx", "present"],
  ] as const) {
    it(`should exit 6 for a legacy ${legacy} with its successor ${successor} instead of acknowledging it`, async (context) => {
      const harness = await createHarness(context);
      harness.track();
      harness.dirty();
      harness.write("state/journal.mdcx", journal("Verified"));
      writeFileSync(join(harness.work, legacy), "# Legacy\n");
      if (successor === "missing") unlinkSync(join(harness.work, current));

      const result = harness.checkpoint("complete", "--generation", "2");

      expect(result.status).toBe(6);
      expect(harness.readReceipt().checkpoint.generation).toBe(0);
    });
  }

  it("should exit 6 for a legacy overview.md", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));
    writeFileSync(join(harness.stateRoot, "overview.md"), "# Overview\n");
    unlinkSync(join(harness.stateRoot, "overview.mdcx"));

    const result = harness.checkpoint("complete", "--generation", "2");

    expect(result.status).toBe(6);
  });

  it("should checkpoint appended current journal segments while the index is unchanged", async (context) => {
    const harness = await createHarness(context);
    const index = journal("Opened segment 001");
    harness.write("state/journal.mdcx", index);
    harness.write("state/001-journal.mdcx", journal());
    harness.track();
    harness.write("state/001-journal.mdcx", journal("Verified"));

    const result = harness.checkpoint("complete", "--generation", "1");

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(harness.work, "state/journal.mdcx"), "utf8")).toBe(
      index,
    );
    expect(
      harness.readReceipt().checkpoint.files["state/001-journal.mdcx"],
    ).toBe(createHash("sha256").update(journal("Verified")).digest("hex"));
  });

  it("should acknowledge a first journal write and subsequent rollover to a new segment", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.write("state/journal.mdcx", journal("Verified"));
    expect(harness.checkpoint("complete", "--generation", "1")).toMatchObject({
      status: 0,
    });
    harness.dirty();
    harness.write("state/001-journal.mdcx", journal("Continued"));

    const result = harness.checkpoint("complete", "--generation", "3");

    expect(result.status, result.stderr).toBe(0);
    expect(
      harness.readReceipt().checkpoint.files["state/001-journal.mdcx"],
    ).toBe(createHash("sha256").update(journal("Continued")).digest("hex"));
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
  });

  it("should preserve a state-write caller's custom TTL across nested checkpoint writes", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    // A minute differs from the default half hour; bound expiry by the actual call.
    const ttl = 60;
    const before = Math.floor(Date.now() / 1000);

    harness.write("state.mdcx", stream("Revise the state"), "--ttl", String(ttl));

    const after = Math.floor(Date.now() / 1000);
    const lease = JSON.parse(
      readFileSync(join(harness.work, "lease.json"), "utf8"),
    ) as { expires_at_epoch: number };
    expect(lease.expires_at_epoch).toBeGreaterThanOrEqual(before + ttl);
    expect(lease.expires_at_epoch).toBeLessThanOrEqual(after + ttl);
    expect(harness.readReceipt().generation).toBe(1);
  });
});

async function createHarness(
  context: TestContext,
  installed = plugin,
  linkedAgents = false,
): Promise<CheckpointHarness> {
  const root = realpathSync(
    await createTemporaryDirectory("checkpoint with space-"),
  );
  context.onTestFinished(() => removeTemporaryDirectory(root));
  return new CheckpointHarness({ root, installed, linkedAgents });
}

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
