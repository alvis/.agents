import { describe, expect, it } from "vitest";

import { interpretDiagnostics } from "./diagnostics";

import type { VisitRecord } from "./visit";

const record = {
  recording_started_at_ms: 1_000_000,
} as VisitRecord;

const stdout = JSON.stringify([
  { success: true, result: { result: { installed: true } } },
  {
    success: true,
    result: {
      result: {
        url: "http://127.0.0.1/",
        time_origin: 1_000_500,
        dom_content_loaded: 300,
        load: 700,
        shifts: [
          { value: 0.12, start_time: 650, had_recent_input: false, sources: ["div#late"] },
        ],
        taps: [{ at: 1_001_400, x: 10, y: 20, input: "click" }],
      },
    },
  },
  {
    success: true,
    result: { messages: [{ type: "log", text: "hi" }, { type: "error", text: "boom" }] },
  },
  { success: true, result: { errors: [] } },
  {
    success: true,
    result: {
      requests: [
        { method: "GET", url: "http://127.0.0.1/", status: 200, timestamp: 1_000_600 },
        { method: "GET", url: "http://127.0.0.1/x", status: 500, timestamp: 1_001_000, resourceType: "Fetch" },
      ],
    },
  },
]);

describe("fn:interpretDiagnostics", () => {
  it("should place navigation, clicks, shifts, console errors, and failed requests on the video timeline", () => {
    expect(interpretDiagnostics(stdout, record, 1_002_000)).toEqual([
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
});
