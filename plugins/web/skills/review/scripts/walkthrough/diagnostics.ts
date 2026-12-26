import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { videoOffset } from "./visit";

import type { VisitRecord } from "./visit";

/** one log event derived from what the page reported since the last action */
export interface DiagnosticEvent {
  readonly event:
    | "navigation"
    | "tap"
    | "click"
    | "layout_shift"
    | "console_error"
    | "request_failed";
  /** `offset` is seconds of video time */
  readonly fields: Readonly<Record<string, unknown>> & { readonly offset: number };
}

/** where the tap marker injection lives inside this plugin */
export const TAP_MARKER_PATH = resolve(
  import.meta.dirname,
  "../../../../scripts/injections/tap-marker.js",
);

// one log line per message stays readable; the full text remains in the
// browser's console buffer until the next action clears it
const MAX_TEXT = 500;

// layout-shift entries reach the observer in a later task, so the drain waits
// one short timer before reading them
const DRAIN_EXPRESSION = `new Promise((done) => setTimeout(() => {
  const buffer = window.__walkthroughLayoutShifts;
  const shifts = Array.isArray(buffer) ? buffer.splice(0) : [];
  const tapBuffer = window.__walkthroughTaps;
  const taps = Array.isArray(tapBuffer) ? tapBuffer.splice(0) : [];
  // the marker leaves the tap that opened this page here on its way out
  try {
    const carried = JSON.parse(sessionStorage.getItem("__walkthroughTaps") ?? "[]");
    sessionStorage.removeItem("__walkthroughTaps");
    if (Array.isArray(carried)) taps.unshift(...carried);
  } catch {}
  const navigation = performance.getEntriesByType("navigation")[0];
  done({
    url: location.href,
    time_origin: performance.timeOrigin,
    dom_content_loaded: navigation ? navigation.domContentLoadedEventEnd : null,
    load: navigation ? navigation.loadEventEnd : null,
    shifts,
    taps,
  });
}, 50))`;

/**
 * builds the batch that re-injects the marker, drains its buffers, and reads
 * then clears the console, page-error, and request logs
 * @returns agent-browser batch commands in the order {@link interpretDiagnostics} reads them
 */
export function diagnosticsBatch(): string[][] {
  return [
    ["eval", readFileSync(TAP_MARKER_PATH, "utf8")],
    ["eval", DRAIN_EXPRESSION],
    ["console"],
    ["errors"],
    ["network", "requests"],
    ["console", "--clear"],
    ["errors", "--clear"],
    ["network", "requests", "--clear"],
  ];
}

/**
 * turns the results of {@link diagnosticsBatch} into log events placed on the
 * video timeline
 * @param stdout JSON array printed by `agent-browser batch --json`
 * @param record visit whose recording start anchors the timeline
 * @param collectedAtMs epoch milliseconds when the batch ran, for messages the browser does not timestamp
 * @returns navigation, tap or click, layout-shift, console-error, and failed-request events
 */
export function interpretDiagnostics(
  stdout: string,
  record: VisitRecord,
  collectedAtMs: number,
): DiagnosticEvent[] {
  const results = batchResults(stdout);
  const marker = asRecord(results[0]);
  const drain = asRecord(results[1]);
  const timeOrigin = numberOr(drain.time_origin, collectedAtMs);
  const pageOffset = (milliseconds: unknown): number | null =>
    typeof milliseconds === "number" && milliseconds > 0
      ? videoOffset(record, timeOrigin + milliseconds)
      : null;
  const collectedOffset = videoOffset(record, collectedAtMs);

  const navigation: DiagnosticEvent[] =
    marker.installed === true
      ? [
          {
            event: "navigation",
            fields: {
              offset: videoOffset(record, timeOrigin),
              url: drain.url,
              dom_content_loaded_offset: pageOffset(drain.dom_content_loaded),
              load_offset: pageOffset(drain.load),
            },
          },
        ]
      : [];
  const taps = arrayOf(drain.taps).map(
    (tap): DiagnosticEvent => ({
      event: tap.input === "click" ? "click" : "tap",
      fields: {
        offset: typeof tap.at === "number" ? videoOffset(record, tap.at) : collectedOffset,
        x: tap.x,
        y: tap.y,
      },
    }),
  );
  const shifts = arrayOf(drain.shifts).map(
    (shift): DiagnosticEvent => ({
      event: "layout_shift",
      fields: {
        offset: pageOffset(shift.start_time) ?? collectedOffset,
        value: shift.value,
        had_recent_input: shift.had_recent_input,
        sources: shift.sources,
      },
    }),
  );
  const consoleErrors = arrayOf(asRecord(results[2]).messages)
    .filter((message) => message.type === "error")
    .map(
      (message): DiagnosticEvent => ({
        event: "console_error",
        fields: {
          offset: collectedOffset,
          source: "console",
          text: truncate(message.text),
        },
      }),
    );
  const pageErrors = arrayOf(asRecord(results[3]).errors).map(
    (error): DiagnosticEvent => ({
      event: "console_error",
      fields: {
        offset: collectedOffset,
        source: "page",
        text: truncate(error.text ?? error.message),
      },
    }),
  );
  const failedRequests = arrayOf(asRecord(results[4]).requests)
    .filter(
      (request) =>
        typeof request.error === "string" ||
        (typeof request.status === "number" && request.status >= 400),
    )
    .map(
      (request): DiagnosticEvent => ({
        event: "request_failed",
        fields: {
          offset:
            typeof request.timestamp === "number"
              ? videoOffset(record, request.timestamp)
              : collectedOffset,
          method: request.method,
          url: request.url,
          status: request.status,
          error: request.error,
          resource_type: request.resourceType,
        },
      }),
    );

  return [
    ...navigation,
    ...taps,
    ...shifts,
    ...consoleErrors,
    ...pageErrors,
    ...failedRequests,
  ];
}

/**
 * extracts each command's result payload from `agent-browser batch --json`
 * output
 * @param stdout batch output
 * @returns one payload per command, in order
 */
export function batchResults(stdout: string): unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  return parsed.map((entry: unknown) => {
    const payload = asRecord(asRecord(entry).result);

    return "result" in payload ? payload.result : stripLifecycle(payload);
  });
}

function stripLifecycle(
  payload: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => key !== "lifecycle"),
  );
}

/**
 * reads a value from agent-browser as an object
 * @param value parsed JSON of unknown shape
 * @returns the object, or an empty one for anything else
 */
export function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

/**
 * reads a value from agent-browser as a list of objects
 * @param value parsed JSON of unknown shape
 * @returns the entries as objects, or none when the value is not a list
 */
export function arrayOf(value: unknown): Array<Readonly<Record<string, unknown>>> {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

function truncate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;

  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
}
