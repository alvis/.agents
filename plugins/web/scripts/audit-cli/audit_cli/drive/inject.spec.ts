import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { BrowserDriver } from "./browser";
import { injectAndRun, serveAuditScripts } from "./inject";

import type { AuditServer } from "./inject";

const SUCCESS = { stdout: "", stderr: "", exitCode: 0 };
const AUDIT_SCRIPTS_DIR = resolve(import.meta.dirname, "../../../audits");

// stands in for agent-browser: like a page, it fetches every script URL an eval names before answering; 2s is far above a loopback fetch, so only an unanswered server reaches it
const PAGE_BROWSER_SOURCE = `
import { text } from "node:stream/consumers";

const commands = JSON.parse(await text(process.stdin));
const results = [];
for (const command of commands) {
  const expression = command[1] ?? "";
  for (const [url] of expression.matchAll(/http:\\/\\/127\\.0\\.0\\.1:\\d+\\/[\\w.-]+/g)) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (!response.ok) throw new Error(\`HTTP \${response.status}\`);
    } catch (error) {
      results.push({ command, error: \`script load failed: \${url}: \${error.message}\`, result: null, success: false });
      process.stdout.write(JSON.stringify(results));
      process.exit(1);
    }
  }
  const value = expression.includes("runDesignAudit(") ? JSON.stringify({ score: 82 }) : true;
  results.push({ command, error: null, result: { result: value }, success: true });
}
process.stdout.write(JSON.stringify(results));
`;

async function startServer(root: string): Promise<AuditServer> {
  return await serveAuditScripts(root);
}

/** installs an agent-browser stand-in that loads scripts over HTTP and returns its executable path */
async function installPageBrowser(root: string): Promise<string> {
  const script = join(root, "page-browser.mjs");
  const executable = join(root, "agent-browser");
  await writeFile(script, PAGE_BROWSER_SOURCE);
  await writeFile(
    executable,
    `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  await chmod(executable, 0o755);
  return executable;
}

describe("audit script server", () => {
  it("should bind an isolated localhost server and serve files by path", async () => {
    const root = await mkdtemp(join(tmpdir(), "audit-inject-"));
    await writeFile(join(root, "probe.js"), "ignored fixture payload");
    await writeFile(join(root, "notes.txt"), "not a script");
    await mkdir(join(root, "nested"));
    const server = await startServer(root);

    try {
      expect(server.host).toBe("127.0.0.1");
      expect(server.port).toBeGreaterThan(0);
      const response = await fetch(
        `http://${server.host}:${server.port}/probe.js`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("javascript");
      const missing = await fetch(
        `http://${server.host}:${server.port}/missing.js`,
      );
      expect(missing.status).toBe(404);
      const directory = await fetch(
        `http://${server.host}:${server.port}/nested`,
      );
      expect(directory.status).toBe(404);
      const other = await fetch(
        `http://${server.host}:${server.port}/notes.txt`,
      );
      expect(other.headers.get("content-type")).not.toContain("javascript");
    } finally {
      await server.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("should stop serving after close and not share ports between live servers", async () => {
    const firstRoot = await mkdtemp(join(tmpdir(), "audit-inject-one-"));
    const secondRoot = await mkdtemp(join(tmpdir(), "audit-inject-two-"));
    const first = await startServer(firstRoot);
    const second = await startServer(secondRoot);

    try {
      expect(second.port).not.toBe(first.port);
      await first.close();
      await first.close();
      await expect(
        fetch(`http://${first.host}:${first.port}/missing.js`),
      ).rejects.toThrow();
      const response = await fetch(
        `http://${second.host}:${second.port}/missing.js`,
      );
      expect(response.status).toBe(404);
    } finally {
      await second.close();
      await rm(firstRoot, { force: true, recursive: true });
      await rm(secondRoot, { force: true, recursive: true });
    }
  });

  it("should refuse a path that climbs out of the served folder to a file that exists", async () => {
    const root = await mkdtemp(join(tmpdir(), "audit-inject-traversal-"));
    const scripts = join(root, "scripts");
    await mkdir(scripts);
    await writeFile(join(root, "outside.txt"), "not for serving");
    const server = await startServer(scripts);

    try {
      // fetch resolves a plain or encoded `..` segment itself, so only an encoded slash carries one to the server
      const response = await fetch(
        `http://${server.host}:${server.port}/..%2foutside.txt`,
      );
      expect(response.status).toBe(404);
    } finally {
      await server.close();
      await rm(root, { force: true, recursive: true });
    }
  });
});

describe("audit script injection", () => {
  it("should wait for each injected script before running the aggregator and return its JSON", async () => {
    const server = { host: "127.0.0.1", port: 19001 } as const;
    const calls: string[] = [];
    const driver = {
      evaluate(expression: string) {
        calls.push(`evaluate:${expression}`);
        if (expression.includes("runDesignAudit")) {
          return {
            ...SUCCESS,
            stdout: '[{"result":{"result":"{\\"score\\":82}"}}]',
          };
        }
        return SUCCESS;
      },
      wait_for_fn(expression: string) {
        calls.push(`wait:${expression}`);
        return SUCCESS;
      },
    } satisfies Pick<BrowserDriver, "evaluate" | "wait_for_fn">;

    const result = await injectAndRun(driver, server, {
      viewport_label: "Desktop 1440x900",
      viewport_kind: "desktop",
    });

    expect(result).toEqual({ score: 82 });
    const loads = calls.slice(0, -1);
    expect(loads.length).toBeGreaterThan(0);
    for (const [index, call] of loads.entries())
      expect(call).toMatch(
        index % 2 === 0
          ? /^evaluate:.*http:\/\/127\.0\.0\.1:19001\/[\w-]+\.js/
          : /^wait:/,
      );
    expect(calls.at(-2)).toMatch(/^wait:.*runDesignAudit/);
    expect(calls.at(-1)).toMatch(
      /^evaluate:.*runDesignAudit.*"viewportLabel":"Desktop 1440x900"/,
    );
  });

  it("should load every audit script while a synchronous browser batch blocks the event loop", async () => {
    const root = await mkdtemp(join(tmpdir(), "audit-inject-blocking-"));
    const server = await startServer(AUDIT_SCRIPTS_DIR);
    const driver = new BrowserDriver({
      binary: await installPageBrowser(root),
      timeout: 10,
    });

    try {
      await expect(
        injectAndRun(driver, server, {
          viewport_label: "Desktop 1440x900",
          viewport_kind: "desktop",
        }),
      ).resolves.toEqual({ score: 82 });
    } finally {
      await server.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  it("should reject a non-object aggregator result", async () => {
    const server = { host: "127.0.0.1", port: 19002 } as const;
    const driver = {
      evaluate: () => ({
        ...SUCCESS,
        stdout: '[{"result":{"result":"[]"}}]',
      }),
      wait_for_fn: () => SUCCESS,
    } satisfies Pick<BrowserDriver, "evaluate" | "wait_for_fn">;

    await expect(
      injectAndRun(driver, server, {
        viewport_label: "Mobile 390x844",
        viewport_kind: "mobile",
      }),
    ).rejects.toThrow();
  });

  it("should stop the sequence when a driver evaluation fails", async () => {
    const calls: string[] = [];
    const driver = {
      evaluate(expression: string) {
        calls.push(`evaluate:${expression}`);
        throw new Error("evaluate failed");
      },
      wait_for_fn(expression: string) {
        calls.push(`wait:${expression}`);
        return SUCCESS;
      },
    } satisfies Pick<BrowserDriver, "evaluate" | "wait_for_fn">;

    await expect(
      injectAndRun(
        driver,
        { host: "127.0.0.1", port: 1 },
        {
          viewport_label: "Mobile 390x844",
          viewport_kind: "mobile",
        },
      ),
    ).rejects.toThrow("evaluate failed");
    expect(calls).toHaveLength(1);
  });
});
