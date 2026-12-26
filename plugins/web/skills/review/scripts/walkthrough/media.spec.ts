import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { cutCaptionedClip, extractFrame, MediaToolError, probeDuration } from "./media";
import { useTools } from "./spec-harness";

// which fonts exist depends on the machine, so the font tests decide it
vi.mock("node:fs", async (importActual) => {
  const actual = await importActual<typeof import("node:fs")>();

  return { ...actual, existsSync: vi.fn(actual.existsSync) } satisfies typeof import("node:fs");
});

/** describes a cut whose outputs land in the given directory */
function cutInto(directory: string, caption: string): Parameters<typeof cutCaptionedClip>[0] {
  return {
    video: join(directory, "video.mp4"),
    start: 1,
    end: 2.5,
    caption,
    output: join(directory, "clip.mp4"),
    captionImage: join(directory, "caption.png"),
  };
}

describe("fn:probeDuration", () => {
  it("should read the duration in seconds", () => {
    useTools({ ffprobe: "#!/bin/sh\necho 12.480000\n" });

    expect(probeDuration("video.mp4")).toBe(12.48);
  });

  it("should reject a video that has no duration", () => {
    useTools({ ffprobe: "#!/bin/sh\necho N/A\n" });

    expect(() => probeDuration("video.mp4")).toThrow(MediaToolError);
  });

  it("should name a tool that is not installed", () => {
    useTools({});

    expect(() => probeDuration("video.mp4")).toThrow("FFmpeg");
  });
});

describe("fn:extractFrame", () => {
  it.each([
    ["the tool's own message", "#!/bin/sh\necho 'no such video' >&2; exit 3\n", "ffmpeg exited 3: no such video"],
    ["that a signal ended it", "#!/bin/sh\nkill -9 $$\n", "ffmpeg exited by signal"],
  ])("should report %s when the cut fails", (_, script, message) => {
    useTools({ ffmpeg: script });

    expect(() => extractFrame("video.mp4", 1, "frame.png")).toThrow(message);
  });
});

describe("fn:cutCaptionedClip", () => {
  // each tool leaves its arguments beside it, one per line
  const recordArguments = '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.args"\n';
  // its own file stands in for the font it matched
  const matchFont = '#!/bin/sh\nprintf %s "$0"\n';

  it("should hand the caption over as a file, so percent signs and a leading @ stay literal", () => {
    const bin = useTools({ ffmpeg: recordArguments, magick: recordArguments, "fc-match": matchFont });
    const cut = cutInto(bin, "@home: 50% off");

    cutCaptionedClip(cut);

    const magick = readFileSync(join(bin, "magick.args"), "utf8").trim().split("\n");
    expect(magick).toEqual(
      expect.arrayContaining([join(bin, "fc-match"), `caption:@${cut.captionImage}.txt`, cut.captionImage]),
    );
    expect(readFileSync(`${cut.captionImage}.txt`, "utf8")).toBe("@home: 50% off");
    expect(readFileSync(join(bin, "ffmpeg.args"), "utf8").trim().split("\n")).toEqual(
      expect.arrayContaining(["1.000", "2.500", cut.video, cut.captionImage, cut.output]),
    );
  });

  it("should explain which tool the captions need when it is missing", () => {
    const bin = useTools({ ffmpeg: recordArguments, "fc-match": matchFont });

    expect(() => cutCaptionedClip(cutInto(bin, "x"))).toThrow("ImageMagick");
  });

  it("should fall back to a known font file without fontconfig", () => {
    const font = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
    vi.mocked(existsSync).mockImplementation((path) => path === font);
    const bin = useTools({ ffmpeg: recordArguments, magick: recordArguments });

    cutCaptionedClip(cutInto(bin, "x"));

    expect(readFileSync(join(bin, "magick.args"), "utf8").split("\n")).toContain(font);
  });

  it("should say what to install when no font is found", () => {
    vi.mocked(existsSync).mockImplementation(() => false);
    const bin = useTools({ ffmpeg: recordArguments, magick: recordArguments });

    expect(() => cutCaptionedClip(cutInto(bin, "x"))).toThrow("install fontconfig");
  });
});
