import { once } from "node:events";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";

import { BrowserDriverError } from "./browser";

import type { BrowserDriver } from "./browser";
import type { ScriptServerReady } from "./script_server";

const SCRIPT_ORDER = [
  "wcag-text-audit.js",
  "semantic-structure-audit.js",
  "interaction-audit.js",
  "mobile-layout-audit.js",
  "visual-layout-audit.js",
  "design-tokens-audit.js",
  "typography-audit.js",
  "spatial-layout-audit.js",
  "unused-css-audit.js",
  "modal-audit.js",
  "design-audit-aggregator.js",
] as const;

const GLOBALS: Readonly<Record<string, string>> = {
  "wcag-text-audit": "runWcagTextAudit",
  "semantic-structure-audit": "runSemanticStructureAudit",
  "interaction-audit": "runInteractionAudit",
  "mobile-layout-audit": "runMobileLayoutAudit",
  "visual-layout-audit": "runVisualLayoutAudit",
  "design-tokens-audit": "runDesignTokensAudit",
  "typography-audit": "runTypographyAudit",
  "spatial-layout-audit": "runSpatialLayoutAudit",
  "unused-css-audit": "runUnusedCssAudit",
  "modal-audit": "runModalAudit",
  "design-audit-aggregator": "runDesignAudit",
};

/** worker thread, port, and directory of one running audit script server */
export interface AuditServerParams {
  readonly worker: Worker;
  readonly port: number;
  readonly scripts_dir: string;
}

/** loopback server hosting audit scripts for the duration of one crawl */
export class AuditServer {
  readonly host = "127.0.0.1";
  readonly scripts_dir: string;
  readonly port: number;
  readonly #worker: Worker;
  #closed = false;

  constructor({ worker, port, scripts_dir }: AuditServerParams) {
    this.#worker = worker;
    this.port = port;
    this.scripts_dir = scripts_dir;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#worker.terminate();
  }
}

/**
 * serves a scripts directory on an ephemeral localhost port from a worker thread, so the page can fetch scripts while a synchronous browser batch blocks this thread
 * @param scriptsDir directory containing the audit browser scripts
 * @returns bound server handle
 */
export async function serveAuditScripts(
  scriptsDir: string,
): Promise<AuditServer> {
  const root = resolve(scriptsDir);
  const worker = new Worker(new URL("./script_server.ts", import.meta.url), {
    workerData: root,
  });
  try {
    const [ready] = (await once(worker, "message")) as [unknown];
    if (!isReadyMessage(ready)) {
      throw new BrowserDriverError(
        "audit script server did not report a listening port",
      );
    }
    return new AuditServer({ worker, port: ready.port, scripts_dir: root });
  } catch (exception) {
    await worker.terminate();
    if (exception instanceof BrowserDriverError) throw exception;
    throw new BrowserDriverError(
      `audit script server failed to start: ${(exception as Error).message}`,
      { cause: exception },
    );
  }
}

/**
 * injects every audit script into the page and runs the aggregator
 * @param driver browser driver subset able to evaluate expressions
 * @param server audit server hosting the scripts
 * @param options viewport kind and label describing the audited viewport
 * @returns parsed aggregator report payload
 */
export async function injectAndRun(
  driver: Pick<BrowserDriver, "evaluate" | "wait_for_fn">,
  server: Pick<AuditServer, "host" | "port">,
  options: { readonly viewport_label: string; readonly viewport_kind: string },
): Promise<Readonly<Record<string, unknown>>> {
  const baseUrl = `http://${server.host}:${server.port}`;
  for (const scriptName of SCRIPT_ORDER) {
    driver.evaluate(injectScriptSnippet(`${baseUrl}/${scriptName}`));
    driver.wait_for_fn(scriptReadyExpression(scriptName), {
      timeout_ms: 2000,
    });
  }
  driver.wait_for_fn("typeof window.runDesignAudit === 'function'", {
    timeout_ms: 2000,
  });
  const payload = JSON.stringify({
    viewport: options.viewport_kind,
    viewportLabel: options.viewport_label,
  });
  const parsed = parseEvalPayload(
    driver.evaluate(`JSON.stringify(window.runDesignAudit(${payload}))`).stdout,
  );
  if (isRecord(parsed)) return parsed;
  throw new BrowserDriverError("runDesignAudit did not return an object");
}

function injectScriptSnippet(url: string): string {
  return `new Promise((resolve, reject) => {const s = document.createElement('script');s.src = ${JSON.stringify(url)};s.onload = () => resolve(true);s.onerror = (e) => reject(e);document.head.appendChild(s);})`;
}

function scriptReadyExpression(scriptName: string): string {
  const globalName = GLOBALS[scriptName.replace(/\.js$/, "")];
  return globalName === undefined
    ? "true"
    : `typeof window.${globalName} === 'function'`;
}

function parseEvalPayload(raw: string): unknown {
  const parsed = parseJson(raw);
  if (Array.isArray(parsed) && parsed.length > 0 && isRecord(parsed[0])) {
    const inner = parsed[0].result;
    if (isRecord(inner)) return parseNestedJson(inner.result);
    if (typeof parsed[0].data === "string") return parseJson(parsed[0].data);
  }
  return parseNestedJson(parsed);
}

function parseNestedJson(value: unknown): unknown {
  return typeof value === "string" ? parseJson(value) : value;
}

function parseJson(value: string): unknown {
  if (value.trim().length === 0) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function isReadyMessage(value: unknown): value is ScriptServerReady {
  return isRecord(value) && typeof value.port === "number";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
