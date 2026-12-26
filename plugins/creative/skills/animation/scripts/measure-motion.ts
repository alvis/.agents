#!/usr/bin/env bun
import { readFileSync } from "node:fs";

const HELP = `usage: bun run measure-motion.ts <motion.json>

Lists what the eye reads as broken movement: limbs that change length, standing feet that slide,
and hands, heads, or hems that jump between two pictures. Exits 1 when anything is over its limit and 2 when the data cannot be measured.

motion.json holds one entry per picture in every list of joints, turns, and widths, and at least one of bones, planted,
hands, turns, and widths to measure:
  fps      pictures a second
  height   height of the character in meters, headwear included
  joints   { name: [[x, y, z], ...] } world positions in meters, Y up
  bones    [[parent, child], ...] joints whose distance must not change
  planted  { joint: [[first, last], ...] } pictures in which that foot stands still
  hands    [joint, ...]
  turns    { name: [degrees, ...] } heading of the head or body
  widths   { name: [meters, ...] } width of a hem or another soft part
  cuts     [picture, ...] first picture after each camera cut or restart; jumps into it are not counted
  limits   { limb, slip, hand, turn, width } to replace a default`;

/** largest values that still read as a solid person, as observed in reviewed character animation */
export const LIMITS = {
  /** share of the limb's own length; a rigid skeleton gives 0, so 3 % only absorbs rounding and solver error */
  limb: 0.03,
  /** share of body height; 1 cm on a 1.35 m character, the point at which a standing shoe starts to skate */
  slip: 0.0075,
  /** share of body height per picture at 24 fps; 20 cm on a 1.35 m character, beyond which a hand pops instead of moving */
  hand: 0.15,
  /** degrees per picture at 24 fps; a faster turn hides the face before the eye has followed it */
  turn: 30,
  /** share of body height per picture at 24 fps; 10 cm on a 1.35 m character, beyond which cloth snaps into another shape */
  width: 0.075,
};

/** frame rate the per-picture limits were observed at */
const LIMIT_FPS = 24;

/** every key the data may hold, so that a misspelled one is refused instead of silently measuring nothing */
const KEYS = [
  "fps",
  "height",
  "joints",
  "bones",
  "planted",
  "hands",
  "turns",
  "widths",
  "cuts",
  "limits",
];

/** the keys that ask for a measurement; without one of them a clean result would mean nothing */
const MEASURED_KEYS = ["bones", "planted", "hands", "turns", "widths"];

/** world position in meters */
type Point = readonly [number, number, number];

/** sampled movement of one character */
export interface Motion {
  /** pictures a second */
  readonly fps: number;
  /** character height in meters */
  readonly height: number;
  /** world positions per joint, one per picture */
  readonly joints: Readonly<Record<string, readonly Point[]>>;
  /** joint pairs whose distance must stay constant */
  readonly bones?: ReadonlyArray<readonly [string, string]>;
  /** inclusive picture ranges in which a foot stands still */
  readonly planted?: Readonly<
    Record<string, ReadonlyArray<readonly [number, number]>>
  >;
  /** joints held to the hand limit */
  readonly hands?: readonly string[];
  /** headings in degrees, one per picture */
  readonly turns?: Readonly<Record<string, readonly number[]>>;
  /** widths in meters, one per picture */
  readonly widths?: Readonly<Record<string, readonly number[]>>;
  /** first picture after each cut */
  readonly cuts?: readonly number[];
  /** replacements for the default limits */
  readonly limits?: Partial<typeof LIMITS>;
}

/** one place where the movement breaks a limit */
export interface Finding {
  /** which limit was broken */
  readonly check: keyof typeof LIMITS;
  /** joint, bone, or part it concerns */
  readonly part: string;
  /** picture at which it is worst */
  readonly picture: number;
  /** measured value in the limit's unit: share, meters, or degrees */
  readonly value: number;
  /** value that was allowed */
  readonly limit: number;
}

/**
 * measures one character's movement against the limits.
 * @param motion sampled movement
 * @returns findings in check order, each part listed at every picture over its limit
 * @throws {Error} when a named joint or a picture range is missing from the data
 */
export function measureMotion(motion: Motion): Finding[] {
  const limits = { ...LIMITS, ...motion.limits };
  const perPicture = LIMIT_FPS / motion.fps;
  const cuts = new Set(motion.cuts);
  const getTrack = (name: string): readonly Point[] => {
    const track = motion.joints[name];
    if (!track?.length) throw new Error(`no positions for joint "${name}"`);
    return track;
  };
  const findJumps = (
    check: Finding["check"],
    part: string,
    limit: number,
    steps: readonly number[],
  ): Finding[] =>
    steps.flatMap((value, index) =>
      value > limit && !cuts.has(index + 1)
        ? [{ check, part, picture: index + 1, value, limit }]
        : [],
    );

  return [
    ...(motion.bones ?? []).flatMap(([from, to]): Finding[] => {
      const ends = getTrack(to);
      const lengths = getTrack(from).map((point, index) =>
        measureDistance(point, readPicture(ends, index, to)),
      );
      const rest = lengths.toSorted((a, b) => a - b)[lengths.length >> 1] ?? 0;
      // nothing can be compared with a rest length of 0, and the division would hide every fault behind NaN
      if (!(rest > 0))
        throw new Error(
          `"${from}" and "${to}" are at the same place, so the bone has no length`,
        );
      const shares = lengths.map((length) => Math.abs(length - rest) / rest);
      const value = Math.max(...shares);
      return value > limits.limb
        ? [
            {
              check: "limb",
              part: `${from} > ${to}`,
              picture: shares.indexOf(value),
              value,
              limit: limits.limb,
            },
          ]
        : [];
    }),
    ...Object.entries(motion.planted ?? {}).flatMap(([name, ranges]) =>
      ranges.flatMap(([first, last]): Finding[] => {
        const track = getTrack(name);
        const start = readPicture(track, first, name);
        readPicture(track, last, name);
        const drifts = track
          .slice(first, last + 1)
          .map(([x, , z]) => Math.hypot(x - start[0], z - start[2]));
        const value = Math.max(...drifts);
        const limit = limits.slip * motion.height;
        return value > limit
          ? [
              {
                check: "slip",
                part: name,
                picture: first + drifts.indexOf(value),
                value,
                limit,
              },
            ]
          : [];
      }),
    ),
    ...(motion.hands ?? []).flatMap((name) =>
      findJumps(
        "hand",
        name,
        limits.hand * motion.height * perPicture,
        measureSteps(getTrack(name), measureDistance),
      ),
    ),
    ...Object.entries(motion.turns ?? {}).flatMap(([name, headings]) =>
      findJumps(
        "turn",
        name,
        limits.turn * perPicture,
        measureSteps(headings, measureTurn),
      ),
    ),
    ...Object.entries(motion.widths ?? {}).flatMap(([name, widths]) =>
      findJumps(
        "width",
        name,
        limits.width * motion.height * perPicture,
        measureSteps(widths, (a, b) => Math.abs(b - a)),
      ),
    ),
  ];
}

/**
 * checks data from outside, because a number a solver failed to compute would otherwise count as clean movement.
 * @param data parsed JSON
 * @returns the same data, known to be complete
 * @throws {Error} when a value is missing, misspelled, not finite, or of another length than its neighbors
 */
export function parseMotion(data: unknown): Motion {
  const motion = readRecord(data, "motion.json");
  assertKeys(motion, KEYS, "motion.json");
  readPositive(motion.fps, "fps");
  readPositive(motion.height, "height");

  const count = countPictures(motion);
  const names = Object.keys(readRecord(motion.joints ?? {}, "joints"));
  const assertJoint = (name: unknown, at: string): void => {
    if (typeof name !== "string" || !names.includes(name))
      throw new Error(
        `${at} names a joint without positions: ${JSON.stringify(name)}`,
      );
  };
  const assertPicture = (picture: unknown, at: string): void => {
    if (
      !Number.isInteger(picture) ||
      (picture as number) < 0 ||
      (picture as number) >= count
    )
      throw new Error(
        `${at} must be a picture from 0 to ${count - 1}: ${JSON.stringify(picture)}`,
      );
  };
  readList(motion.hands ?? [], "hands").forEach((name) =>
    assertJoint(name, "hands"),
  );
  readList(motion.cuts ?? [], "cuts").forEach((picture) =>
    assertPicture(picture, "cuts"),
  );
  readList(motion.bones ?? [], "bones").forEach((bone, index) => {
    const ends = readPair(bone, `bones[${index}]`);
    ends.forEach((name) => assertJoint(name, `bones[${index}]`));
  });
  for (const [name, ranges] of Object.entries(
    readRecord(motion.planted ?? {}, "planted"),
  )) {
    const at = `planted.${name}`;
    assertJoint(name, "planted");
    for (const range of readList(ranges, at)) {
      const [first, last] = readPair(range, at);
      assertPicture(first, at);
      assertPicture(last, at);
      if ((first as number) > (last as number))
        throw new Error(`${at} ends before it starts: ${first} to ${last}`);
    }
  }
  const limits = readRecord(motion.limits ?? {}, "limits");
  assertKeys(limits, Object.keys(LIMITS), "limits");
  for (const [name, limit] of Object.entries(limits))
    readPositive(limit, `limits.${name}`);

  const isEmpty = (key: string): boolean =>
    Object.values(motion[key] ?? {}).every(
      (part) => Array.isArray(part) && part.length === 0,
    );
  if (MEASURED_KEYS.every(isEmpty))
    throw new Error(
      `nothing to measure: give at least one of ${MEASURED_KEYS.join(", ")}`,
    );
  return data as Motion;
}

/**
 * checks every joint, turn, and width list, value by value.
 * @param motion fields from outside
 * @returns the number of pictures all lists share
 * @throws {Error} when a value is not a finite number or the lists differ in length
 */
function countPictures(motion: Record<string, unknown>): number {
  const joints = Object.entries(readRecord(motion.joints ?? {}, "joints"));
  const tracks: Array<[string, unknown[]]> = joints.map(([name, track]) => [
    `joints.${name}`,
    readList(track, `joints.${name}`),
  ]);
  for (const [name, track] of tracks)
    track.forEach((point, picture) => {
      const at = `${name}[${picture}]`;
      const axes = readList(point, at);
      if (axes.length !== 3) throw new Error(`${at} must be [x, y, z]`);
      axes.forEach((axis) => readNumber(axis, at));
    });
  for (const key of ["turns", "widths"])
    for (const [name, values] of Object.entries(
      readRecord(motion[key] ?? {}, key),
    )) {
      const at = `${key}.${name}`;
      const track = readList(values, at);
      track.forEach((value, picture) => readNumber(value, `${at}[${picture}]`));
      tracks.push([at, track]);
    }

  const [firstTrack] = tracks;
  const count = firstTrack?.[1].length ?? 0;
  if (!firstTrack || count < 2)
    throw new Error(
      "movement needs at least 2 pictures in joints, turns, or widths",
    );
  for (const [name, track] of tracks)
    if (track.length !== count)
      throw new Error(
        `${name} has ${track.length} pictures, but ${firstTrack[0]} has ${count}`,
      );
  return count;
}

/**
 * reads an object with named fields.
 * @param value value from outside
 * @param at where it stands, for the error
 * @returns the object
 * @throws {Error} when it is anything else
 */
function readRecord(value: unknown, at: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${at} must be an object`);
  return value as Record<string, unknown>;
}

/**
 * reads a list.
 * @param value value from outside
 * @param at where it stands, for the error
 * @returns the list
 * @throws {Error} when it is anything else
 */
function readList(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${at} must be a list`);
  return value;
}

/**
 * reads a list of exactly two entries.
 * @param value value from outside
 * @param at where it stands, for the error
 * @returns both entries
 * @throws {Error} when it is anything else
 */
function readPair(value: unknown, at: string): [unknown, unknown] {
  const [first, second, ...rest] = readList(value, at);
  if (second === undefined || rest.length > 0)
    throw new Error(`${at} must hold two entries`);
  return [first, second];
}

/**
 * reads a finite number; JSON turns NaN into null, which this refuses.
 * @param value value from outside
 * @param at where it stands, for the error
 * @returns the number
 * @throws {Error} when it is anything else
 */
function readNumber(value: unknown, at: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`${at} must be a finite number: ${JSON.stringify(value)}`);
  return value;
}

/**
 * reads a number above 0.
 * @param value value from outside
 * @param at where it stands, for the error
 * @returns the number
 * @throws {Error} when it is anything else
 */
function readPositive(value: unknown, at: string): number {
  const number = readNumber(value, at);
  if (number <= 0) throw new Error(`${at} must be above 0: ${number}`);
  return number;
}

/**
 * refuses fields nobody reads.
 * @param record object from outside
 * @param known names it may hold
 * @param at where it stands, for the error
 * @throws {Error} when it holds another name
 */
function assertKeys(
  record: Record<string, unknown>,
  known: readonly string[],
  at: string,
): void {
  const unknown = Object.keys(record).filter((key) => !known.includes(key));
  if (unknown.length > 0)
    throw new Error(
      `${at} has unknown keys: ${unknown.join(", ")}; known: ${known.join(", ")}`,
    );
}

/**
 * reads one picture of a track.
 * @param track values, one per picture
 * @param index picture wanted
 * @param name track name for the error
 * @returns the value at that picture
 * @throws {Error} when the track is shorter than the picture asked for
 */
function readPicture<T>(track: readonly T[], index: number, name: string): T {
  const value = track[index];
  if (value === undefined) throw new Error(`"${name}" has no picture ${index}`);
  return value;
}

/**
 * compares every picture with the one before it.
 * @param track values, one per picture
 * @param change size of the change between two values
 * @returns one change per neighboring pair
 */
function measureSteps<T>(
  track: readonly T[],
  change: (before: T, after: T) => number,
): number[] {
  return track
    .slice(1)
    .map((after, index) => change(readPicture(track, index, "track"), after));
}

/**
 * measures the straight distance between two points.
 * @param a first point
 * @param b second point
 * @returns distance in meters
 */
function measureDistance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/**
 * measures how far a heading turned, the short way round.
 * @param before heading in degrees
 * @param after heading in degrees
 * @returns degrees between 0 and 180
 */
function measureTurn(before: number, after: number): number {
  return Math.abs(((((after - before) % 360) + 540) % 360) - 180);
}

if (import.meta.main) {
  const [path, ...rest] = process.argv.slice(2);
  if (path === "--help") {
    console.log(HELP);
    process.exit(0);
  }
  if (!path || path.startsWith("-") || rest.length > 0) {
    console.error(HELP);
    process.exit(2);
  }
  const { motion, findings } = ((): { motion: Motion; findings: Finding[] } => {
    try {
      const data = parseMotion(JSON.parse(readFileSync(path, "utf8")));
      return { motion: data, findings: measureMotion(data) };
    } catch (error) {
      console.error(`cannot measure ${path}: ${(error as Error).message}`);
      return process.exit(2);
    }
  })();
  for (const { check, part, picture, value, limit } of findings) {
    const shown = (amount: number): string =>
      check === "limb"
        ? `${(amount * 100).toFixed(1)} %`
        : check === "turn"
          ? `${amount.toFixed(0)} degrees`
          : `${(amount * 100).toFixed(1)} cm`;
    console.log(
      `${(picture / motion.fps).toFixed(2)} s  ${check}  ${part}: ${shown(value)}, limit ${shown(limit)}`,
    );
  }
  console.log(
    findings.length
      ? `${findings.length} over the limit`
      : "all within the limits",
  );
  process.exit(findings.length ? 1 : 0);
}
