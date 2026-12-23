import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import type { ChildProcessWithoutNullStreams } from "node:child_process";

const servePath = join(import.meta.dirname, "serve.ts");

interface RunningServer {
  readonly child: ChildProcessWithoutNullStreams;
  readonly port: number;
}

async function startServer(): Promise<RunningServer> {
  const child = spawn("bun", [servePath], { stdio: "pipe" });
  onTestFinished(() => stopServer(child));
  let output = "";

  return await new Promise<RunningServer>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("serve.ts did not publish a port handshake"));
    }, 5_000);

    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/SERVING_PORT:(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      resolve({ child, port: Number(match[1]) });
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      if (code !== null || signal !== null) return;
      clearTimeout(timer);
      reject(new Error("serve.ts exited before publishing a port"));
    });
  });
}

async function stopServer(
  child: ChildProcessWithoutNullStreams,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await once(child, "exit");
}

describe("audit script static file serving", () => {
  it("should publish an ephemeral localhost port and serve the script root", async () => {
    const server = await startServer();

    expect(server.port).toBeGreaterThanOrEqual(49_152);
    expect(server.port).toBeLessThanOrEqual(65_535);

    const response = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("should serve opaque script bytes for GET and preserve metadata for HEAD", async () => {
    const server = await startServer();
    const url = `http://127.0.0.1:${server.port}/serve.ts`;

    const get = await fetch(url);
    const head = await fetch(url, { method: "HEAD" });

    expect(get.status).toBe(200);
    expect(Number(get.headers.get("content-length"))).toBeGreaterThan(0);
    expect(get.headers.get("content-type")).toContain("javascript");
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(
      get.headers.get("content-length"),
    );
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  it("should reject unsupported methods, missing files, and traversal paths", async () => {
    const server = await startServer();
    const root = `http://127.0.0.1:${server.port}`;

    const unsupported = await fetch(`${root}/serve.ts`, { method: "POST" });
    const missing = await fetch(`${root}/missing.ts`);
    const traversal = await fetch(`${root}/..%2f..%2f..%2f..%2fAGENTS.md`);

    expect(unsupported.status).toBe(501);
    expect(missing.status).toBe(404);
    expect(traversal.status).toBe(404);
  });

  it("should keep separate server processes isolated and terminate on signal", async () => {
    const first = await startServer();
    const second = await startServer();

    expect(second.port).not.toBe(first.port);
    await stopServer(first.child);
    await expect(fetch(`http://127.0.0.1:${first.port}/`)).rejects.toThrow();

    const response = await fetch(`http://127.0.0.1:${second.port}/`);
    expect(response.status).toBe(200);
  });
});
