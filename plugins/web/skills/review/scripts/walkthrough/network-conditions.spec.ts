import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import {
  CdpPage,
  clearBrowserCache,
  devToolsHost,
  holdSlowNetwork,
  SLOW_NETWORK,
  spawnNetworkHold,
} from "./network-conditions";
import { scratchDirectory, serveDevTools } from "./spec-harness";

/** names a status file in a scratch directory removed after the test */
function statusFilePath(): string {
  return join(scratchDirectory(), "network-hold.json");
}

describe("fn:devToolsHost", () => {
  it.each([
    ["9222", "127.0.0.1:9222"],
    ["ws://127.0.0.1:59038/devtools/browser/abc", "127.0.0.1:59038"],
    ["http://localhost:9333", "localhost:9333"],
  ])("should map %s to its DevTools host", (cdp, host) => {
    expect(devToolsHost(cdp)).toBe(host);
  });
});

describe("cl:CdpPage", () => {
  it("should refuse a browser that has no page open", async () => {
    const { host } = serveDevTools([{ id: "worker", type: "service_worker" }]);

    await expect(CdpPage.connect(host, null)).rejects.toThrow(host);
  });

  it("should report a page that refuses the connection", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        Response.json([
          { id: "page", type: "page", webSocketDebuggerUrl: `ws://${new URL(request.url).host}/page` },
        ]),
    });
    onTestFinished(() => void server.stop(true));
    const host = `127.0.0.1:${server.port}`;

    await expect(CdpPage.connect(host, null)).rejects.toThrow(`ws://${host}/page`);
  });
});

describe("fn:clearBrowserCache", () => {
  it("should clear the cache through the page the visit drives", async () => {
    const { host, received } = serveDevTools([
      { id: "other", type: "page" },
      { id: "active", type: "page" },
    ]);

    await clearBrowserCache(host, "active");

    expect(received).toEqual([
      { target: "active", method: "Network.enable", params: {} },
      { target: "active", method: "Network.clearBrowserCache", params: {} },
    ]);
  });
});

describe("fn:holdSlowNetwork", () => {
  it("should throttle the first page when no target is known, then report itself ready", async () => {
    const { host, received } = serveDevTools([
      { id: "worker", type: "service_worker" },
      { id: "first", type: "page" },
    ]);
    const statusFile = statusFilePath();

    const page = await holdSlowNetwork(host, null, statusFile);
    onTestFinished(() => page.close());

    expect(received).toEqual([
      { target: "first", method: "Network.enable", params: {} },
      { target: "first", method: "Network.emulateNetworkConditions", params: SLOW_NETWORK },
    ]);
    expect(JSON.parse(readFileSync(statusFile, "utf8"))).toEqual({
      pid: process.pid,
      conditions: SLOW_NETWORK,
    });
  });
});

describe("fn:spawnNetworkHold", () => {
  it("should return the pid of a separate process that keeps the page throttled", async () => {
    const { host, received } = serveDevTools([{ id: "active", type: "page" }]);
    const statusFile = statusFilePath();

    const pid = await spawnNetworkHold(host, "active", statusFile);
    onTestFinished(() => void process.kill(pid, "SIGTERM"));

    expect(JSON.parse(readFileSync(statusFile, "utf8"))).toEqual({ pid, conditions: SLOW_NETWORK });
    expect(pid).not.toBe(process.pid);
    expect(received.map(({ method }) => method)).toEqual([
      "Network.enable",
      "Network.emulateNetworkConditions",
    ]);
  }, 30_000);

  it("should fail as soon as the holder exits without throttling", async () => {
    const { host } = serveDevTools([]);

    await expect(spawnNetworkHold(host, null, statusFilePath())).rejects.toThrow("slow-network holder");
  }, 30_000);
});
