import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { cutHighlights, parseClips } from "./highlights";
import { FFMPEG, scratchDirectory, useTools } from "./spec-harness";

const clip = { visit: "/tmp/v", start: 0, end: 1, caption: "x" };

describe("fn:parseClips", () => {
  it("should return the clips in playback order without unknown fields", () => {
    const later = { ...clip, start: 2, end: 3 };

    expect(parseClips(JSON.stringify([later, { ...clip, note: "ignored" }]))).toEqual([later, clip]);
  });

  it.each([
    ["ends before it starts", { ...clip, start: 2 }],
    ["starts before the video", { ...clip, start: -1 }],
    ["has no visit", { ...clip, visit: null }],
    ["has no caption", { ...clip, caption: null }],
    ["is not an object", null],
  ])("should point at a clip that %s", (_, damaged) => {
    expect(() => parseClips(JSON.stringify([clip, damaged]))).toThrow("clips.json[1]");
  });

  it.each(["[]", "{}"])("should reject %s, which holds no clips", (text) => {
    expect(() => parseClips(text)).toThrow("non-empty array");
  });
});

describe("fn:cutHighlights", () => {
  it.each([
    [58, false],
    [90, true],
  ])("should join the clips in order and flag %s seconds as overlong: %s", (seconds, overlong) => {
    useTools({ ffmpeg: FFMPEG, ffprobe: `#!/bin/sh\necho ${seconds}\n`, magick: "#!/bin/sh\n" });
    const output = join(scratchDirectory(), "videos", "highlights.mp4");

    const result = cutHighlights([clip, { ...clip, caption: "y" }], output);

    expect(result).toEqual({ output, duration: seconds, overlong });
    expect(readFileSync(output, "utf8")).toMatch(/^file '.*clip-0\.mp4'\nfile '.*clip-1\.mp4'$/);
  });
});
