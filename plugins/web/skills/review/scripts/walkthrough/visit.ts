import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** emulated viewport size in CSS pixels */
export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** network profile a visit runs under */
export type NetworkProfile = "default" | "slow";

/** the persisted description and replay state of one recorded visit */
export interface VisitRecord {
  readonly name: string;
  readonly url: string;
  readonly device: string | null;
  readonly viewport: Viewport | null;
  readonly seed: number;
  readonly network: NetworkProfile;
  readonly cold: boolean;
  readonly cdp: string | null;
  /** the browser `start` launched for this visit alone, or null when attached to another */
  readonly session: string | null;
  /** whether a value was typed through `--redact`, after which the page may echo it */
  readonly redacted_input: boolean;
  /** browser launch scale forced to match the emulated device, if any */
  readonly forced_scale_factor: number | null;
  readonly started_at: string;
  /** epoch milliseconds of video time zero */
  readonly recording_started_at_ms: number;
  /** mulberry32 state after the last pick, the seed before the first */
  readonly prng_state: number;
  readonly picks: number;
  /** pid of the process holding network emulation open, while it runs */
  readonly network_hold_pid: number | null;
  readonly stopped_at: string | null;
  /** seconds, from ffprobe once the recording stops */
  readonly video_duration: number | null;
}

/** file names inside a visit directory */
export const VISIT_FILES = {
  record: "visit.json",
  log: "log.jsonl",
  video: "video.mp4",
  frames: "frames",
  framesIndex: "frames.json",
  looks: "looks",
} as const;

type FieldCheck = (value: unknown) => boolean;

const isText: FieldCheck = (value) => typeof value === "string";
const isNumber: FieldCheck = (value) => typeof value === "number";
const isFlag: FieldCheck = (value) => typeof value === "boolean";
const orNull =
  (holds: FieldCheck): FieldCheck =>
  (value) =>
    value === null || holds(value);

const FIELD_CHECKS: Readonly<Record<keyof VisitRecord, FieldCheck>> = {
  name: isText,
  url: isText,
  device: orNull(isText),
  viewport: orNull(
    (value) =>
      typeof value === "object" &&
      isNumber((value as Partial<Viewport>).width) &&
      isNumber((value as Partial<Viewport>).height),
  ),
  seed: isNumber,
  network: (value) => value === "default" || value === "slow",
  cold: isFlag,
  cdp: orNull(isText),
  session: orNull(isText),
  redacted_input: isFlag,
  forced_scale_factor: orNull(isNumber),
  started_at: isText,
  recording_started_at_ms: isNumber,
  prng_state: isNumber,
  picks: isNumber,
  network_hold_pid: orNull(isNumber),
  stopped_at: orNull(isText),
  video_duration: orNull(isNumber),
};

/**
 * reads the record of a visit directory
 * @param visitDir directory created by `start`
 * @returns the visit record
 */
export function readVisit(visitDir: string): VisitRecord {
  const path = join(resolve(visitDir), VISIT_FILES.record);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (exception) {
    throw new Error(`not a walkthrough visit directory: ${visitDir}`, {
      cause: exception,
    });
  }

  const record = parseJson(text);
  if (!isVisitRecord(record))
    throw new Error(`${path} is damaged, so walk this visit again: ${damagedFields(record).join(", ")}`);

  return record;
}

function isVisitRecord(value: unknown): value is VisitRecord {
  return damagedFields(value).length === 0;
}

// a value that is no record at all fails every check
function damagedFields(value: unknown): readonly string[] {
  const fields =
    typeof value === "object" && value !== null
      ? (value as Readonly<Record<string, unknown>>)
      : {};

  return Object.entries(FIELD_CHECKS)
    .filter(([field, holds]) => !holds(fields[field]))
    .map(([field]) => field);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * replaces the record of a visit directory
 * @param visitDir directory created by `start`
 * @param record the complete record to persist
 */
export function writeVisit(visitDir: string, record: VisitRecord): void {
  writeFileSync(
    join(resolve(visitDir), VISIT_FILES.record),
    `${JSON.stringify(record, null, 2)}\n`,
    "utf8",
  );
}

/**
 * converts a wall-clock instant into seconds of video time
 * @param record visit whose recording start anchors the timeline
 * @param epochMs wall-clock instant in epoch milliseconds
 * @returns seconds since video time zero, rounded to milliseconds
 */
export function videoOffset(record: VisitRecord, epochMs: number): number {
  return Math.round(epochMs - record.recording_started_at_ms) / 1000;
}
