/**
 * worker-thread entry serving one audit scripts directory on an ephemeral loopback port
 *
 * the server needs its own thread: BrowserDriver blocks the main thread in spawnSync for every batch, and the page fetches each script during that batch
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

import type { IncomingMessage, ServerResponse } from "node:http";

/** message this worker posts once its server is listening */
export interface ScriptServerReady {
  readonly port: number;
}

if (typeof workerData !== "string") {
  throw new TypeError(
    "audit script server expects its root directory as workerData",
  );
}
const scriptsRoot = resolve(workerData);

const server = createServer(serveScript);
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("audit script server did not bind a TCP address");
  }
  parentPort?.postMessage({ port: address.port } satisfies ScriptServerReady);
});

async function serveScript(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  try {
    const pathname = decodeURIComponent(
      new URL(request.url ?? "/", "http://localhost").pathname,
    );
    const asset = resolve(scriptsRoot, `.${pathname}`);
    if (!asset.startsWith(`${scriptsRoot}${sep}`)) {
      response.writeHead(404).end();
      return;
    }
    const metadata = await stat(asset);
    if (!metadata.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-length": metadata.size,
      "content-type":
        extname(asset) === ".js"
          ? "text/javascript; charset=utf-8"
          : "application/octet-stream",
    });
    createReadStream(asset).pipe(response);
  } catch {
    response.writeHead(404).end();
  }
}
