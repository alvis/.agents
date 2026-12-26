import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { extractVisitFrames } from "./frames";
import { cutHighlights, parseClips } from "./highlights";
import { hasTool, probeDuration } from "./media";

// Linux CI may lack ffmpeg or ImageMagick entirely; the brief requires these
// media tests to skip there instead of failing
const MEDIA_TOOLS = hasTool("ffmpeg") && hasTool("ffprobe") && hasTool("magick");

/** builds a visit directory holding a three-second test-pattern video and a log */
function visitWithVideo(): string {
  const root = mkdtempSync(join(tmpdir(), "walk-media-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const visit = join(root, "phone");
  mkdirSync(visit);
  spawnSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc=size=390x844:rate=30:duration=3",
    "-pix_fmt", "yuv420p", join(visit, "video.mp4"),
  ]);
  writeFileSync(
    join(visit, "visit.json"),
    JSON.stringify({ name: "phone", video_duration: 3 }),
  );
  writeFileSync(
    join(visit, "log.jsonl"),
    `${JSON.stringify({ event: "act", offset: 1, end_offset: 1.2, command: ["tap", "#buy"] })}\n`,
  );
  return visit;
}

describe("fn:parseClips", () => {
  it("should reject a clip that ends before it starts", () => {
    expect(() =>
      parseClips(JSON.stringify([{ visit: "/tmp/v", start: 2, end: 1, caption: "x" }])),
    ).toThrow("clips.json[0]");
  });
});

describe.skipIf(!MEDIA_TOOLS)("fn:cutHighlights", () => {
  it("should join captioned clips into one video", () => {
    const visit = visitWithVideo();

    const result = cutHighlights(
      [
        { visit, start: 0, end: 1, caption: "50% off @home" },
        { visit, start: 1.5, end: 2.5, caption: "Second clip" },
      ],
      join(visit, "..", "highlights.mp4"),
    );

    expect(result.overlong).toBe(false);
    expect(Math.round(probeDuration(result.output))).toBe(2);
  }, 30_000);
});

describe.skipIf(!MEDIA_TOOLS)("fn:extractVisitFrames", () => {
  it("should extract the planned frames and index them in time order", () => {
    const visit = visitWithVideo();

    expect(extractVisitFrames(visit).map(({ file, seconds }) => ({ file, seconds }))).toEqual([
      { file: "frames/001-0.90-before-tap.png", seconds: 0.9 },
      { file: "frames/002-1.70-after-tap.png", seconds: 1.7 },
    ]);
  }, 30_000);
});
