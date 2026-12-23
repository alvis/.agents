import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { ActionLogger } from "./action_log";
import { BrowserDriver } from "./drive/browser";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

type SpawnResult = ReturnType<typeof spawnSync>;

const spawn = vi.mocked(spawnSync);

/** builds a logger on a temporary file, with a reader for the entries it wrote */
function createLog(): { logger: ActionLogger; readEntries: () => unknown[] } {
  const root = mkdtempSync(join(tmpdir(), "action-log-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "events.jsonl");
  return {
    logger: new ActionLogger(path),
    readEntries: (): unknown[] =>
      readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

describe("structured action logging", () => {
  it("should write JSONL entries with optional fields", () => {
    const { logger, readEntries } = createLog();

    logger.log("page_start", {
      page: "https://example.com",
      viewport: "desktop",
    });
    logger.log("page_finish", { page: "https://example.com", issues: 2 });

    expect(readEntries()).toEqual([
      {
        timestamp: expect.any(String),
        event: "page_start",
        page: "https://example.com",
        viewport: "desktop",
      },
      {
        timestamp: expect.any(String),
        event: "page_finish",
        page: "https://example.com",
        issues: 2,
      },
    ]);
  });

  it("should log a successful browser action", () => {
    const { logger, readEntries } = createLog();
    const finished: Partial<SpawnResult> = {
      status: 0,
      stdout: '[{"result":{"url":"https://example.com"},"success":true}]',
      stderr: "",
    };
    spawn.mockReturnValue(finished as SpawnResult);

    new BrowserDriver({ logger }).navigate("https://example.com");

    expect(readEntries()).toEqual([
      expect.objectContaining({
        event: "browser_action",
        action: "open",
        success: true,
      }),
    ]);
  });
});
