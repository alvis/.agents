import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { LOCK_STALE_MS, consumeApproval, stillStale } from "./approval-record.ts";

const directories: string[] = [];
const source = "codex:turn-approved";
const name = `${createHash("sha256").update(source).digest("hex")}.json`;

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/**
 * a records directory holding one unconsumed approval record
 * @returns its path
 */
function records(): string {
  const directory = mkdtempSync(join(tmpdir(), "approval-record-"));

  directories.push(directory);
  writeFileSync(join(directory, name), JSON.stringify({ source, plan_sha256: null }), { mode: 0o600 });

  return directory;
}

describe("fn:consumeApproval", () => {
  it("should stamp the record for the first stream and refuse a second, leaving no lock behind", () => {
    const directory = records();

    expect([consumeApproval(directory, source, "stream-a"), consumeApproval(directory, source, "stream-a"), consumeApproval(directory, source, "stream-b")]).toEqual([
      undefined,
      undefined,
      "the approval was already consumed by stream stream-a",
    ]);
    expect([(JSON.parse(readFileSync(join(directory, name), "utf8")) as { work_id: string }).work_id, readdirSync(directory)]).toEqual(["stream-a", [name]]);
  });

  it("should refuse while another stamp of the approval holds the lock, naming the lock", () => {
    const directory = records();
    const lock = join(directory, `${name}.lock`);

    writeFileSync(lock, "1\n");

    expect(consumeApproval(directory, source, "stream-a")).toEqual(expect.stringContaining(`another stamp of this approval is in progress: ${lock} is held`));
    expect((JSON.parse(readFileSync(join(directory, name), "utf8")) as { work_id?: string }).work_id).toBeUndefined();
  });

  it("should claim a lock a crashed stamper left once it is older than the stale bound", () => {
    const directory = records();
    const lock = join(directory, `${name}.lock`);
    const past = (Date.now() - LOCK_STALE_MS - 1_000) / 1_000;

    writeFileSync(lock, "1\n");
    utimesSync(lock, past, past);

    expect([consumeApproval(directory, source, "stream-a"), readdirSync(directory)]).toEqual([undefined, [name]]);
    expect((JSON.parse(readFileSync(join(directory, name), "utf8")) as { work_id?: string }).work_id).toBe("stream-a");
  });

  it("should report a record it cannot read", () => {
    const directory = records();

    rmSync(join(directory, name));

    expect(consumeApproval(directory, source, "stream-a")).toMatch(/ENOENT/);
    expect(readdirSync(directory)).toEqual([]);
  });
});

describe("fn:stillStale", () => {
  it.each([
    ["the stale lock it inspected", { ino: 7, mtimeMs: 0 }, true],
    ["another file", { ino: 8, mtimeMs: 0 }, false],
    ["a fresh lock that reused the inode", { ino: 7, mtimeMs: 100_000 }, false],
  ])("should judge %s", (_, moved, stale) => {
    expect(stillStale({ ino: 7 }, moved, 100_000 + LOCK_STALE_MS / 2)).toBe(stale);
  });
});
