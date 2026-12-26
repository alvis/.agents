import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { extractVisitFrames, planFrames } from "./frames";
import { FFMPEG, scratchDirectory, useTools, VISIT } from "./spec-harness";
import { writeVisit } from "./visit";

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

  it("should assume a one-second load, and an instant action, when the log has no end time", () => {
    const untimed = [
      { event: "navigation", offset: 0, load_offset: null, dom_content_loaded_offset: null },
      { event: "act", offset: 3, command: ["press", "Tab"] },
    ];

    expect(planFrames(untimed, 10)).toEqual([
      { seconds: 0, label: "loading-0", line: 0 },
      { seconds: 0.25, label: "loading-25", line: 0 },
      { seconds: 0.5, label: "loading-50", line: 0 },
      { seconds: 0.75, label: "loading-75", line: 0 },
      { seconds: 1, label: "loading-100", line: 0 },
      { seconds: 1.5, label: "after-load", line: 0 },
      { seconds: 2.75, label: "before-press", line: 1 },
      { seconds: 3.5, label: "after-press", line: 1 },
    ]);
  });

  it("should keep one of two frames that show the same picture, and skip a line without a time", () => {
    const crowded = [
      { event: "tap", offset: 1 },
      { event: "tap", offset: 1.02 },
      { event: "tap" },
    ];

    expect(planFrames(crowded, 10)).toEqual([{ seconds: 1.12, label: "tap", line: 0 }]);
  });
});

describe("fn:extractVisitFrames", () => {
  // the first visit stopped without a duration, so the video is measured again
  it.each([null, 3])("should cut and index each planned frame when the recorded duration is %s", (duration) => {
    useTools({ ffmpeg: FFMPEG, ffprobe: "#!/bin/sh\necho 3\n" });
    const visit = scratchDirectory();
    const act = { event: "act", offset: 1, end_offset: 1.2, command: ["tap", "#buy"] };
    writeVisit(visit, { ...VISIT, video_duration: duration });
    writeFileSync(join(visit, "log.jsonl"), `${JSON.stringify(act)}\n`);

    const index = extractVisitFrames(visit);

    expect(index).toEqual([
      { file: "frames/001-0.90-before-tap.png", seconds: 0.9, label: "before-tap", event: act },
      { file: "frames/002-1.70-after-tap.png", seconds: 1.7, label: "after-tap", event: act },
    ]);
    expect(index.every(({ file }) => existsSync(join(visit, file)))).toBe(true);
    expect(JSON.parse(readFileSync(join(visit, "frames.json"), "utf8"))).toEqual(index);
  });
});
