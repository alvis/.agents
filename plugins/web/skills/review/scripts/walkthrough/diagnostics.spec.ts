import { describe, expect, it } from "vitest";

import { interpretDiagnostics } from "./diagnostics";
import { VISIT } from "./spec-harness";

/** prints batch results the way agent-browser 0.45 does */
function batchOutput(payloads: readonly unknown[]): string {
  return JSON.stringify(payloads.map((result) => ({ success: true, result })));
}

const stdout = batchOutput([
  { result: { installed: true } },
  {
    result: {
      url: "http://127.0.0.1/",
      time_origin: 1_000_500,
      dom_content_loaded: 300,
      load: 700,
      shifts: [{ value: 0.12, start_time: 650, had_recent_input: false, sources: ["div#late"] }],
      taps: [{ at: 1_001_400, x: 10, y: 20, input: "click" }],
    },
  },
  { messages: [{ type: "log", text: "hi" }, { type: "error", text: "boom" }] },
  { errors: [] },
  {
    requests: [
      { method: "GET", url: "http://127.0.0.1/", status: 200, timestamp: 1_000_600 },
      { method: "GET", url: "http://127.0.0.1/x", status: 500, timestamp: 1_001_000, resourceType: "Fetch" },
    ],
  },
]);

describe("fn:interpretDiagnostics", () => {
  it("should place navigation, clicks, shifts, console errors, and failed requests on the video timeline", () => {
    expect(interpretDiagnostics(stdout, VISIT, 1_002_000)).toEqual([
      {
        event: "navigation",
        fields: {
          offset: 0.5,
          url: "http://127.0.0.1/",
          dom_content_loaded_offset: 0.8,
          load_offset: 1.2,
        },
      },
      { event: "click", fields: { offset: 1.4, x: 10, y: 20 } },
      {
        event: "layout_shift",
        fields: { offset: 1.15, value: 0.12, had_recent_input: false, sources: ["div#late"] },
      },
      { event: "console_error", fields: { offset: 2, source: "console", text: "boom" } },
      {
        event: "request_failed",
        fields: {
          offset: 1,
          method: "GET",
          url: "http://127.0.0.1/x",
          status: 500,
          error: undefined,
          resource_type: "Fetch",
        },
      },
    ]);
  });

  it("should place what carries no time of its own at the moment it was collected", () => {
    const untimed = batchOutput([
      { result: { installed: false } },
      { result: { taps: [{ x: 1, y: 2, input: "tap" }], shifts: [{ value: 0.2, sources: [] }] } },
      { messages: [{ type: "error", text: "x".repeat(501) }, { type: "error", text: { not: "text" } }] },
      { errors: [{ text: "from text" }, { message: "from message" }] },
      { requests: [{ method: "GET", url: "http://127.0.0.1/", error: "net::ERR_ABORTED" }] },
    ]);

    expect(interpretDiagnostics(untimed, VISIT, 1_002_000)).toEqual([
      { event: "tap", fields: { offset: 2, x: 1, y: 2 } },
      { event: "layout_shift", fields: { offset: 2, value: 0.2, sources: [] } },
      { event: "console_error", fields: { offset: 2, source: "console", text: `${"x".repeat(500)}…` } },
      { event: "console_error", fields: { offset: 2, source: "console" } },
      { event: "console_error", fields: { offset: 2, source: "page", text: "from text" } },
      { event: "console_error", fields: { offset: 2, source: "page", text: "from message" } },
      {
        event: "request_failed",
        fields: { offset: 2, method: "GET", url: "http://127.0.0.1/", error: "net::ERR_ABORTED" },
      },
    ]);
  });

  it.each(["not json", "{}"])("should report nothing when agent-browser prints %s", (output) => {
    expect(interpretDiagnostics(output, VISIT, 1_002_000)).toEqual([]);
  });
});
