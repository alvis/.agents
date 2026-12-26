import { describe, expect, it } from "vitest";

import { planFrames } from "./frames";

const log = [
  { event: "navigation", offset: 0.2, load_offset: 0.8 },
  { event: "act", offset: 1, end_offset: 1.4, command: ["click", "#buy"] },
  { event: "act", offset: 1.5, end_offset: 1.9, command: ["screenshot", "/tmp/s.png"] },
  { event: "act", offset: 2.1, end_offset: 2.2, command: ["scroll", "down", "600"] },
  { event: "scroll_settled", offset: 3, scroll_y: 400 },
  { event: "act", offset: 4.7, end_offset: 4.9, command: ["press", "Tab"] },
  { event: "console_error", offset: 4.9, text: "boom" },
  { event: "click", offset: 1.25, x: 10, y: 20 },
];

describe("fn:planFrames", () => {
  it("should plan frames around loading, page actions, clicks, and scrolls in time order, skipping inspection", () => {
    expect(planFrames(log, 5)).toEqual([
      { seconds: 0.2, label: "loading-0", line: 0 },
      { seconds: 0.35, label: "loading-25", line: 0 },
      { seconds: 0.5, label: "loading-50", line: 0 },
      { seconds: 0.65, label: "loading-75", line: 0 },
      { seconds: 0.8, label: "loading-100", line: 0 },
      { seconds: 0.9, label: "before-click", line: 1 },
      { seconds: 1.3, label: "after-load", line: 0 },
      { seconds: 1.37, label: "click", line: 7 },
      { seconds: 1.81, label: "after-click", line: 1 },
      { seconds: 1.85, label: "before-scroll", line: 3 },
      { seconds: 2.7, label: "after-scroll", line: 3 },
      { seconds: 3.1, label: "scroll-settled", line: 4 },
      { seconds: 4.45, label: "before-press", line: 5 },
      { seconds: 4.95, label: "after-press", line: 5 },
    ]);
  });
});
