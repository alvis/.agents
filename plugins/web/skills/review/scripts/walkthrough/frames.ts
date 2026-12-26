import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { extractFrame, probeDuration } from "./media";
import { readVisit, VISIT_FILES } from "./visit";

/** one parsed line of a visit's log.jsonl */
export interface LogEntry {
  readonly event: string;
  readonly [field: string]: unknown;
}

/** a frame chosen from the log, before extraction */
export interface PlannedFrame {
  readonly seconds: number;
  readonly label: string;
  /** zero-based log line of the event the frame belongs to */
  readonly line: number;
}

/** one extracted frame as listed in frames.json */
export interface FrameIndexEntry {
  readonly file: string;
  readonly seconds: number;
  readonly label: string;
  readonly event: LogEntry;
}

// the pointer is over the target but the action has not landed yet
const BEFORE_ACTION = 0.25;
// the recorder draws the ring at a target for the last 0.2 s before it lands there
const BEFORE_LANDING = 0.1;
const POINTING_COMMANDS = new Set(["click", "dblclick", "tap"]);
// long enough for the page to answer an action, short enough to precede the next
const AFTER_ACTION = 0.5;
// the tap ring is fully drawn 35% into its 450 ms animation
const TAP_PEAK = 0.12;
// one frame past the settled scroll position
const AFTER_SCROLL = 0.1;
// late paints and shifts land within half a second of the load event
const AFTER_LOAD = 0.5;
// a navigation without timing is assumed to load within one second
const FALLBACK_LOAD = 1;
// start, quarters, and end of each loading phase
const LOADING_POINTS = [0, 0.25, 0.5, 0.75, 1] as const;
// frames closer than this show the same picture at 30 fps
const MIN_GAP = 0.04;
// frame times are rounded to milliseconds; half of one absorbs float error
const ROUNDING = 0.0005;
// ffmpeg returns nothing for a seek to the exact end of the stream
const END_MARGIN = 0.05;
// agent-browser commands that navigate, point, press, type, or scroll; the
// reviewer's inspection commands (screenshot, snapshot, eval, get, wait, ...)
// change nothing on screen and get no frames
const PAGE_ACTIONS = new Set([
  "open", "goto", "navigate", "back", "forward", "reload", "pushstate",
  "click", "dblclick", "tap", "hover", "focus", "check", "uncheck", "select",
  "drag", "upload", "find", "mouse", "swipe",
  "type", "fill", "press", "keydown", "keyup", "keyboard",
  "scroll", "scrollintoview",
]);

/**
 * extracts the planned frames of a stopped visit and writes frames.json
 * @param visitDir directory created by `start`
 * @returns the frame index in time order
 */
export function extractVisitFrames(visitDir: string): FrameIndexEntry[] {
  const root = resolve(visitDir);
  const record = readVisit(root);
  const video = join(root, VISIT_FILES.video);
  const duration = record.video_duration ?? probeDuration(video);
  const entries = readLog(join(root, VISIT_FILES.log));
  const framesDir = join(root, VISIT_FILES.frames);
  mkdirSync(framesDir, { recursive: true });

  const index = planFrames(entries, duration).map(
    (frame, position): FrameIndexEntry => {
      const file = join(
        VISIT_FILES.frames,
        `${String(position + 1).padStart(3, "0")}-${frame.seconds.toFixed(2)}-${frame.label}.png`,
      );
      extractFrame(video, frame.seconds, join(root, file));

      return {
        file,
        seconds: frame.seconds,
        label: frame.label,
        event: entries[frame.line] ?? { event: "unknown" },
      };
    },
  );
  writeFileSync(
    join(root, VISIT_FILES.framesIndex),
    `${JSON.stringify(index, null, 2)}\n`,
    "utf8",
  );

  return index;
}

/**
 * plans frame timestamps around every action, tap, settled scroll, and
 * loading phase in a visit log
 * @param entries parsed log lines in file order
 * @param duration video duration in seconds
 * @returns distinct frames in time order
 */
export function planFrames(
  entries: readonly LogEntry[],
  duration: number,
): PlannedFrame[] {
  const latest = Math.max(0, duration - END_MARGIN);
  const clamp = (seconds: number): number =>
    Math.round(Math.min(Math.max(seconds, 0), latest) * 1000) / 1000;
  const actionStarts = entries
    .filter(isPageAction)
    .map((entry) => Number(entry.offset))
    .toSorted((left, right) => left - right);

  return entries
    .flatMap((entry, line) =>
      candidates(
        entry,
        actionStarts.find((start) => start > Number(entry.offset)) ?? Infinity,
      ).map(
        ([seconds, label]): PlannedFrame => ({
          seconds: clamp(seconds),
          label,
          line,
        }),
      ),
    )
    .toSorted((left, right) => left.seconds - right.seconds)
    .reduce<PlannedFrame[]>(
      (kept, frame) =>
        kept.length > 0 &&
        frame.seconds - (kept.at(-1)?.seconds ?? 0) < MIN_GAP - ROUNDING
          ? kept
          : [...kept, frame],
      [],
    );
}

/**
 * reads a visit's JSONL log
 * @param path log.jsonl path
 * @returns parsed entries in file order
 */
export function readLog(path: string): LogEntry[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as LogEntry);
}

function candidates(
  entry: LogEntry,
  nextActionStart: number,
): Array<[number, string]> {
  const offset = typeof entry.offset === "number" ? entry.offset : null;
  if (offset === null) return [];

  if (entry.event === "act") {
    if (!isPageAction(entry)) return [];
    const name = commandName(entry.command);
    const end = typeof entry.end_offset === "number" ? entry.end_offset : offset;
    // the after frame stays ahead of the next action's before frame
    const after = Math.max(
      end,
      Math.min(end + AFTER_ACTION, nextActionStart - BEFORE_ACTION - MIN_GAP),
    );

    return [
      [offset - (POINTING_COMMANDS.has(name) ? BEFORE_LANDING : BEFORE_ACTION), `before-${name}`],
      [after, `after-${name}`],
    ];
  }
  if (entry.event === "tap" || entry.event === "click")
    return [[offset + TAP_PEAK, entry.event]];
  if (entry.event === "scroll_settled")
    return [[offset + AFTER_SCROLL, "scroll-settled"]];
  if (entry.event === "navigation") {
    const end =
      [entry.load_offset, entry.dom_content_loaded_offset].find(
        (value): value is number => typeof value === "number",
      ) ?? offset + FALLBACK_LOAD;

    return [
      ...LOADING_POINTS.map((point): [number, string] => [
        offset + (end - offset) * point,
        `loading-${point * 100}`,
      ]),
      [end + AFTER_LOAD, "after-load"],
    ];
  }

  return [];
}

function isPageAction(entry: LogEntry): boolean {
  return (
    entry.event === "act" &&
    typeof entry.offset === "number" &&
    Array.isArray(entry.command) &&
    PAGE_ACTIONS.has(String(entry.command[0]))
  );
}

function commandName(command: unknown): string {
  const name = Array.isArray(command) ? String(command[0] ?? "") : "";

  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "action";
}
