import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { onTestFinished, vi } from "vitest";

import type { VisitRecord } from "./visit";

/** one DevTools command a page received */
export interface ReceivedCommand {
  readonly target: string;
  readonly method: string;
  readonly params: unknown;
}

/** the record of a visit that has not stopped yet */
export const VISIT: VisitRecord = {
  name: "desktop",
  url: "http://127.0.0.1/",
  device: null,
  viewport: { width: 1440, height: 900 },
  seed: 7,
  network: "default",
  cold: false,
  cdp: null,
  session: null,
  redacted_input: false,
  forced_scale_factor: null,
  started_at: "2026-12-26T00:00:00.000Z",
  recording_started_at_ms: 1_000_000,
  prng_state: 7,
  picks: 0,
  network_hold_pid: null,
  stopped_at: null,
  video_duration: null,
};

/** ffmpeg stand-in: joining clips copies the list it was given, any other call writes an empty file */
export const FFMPEG = `#!/bin/sh
for output; do :; done
case "$*" in
  *"-f concat"*) while [ "$1" != -i ]; do shift; done; /bin/cp "$2" "$output" ;;
  *) : > "$output" ;;
esac
`;

/**
 * creates a scratch directory that is removed after the test
 * @returns its path
 */
export function scratchDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "walk-spec-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));

  return directory;
}

/**
 * makes the given scripts the only tools on PATH until the test ends
 * @param scripts executable text by tool name
 * @returns the directory holding them
 */
export function useTools(scripts: Readonly<Record<string, string>>): string {
  const directory = scratchDirectory();
  for (const [name, script] of Object.entries(scripts)) {
    writeFileSync(join(directory, name), script);
    chmodSync(join(directory, name), 0o755);
  }
  vi.stubEnv("PATH", directory);

  return directory;
}

/**
 * serves a DevTools endpoint until the test ends
 * @param targets the targets it lists
 * @returns its address and every command its targets received, in order
 */
export function serveDevTools(
  targets: ReadonlyArray<{ readonly id: string; readonly type: string }>,
): { readonly host: string; readonly received: readonly ReceivedCommand[] } {
  const received: ReceivedCommand[] = [];
  const server = Bun.serve<{ readonly target: string }>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request, self) {
      const { pathname, host } = new URL(request.url);
      if (self.upgrade(request, { data: { target: pathname.slice(1) } })) return undefined;

      return Response.json(
        targets.map((target) => ({ ...target, webSocketDebuggerUrl: `ws://${host}/${target.id}` })),
      );
    },
    websocket: {
      message(socket, message) {
        const { id, method, params } = JSON.parse(String(message)) as {
          readonly id: number;
          readonly method: string;
          readonly params: unknown;
        };
        received.push({ target: socket.data.target, method, params });
        // a browser interleaves events, which carry no id, with its replies
        socket.send(JSON.stringify({ method: "Network.requestWillBeSent" }));
        socket.send(JSON.stringify({ id, result: {} }));
      },
    },
  });
  onTestFinished(() => void server.stop(true));

  return { host: `127.0.0.1:${server.port}`, received };
}
