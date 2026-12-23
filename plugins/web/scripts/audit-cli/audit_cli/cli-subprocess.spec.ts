import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import type { SpawnSyncReturns } from "node:child_process";

const cli = join(import.meta.dirname, "cli.ts");

function runCli(
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: environment,
  });
}

function createBrowserEnvironment(root: string): NodeJS.ProcessEnv {
  const bin = join(root, "bin");
  const executable = join(bin, "agent-browser");
  mkdirSync(bin, { recursive: true });
  writeFileSync(executable, "#!/bin/sh\nexit 0\n");
  chmodSync(executable, 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` };
}

describe("audit CLI Bun subprocess contract", () => {
  it("should run a dry-run in isolation and emit report/action-log artifacts", () => {
    const root = mkdtempSync(join(tmpdir(), "audit-cli-subprocess-"));
    const out = join(root, "out");

    try {
      const result = runCli(
        [
          "audit",
          "http://127.0.0.1:1/start/",
          `--out=${out}`,
          "--dry-run",
          "--seeds",
          "/pricing",
          "--max-pages=1",
        ],
        createBrowserEnvironment(root),
      );

      const reportPath = resolve(out, "report.json");
      expect(result).toMatchObject({
        status: 0,
        stdout: `${reportPath}\n`,
        stderr: "",
      });
      expect(JSON.parse(readFileSync(reportPath, "utf8"))).toMatchObject({
        contract_version: "3.0",
        target: "http://127.0.0.1:1/start",
        pages: [
          { url: "http://127.0.0.1:1/start" },
          { url: "http://127.0.0.1:1/pricing" },
        ],
      });
      expect(readFileSync(resolve(out, "action-log.jsonl"), "utf8")).not.toBe(
        "",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should return nonzero for an invalid invocation", () => {
    const root = mkdtempSync(join(tmpdir(), "audit-cli-subprocess-invalid-"));
    const environment = createBrowserEnvironment(root);

    try {
      const invalidInvocation = runCli([], environment);
      expect(invalidInvocation.status).toBe(2);
      expect(invalidInvocation.stdout).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("should fail preflight when agent-browser is unavailable", () => {
    const root = mkdtempSync(join(tmpdir(), "audit-cli-subprocess-preflight-"));

    try {
      const environment = {
        ...process.env,
        PATH: join(root, "empty-bin"),
      };
      const result = runCli(
        ["audit", "http://127.0.0.1:1/", "--dry-run"],
        environment,
      );

      expect(result).toMatchObject({
        status: 2,
        stdout: "",
        stderr: expect.stringContaining("agent-browser"),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
