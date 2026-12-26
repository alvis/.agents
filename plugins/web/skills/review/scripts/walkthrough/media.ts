import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";

/** frame size every highlight clip is fitted into before concatenation */
export interface Canvas {
  readonly width: number;
  readonly height: number;
}

/** one caption-burned cut of a recording */
export interface ClipCut {
  readonly video: string;
  readonly start: number;
  readonly end: number;
  readonly caption: string;
  readonly output: string;
  readonly captionImage: string;
}

// clips from phone and desktop visits differ in size and must match to be
// concatenated; 1280x720 keeps captions legible at a modest file size
export const HIGHLIGHT_CANVAS: Canvas = { width: 1280, height: 720 };

// highlight clips share one frame rate so stream copy can join them
const HIGHLIGHT_FPS = "30";
// caption band height in pixels: two lines of 30-point text with padding
const CAPTION_HEIGHT = 96;
// sans-serif fonts present by default on macOS and Debian-family Linux
const FALLBACK_FONTS = [
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/System/Library/Fonts/Helvetica.ttc",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
] as const;

/** raised when a media tool is missing or exits unsuccessfully */
export class MediaToolError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MediaToolError";
  }
}

/**
 * reports whether a command-line tool can start
 * @param binary executable name looked up on PATH
 * @returns true when `<binary> -version` exits zero
 */
export function hasTool(binary: string): boolean {
  const result = spawnSync(binary, ["-version"], { encoding: "utf8" });

  return result.error === undefined && result.status === 0;
}

/**
 * reads a video's duration with ffprobe
 * @param video path to the video
 * @returns the duration in seconds
 */
export function probeDuration(video: string): number {
  const stdout = run("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    video,
  ]);
  const duration = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(duration))
    throw new MediaToolError(`ffprobe reported no duration for ${video}`);

  return duration;
}

/**
 * extracts one frame of a video as a PNG
 * @param video source video
 * @param seconds video time of the frame
 * @param output PNG path to write
 */
export function extractFrame(
  video: string,
  seconds: number,
  output: string,
): void {
  run("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-ss",
    seconds.toFixed(3),
    "-i",
    video,
    "-frames:v",
    "1",
    output,
  ]);
}

/**
 * cuts one clip, fits it into the highlight canvas, and burns its caption
 * from a rendered PNG, which works on ffmpeg builds without drawtext
 * @param cut source span, caption, and output paths
 */
export function cutCaptionedClip(cut: ClipCut): void {
  const { width, height } = HIGHLIGHT_CANVAS;
  renderCaption(cut.caption, cut.captionImage);
  run("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-ss",
    cut.start.toFixed(3),
    "-to",
    cut.end.toFixed(3),
    "-i",
    cut.video,
    "-i",
    cut.captionImage,
    "-filter_complex",
    [
      `[0:v]scale=${width}:${height - CAPTION_HEIGHT}:force_original_aspect_ratio=decrease,`,
      `pad=${width}:${height}:(ow-iw)/2:0:black,fps=${HIGHLIGHT_FPS},setsar=1[base];`,
      `[base][1:v]overlay=0:${height - CAPTION_HEIGHT}[out]`,
    ].join(""),
    "-map",
    "[out]",
    "-an",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    cut.output,
  ]);
}

/**
 * joins clips that share codec, size, and frame rate without re-encoding
 * @param listFile ffmpeg concat-demuxer list naming each clip
 * @param output video to write
 */
export function concatClips(listFile: string, output: string): void {
  run("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listFile,
    "-c",
    "copy",
    output,
  ]);
}

function renderCaption(caption: string, output: string): void {
  // TODO(draft): fall back to ffmpeg drawtext where ImageMagick is absent but drawtext exists
  // ImageMagick reads `caption:@file` verbatim, where inline text would expand
  // percent escapes and treat a leading `@` as a file to read
  const textFile = `${output}.txt`;
  writeFileSync(textFile, caption, "utf8");
  run("magick", [
    "-size",
    `${HIGHLIGHT_CANVAS.width}x${CAPTION_HEIGHT}`,
    "-background",
    "black",
    "-fill",
    "white",
    "-gravity",
    "center",
    "-font",
    captionFont(),
    "-pointsize",
    "30",
    `caption:@${textFile}`,
    output,
  ]);
}

// ImageMagick builds from Homebrew ship without a font list, so a font file
// must be named explicitly
function captionFont(): string {
  const matched = spawnSync("fc-match", ["-f", "%{file}", "sans"], {
    encoding: "utf8",
  });
  if (matched.status === 0 && existsSync(matched.stdout.trim()))
    return matched.stdout.trim();
  const fallback = FALLBACK_FONTS.find((font) => existsSync(font));
  if (fallback === undefined)
    throw new MediaToolError(
      `no caption font found; install fontconfig or one of ${FALLBACK_FONTS.join(", ")}`,
    );

  return fallback;
}

function run(binary: string, args: readonly string[]): string {
  const result = spawnSync(binary, args, { encoding: "utf8" });
  if (result.error !== undefined)
    throw new MediaToolError(`${binary} could not start: ${result.error.message}`, {
      cause: result.error,
    });
  if (result.status !== 0)
    throw new MediaToolError(
      `${binary} exited ${result.status ?? "by signal"}: ${result.stderr.trim()}`,
    );

  return result.stdout;
}
