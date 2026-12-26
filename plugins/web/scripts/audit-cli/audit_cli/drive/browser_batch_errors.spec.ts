import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { ActionLogger } from "../action_log";
import { BrowserDriver } from "./browser";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

type SpawnResult = ReturnType<typeof spawnSync>;

const spawn = vi.mocked(spawnSync);

/** makes every agent-browser process end with the given result */
function finishWith(result: Partial<SpawnResult>): void {
  const finished: Partial<SpawnResult> = {
    status: null,
    stdout: "",
    stderr: "",
    ...result,
  };
  spawn.mockReturnValue(finished as SpawnResult);
}

/** answers batches as agent-browser 0.45 does: an item carrying the global `--json` flag fails, a snapshot returns its refs */
function answerLikeAgentBrowser(refs: Readonly<Record<string, unknown>>): void {
  spawn.mockImplementation((_binary, _args, options) => {
    const commands = JSON.parse(String(options?.input)) as string[][];
    const rejected = commands.some((command) => command.includes("--json"));
    const entries = commands.map((command) =>
      rejected
        ? {
            command,
            error:
              "Pass global flags on the outer batch invocation, not inside a batch item.",
            success: false,
          }
        : { command, error: null, result: { refs }, success: true },
    );
    return {
      status: rejected ? 1 : 0,
      stdout: JSON.stringify(entries),
      stderr: "",
    } as Partial<SpawnResult> as SpawnResult;
  });
}

describe("browser driver batch error reporting", () => {
  it("should use structured stdout errors when stderr is empty", () => {
    finishWith({
      status: 1,
      stdout:
        '[{"command":["connect","ws://127.0.0.1:9222"],"error":"CDP WebSocket connect failed: IO error: Connection refused (os error 61)","result":null,"success":false}]',
    });
    const commands = [["connect", "ws://127.0.0.1:9222"]];

    expect(() => new BrowserDriver()._run_batch(commands)).toThrow(
      expect.objectContaining({
        name: "BrowserDriverError",
        message: expect.stringMatching(
          /exited 1: CDP WebSocket connect failed/,
        ),
      }),
    );
    expect(spawn.mock.calls).toEqual([
      [
        "agent-browser",
        expect.arrayContaining(["batch"]),
        expect.objectContaining({ input: JSON.stringify(commands) }),
      ],
    ]);
  });

  it("should include stderr when structured output has no error detail", () => {
    finishWith({ status: 1, stdout: "not-json", stderr: "transport failed" });

    expect(() => new BrowserDriver()._run_batch([["eval", "true"]])).toThrow(
      /transport failed/,
    );
  });

  it("should pass batch argv, JSON input, encoding, and timeout to the subprocess", () => {
    finishWith({ status: 0, stdout: "{}" });

    new BrowserDriver({ binary: "browser-bin", timeout: 4 }).evaluate("true");

    expect(spawn).toHaveBeenCalledWith(
      "browser-bin",
      ["batch", "--bail", "--json"],
      expect.objectContaining({
        encoding: "utf8",
        timeout: 4000,
        input: JSON.stringify([["eval", "true"]]),
      }),
    );
  });

  it.each([
    ["a missing binary", "ENOENT", /binary not found: browser-bin/],
    ["a subprocess timeout", "ETIMEDOUT", /timed out after 2s/],
  ])("should report %s as a driver error", (_case, code, message) => {
    finishWith({ error: Object.assign(new Error("not started"), { code }) });

    expect(() =>
      new BrowserDriver({ binary: "browser-bin", timeout: 2 }).evaluate("true"),
    ).toThrow(message);
  });

  it("should retain non-timeout spawn diagnostics and log the accurate failure", () => {
    finishWith({
      error: Object.assign(new Error("permission denied"), { code: "EACCES" }),
    });
    const root = mkdtempSync(join(tmpdir(), "browser-error-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const logPath = join(root, "events.jsonl");

    expect(() =>
      new BrowserDriver({
        binary: "protected-bin",
        logger: new ActionLogger(logPath),
      }).evaluate("true"),
    ).toThrow(/permission denied/);

    expect(JSON.parse(readFileSync(logPath, "utf8").trim())).toMatchObject({
      event: "browser_action",
      error: expect.stringMatching(/^EACCES: permission denied/),
    });
  });

  it("should take an interactive snapshot that agent-browser accepts inside a batch", () => {
    const refs = { e1: { name: "Go", role: "button" } };
    answerLikeAgentBrowser(refs);

    expect(new BrowserDriver().snapshot()).toEqual({ refs });
  });
});
