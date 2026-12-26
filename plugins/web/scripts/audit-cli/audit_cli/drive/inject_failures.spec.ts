import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import { injectAndRun, serveAuditScripts } from "./inject";

const { workers } = vi.hoisted(() => ({
  workers: { start: (_worker: EventEmitter): void => {}, terminated: 0 },
}));

// a real worker always binds its port, so its failures are scripted
vi.mock("node:worker_threads", async () => {
  const { EventEmitter: Emitter } = await import("node:events");

  return {
    Worker: class extends Emitter {
      constructor() {
        super();
        queueMicrotask(() => workers.start(this));
      }

      terminate(): Promise<number> {
        workers.terminated += 1;
        return Promise.resolve(0);
      }
    },
  };
});

describe("fn:serveAuditScripts", () => {
  it.each<[string, (worker: EventEmitter) => void]>([
    ["reports no port", (worker) => worker.emit("message", { port: null })],
    ["crashes on start", (worker) => worker.emit("error", new Error("no loopback"))],
  ])("should stop a server thread that %s and report a driver error", async (_case, start) => {
    workers.start = start;
    workers.terminated = 0;

    await expect(serveAuditScripts("/tmp")).rejects.toThrow(
      expect.objectContaining({ name: "BrowserDriverError" }),
    );
    expect(workers.terminated).toBe(1);
  });
});

describe("fn:injectAndRun", () => {
  const run = (stdout: string): Promise<Readonly<Record<string, unknown>>> =>
    injectAndRun(
      {
        evaluate: () => ({ stdout, stderr: "", exitCode: 0 }),
        wait_for_fn: () => ({ stdout: "", stderr: "", exitCode: 0 }),
      },
      { host: "127.0.0.1", port: 1 },
      { viewport_label: "Desktop 1440x900", viewport_kind: "desktop" },
    );

  it.each([
    ["an older `data` payload", '[{"data":"{\\"score\\":82}"}]'],
    ["a bare report", '{"score":82}'],
    ["a report nested as text", '"{\\"score\\":82}"'],
    ["a report nested without a second encoding", '[{"result":{"result":{"score":82}}}]'],
  ])("should read the report from %s", async (_case, stdout) => {
    await expect(run(stdout)).resolves.toEqual({ score: 82 });
  });

  it.each([
    ["nothing", ""],
    ["text that is not JSON", "ready"],
    ["an entry without a payload", '[{"success":true}]'],
  ])("should reject %s in place of the report", async (_case, stdout) => {
    await expect(run(stdout)).rejects.toThrow(
      expect.objectContaining({ name: "BrowserDriverError" }),
    );
  });
});
