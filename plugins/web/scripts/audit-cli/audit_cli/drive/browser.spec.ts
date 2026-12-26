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
    status: 0,
    stdout: "",
    stderr: "",
    ...result,
  };
  spawn.mockReturnValue(finished as SpawnResult);
}

describe("cl:BrowserDriver", () => {
  it.each<[string, (driver: BrowserDriver) => unknown, string[]]>([
    ["click an element ref", (driver) => driver.click(3), ["click", "@e3"]],
    ["hover an element ref", (driver) => driver.hover(4), ["hover", "@e4"]],
    ["hover a selector", (driver) => driver.hover("body"), ["hover", "body"]],
    [
      "save a screenshot",
      (driver) => driver.screenshot("/tmp/a.png"),
      ["screenshot", "/tmp/a.png"],
    ],
    [
      "resize the viewport",
      (driver) => driver.resize(390, 844),
      ["set", "viewport", "390", "844"],
    ],
    ["press a key", (driver) => driver.press("Escape"), ["press", "Escape"]],
    ["reload the page", (driver) => driver.reload(), ["reload"]],
  ])("should %s", (_case, call, command) => {
    finishWith({});

    call(new BrowserDriver());

    expect(spawn).toHaveBeenCalledWith(
      "agent-browser",
      expect.arrayContaining(["batch"]),
      expect.objectContaining({ input: JSON.stringify([command]) }),
    );
  });

  it("should give up waiting for an expression after three seconds by default", () => {
    finishWith({});

    new BrowserDriver().wait_for_fn("window.ready");

    expect(spawn).toHaveBeenCalledWith(
      "agent-browser",
      expect.arrayContaining(["batch"]),
      expect.objectContaining({
        input: expect.stringMatching(/Date\.now\(\)\+3000;.*window\.ready/),
      }),
    );
  });

  it.each([
    ["an older `data` payload", '[{"data":{"refs":{}}}]', { refs: {} }],
    ["a bare payload", '[{"refs":{}}]', { refs: {} }],
    ["a payload that is not an object", '["text"]', { nodes: [] }],
    ["no output", "", { nodes: [] }],
  ])("should read a snapshot from %s", (_case, stdout, expected) => {
    finishWith({ stdout });

    expect(new BrowserDriver().snapshot()).toEqual(expected);
  });

  it("should not report a browser that fails to close, because the run is over", () => {
    const driver = new BrowserDriver();
    finishWith({});
    driver.navigate("https://example.com");
    finishWith({ status: 1, stderr: "already gone" });

    expect(() => driver.close()).not.toThrow();
  });

  it("should still report a close that fails for a reason of its own", () => {
    const driver = new BrowserDriver();
    finishWith({});
    driver.navigate("https://example.com");
    spawn.mockImplementation(() => {
      throw new TypeError("invalid spawn options");
    });

    expect(() => driver.close()).toThrow(TypeError);
  });

  it("should fail and log a batch whose process was killed without output", () => {
    const root = mkdtempSync(join(tmpdir(), "browser-driver-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const log = join(root, "events.jsonl");
    // node reports a process ended by a signal with a null status, and leaves its streams null when it never ran
    spawn.mockReturnValue({
      status: null,
      stdout: null,
      stderr: null,
    } as unknown as SpawnResult);

    expect(() =>
      new BrowserDriver({ logger: new ActionLogger(log) })._run_batch([]),
    ).toThrow(expect.objectContaining({ name: "BrowserDriverError" }));

    expect(JSON.parse(readFileSync(log, "utf8"))).toMatchObject({
      action: "unknown",
      success: false,
    });
  });

  it("should report a start failure that carries no error code", () => {
    finishWith({ error: new Error("spawn refused") });

    expect(() => new BrowserDriver().reload()).toThrow(
      expect.objectContaining({
        name: "BrowserDriverError",
        message: expect.stringContaining("spawn refused"),
      }),
    );
  });
});
