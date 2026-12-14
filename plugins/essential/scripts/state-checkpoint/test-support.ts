import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { expect } from "vitest";

import { HARNESS_ROOT_VARIABLES } from "../../../../scripts/harness_contract.ts";
import { createTemporaryDirectory, removeTemporaryDirectory } from "../../../../scripts/test-support.ts";
import { example } from "../state-codec/test-support.ts";

import type { SpawnSyncReturns } from "node:child_process";
import type { TestContext } from "vitest";

export interface Receipt {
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

export const plugin = resolve(import.meta.dirname, "../..");

/**
 * a codec-valid journal of the demo stream
 * @param summaries one event per summary, in order
 * @returns MDCX source
 */
export function journal(...summaries: string[]): string {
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
export function stream(nextAction: string): string {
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
export function overview(...ids: string[]): string {
  const source = example("overview");
  const row = /:: state:stream-row .*\n.*\n/.exec(source)![0];
  return source
    .replace(row, ids.map((id) => row.replaceAll("atlas-billing", id)).join("\n"))
    .replaceAll("atlas-billing", ids[0] ?? "demo");
}

export class CheckpointHarness {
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

  write(target: string, content: string, ...args: string[]): { readonly checkpoint?: string } {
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

    return JSON.parse(result.stdout) as { readonly checkpoint?: string };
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


/**
 * builds a checkpoint harness in a temporary root removed when the test finishes
 * @param context the test that owns the root
 * @param installed the plugin root the hooks and scripts run from
 * @param linkedAgents keep ~/.agents in a dotfiles folder behind a symlink
 * @returns the harness
 */
export async function createHarness(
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
