import { describe, expect, it } from "vitest";

import { redactCommand, redactEvent } from "./redaction";

describe("fn:redactCommand", () => {
  it("should keep only the command name, so a value that looks like a flag is hidden too", () => {
    expect(redactCommand(["fill", "#password", "-Xy7secret"])).toEqual([
      "fill",
      "[redacted]",
      "[redacted]",
    ]);
  });
});

describe("fn:redactEvent", () => {
  it("should drop a failed request's query and keep where it went and why it failed", () => {
    expect(
      redactEvent({
        event: "request_failed",
        fields: { offset: 1, url: "http://x/login?password=hunter2#top", status: 500 },
      }),
    ).toEqual({
      event: "request_failed",
      fields: { offset: 1, url: "http://x/login?[redacted]", status: 500 },
    });
  });

  it("should withhold console text and leave other events unchanged", () => {
    const shift = { event: "layout_shift", fields: { offset: 2, value: 0.1 } } as const;

    expect(
      redactEvent({ event: "console_error", fields: { offset: 1, source: "page", text: "bad: hunter2" } }).fields.text,
    ).toBe("[withheld after redacted input]");
    expect(redactEvent(shift)).toEqual(shift);
  });
});
