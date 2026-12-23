import { spawnSync } from "node:child_process";

import { describe, expect, it, vi } from "vitest";

import { BrowserDriver } from "./browser";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

type SpawnResult = ReturnType<typeof spawnSync>;

const spawn = vi.mocked(spawnSync);

/** builds a finished agent-browser process that printed `stdout` */
function createFinished(stdout: string): SpawnResult {
  const finished: Partial<SpawnResult> = { status: 0, stdout, stderr: "" };
  return finished as SpawnResult;
}

/** describes the one agent-browser batch that runs `commands` */
function batchOf(commands: string[][]): unknown[] {
  return [
    "agent-browser",
    expect.arrayContaining(["batch"]),
    expect.objectContaining({ input: JSON.stringify(commands) }),
  ];
}

describe("driver-owned versus external CDP sessions", () => {
  it("should open a driver-owned session and close it once", () => {
    spawn.mockReturnValue(createFinished(""));
    const driver = new BrowserDriver();

    driver.navigate("https://example.com");
    const ownedAfterOpen = driver.created_session;
    driver.close();
    driver.close();

    expect(ownedAfterOpen).toBe(true);
    expect(spawn.mock.calls).toEqual([
      batchOf([["open", "https://example.com"]]),
      batchOf([["close"]]),
    ]);
  });

  it("should parse structured URLs and fall back to raw stdout", () => {
    spawn
      .mockReturnValueOnce(
        createFinished(
          '[{"result":{"url":"https://example.com/"},"success":true}]',
        ),
      )
      .mockReturnValueOnce(createFinished("https://example.com/raw\n"));
    const driver = new BrowserDriver();

    expect(driver.get_url()).toBe("https://example.com/");
    expect(driver.get_url()).toBe("https://example.com/raw");
  });

  it("should connect to an external CDP session without opening or closing it", () => {
    spawn.mockReturnValue(createFinished(""));
    const driver = new BrowserDriver({ cdp_url: "http://127.0.0.1:9222" });

    driver.navigate("https://example.com");
    driver.close();

    expect(driver.created_session).toBe(false);
    expect(spawn.mock.calls).toEqual([
      batchOf([["connect", "http://127.0.0.1:9222"]]),
    ]);
  });
});
