#!/usr/bin/env bun

import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";

/** Chrome DevTools Protocol Network.emulateNetworkConditions parameters */
export interface NetworkConditions {
  readonly offline: boolean;
  /** milliseconds */
  readonly latency: number;
  /** bytes per second */
  readonly downloadThroughput: number;
  /** bytes per second */
  readonly uploadThroughput: number;
}

interface DevToolsTarget {
  readonly id: string;
  readonly type: string;
  readonly webSocketDebuggerUrl: string;
}

/**
 * Lighthouse's applied mobile throttling (562.5 ms latency, 1474.56 kbps down,
 * 675 kbps up), so slow-visit timings compare with Lighthouse reports
 */
export const SLOW_NETWORK: NetworkConditions = {
  offline: false,
  latency: 562.5,
  downloadThroughput: (1474.56 * 1024) / 8,
  uploadThroughput: (675 * 1024) / 8,
};

// a holder that has not connected within ten seconds will not connect
const HOLD_READY_TIMEOUT_MS = 10_000;
const HOLD_POLL_MS = 100;

/** one CDP connection to a page target */
export class CdpPage {
  readonly #socket: WebSocket;
  readonly #pending = new Map<number, (message: unknown) => void>();
  #nextId = 0;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (message) => {
      const parsed: unknown = JSON.parse(String(message.data));
      if (typeof parsed !== "object" || parsed === null || !("id" in parsed))
        return;
      const id = Number(parsed.id);
      this.#pending.get(id)?.(parsed);
      this.#pending.delete(id);
    });
  }

  /**
   * connects to a page target of the browser behind a DevTools endpoint
   * @param host DevTools host and port, such as 127.0.0.1:9222
   * @param targetId page target to attach to; the first page when absent
   * @returns the open connection
   */
  static async connect(host: string, targetId: string | null): Promise<CdpPage> {
    const response = await fetch(`http://${host}/json/list`);
    const targets = (await response.json()) as readonly DevToolsTarget[];
    const target =
      targets.find((candidate) => candidate.id === targetId) ??
      targets.find((candidate) => candidate.type === "page");
    if (target === undefined)
      throw new Error(`no page target behind DevTools endpoint ${host}`);
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((done, fail) => {
      socket.addEventListener("open", () => done());
      socket.addEventListener("error", () =>
        fail(new Error(`cannot connect to ${target.webSocketDebuggerUrl}`)),
      );
    });

    return new CdpPage(socket);
  }

  /**
   * sends one CDP command and waits for its reply
   * @param method CDP method, such as Network.enable
   * @param params method parameters
   * @returns the raw reply message
   */
  async send(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
  ): Promise<unknown> {
    this.#nextId += 1;
    const id = this.#nextId;

    return new Promise((done) => {
      this.#pending.set(id, done);
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** closes the connection, which lifts any emulation it applied */
  close(): void {
    this.#socket.close();
  }
}

/**
 * converts an agent-browser or user CDP endpoint into the DevTools HTTP host
 * @param cdp bare port, http(s) URL, or ws(s) URL
 * @returns host and port
 */
export function devToolsHost(cdp: string): string {
  return /^\d+$/.test(cdp) ? `127.0.0.1:${cdp}` : new URL(cdp).host;
}

/**
 * empties the browser's HTTP cache once, for a cold visit
 * @param host DevTools host and port
 * @param targetId page target to attach to
 */
export async function clearBrowserCache(
  host: string,
  targetId: string | null,
): Promise<void> {
  const page = await CdpPage.connect(host, targetId);
  try {
    await page.send("Network.enable");
    await page.send("Network.clearBrowserCache");
  } finally {
    page.close();
  }
}

/**
 * starts a detached process that holds slow-network emulation open, because
 * Chrome lifts it when the CDP connection that applied it closes
 * @param host DevTools host and port
 * @param targetId page target to throttle
 * @param statusFile file the holder writes once emulation is applied
 * @returns the holder's pid, to signal when the visit stops
 */
export async function spawnNetworkHold(
  host: string,
  targetId: string | null,
  statusFile: string,
): Promise<number> {
  const child = spawn(
    process.execPath,
    [import.meta.filename, host, statusFile, ...(targetId === null ? [] : [targetId])],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  let exited = false;
  child.once("exit", () => (exited = true));
  const deadline = Date.now() + HOLD_READY_TIMEOUT_MS;
  while (!existsSync(statusFile) && !exited && Date.now() < deadline)
    await Bun.sleep(HOLD_POLL_MS);
  if (!existsSync(statusFile)) {
    child.kill();
    throw new Error("slow-network holder did not apply emulation");
  }

  // the holder wrote its status file, so it started and has a pid
  return child.pid as number;
}

/**
 * applies slow-network emulation and reports it ready through a status file
 * @param host DevTools host and port
 * @param targetId page target to throttle
 * @param statusFile file to write once emulation is applied
 * @returns the connection, whose open socket keeps the emulation and the
 * holder process alive until `stop` signals it
 */
export async function holdSlowNetwork(
  host: string,
  targetId: string | null,
  statusFile: string,
): Promise<CdpPage> {
  const page = await CdpPage.connect(host, targetId);
  await page.send("Network.enable");
  await page.send("Network.emulateNetworkConditions", { ...SLOW_NETWORK });
  writeFileSync(
    statusFile,
    `${JSON.stringify({ pid: process.pid, conditions: SLOW_NETWORK })}\n`,
  );

  return page;
}

// only spawnNetworkHold starts this file, and it passes these arguments
/* v8 ignore next */
if (import.meta.main) {
  const [host, statusFile, targetId = null] = Bun.argv.slice(2) as [string, string, string?];
  await holdSlowNetwork(host, targetId, statusFile);
}
