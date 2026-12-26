import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { concatClips, cutCaptionedClip, probeDuration } from "./media";
import { assertOutsideWorkingTree } from "./out-dir";
import { VISIT_FILES } from "./visit";

/** one span of a visit recording to include in the highlights */
export interface Clip {
  readonly visit: string;
  readonly start: number;
  readonly end: number;
  readonly caption: string;
}

/** the written highlights video and whether it overran its target */
export interface HighlightsResult {
  readonly output: string;
  readonly duration: number;
  readonly overlong: boolean;
}

// the highlights target about one minute; a quarter over is still "about"
const OVERLONG_SECONDS = 75;

/**
 * cuts every clip with its caption burned in and joins them into one video
 * @param clips spans in playback order
 * @param out highlights video path, outside any working tree
 * @returns the output path, its duration, and whether it runs well past a minute
 */
export function cutHighlights(
  clips: readonly Clip[],
  out: string,
): HighlightsResult {
  const output = resolve(out);
  assertOutsideWorkingTree(output);
  mkdirSync(dirname(output), { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "walk-highlights-"));
  try {
    const parts = clips.map((clip, index) => {
      const part = join(scratch, `clip-${index}.mp4`);
      cutCaptionedClip({
        video: join(resolve(clip.visit), VISIT_FILES.video),
        start: clip.start,
        end: clip.end,
        caption: clip.caption,
        output: part,
        captionImage: join(scratch, `caption-${index}.png`),
      });

      return part;
    });
    const listFile = join(scratch, "clips.txt");
    writeFileSync(
      listFile,
      parts.map((part) => `file '${part.replaceAll("'", "'\\''")}'`).join("\n"),
      "utf8",
    );
    concatClips(listFile, output);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const duration = probeDuration(output);

  return { output, duration, overlong: duration > OVERLONG_SECONDS };
}

/**
 * parses and validates the clips.json contract
 * @param text clips.json content
 * @returns the clips in playback order
 */
export function parseClips(text: string): Clip[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed) || parsed.length === 0)
    throw new Error("clips.json must be a non-empty array");

  return parsed.map((item: unknown, index): Clip => {
    const clip =
      typeof item === "object" && item !== null
        ? (item as Readonly<Record<string, unknown>>)
        : {};
    const { visit, start, end, caption } = clip;
    if (
      typeof visit !== "string" ||
      typeof start !== "number" ||
      typeof end !== "number" ||
      typeof caption !== "string" ||
      start < 0 ||
      end <= start
    )
      throw new Error(
        `clips.json[${index}] needs visit, caption, and 0 <= start < end in seconds`,
      );

    return { visit, start, end, caption };
  });
}
